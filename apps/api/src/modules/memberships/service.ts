import { formatMoney, type CustomerMembershipDto } from '@salon/shared';
import { DateTime } from 'luxon';
import { audit } from '../../core/audit.js';
import type { AuthContext } from '../../core/auth-context.js';
import { AppError } from '../../core/errors.js';
import type { Tx } from '../../db/tenant.js';

// Memberships: a customer is a member while a membership they bought (a package of kind 'membership') runs. Its free
// services are package sessions; spending during it unlocks more (membership_rewards → membership_reward_grants).

/** How long before the end a membership can be renewed; the renewal starts the day the current one ends. */
export const RENEW_WINDOW_DAYS = 30;

export interface MembershipRow {
  id: string;
  packageId: string;
  planName: string;
  startsAt: Date;
  expiresAt: Date;
  memberOfferId: string | null;
}

/** The customer's memberships that have not ended or been cancelled, current first, then a renewal waiting to start. */
export async function openMemberships(tx: Tx, orgId: string, customerId: string, at = new Date()): Promise<MembershipRow[]> {
  const rows = await tx
    .selectFrom('customerPackages as cp')
    .innerJoin('packages as p', 'p.id', 'cp.packageId')
    .select(['cp.id', 'cp.packageId', 'p.name as planName', 'cp.startsAt', 'cp.purchasedAt', 'cp.expiresAt', 'p.memberOfferId'])
    .where('cp.organizationId', '=', orgId)
    .where('cp.customerId', '=', customerId)
    .where('p.kind', '=', 'membership')
    .where('cp.status', 'in', ['active', 'exhausted'])
    .where('cp.expiresAt', '>', at)
    .orderBy('cp.expiresAt')
    .execute();
  return rows.map((r) => ({ id: r.id, packageId: r.packageId, planName: r.planName, startsAt: r.startsAt ?? r.purchasedAt, expiresAt: r.expiresAt, memberOfferId: r.memberOfferId }));
}

/** The membership running now, if any. */
export function currentOf(rows: MembershipRow[], at = new Date()): MembershipRow | null {
  return rows.find((r) => r.startsAt <= at && r.expiresAt > at) ?? null;
}

/**
 * Before selling a membership: a customer holds one at a time, and can renew in the last 30 days (the renewal starts
 * when the current one ends). Returns when a renewal starts, or null when the new membership starts with the bill.
 */
export async function membershipStart(tx: Tx, orgId: string, customerId: string, planName: string, timezone: string): Promise<Date | null> {
  const open = await openMemberships(tx, orgId, customerId);
  const fmt = (d: Date) => DateTime.fromJSDate(d).setZone(timezone).toFormat('d LLL yyyy');
  const upcoming = open.find((r) => r.startsAt > new Date());
  if (upcoming) throw new AppError(422, 'PACKAGE_UNAVAILABLE', `Already renewed: ${upcoming.planName} runs from ${fmt(upcoming.startsAt)} to ${fmt(upcoming.expiresAt)}.`);
  const current = currentOf(open);
  if (!current) return null;
  const renewFrom = DateTime.fromJSDate(current.expiresAt).minus({ days: RENEW_WINDOW_DAYS });
  if (DateTime.now() < renewFrom) {
    throw new AppError(422, 'PACKAGE_UNAVAILABLE', `Already a ${current.planName} member until ${fmt(current.expiresAt)}. ${planName} can be sold as a renewal from ${fmt(renewFrom.toJSDate())}.`);
  }
  return current.expiresAt;
}

/** What the member has been billed during this membership: every bill line except packages and memberships bought. */
export async function membershipSpend(tx: Tx, orgId: string, customerId: string, m: { startsAt: Date; expiresAt: Date }): Promise<number> {
  const row = await tx
    .selectFrom('invoiceItems as ii')
    .innerJoin('invoices as i', 'i.id', 'ii.invoiceId')
    .select((eb) => eb.fn.coalesce(eb.fn.sum<number>('ii.lineTotal'), eb.lit(0)).as('spend'))
    .where('i.organizationId', '=', orgId)
    .where('i.customerId', '=', customerId)
    .where('i.status', '!=', 'void')
    .where('i.issuedAt', '>=', m.startsAt)
    .where('i.issuedAt', '<', m.expiresAt)
    .where('ii.itemType', '!=', 'package_sale')
    .executeTakeFirstOrThrow();
  return Number(row.spend);
}

/**
 * Unlocks the spend rewards a member has reached, and takes back unused ones they no longer reach (a bill was
 * cancelled). Call after a bill is issued or cancelled. Free sessions already used are never taken back.
 */
