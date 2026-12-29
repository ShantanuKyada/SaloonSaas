import type { AppointmentItemInput } from '@salon/shared';
import { DateTime } from 'luxon';
import { AppError } from '../../core/errors.js';
import { localDateOf } from '../../core/time.js';
import type { BranchRow, OrgSettings } from '../../core/validation.js';
import { advisoryLock, type Tx } from '../../db/tenant.js';
import { assertPackageSellable, loadPackages } from '../billing/resolve.js';
import { firstPlaceProblem, loadPlaceLimits, placeFullMessage } from '../scheduling/capacity.js';
import { checkBooking, type Interval } from '../scheduling/engine.js';
import { effectiveBuffer, loadDayContext, loadServicesForBranch, loadStaffDays, type DayContext } from '../scheduling/loader.js';

const MINUTE = 60_000;

export interface ItemPlan {
  serviceId: string;
  staffId: string | null;
  startAt: Date | null;
  endAt: Date | null;
  blockedUntil: Date | null;
  durationMinutes: number;
  bufferMinutes: number;
  price: number;
  customerPackageItemId: string | null;
  /** A package bought at this visit pays for this service (its price is counted once, see summarizePlans). */
  buyPackageId: string | null;
  buyPackagePrice: number;
  sortOrder: number;
}

export interface ExistingItem {
  serviceId: string;
  staffId: string | null;
  startAt: Date | null;
}

export interface PlanOptions {
  orgId: string;
  branch: BranchRow;
  settings: OrgSettings;
  customerId: string;
  excludeAppointmentId?: string;
  allowOutsideHours: boolean;
  /** Whole booking may be in the past (restoring, editing something already in progress). */
  allowPast?: boolean;
  /** Items identical to these are not rejected for being in the past. */
  existing?: ExistingItem[];
  /**
   * Check that packages bought at this visit can be sold (dates, branch, limits). On for new bookings and edits; off when
   * only moving, restoring or assigning a booking, so what was agreed with the customer is kept. Billing checks again.
   */
  checkPackageSale?: boolean;
}

/**
 * Packages (or combos) the customer buys at this visit: each must include the services it pays for, with enough
 * sessions for them, and (when asked) be on sale at this branch on the visit's date for this customer.
 */
export async function checkPackagesBought(
  tx: Tx,
  o: { orgId: string; branchId: string; customerId: string; date: string; checkSale: boolean },
  items: Array<{ serviceId: string; buyPackageId?: string | null; customerPackageItemId?: string | null }>,
): Promise<Map<string, { price: number; name: string }>> {
  const bought = new Map<string, { price: number; name: string }>();
  const ids = [...new Set(items.flatMap((i) => (i.buyPackageId ? [i.buyPackageId] : [])))];
  if (!ids.length) return bought;
  if (o.checkSale) {
    const org = await tx.selectFrom('organizations').select('disabledFeatures').where('id', '=', o.orgId).executeTakeFirstOrThrow();
    if (org.disabledFeatures.includes('packages')) throw new AppError(403, 'FEATURE_OFF', 'Packages and combos are not switched on for this salon.');
  }
  if (items.some((i) => i.buyPackageId && i.customerPackageItemId)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'A service can use a package the customer owns or one they buy at this visit, not both.');
  }
  const [pkgs, included] = await Promise.all([
    loadPackages(tx, o.orgId, ids),
    tx.selectFrom('packageItems as pi').innerJoin('services as s', 's.id', 'pi.serviceId').select(['pi.packageId', 'pi.serviceId', 'pi.quantity', 's.name as serviceName']).where('pi.organizationId', '=', o.orgId).where('pi.packageId', 'in', ids).execute(),
  ]);
  for (const id of ids) {
    const pkg = pkgs.find((p) => p.id === id);
    if (!pkg) throw new AppError(404, 'NOT_FOUND', 'Package not found.');
    if (pkg.kind === 'membership') throw new AppError(422, 'PACKAGE_UNAVAILABLE', `"${pkg.name}" is a membership. Sell it on the bill.`);
    if (o.checkSale) await assertPackageSellable(tx, o.orgId, o.branchId, o.customerId, o.date, pkg, false);
    const used = new Map<string, number>();
    for (const item of items.filter((i) => i.buyPackageId === id)) {
      const inc = included.find((r) => r.packageId === id && r.serviceId === item.serviceId);
      if (!inc) throw new AppError(422, 'PACKAGE_UNAVAILABLE', `"${pkg.name}" does not include one of the chosen services.`);
      const n = (used.get(item.serviceId) ?? 0) + 1;
      if (n > inc.quantity) throw new AppError(422, 'PACKAGE_UNAVAILABLE', `"${pkg.name}" includes ${inc.quantity} session${inc.quantity === 1 ? '' : 's'} of ${inc.serviceName}.`);
      used.set(item.serviceId, n);
    }
    bought.set(id, { price: pkg.price, name: pkg.name });
  }
  return bought;
}

