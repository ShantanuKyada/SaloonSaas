import { membershipDays, membershipMonths, membershipPlanSchema, type MemberRowDto, type MembershipPlanDto } from '@salon/shared';
import { sql } from 'kysely';
import { z } from 'zod';
import { audit } from '../../core/audit.js';
import { assertBranchAccess, requireFeature, requireOrgId } from '../../core/auth-context.js';
import { AppError, notFound } from '../../core/errors.js';
import { createRouter } from '../../core/router.js';
import { todayIn } from '../../core/time.js';
import { loadOrg } from '../../core/validation.js';
import type { Tx } from '../../db/tenant.js';
import { customerMembership } from './service.js';

type PlanOut = z.output<typeof membershipPlanSchema>;

const memberships = createRouter('/memberships', 'Memberships');

/** The member discount never ends by date: it runs while the plan has members. */
const MEMBER_OFFER_UNTIL = '2099-12-31';

async function planDto(tx: Tx, orgId: string, id: string): Promise<MembershipPlanDto> {
  const p = await tx.selectFrom('packages').selectAll().where('organizationId', '=', orgId).where('id', '=', id).where('kind', '=', 'membership').executeTakeFirst();
  if (!p) throw notFound('Membership plan');
  const now = new Date();
  const [items, rewards, branches, offer, members] = await Promise.all([
    tx.selectFrom('packageItems as pi').innerJoin('services as s', 's.id', 'pi.serviceId').select(['pi.serviceId', 's.name as serviceName', 'pi.quantity', 's.price as servicePrice']).where('pi.packageId', '=', id).orderBy('s.name').execute(),
    tx.selectFrom('membershipRewards as r').innerJoin('services as s', 's.id', 'r.serviceId').select(['r.id', 'r.spendThreshold', 'r.serviceId', 's.name as serviceName', 'r.quantity']).where('r.packageId', '=', id).orderBy('r.spendThreshold').execute(),
    tx.selectFrom('packageBranches').select('branchId').where('packageId', '=', id).execute(),
    p.memberOfferId ? tx.selectFrom('offers').select(['discountType', 'discountValue', 'status']).where('id', '=', p.memberOfferId).executeTakeFirst() : Promise.resolve(undefined),
    tx
      .selectFrom('customerPackages')
      .select((eb) => eb.fn.countAll<number>().as('n'))
      .where('packageId', '=', id)
      .where('status', 'in', ['active', 'exhausted'])
      .where((eb) => eb(eb.fn.coalesce('startsAt', 'purchasedAt'), '<=', now))
      .where('expiresAt', '>', now)
      .executeTakeFirstOrThrow(),
  ]);
  return {
    id: p.id,
    code: p.code,
    name: p.name,
    description: p.description,
    price: p.price,
    taxRateBp: p.taxRateBp,
    months: membershipMonths(p.validityDays),
    validityDays: p.validityDays,
    discountBp: offer && offer.status === 'active' && offer.discountType === 'percentage' ? offer.discountValue : null,
    memberOfferId: p.memberOfferId,
    items,
    rewards,
    allBranches: p.allBranches,
    branchIds: branches.map((b) => b.branchId),
    saleLimitTotal: p.saleLimitTotal,
    soldCount: p.soldCount,
    status: p.status as MembershipPlanDto['status'],
    activeMembers: Number(members.n),
  };
}

const planColumns = (b: PlanOut) => ({
  code: b.code.toUpperCase(),
  name: b.name,
  description: b.description,
  price: b.price,
  taxRateBp: b.taxRateBp ?? null,
  validityDays: membershipDays(b.months),
  allBranches: b.allBranches,
  customerSegment: 'all',
  maxPerCustomer: null,
  saleLimitTotal: b.saleLimitTotal ?? null,
  saleStartsOn: null,
  saleEndsOn: null,
  status: b.status,
});

async function checkServices(tx: Tx, orgId: string, ids: string[]): Promise<void> {
  const unique = [...new Set(ids)];
  if (!unique.length) return;
  const found = await tx.selectFrom('services').select('id').where('organizationId', '=', orgId).where('id', 'in', unique).execute();
  if (found.length !== unique.length) throw new AppError(400, 'VALIDATION_ERROR', 'One of the chosen services could not be found.');
}

