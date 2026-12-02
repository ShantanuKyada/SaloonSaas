import { walkInStage, type AppointmentDto, type AppointmentItemDto } from '@salon/shared';
import { customValuesText, parseCustomValues } from '../custom-fields/routes.js';
import { sql } from 'kysely';
import type { AuthContext } from '../../core/auth-context.js';
import { toIso } from '../../core/time.js';
import type { OrgSettings } from '../../core/validation.js';
import type { Tx } from '../../db/tenant.js';
import { canSeeContact, maskContact } from '../customers/service.js';

const NO_MATCH = '00000000-0000-0000-0000-000000000000';

/** Loads full appointment DTOs (customer, service lines, billing state) for a set of ids, preserving input order. */
export async function loadAppointmentDtos(tx: Tx, auth: AuthContext, orgId: string, ids: string[], settings: OrgSettings): Promise<AppointmentDto[]> {
  if (!ids.length) return [];
  const rows = await tx
    .selectFrom('appointments as a')
    .innerJoin('branches as b', 'b.id', 'a.branchId')
    .innerJoin('customers as c', 'c.id', 'a.customerId')
    .leftJoin('customerAccounts as ca', 'ca.customerId', 'a.customerId')
    .leftJoin('invoices as i', 'i.id', 'a.invoiceId')
    .leftJoin('users as u', 'u.id', 'a.createdBy')
    .select([
      'a.id',
      'a.bookingNumber',
      'a.branchId',
      'b.name as branchName',
      'a.status',
      'a.source',
      'a.localDate',
      'a.startAt',
      'a.endAt',
      'a.queueNumber',
      'a.totalDurationMinutes',
      'a.estimatedAmount',
      'a.notes',
      'a.internalNotes',
      customValuesText('a').as('customValuesJson'),
      'a.arrivedAt',
      'a.checkedInAt',
      'a.serviceStartedAt',
      'a.completedAt',
      'a.cancelledAt',
      'a.cancellationReason',
      'a.rescheduleCount',
      'a.invoiceId',
      'a.version',
      'a.createdAt',
      'a.seriesId',
      'c.id as customerId',
      'c.fullName as customerName',
      'c.mobile as customerMobile',
      'c.customerCode',
      sql<number>`greatest(coalesce(ca.balance, 0), 0)`.as('outstanding'),
      'i.invoiceNumber',
      'i.paymentStatus',
      'u.fullName as createdByName',
    ])
    .where('a.organizationId', '=', orgId)
    .where('a.id', 'in', ids)
    .execute();

  const items = await tx
    .selectFrom('appointmentItems as ai')
    .innerJoin('services as s', 's.id', 'ai.serviceId')
    .innerJoin('serviceCategories as sc', 'sc.id', 's.categoryId')
    .leftJoin('staff as st', 'st.id', 'ai.staffId')
    .leftJoin('packages as bp', 'bp.id', 'ai.buyPackageId')
    .select([
      'ai.id',
      'ai.appointmentId',
      'ai.serviceId',
      's.name as serviceName',
      'sc.color as categoryColor',
      'ai.staffId',
      'st.displayName as staffName',
      'st.calendarColor as staffColor',
      'ai.startAt',
      'ai.endAt',
      'ai.durationMinutes',
      'ai.bufferMinutes',
      'ai.price',
      'ai.status',
      'ai.customerPackageItemId',
      'ai.buyPackageId',
      'bp.name as buyPackageName',
    ])
    .where('ai.appointmentId', 'in', ids.length ? ids : [NO_MATCH])
    .orderBy('ai.sortOrder')
    .execute();

  const visible = canSeeContact(auth, settings);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const series = await seriesInfo(tx, orgId, rows);
  return ids
    .map((id) => byId.get(id))
    .filter((r): r is NonNullable<typeof r> => !!r)
    .map((a): AppointmentDto => {
      const lines: AppointmentItemDto[] = items
        .filter((i) => i.appointmentId === a.id)
        .map((i) => ({
          id: i.id,
          serviceId: i.serviceId,
          serviceName: i.serviceName,
          categoryColor: i.categoryColor,
          staffId: i.staffId,
          staffName: i.staffName,
          staffColor: i.staffColor,
          startAt: toIso(i.startAt),
          endAt: toIso(i.endAt),
          durationMinutes: i.durationMinutes,
          bufferMinutes: i.bufferMinutes,
          price: i.price,
          status: i.status,
          customerPackageItemId: i.customerPackageItemId,
          buyPackageId: i.buyPackageId,
          buyPackageName: i.buyPackageName,
        }));
      const customer = maskContact({ mobile: a.customerMobile }, visible);
      return {
        id: a.id,
        bookingNumber: a.bookingNumber,
        branchId: a.branchId,
        branchName: a.branchName,
        status: a.status as AppointmentDto['status'],
        source: a.source as AppointmentDto['source'],
        localDate: a.localDate,
        startAt: toIso(a.startAt),
        endAt: toIso(a.endAt),
        queueNumber: a.queueNumber,
        totalDurationMinutes: a.totalDurationMinutes,
        estimatedAmount: a.estimatedAmount,
        customer: { id: a.customerId, fullName: a.customerName, mobile: customer.mobile, customerCode: a.customerCode, outstanding: Number(a.outstanding) },
        items: lines,
        notes: a.notes,
        internalNotes: a.internalNotes,
        customValues: parseCustomValues(a.customValuesJson),
        arrivedAt: toIso(a.arrivedAt),
        checkedInAt: toIso(a.checkedInAt),
        serviceStartedAt: toIso(a.serviceStartedAt),
        completedAt: toIso(a.completedAt),
        cancelledAt: toIso(a.cancelledAt),
        cancellationReason: a.cancellationReason,
        rescheduleCount: a.rescheduleCount,
        invoiceId: a.invoiceId,
        invoiceNumber: a.invoiceNumber,
        paymentStatus: (a.paymentStatus as AppointmentDto['paymentStatus']) ?? null,
        walkInStage: a.source === 'walk_in' ? walkInStage(a.status as AppointmentDto['status'], a.invoiceId !== null) : null,
        version: a.version,
        createdAt: a.createdAt.toISOString(),
        createdByName: a.createdByName,
        series: series(a.id, a.seriesId),
      };
    });
}