function problemStatus(code: string): number {
  return code === 'APPOINTMENT_CONFLICT' ? 409 : 422;
}

/**
 * Turns the requested lines into validated, priced plans. Takes a per-staff advisory lock first so two receptionists
 * booking the same person at the same time are serialised; the exclusion constraint on appointment_items is the
 * final database-level guarantee if anything here is ever bypassed.
 */
export async function planItems(tx: Tx, items: AppointmentItemInput[], o: PlanOptions): Promise<ItemPlan[]> {
  const staffIds = [...new Set(items.map((i) => i.staffId))].sort();
  for (const id of staffIds) await advisoryLock(tx, 'staff-schedule', id);

  const services = await loadServicesForBranch(tx, o.orgId, o.branch.id, items.map((i) => i.serviceId));
  const tz = o.branch.timezone;
  const fmtTime = (ms: number) => DateTime.fromMillis(ms, { zone: tz }).toFormat('h:mm a');
  const fmtDate = (ms: number) => DateTime.fromMillis(ms, { zone: tz }).toFormat('cccc, d LLLL');
  const dayCache = new Map<string, DayContext>();
  const extraBusy = new Map<string, Interval[]>();
  const now = Date.now();
  const plans: ItemPlan[] = [];
  const unchangedItems: boolean[] = [];
  const visitDate = items[0]?.startAt ? localDateOf(new Date(items[0].startAt), tz) : localDateOf(new Date(), tz);
  const bought = await checkPackagesBought(tx, { orgId: o.orgId, branchId: o.branch.id, customerId: o.customerId, date: visitDate, checkSale: o.checkPackageSale ?? true }, items);

  // Package lines: lock the balance row so concurrent bookings cannot overspend a package.
  const packageIds = [...new Set(items.map((i) => i.customerPackageItemId).filter((v): v is string => !!v))];
  const reserved = new Map<string, number>();
  const packageInfo = new Map<string, { serviceId: string; startsAt: number | null; expiresAt: number }>();
  for (const pid of packageIds) {
    const row = await tx
      .selectFrom('customerPackageItems as cpi')
      .innerJoin('customerPackages as cp', 'cp.id', 'cpi.customerPackageId')
      .select(['cpi.id', 'cpi.serviceId', 'cpi.quantityTotal', 'cpi.quantityUsed', 'cp.customerId', 'cp.status', 'cp.startsAt', 'cp.expiresAt', 'cp.branchId'])
      .where('cpi.organizationId', '=', o.orgId)
      .where('cpi.id', '=', pid)
      .forUpdate()
      .executeTakeFirst();
    if (!row || row.customerId !== o.customerId) throw new AppError(422, 'PACKAGE_UNAVAILABLE', 'This package does not belong to the selected customer.');
    if (row.status !== 'active') throw new AppError(422, 'PACKAGE_UNAVAILABLE', 'This package is no longer active.');
    let q = tx
      .selectFrom('appointmentItems')
      .select((eb) => eb.fn.countAll<number>().as('n'))
      .where('customerPackageItemId', '=', pid)
      .where('status', '!=', 'cancelled');
    if (o.excludeAppointmentId) q = q.where('appointmentId', '!=', o.excludeAppointmentId);
    // Items already invoiced consumed quantity_used; count only bookings that have not been billed yet.
    const pending = await q.where((eb) => eb.not(eb.exists(eb.selectFrom('invoiceItems as ii').select('ii.id').whereRef('ii.appointmentItemId', '=', 'appointmentItems.id')))).executeTakeFirstOrThrow();
    reserved.set(pid, row.quantityTotal - row.quantityUsed - pending.n);
    packageInfo.set(pid, { serviceId: row.serviceId, startsAt: row.startsAt?.getTime() ?? null, expiresAt: row.expiresAt.getTime() });
  }

  for (const [index, item] of items.entries()) {
    const service = services.get(item.serviceId)!;
    let start: number;
    if (item.startAt) {
      start = new Date(item.startAt).getTime();
    } else if (index === 0) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Choose a start time for the first service.', { issues: [{ path: 'items.0.startAt', message: 'Required' }] });
    } else {
      // Chained service: right after the previous one (plus its cleaning buffer when the same person continues).
      const prev = plans[index - 1]!;
      start = (prev.staffId === item.staffId ? prev.blockedUntil! : prev.endAt!).getTime();
    }
    const date = localDateOf(new Date(start), tz);
    let day = dayCache.get(date);
    if (!day) {
      day = await loadDayContext(tx, o.orgId, o.branch, date);
      dayCache.set(date, day);
    }
    const load = await loadStaffDays(tx, o.orgId, o.branch, day, {
      staffIds: [item.staffId],
      serviceIds: [item.serviceId],
      services,
      excludeAppointmentId: o.excludeAppointmentId,
      extraBusy,
      includeUnqualified: true,
      includeInactive: true,
    });
    const staffDay = load.days[0];
    if (!staffDay) throw new AppError(422, 'STAFF_UNAVAILABLE', 'This team member does not work at this branch. Choose someone else.');
    const term = load.terms.get(item.staffId)!.get(item.serviceId)!;
    const duration = item.durationMinutes ?? term.durationMinutes;
    const buffer = effectiveBuffer([service], o.settings);

    let price = term.price;
    if (item.customerPackageItemId) {
      const left = reserved.get(item.customerPackageItemId) ?? 0;
      if (left <= 0) throw new AppError(422, 'PACKAGE_UNAVAILABLE', `No sessions of "${service.name}" are left in this package.`);
      reserved.set(item.customerPackageItemId, left - 1);
      const pkg = packageInfo.get(item.customerPackageItemId)!;
      if (pkg.serviceId !== item.serviceId) throw new AppError(422, 'PACKAGE_UNAVAILABLE', 'This package item is for a different service.');
      if (pkg.expiresAt < start) throw new AppError(422, 'PACKAGE_UNAVAILABLE', 'This package expires before the appointment date.');
      if (pkg.startsAt !== null && pkg.startsAt > start) throw new AppError(422, 'PACKAGE_UNAVAILABLE', `This membership starts on ${fmtDate(pkg.startsAt)}; its free services can be booked from then.`);
      price = 0;
    }
    if (item.buyPackageId) price = 0; // paid by the package sold on the visit's bill

    const unchanged = o.existing?.some((e) => e.serviceId === item.serviceId && e.staffId === item.staffId && e.startAt?.getTime() === start) ?? false;
    unchangedItems.push(unchanged);
    const problem = checkBooking({
      staff: staffDay,
      start,
      durationMinutes: duration,
      bufferMinutes: buffer,
      branchOpen: day.branchOpen,
      holiday: day.holiday,
      now,
      allowOutsideHours: o.allowOutsideHours,
      allowPast: !!o.allowPast || unchanged,
      formatTime: fmtTime,
      formatDate: fmtDate,
    });
    if (problem) {
      throw new AppError(problemStatus(problem.code), problem.code, problem.message, { staffId: item.staffId, serviceId: item.serviceId, itemIndex: index });
    }

    const end = start + duration * MINUTE;
    extraBusy.set(item.staffId, [...(extraBusy.get(item.staffId) ?? []), { start, end: end + buffer * MINUTE }]);
    plans.push({
      serviceId: item.serviceId,
      staffId: item.staffId,
      startAt: new Date(start),
      endAt: new Date(end),
      blockedUntil: new Date(end + buffer * MINUTE),
      durationMinutes: duration,
      bufferMinutes: buffer,
      price,
      customerPackageItemId: item.customerPackageItemId ?? null,
      buyPackageId: item.buyPackageId ?? null,
      buyPackagePrice: item.buyPackageId ? bought.get(item.buyPackageId)!.price : 0,
      sortOrder: index,
    });
  }

  // Chairs and stations: each service needs a free one of its kind at the branch for as long as it holds it. Services
  // left as they were, or already over, are not checked again (a limit set later must not block editing them).
  const needs = plans.map((p) => ({ typeId: services.get(p.serviceId)!.resourceTypeId, start: p.startAt!.getTime(), end: p.blockedUntil!.getTime() }));
  if (needs.some((n) => n.typeId)) {
    const limits = await loadPlaceLimits(tx, {
      orgId: o.orgId,
      branchId: o.branch.id,
      typeIds: needs.map((n) => n.typeId),
      window: { start: Math.min(...needs.map((n) => n.start)), end: Math.max(...needs.map((n) => n.end)) },
      excludeAppointmentId: o.excludeAppointmentId,
      lock: true,
    });
    const full = firstPlaceProblem(limits, needs, (i) => !unchangedItems[i] && needs[i]!.end > now);
    if (full) {
      const serviceId = plans[full.index]!.serviceId;
      throw new AppError(409, 'CAPACITY_FULL', placeFullMessage(full.limit, services.get(serviceId)!.name, full.at, fmtTime), { serviceId, itemIndex: full.index, resourceTypeId: full.limit.typeId });
    }
  }
  return plans;
}

export function summarizePlans(plans: ItemPlan[]) {
  const starts = plans.map((p) => p.startAt!.getTime());
  const ends = plans.map((p) => p.endAt!.getTime());
  return {
    startAt: new Date(Math.min(...starts)),
    endAt: new Date(Math.max(...ends)),
    totalDurationMinutes: plans.reduce((a, p) => a + p.durationMinutes, 0),
    // Services paid by a package bought at the visit cost nothing themselves; the package price is counted once.
    estimatedAmount: plans.reduce((a, p) => a + p.price, 0) + [...new Map(plans.filter((p) => p.buyPackageId).map((p) => [p.buyPackageId, p.buyPackagePrice])).values()].reduce((a, v) => a + v, 0),
  };
}