async function writePlanRelations(tx: Tx, orgId: string, id: string, body: PlanOut): Promise<void> {
  await checkServices(tx, orgId, [...body.items.map((i) => i.serviceId), ...body.rewards.map((r) => r.serviceId)]);
  await tx.deleteFrom('packageItems').where('packageId', '=', id).execute();
  await tx.deleteFrom('packageBranches').where('packageId', '=', id).execute();
  if (body.items.length) await tx.insertInto('packageItems').values(body.items.map((i) => ({ organizationId: orgId, packageId: id, serviceId: i.serviceId, quantity: i.quantity }))).execute();
  if (!body.allBranches && body.branchIds.length) await tx.insertInto('packageBranches').values([...new Set(body.branchIds)].map((branchId) => ({ organizationId: orgId, packageId: id, branchId }))).execute();

  // Rewards: keep the ones still listed (members who unlocked them keep what they got), add new ones, drop the rest.
  const existing = await tx.selectFrom('membershipRewards').select('id').where('packageId', '=', id).execute();
  const kept = new Set(body.rewards.flatMap((r) => (r.id ? [r.id] : [])));
  const gone = existing.filter((e) => !kept.has(e.id)).map((e) => e.id);
  if (gone.length) await tx.deleteFrom('membershipRewards').where('id', 'in', gone).execute();
  for (const r of body.rewards) {
    if (r.id && existing.some((e) => e.id === r.id)) {
      await tx.updateTable('membershipRewards').set({ spendThreshold: r.spendThreshold, serviceId: r.serviceId, quantity: r.quantity }).where('id', '=', r.id).execute();
    } else {
      await tx.insertInto('membershipRewards').values({ organizationId: orgId, packageId: id, spendThreshold: r.spendThreshold, serviceId: r.serviceId, quantity: r.quantity }).execute();
    }
  }
}

/**
 * The member discount is an offer only this plan's members can use, applied by itself on their bills. The plan looks
 * after it: created, changed or switched off with the plan's discount.
 */
async function syncMemberOffer(tx: Tx, orgId: string, planId: string, body: PlanOut, userId: string | null): Promise<void> {
  const plan = await tx.selectFrom('packages').select(['memberOfferId']).where('id', '=', planId).executeTakeFirstOrThrow();
  const discount = body.discountBp ?? 0;
  if (discount <= 0) {
    if (plan.memberOfferId) {
      await tx.updateTable('offers').set({ status: 'archived', updatedAt: new Date() }).where('id', '=', plan.memberOfferId).execute();
      await tx.updateTable('packages').set({ memberOfferId: null }).where('id', '=', planId).execute();
    }
    return;
  }
  const columns = {
    name: `${body.name} member discount`,
    description: `${discount / 100}% off services for ${body.name} members. Looked after by the membership plan.`,
    discountType: 'percentage',
    discountValue: discount,
    appliesTo: 'all_services',
    eligibility: 'members',
    allBranches: true,
    autoApply: true,
    validTo: MEMBER_OFFER_UNTIL,
    status: 'active',
  };
  if (plan.memberOfferId) {
    await tx.updateTable('offers').set({ ...columns, updatedAt: new Date() }).where('id', '=', plan.memberOfferId).execute();
  } else {
    const today = todayIn((await loadOrg(tx, orgId)).timezone);
    const offer = await tx.insertInto('offers').values({ organizationId: orgId, ...columns, validFrom: today, createdBy: userId }).returning('id').executeTakeFirstOrThrow();
    await tx.updateTable('packages').set({ memberOfferId: offer.id }).where('id', '=', planId).execute();
    plan.memberOfferId = offer.id;
  }
  await tx.insertInto('offerMembershipPlans').values({ organizationId: orgId, offerId: plan.memberOfferId, packageId: planId }).onConflict((oc) => oc.columns(['offerId', 'packageId']).doNothing()).execute();
}

const canSee = ['packages.manage', 'billing.create'] as const;

