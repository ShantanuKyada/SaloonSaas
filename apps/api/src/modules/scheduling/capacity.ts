import { advisoryLock, type Tx } from '../../db/tenant.js';
import { slotsByTime, sortStaffResults, type Interval, type StaffResult } from './engine.js';

// Chairs and stations: a branch with 8 hair chairs never has more than 8 hair services going at once, however many
// stylists are free. A service holds its place from its start until its cleaning time ends, like the stylist's time.

const MINUTE = 60_000;

/** A kind of place with a set number at a branch, and when the ones already booked are in use. */
export interface PlaceLimit {
  typeId: string;
  name: string;
  quantity: number;
  /** Booked services holding one of these places: [start, blockedUntil). */
  used: Interval[];
}

/**
 * The first moment in `need` when every place is already taken by `used`, or null when one stays free throughout.
 * Places only fill up when a booking starts, so checking the start of `need` and each start inside it is enough.
 */
export function firstFullMoment(used: Interval[], need: Interval, quantity: number): number | null {
  if (quantity <= 0) return need.start;
  const points = [need.start, ...used.filter((u) => u.start > need.start && u.start < need.end).map((u) => u.start)].sort((a, b) => a - b);
  for (const t of points) {
    let inUse = 0;
    for (const u of used) if (u.start <= t && t < u.end) inUse += 1;
    if (inUse >= quantity) return t;
  }
  return null;
}

/** What the front desk reads when a booking would need one place too many. */
export function placeFullMessage(limit: PlaceLimit, serviceName: string, at: number, formatTime: (ms: number) => string): string {
  if (limit.quantity <= 0) return `This branch has no ${limit.name} set up, so ${serviceName} can't be booked here.`;
  const taken = limit.quantity === 1 ? 'the only one is' : `all ${limit.quantity} are`;
  return `No ${limit.name} is free at ${formatTime(at)}: ${taken} in use. Choose another time.`;
}

/**
 * The limits at a branch for these kinds of place, with the bookings already holding them in `window`. Kinds the branch
 * has no number for are unlimited and left out. With `lock`, bookings for the same kind at the branch wait for each
 * other, so two receptionists cannot both take the last chair (callers lock their staff first, then places).
 */
export async function loadPlaceLimits(
  tx: Tx,
  o: { orgId: string; branchId: string; typeIds: Array<string | null>; window: Interval; excludeAppointmentId?: string; lock?: boolean },
): Promise<Map<string, PlaceLimit>> {
  const limits = new Map<string, PlaceLimit>();
  const ids = [...new Set(o.typeIds.filter((v): v is string => !!v))].sort();
  if (!ids.length) return limits;
  const rows = await tx
    .selectFrom('branchResources as br')
    .innerJoin('resourceTypes as rt', 'rt.id', 'br.resourceTypeId')
    .select(['br.resourceTypeId', 'br.quantity', 'rt.name'])
    .where('br.organizationId', '=', o.orgId)
    .where('br.branchId', '=', o.branchId)
    .where('br.resourceTypeId', 'in', ids)
    .orderBy('br.resourceTypeId')
    .execute();
  if (!rows.length) return limits;
  if (o.lock) for (const r of rows) await advisoryLock(tx, 'branch-places', `${o.branchId}:${r.resourceTypeId}`);
  let q = tx
    .selectFrom('appointmentItems as ai')
    .innerJoin('services as s', 's.id', 'ai.serviceId')
    .select(['s.resourceTypeId', 'ai.startAt', 'ai.blockedUntil'])
    .where('ai.organizationId', '=', o.orgId)
    .where('ai.branchId', '=', o.branchId)
    .where('ai.blocksSchedule', '=', true)
    .where('s.resourceTypeId', 'in', rows.map((r) => r.resourceTypeId))
    .where('ai.startAt', '<', new Date(o.window.end))
    .where('ai.blockedUntil', '>', new Date(o.window.start));
  if (o.excludeAppointmentId) q = q.where('ai.appointmentId', '!=', o.excludeAppointmentId);
  const busy = await q.execute();
  for (const r of rows) {
    limits.set(r.resourceTypeId, {
      typeId: r.resourceTypeId,
      name: r.name,
      quantity: r.quantity,
      used: busy.filter((b) => b.resourceTypeId === r.resourceTypeId && b.startAt && b.blockedUntil).map((b) => ({ start: b.startAt!.getTime(), end: b.blockedUntil!.getTime() })),
    });
  }
  return limits;
}