export async function syncMembershipRewards(tx: Tx, auth: AuthContext, orgId: string, customerId: string, currency: string): Promise<void> {
  const open = await openMemberships(tx, orgId, customerId);
  for (const m of open.filter((r) => r.startsAt <= new Date())) {
    const [rewards, grants] = await Promise.all([
      tx.selectFrom('membershipRewards as r').innerJoin('services as s', 's.id', 'r.serviceId').select(['r.id', 'r.spendThreshold', 'r.serviceId', 'r.quantity', 's.name as serviceName']).where('r.packageId', '=', m.packageId).orderBy('r.spendThreshold').execute(),
      tx.selectFrom('membershipRewardGrants').selectAll().where('customerPackageId', '=', m.id).execute(),
    ]);
    if (!rewards.length && !grants.length) continue;
    const spend = await membershipSpend(tx, orgId, customerId, m);

    for (const r of rewards) {
      if (r.spendThreshold > spend || grants.some((g) => g.rewardId === r.id)) continue;
      const existing = await tx.selectFrom('customerPackageItems').select('id').where('customerPackageId', '=', m.id).where('serviceId', '=', r.serviceId).forUpdate().executeTakeFirst();
      const itemId = existing
        ? (await tx.updateTable('customerPackageItems').set((eb) => ({ quantityTotal: eb('quantityTotal', '+', r.quantity) })).where('id', '=', existing.id).returning('id').executeTakeFirstOrThrow()).id
        : (await tx.insertInto('customerPackageItems').values({ organizationId: orgId, customerPackageId: m.id, serviceId: r.serviceId, quantityTotal: r.quantity }).returning('id').executeTakeFirstOrThrow()).id;
      await tx.insertInto('membershipRewardGrants').values({ organizationId: orgId, customerPackageId: m.id, rewardId: r.id, customerPackageItemId: itemId, quantity: r.quantity, spendThreshold: r.spendThreshold }).execute();
      await tx.updateTable('customerPackages').set({ status: 'active' }).where('id', '=', m.id).where('status', '=', 'exhausted').execute();
      await audit(tx, auth, { action: 'membership.reward_unlocked', entityType: 'customer', entityId: customerId, summary: `${r.quantity} × ${r.serviceName} free: ${formatMoney(spend, currency)} spent as a ${m.planName} member (reward at ${formatMoney(r.spendThreshold, currency)})` });
    }

    for (const g of grants) {
      if (g.spendThreshold <= spend) continue;
      const item = await tx.selectFrom('customerPackageItems').select(['id', 'quantityTotal', 'quantityUsed']).where('id', '=', g.customerPackageItemId).forUpdate().executeTakeFirstOrThrow();
      if (item.quantityTotal - item.quantityUsed < g.quantity) continue; // already used: it stays theirs
      if (item.quantityTotal === g.quantity) {
        // The reward was all there was of this service; drop the line unless a booking already points at it.
        const booked = await tx.selectFrom('appointmentItems').select('id').where('customerPackageItemId', '=', item.id).where('status', '!=', 'cancelled').limit(1).executeTakeFirst();
        if (booked) continue;
        await tx.deleteFrom('membershipRewardGrants').where('id', '=', g.id).execute();
        await tx.deleteFrom('customerPackageItems').where('id', '=', item.id).execute();
      } else {
        await tx.deleteFrom('membershipRewardGrants').where('id', '=', g.id).execute();
        await tx.updateTable('customerPackageItems').set({ quantityTotal: item.quantityTotal - g.quantity }).where('id', '=', item.id).execute();
      }
      await audit(tx, auth, { action: 'membership.reward_withdrawn', entityType: 'customer', entityId: customerId, summary: `A ${m.planName} reward was taken back: spend is now ${formatMoney(spend, currency)}, below ${formatMoney(g.spendThreshold, currency)}` });
    }
  }
}

/** The member card shown on the customer, the booking and the bill. */
export async function customerMembership(tx: Tx, orgId: string, customerId: string): Promise<CustomerMembershipDto | null> {
  const open = await openMemberships(tx, orgId, customerId);
  const current = currentOf(open);
  if (!current) return null;
  const renewal = open.find((r) => r.id !== current.id && r.startsAt >= current.expiresAt) ?? null;
  const [items, rewards, grants, discount, spend] = await Promise.all([
    tx.selectFrom('customerPackageItems as cpi').innerJoin('services as s', 's.id', 'cpi.serviceId').select(['cpi.id', 'cpi.serviceId', 's.name as serviceName', 'cpi.quantityTotal', 'cpi.quantityUsed']).where('cpi.customerPackageId', '=', current.id).orderBy('s.name').execute(),
    tx.selectFrom('membershipRewards as r').innerJoin('services as s', 's.id', 'r.serviceId').select(['r.id', 'r.spendThreshold', 's.name as serviceName', 'r.quantity']).where('r.packageId', '=', current.packageId).orderBy('r.spendThreshold').execute(),
    tx.selectFrom('membershipRewardGrants').select('rewardId').where('customerPackageId', '=', current.id).execute(),
    current.memberOfferId ? tx.selectFrom('offers').select(['discountValue', 'status']).where('id', '=', current.memberOfferId).executeTakeFirst() : Promise.resolve(undefined),
    membershipSpend(tx, orgId, customerId, current),
  ]);
  const unlocked = new Set(grants.map((g) => g.rewardId));
  const next = rewards.find((r) => !unlocked.has(r.id) && r.spendThreshold > spend) ?? null;
  return {
    id: current.id,
    planId: current.packageId,
    planName: current.planName,
    startsAt: current.startsAt.toISOString(),
    expiresAt: current.expiresAt.toISOString(),
    discountBp: discount && discount.status === 'active' ? discount.discountValue : null,
    spend,
    freeServices: items.map((i) => ({ id: i.id, serviceId: i.serviceId, serviceName: i.serviceName, total: i.quantityTotal, remaining: i.quantityTotal - i.quantityUsed })),
    rewards: rewards.map((r) => ({ spendThreshold: r.spendThreshold, serviceName: r.serviceName, quantity: r.quantity, unlocked: unlocked.has(r.id) })),
    nextReward: next ? { spendThreshold: next.spendThreshold, serviceName: next.serviceName, quantity: next.quantity, toGo: next.spendThreshold - spend } : null,
    renewal: renewal ? { planName: renewal.planName, startsAt: renewal.startsAt.toISOString(), expiresAt: renewal.expiresAt.toISOString() } : null,
  };
}