memberships.get('/plans', { summary: 'Membership plans; archived=true lists only archived ones', permissions: [...canSee], query: z.object({ archived: z.enum(['true', 'false']).optional() }) }, async ({ tx, auth, query }) =>
  tx(async (t) => {
    const orgId = requireOrgId(auth);
    const ids = await t.selectFrom('packages').select('id').where('organizationId', '=', orgId).where('kind', '=', 'membership').where('status', query.archived === 'true' ? '=' : '!=', 'archived').orderBy('price').orderBy('name').execute();
    return Promise.all(ids.map((p) => planDto(t, orgId, p.id)));
  }),
);

memberships.get('/plans/:id', { summary: 'A membership plan', permissions: [...canSee] }, async ({ tx, auth, params }) => tx((t) => planDto(t, requireOrgId(auth), params.id!)));

memberships.post('/plans', { summary: 'Create a membership plan', permissions: ['packages.manage'], body: membershipPlanSchema }, async ({ tx, auth, body }) =>
  tx(async (t) => {
    requireFeature(auth, 'memberships', 'Memberships');
    const orgId = requireOrgId(auth);
    for (const b of body.branchIds) assertBranchAccess(auth, b);
    const row = await t.insertInto('packages').values({ organizationId: orgId, kind: 'membership', ...planColumns(body), createdBy: auth.userId }).returning('id').executeTakeFirstOrThrow();
    await writePlanRelations(t, orgId, row.id, body);
    await syncMemberOffer(t, orgId, row.id, body, auth.userId);
    await audit(t, auth, { action: 'membership_plan.created', entityType: 'package', entityId: row.id, summary: `Membership plan "${body.name}" created`, after: { ...planColumns(body), discountBp: body.discountBp ?? null } });
    return planDto(t, orgId, row.id);
  }),
);

memberships.put('/plans/:id', { summary: 'Edit a membership plan (members who already joined keep what they bought)', permissions: ['packages.manage'], body: membershipPlanSchema }, async ({ tx, auth, params, body }) =>
  tx(async (t) => {
    requireFeature(auth, 'memberships', 'Memberships');
    const orgId = requireOrgId(auth);
    for (const b of body.branchIds) assertBranchAccess(auth, b);
    const before = await planDto(t, orgId, params.id!);
    if (body.saleLimitTotal != null && body.saleLimitTotal < before.soldCount) throw new AppError(400, 'VALIDATION_ERROR', `${before.soldCount} have already been sold; the limit cannot be lower.`);
    await t.updateTable('packages').set({ ...planColumns(body), updatedAt: new Date() }).where('id', '=', params.id!).execute();
    await writePlanRelations(t, orgId, params.id!, body);
    await syncMemberOffer(t, orgId, params.id!, body, auth.userId);
    const after = await planDto(t, orgId, params.id!);
    await audit(t, auth, { action: 'membership_plan.updated', entityType: 'package', entityId: params.id!, summary: `Membership plan "${body.name}" changed`, before: before as unknown as Record<string, unknown>, after: after as unknown as Record<string, unknown> });
    return after;
  }),
);

memberships.delete('/plans/:id', { summary: 'Stop selling a membership plan (current members keep their perks until it ends)', permissions: ['packages.manage'], status: 204 }, async ({ tx, auth, params }) =>
  tx(async (t) => {
    const row = await t.updateTable('packages').set({ status: 'archived', updatedAt: new Date() }).where('organizationId', '=', requireOrgId(auth)).where('id', '=', params.id!).where('kind', '=', 'membership').returning(['id', 'name']).executeTakeFirst();
    if (!row) throw notFound('Membership plan');
    await audit(t, auth, { action: 'membership_plan.archived', entityType: 'package', entityId: row.id, summary: `Membership plan "${row.name}" archived` });
    return undefined;
  }),
);