/** One service of a booking: the place it needs and when it holds it. */
export interface PlaceNeed {
  typeId: string | null;
  start: number;
  end: number;
}

/**
 * The first service of a booking that would find every place taken: its index, the limit and the moment. The
 * booking's own services count against each other (two hair services at once need two chairs).
 */
export function firstPlaceProblem(limits: Map<string, PlaceLimit>, needs: PlaceNeed[], check: (index: number) => boolean = () => true): { index: number; limit: PlaceLimit; at: number } | null {
  for (const [index, n] of needs.entries()) {
    const limit = n.typeId ? limits.get(n.typeId) : undefined;
    if (!limit || !check(index)) continue;
    const own = needs.filter((m, j) => j !== index && m.typeId === n.typeId).map((m) => ({ start: m.start, end: m.end }));
    const at = firstFullMoment([...limit.used, ...own], { start: n.start, end: n.end }, limit.quantity);
    if (at !== null) return { index, limit, at };
  }
  return null;
}

/** A person's services for one start time, as offsets from that start. */
export interface PlaceStep {
  typeId: string | null;
  offsetMinutes: number;
  /** Service time plus cleaning time. */
  minutes: number;
}

/**
 * Takes out the start times when a needed chair or station is full, and says so in the person's status ("No Hair chair
 * free"), so the screen never offers a time the booking would be refused for.
 */
export function applyPlaceLimits(
  result: { staff: StaffResult[]; slots: Array<{ startAt: number; staffIds: string[] }> },
  limits: Map<string, PlaceLimit>,
  stepsFor: (staffId: string) => PlaceStep[],
  o: { requestedStart?: number; now: number; slotIntervalMinutes: number; formatTime: (ms: number) => string },
): void {
  if (!limits.size) return;
  let changed = false;
  for (const s of result.staff) {
    if (!s.slots.length) continue;
    const steps = stepsFor(s.staffId);
    if (!steps.some((st) => st.typeId && limits.has(st.typeId))) continue;
    const fullAt = (t: number) => firstPlaceProblem(limits, steps.map((st) => ({ typeId: st.typeId, start: t + st.offsetMinutes * MINUTE, end: t + (st.offsetMinutes + st.minutes) * MINUTE })));
    let firstFull: PlaceLimit | null = null;
    const kept = s.slots.filter((t) => {
      const p = fullAt(t);
      if (p && !firstFull) firstFull = p.limit;
      return !p;
    });
    if (kept.length === s.slots.length) continue;
    changed = true;
    s.slots = kept;
    if (o.requestedStart === undefined) {
      if (s.state !== 'available') continue;
      const first = kept[0];
      if (first === undefined) {
        s.state = 'busy';
        s.label = `No ${(firstFull as PlaceLimit | null)?.name ?? 'place'} free`;
        s.nextFreeAt = null;
      } else {
        s.nextFreeAt = first;
        s.label = first <= o.now + o.slotIntervalMinutes * MINUTE ? 'Available now' : `Free from ${o.formatTime(first)}`;
      }
    } else {
      const at = o.requestedStart;
      s.nextFreeAt = kept.find((t) => t >= at) ?? null;
      if (s.state === 'available' && !kept.includes(at)) {
        s.state = 'busy';
        s.label = `No ${fullAt(at)?.limit.name ?? 'place'} free`;
      }
    }
  }
  if (!changed) return;
  sortStaffResults(result.staff);
  result.slots = slotsByTime(result.staff);
}