const STILL_TO_COME = ['scheduled', 'confirmed'];

/** Where each appointment sits in its repeating series (if any). */
async function seriesInfo(tx: Tx, orgId: string, rows: Array<{ id: string; seriesId: string | null }>) {
  const ids = [...new Set(rows.map((r) => r.seriesId).filter((x): x is string => !!x))];
  if (!ids.length) return () => null;
  const [defs, visits] = await Promise.all([
    tx.selectFrom('appointmentSeries').select(['id', 'everyWeeks']).where('organizationId', '=', orgId).where('id', 'in', ids).execute(),
    tx.selectFrom('appointments').select(['id', 'seriesId', 'status', 'startAt']).where('organizationId', '=', orgId).where('seriesId', 'in', ids).orderBy('startAt').execute(),
  ]);
  return (id: string, seriesId: string | null): AppointmentDto['series'] => {
    const def = seriesId ? defs.find((d) => d.id === seriesId) : undefined;
    if (!def) return null;
    const all = visits.filter((v) => v.seriesId === seriesId);
    const live = all.filter((v) => v.status !== 'cancelled');
    const me = all.find((v) => v.id === id);
    const at = live.findIndex((v) => v.id === id);
    const later = me?.startAt ? all.filter((v) => v.id !== id && STILL_TO_COME.includes(v.status) && v.startAt && v.startAt > me.startAt!).length : 0;
    return { id: def.id, everyWeeks: def.everyWeeks, position: at >= 0 ? at + 1 : null, count: live.length, later };
  };
}

/** Staff-role users only see appointments in which they perform a service. */
export function visibleToOwnScope(dto: AppointmentDto, staffId: string | null): boolean {
  return !!staffId && dto.items.some((i) => i.staffId === staffId);
}