memberships.post('/plans/:id/restore', { summary: 'Sell an archived membership plan again', permissions: ['packages.manage'], status: 200 }, async ({ tx, auth, params }) =>
  tx(async (t) => {
    const orgId = requireOrgId(auth);
    const row = await t.updateTable('packages').set({ status: 'active', updatedAt: new Date() }).where('organizationId', '=', orgId).where('id', '=', params.id!).where('kind', '=', 'membership').where('status', '=', 'archived').returning(['id', 'name']).executeTakeFirst();
    if (!row) throw notFound('Archived membership plan');
    await audit(t, auth, { action: 'membership_plan.restored', entityType: 'package', entityId: row.id, summary: `Membership plan "${row.name}" restored` });
    return planDto(t, orgId, row.id);
  }),
);

memberships.get(
  '/members',
  {
    summary: 'Members: current, renewals waiting to start, or ended in the last year',
    permissions: ['packages.manage'],
    query: z.object({ state: z.enum(['current', 'renewal', 'ended']).optional(), planId: z.uuid().optional(), search: z.string().trim().max(100).optional() }),
  },
  async ({ tx, auth, query }) =>
    tx(async (t) => {
      const orgId = requireOrgId(auth);
      const now = new Date();
      const start = sql<Date>`coalesce(cp.starts_at, cp.purchased_at)`;
      let q = t
        .selectFrom('customerPackages as cp')
        .innerJoin('packages as p', 'p.id', 'cp.packageId')
        .innerJoin('customers as c', 'c.id', 'cp.customerId')
        .select([
          'cp.id',
          'cp.customerId',
          'c.fullName as customerName',
          'c.mobile as customerPhone',
          'cp.packageId as planId',
          'p.name as planName',
          start.as('startsAt'),
          'cp.expiresAt',
          'cp.status',
          sql<number>`(select coalesce(sum(ii.line_total), 0) from invoice_items ii join invoices i on i.id = ii.invoice_id
            where i.customer_id = cp.customer_id and i.status <> 'void' and ii.item_type <> 'package_sale'
              and i.issued_at >= coalesce(cp.starts_at, cp.purchased_at) and i.issued_at < cp.expires_at)`.as('spend'),
        ])
        .where('cp.organizationId', '=', orgId)
        .where('p.kind', '=', 'membership');
      if (query.state === 'current') q = q.where('cp.status', 'in', ['active', 'exhausted']).where(start, '<=', now).where('cp.expiresAt', '>', now);
      else if (query.state === 'renewal') q = q.where('cp.status', 'in', ['active', 'exhausted']).where(start, '>', now);
      else if (query.state === 'ended') q = q.where((eb) => eb.or([eb('cp.status', '=', 'cancelled'), eb('cp.expiresAt', '<=', now)])).where('cp.expiresAt', '>', new Date(now.getTime() - 365 * 86_400_000));
      if (query.planId) q = q.where('cp.packageId', '=', query.planId);
      if (query.search) q = q.where((eb) => eb.or([eb('c.fullName', 'ilike', `%${query.search}%`), eb('c.mobile', 'ilike', `%${query.search}%`)]));
      const rows = await q.orderBy('cp.expiresAt').limit(500).execute();
      return rows.map((r): MemberRowDto => {
        const startsAt = new Date(r.startsAt);
        const state: MemberRowDto['state'] = r.status === 'cancelled' ? 'cancelled' : r.expiresAt <= now ? 'ended' : startsAt > now ? 'renewal' : 'current';
        return { id: r.id, customerId: r.customerId, customerName: r.customerName, customerPhone: r.customerPhone, planId: r.planId, planName: r.planName, startsAt: startsAt.toISOString(), expiresAt: r.expiresAt.toISOString(), state, spend: Number(r.spend) };
      });
    }),
);

// Spend is money: the same people who see a customer's bills.
memberships.get('/customers/:customerId', { summary: "A customer's running membership: perks, free services left, spend and the next reward (null when not a member)", permissions: ['billing.view', 'billing.create', 'ledger.view'] }, async ({ tx, auth, params }) =>
  tx(async (t) => {
    const orgId = requireOrgId(auth);
    const exists = await t.selectFrom('customers').select('id').where('organizationId', '=', orgId).where('id', '=', params.customerId!).executeTakeFirst();
    if (!exists) throw notFound('Customer');
    return customerMembership(t, orgId, params.customerId!);
  }),
);

export const membershipRoutes = memberships;
