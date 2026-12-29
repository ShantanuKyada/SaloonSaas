import {
  ALL_PERMISSIONS,
  changePlanSchema,
  createOrganizationSchema,
  defaultScreenStatus,
  ENDING_SOON_DAYS,
  FEATURES,
  INDUSTRY_PRESETS,
  isFeatureKey,
  isScreenKey,
  needsAttention,
  ONBOARDING_STEPS,
  onboardingStepSchema,
  organizationProfileSchema,
  organizationSettingsSchema,
  platformOrgListQuery,
  roleScreensSchema,
  SCREEN_API,
  SCREEN_KEYS,
  screenReleaseSchema,
  SCREENS,
  SUBSCRIPTION_STATES,
  subscriptionInfo,
  updateOrganizationStatusSchema,
  type ScreenKey,
  type ScreenRelease,
  type ScreenStatus,
  type SubscriptionState,
} from '@salon/shared';
import { sql, type ExpressionBuilder } from 'kysely';
import { DateTime } from 'luxon';
import type { DB, Organizations } from '../../db/schema.generated.js';
import { endOfLocalDay } from '../../core/time.js';
import { audit } from '../../core/audit.js';
import { authenticateBearer, invalidatePrincipal, requireOrgId } from '../../core/auth-context.js';
import { buildSession, issueSupportToken, SUPPORT_SESSION_SECONDS } from '../auth/service.js';
import { AppError, notFound } from '../../core/errors.js';
import { invalidateReleases } from '../../core/releases.js';
import { createRouter, paged } from '../../core/router.js';
import { loadOrg, optionalPhone } from '../../core/validation.js';
import { provisionOrganization } from './provision.js';

// ───────────── Platform (super admin) ─────────────
const platform = createRouter('/platform', 'Platform administration');

/** Salons still with us (archived ones no longer count). */
const LIVE = sql<boolean>`o.status <> 'archived'`;
const SOON = sql`now() + ${ENDING_SOON_DAYS} * interval '1 day'`;

/** The first owner of each salon: who the platform team calls about the plan. */
function ownerOf(eb: ExpressionBuilder<DB & { o: Organizations }, 'o'>, column: 'fullName' | 'email' | 'phone') {
  return eb
    .selectFrom('users as u')
    .innerJoin('roles as r', 'r.id', 'u.roleId')
    .select(`u.${column}`)
    .whereRef('u.organizationId', '=', 'o.id')
    .where('r.key', '=', 'owner')
    .orderBy('u.createdAt')
    .limit(1);
}

platform.get('/overview', { summary: 'Platform dashboard: salons, plans, and who needs attention', auth: 'platform' }, async ({ tx }) =>
  tx(async (t) => {
    const totals = await t
      .selectNoFrom([
        sql<number>`(select count(*) from organizations where status = 'archived')`.as('archived'),
        sql<number>`(select count(*) from branches where status = 'active' and organization_id in (select id from organizations where status <> 'archived'))`.as('branches'),
        sql<number>`(select count(*) from users where status = 'active' and organization_id in (select id from organizations where status <> 'archived'))`.as('users'),
        sql<number>`(select count(*) from customers where status <> 'archived' and organization_id in (select id from organizations where status <> 'archived'))`.as('customers'),
        sql<number>`(select count(*) from appointments where created_at > now() - interval '30 days' and organization_id in (select id from organizations where status <> 'archived'))`.as('appointmentsLast30Days'),
      ])
      .executeTakeFirstOrThrow();
    const orgs = await t
      .selectFrom('organizations as o')
      .select((eb) => [
        'o.id',
        'o.code',
        'o.name',
        'o.status',
        'o.subscriptionPlan',
        'o.trialEndsAt',
        'o.currentPeriodEndsAt',
        'o.createdAt',
        ownerOf(eb, 'fullName').as('ownerName'),
        ownerOf(eb, 'email').as('ownerEmail'),
        ownerOf(eb, 'phone').as('ownerPhone'),
        eb.selectFrom('appointments').select(eb.fn.max('createdAt').as('m')).whereRef('organizationId', '=', 'o.id').as('lastActivityAt'),
      ])
      .where(LIVE)
      .orderBy('o.createdAt', 'desc')
      .execute();

    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const states = Object.fromEntries(SUBSCRIPTION_STATES.map((k) => [k, 0])) as Record<SubscriptionState, number>;
    const rows = orgs.map((o) => ({ ...o, subscription: subscriptionInfo(o.subscriptionPlan, o.trialEndsAt, o.currentPeriodEndsAt, now) }));
    for (const r of rows) states[r.subscription.state] += 1;
    const brief = (r: (typeof rows)[number]) => ({ id: r.id, code: r.code, name: r.name, status: r.status, subscription: r.subscription, ownerName: r.ownerName, ownerEmail: r.ownerEmail, ownerPhone: r.ownerPhone, lastActivityAt: r.lastActivityAt, createdAt: r.createdAt });
    // Ended first (longest ago first), then ending soonest.
    const attention = rows.filter((r) => needsAttention(r.subscription.state)).sort((a, b) => (a.subscription.daysLeft ?? 0) - (b.subscription.daysLeft ?? 0));
    return {
      salons: {
        total: rows.length,
        active: rows.filter((r) => r.status === 'active').length,
        suspended: rows.filter((r) => r.status === 'suspended').length,
        archived: Number(totals.archived),
        onTrial: rows.filter((r) => r.subscription.plan === 'trial').length,
        paid: rows.filter((r) => r.subscription.plan === 'paid').length,
        joinedThisMonth: rows.filter((r) => r.createdAt >= monthStart).length,
      },
      states,
      users: Number(totals.users),
      branches: Number(totals.branches),
      customers: Number(totals.customers),
      appointmentsLast30Days: Number(totals.appointmentsLast30Days),
      attention: attention.slice(0, 50).map(brief),
      recent: rows.slice(0, 5).map(brief),
    };
  }),
);

platform.get(
  '/organizations',
  { summary: 'List salons, narrowed by plan or by what needs attention', auth: 'platform', query: platformOrgListQuery },
  async ({ tx, query }) =>
    tx(async (t) => {
      let base = t.selectFrom('organizations as o');
      if (query.search) {
        const term = `%${query.search}%`;
        base = base.where((eb) => eb.or([eb('o.name', 'ilike', term), eb('o.code', 'ilike', term), eb('o.email', 'ilike', term)]));
      }
      switch (query.filter) {
        case 'trial':
        case 'paid':
          base = base.where(LIVE).where('o.subscriptionPlan', '=', query.filter);
          break;
        case 'attention':
          base = base.where(LIVE).where(sql<boolean>`(o.subscription_plan = 'trial' and o.trial_ends_at < ${SOON}) or (o.subscription_plan = 'paid' and o.current_period_ends_at < ${SOON})`);
          break;
        case 'suspended':
        case 'archived':
          base = base.where('o.status', '=', query.filter);
          break;
        default:
          break;
      }
      const total = await base.select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirstOrThrow();
      const rows = await base
        .select((eb) => [
          'o.id',
          'o.code',
          'o.name',
          'o.email',
          'o.phone',
          'o.status',
          'o.subscriptionPlan',
          'o.trialEndsAt',
          'o.currentPeriodEndsAt',
          'o.createdAt',
          'o.onboardingCompletedAt',
          ownerOf(eb, 'fullName').as('ownerName'),
          eb.selectFrom('branches').select(eb.fn.countAll<number>().as('n')).whereRef('organizationId', '=', 'o.id').as('branchCount'),
          eb.selectFrom('users').select(eb.fn.countAll<number>().as('n')).whereRef('organizationId', '=', 'o.id').as('userCount'),
          eb.selectFrom('customers').select(eb.fn.countAll<number>().as('n')).whereRef('organizationId', '=', 'o.id').as('customerCount'),
          eb.selectFrom('appointments').select(eb.fn.max('createdAt').as('m')).whereRef('organizationId', '=', 'o.id').as('lastActivityAt'),
        ])
        // Active salons first, then suspended, then archived; newest first within each.
        .orderBy(sql`case o.status when 'active' then 0 when 'suspended' then 1 else 2 end`)
        .orderBy('o.createdAt', 'desc')
        .limit(query.pageSize)
        .offset((query.page - 1) * query.pageSize)
        .execute();
      const now = new Date();
      return paged(
        rows.map((r) => ({ ...r, subscription: subscriptionInfo(r.subscriptionPlan, r.trialEndsAt, r.currentPeriodEndsAt, now) })),
        Number(total.n),
        query.page,
        query.pageSize,
      );
    }),
);

platform.post(
  '/organizations',
  { summary: 'Onboard a new salon organization with its owner and first branch', auth: 'platform', body: createOrganizationSchema },
  async ({ tx, auth, body }) => tx((t) => provisionOrganization(t, body, auth)),
);

/** Platform actions on a salon, newest first (plan changes, features, screens, support visits). */
const PLATFORM_ACTIONS = ['organization.created', 'organization.updated', 'platform.plan_changed', 'platform.screens_changed', 'platform.support_opened'];

platform.get('/organizations/:id', { summary: 'Everything the platform knows about one salon', auth: 'platform' }, async ({ tx, params }) =>
  tx(async (t) => {
    const org = await t.selectFrom('organizations').selectAll().where('id', '=', params.id!).executeTakeFirst();
    if (!org) throw notFound('Organization');
    const [branches, owners, roles, counts, history] = await Promise.all([
      t.selectFrom('branches').select(['id', 'code', 'name', 'city', 'status']).where('organizationId', '=', org.id).orderBy('name').execute(),
      t
        .selectFrom('users as u')
        .innerJoin('roles as r', 'r.id', 'u.roleId')
        .select(['u.id', 'u.fullName', 'u.email', 'u.phone', 'u.lastLoginAt', 'u.status'])
        .where('u.organizationId', '=', org.id)
        .where('r.key', '=', 'owner')
        .execute(),
      t
        .selectFrom('roles as r')
        .select((eb) => ['r.id', 'r.key', 'r.name', 'r.isSystem', 'r.isLocked', 'r.hiddenScreens', eb.selectFrom('users as u').select(eb.fn.countAll<number>().as('n')).whereRef('u.roleId', '=', 'r.id').where('u.status', '=', 'active').as('userCount')])
        .where('r.organizationId', '=', org.id)
        .orderBy(sql`case r.key when 'owner' then 0 when 'branch_manager' then 1 when 'receptionist' then 2 when 'staff' then 3 else 4 end`)
        .orderBy('r.name')
        .execute(),
      t
        .selectNoFrom([
          sql<number>`(select count(*) from users where organization_id = ${org.id} and status = 'active')`.as('users'),
          sql<number>`(select count(*) from staff where organization_id = ${org.id} and employment_status in ('active', 'on_notice'))`.as('staff'),
          sql<number>`(select count(*) from customers where organization_id = ${org.id} and status <> 'archived')`.as('customers'),
          sql<number>`(select count(*) from appointments where organization_id = ${org.id} and created_at > now() - interval '30 days')`.as('appointmentsLast30Days'),
          sql<number>`(select coalesce(sum(grand_total), 0) from invoices where organization_id = ${org.id} and status <> 'void' and created_at > now() - interval '30 days')`.as('billedLast30Days'),
          sql<Date | null>`(select max(created_at) from appointments where organization_id = ${org.id})`.as('lastActivityAt'),
          sql<Date | null>`(select max(last_login_at) from users where organization_id = ${org.id})`.as('lastLoginAt'),
        ])
        .executeTakeFirstOrThrow(),
      t
        .selectFrom('auditLogs as a')
        .leftJoin('users as u', 'u.id', 'a.userId')
        .select(['a.id', 'a.action', 'a.summary', 'a.createdAt', 'u.fullName as userName'])
        .where('a.organizationId', '=', org.id)
        .where('a.action', 'in', PLATFORM_ACTIONS)
        .orderBy('a.createdAt', 'desc')
        .limit(30)
        .execute(),
    ]);
    // What each role may do, so the screens grid can tell "hidden" from "never available to this role".
    const granted = roles.length ? await t.selectFrom('rolePermissions').select(['roleId', 'permissionKey']).where('roleId', 'in', roles.map((r) => r.id)).execute() : [];
    return {
      ...org,
      subscription: subscriptionInfo(org.subscriptionPlan, org.trialEndsAt, org.currentPeriodEndsAt),
      branches,
      owners,
      roles: roles.map(({ isLocked, ...r }) => ({ ...r, userCount: Number(r.userCount), permissions: isLocked ? [...ALL_PERMISSIONS] : granted.filter((g) => g.roleId === r.id).map((g) => g.permissionKey) })),
      counts: {
        branches: branches.filter((b) => b.status === 'active').length,
        users: Number(counts.users),
        staff: Number(counts.staff),
        customers: Number(counts.customers),
        appointmentsLast30Days: Number(counts.appointmentsLast30Days),
        billedLast30Days: Number(counts.billedLast30Days),
        lastActivityAt: counts.lastActivityAt,
        lastLoginAt: counts.lastLoginAt,
      },
      history,
    };
  }),
);

platform.patch(
  '/organizations/:id',
  { summary: 'Suspend/reactivate a salon, its branch limit and its features', auth: 'platform', body: updateOrganizationStatusSchema },
  async ({ tx, auth, params, body }) =>
    tx(async (t) => {
      const before = await t.selectFrom('organizations').selectAll().where('id', '=', params.id!).executeTakeFirst();
      if (!before) throw notFound('Organization');
      const after = await t
        .updateTable('organizations')
        .set({
          updatedAt: new Date(),
          ...(body.status ? { status: body.status } : {}),
          ...(body.maxBranches !== undefined ? { maxBranches: body.maxBranches } : {}),
          ...(body.disabledFeatures ? { disabledFeatures: [...new Set(body.disabledFeatures)].sort() } : {}),
          // A new industry brings its preset's current version; the business keeps the words it changed itself.
          ...(body.industry && body.industry !== before.industry ? { industry: body.industry, presetVersion: INDUSTRY_PRESETS[body.industry].version } : {}),
        })
        .where('id', '=', params.id!)
        .returningAll()
        .executeTakeFirstOrThrow();
      // Status and features change what everyone in the salon may do: drop cached sessions now.
      if ((body.status && body.status !== before.status) || body.disabledFeatures) invalidatePrincipal();
      const switched = body.disabledFeatures ? featureChanges(before.disabledFeatures, after.disabledFeatures) : '';
      const statusChange = body.status && body.status !== before.status ? ` (${STATUS_WORDS[body.status]})` : '';
      const industryChange = after.industry !== before.industry ? `: now uses the ${INDUSTRY_PRESETS[body.industry!].label} words` : '';
      await audit(t, auth, {
        organizationId: after.id,
        action: 'organization.updated',
        entityType: 'organization',
        entityId: after.id,
        summary: `Platform updated salon "${after.name}"${statusChange}${switched ? `: ${switched}` : ''}${industryChange}`,
        before: { status: before.status, maxBranches: before.maxBranches, disabledFeatures: before.disabledFeatures.join(', '), industry: before.industry },
        after: { status: after.status, maxBranches: after.maxBranches, disabledFeatures: after.disabledFeatures.join(', '), industry: after.industry },
      });
      return after;
    }),
);

const STATUS_WORDS: Record<string, string> = { active: 'reactivated', suspended: 'suspended', archived: 'archived' };

/** "Packages and Offers switched off, Reports switched on" for the activity log. */
function featureChanges(before: string[], after: string[]): string {
  const name = (k: string) => (isFeatureKey(k) ? FEATURES[k].label : k);
  const off = after.filter((k) => !before.includes(k)).map(name);
  const on = before.filter((k) => !after.includes(k)).map(name);
  return [off.length ? `${off.join(', ')} switched off` : '', on.length ? `${on.join(', ')} switched on` : ''].filter(Boolean).join('; ');
}

// The plan: free trial or paid, and the last day of either. Moving to paid, renewing and extending a trial all come
// down to "this plan, until this day"; the activity log says which it was in words.
platform.put('/organizations/:id/plan', { summary: 'Move a salon between the free trial and the paid plan, or change when it ends', auth: 'platform', body: changePlanSchema, status: 200 }, async ({ tx, auth, params, body }) =>
  tx(async (t) => {
    const before = await t.selectFrom('organizations').select(['id', 'name', 'timezone', 'subscriptionPlan', 'trialEndsAt', 'currentPeriodEndsAt']).where('id', '=', params.id!).executeTakeFirst();
    if (!before) throw notFound('Organization');
    const endsAt = endOfLocalDay(body.endsOn, before.timezone);
    const after = await t
      .updateTable('organizations')
      .set({
        updatedAt: new Date(),
        subscriptionPlan: body.plan,
        subscriptionStatus: body.plan === 'paid' ? 'active' : 'trialing',
        ...(body.plan === 'trial' ? { trialEndsAt: endsAt } : { currentPeriodEndsAt: endsAt }),
      })
      .where('id', '=', before.id)
      .returning(['id', 'subscriptionPlan', 'trialEndsAt', 'currentPeriodEndsAt'])
      .executeTakeFirstOrThrow();
    const on = DateTime.fromJSDate(endsAt).setZone(before.timezone).toFormat('d LLL yyyy');
    const previousEnd = before.subscriptionPlan === 'paid' ? before.currentPeriodEndsAt : before.trialEndsAt;
    const later = !previousEnd || endsAt > previousEnd;
    const what =
      before.subscriptionPlan === 'trial' && body.plan === 'paid'
        ? `Moved to the paid plan until ${on}`
        : before.subscriptionPlan === 'paid' && body.plan === 'trial'
          ? `Moved back to the free trial until ${on}`
          : body.plan === 'paid'
            ? later ? `Paid plan renewed until ${on}` : `Paid plan end changed to ${on}`
            : later ? `Free trial extended to ${on}` : `Free trial end changed to ${on}`;
    await audit(t, auth, {
      organizationId: before.id,
      action: 'platform.plan_changed',
      entityType: 'organization',
      entityId: before.id,
      summary: `${what}${body.note ? ` · ${body.note}` : ''}`,
      before: { plan: before.subscriptionPlan, trialEndsAt: before.trialEndsAt?.toISOString() ?? null, paidUntil: before.currentPeriodEndsAt?.toISOString() ?? null },
      after: { plan: body.plan, endsOn: body.endsOn, note: body.note ?? null },
    });
    return { id: after.id, subscription: subscriptionInfo(after.subscriptionPlan, after.trialEndsAt, after.currentPeriodEndsAt) };
  }),
);

// Screens per role: hide parts of the app from one role of one salon (the menu entry and the page).
platform.put('/organizations/:id/roles/:roleId/screens', { summary: 'Choose which screens a role of this salon sees', auth: 'platform', body: roleScreensSchema, status: 200 }, async ({ tx, auth, params, body }) =>
  tx(async (t) => {
    const role = await t.selectFrom('roles').select(['id', 'name', 'hiddenScreens', 'organizationId']).where('id', '=', params.roleId!).where('organizationId', '=', params.id!).executeTakeFirst();
    if (!role) throw notFound('Role');
    const hidden = [...new Set(body.hiddenScreens)].sort((a, b) => SCREEN_KEYS.indexOf(a) - SCREEN_KEYS.indexOf(b));
    await t.updateTable('roles').set({ hiddenScreens: hidden, updatedAt: new Date() }).where('id', '=', role.id).execute();
    const label = (k: string) => (isScreenKey(k) ? SCREENS[k].label : k);
    const nowHidden = hidden.filter((k) => !role.hiddenScreens.includes(k)).map(label);
    const nowShown = role.hiddenScreens.filter((k) => !hidden.includes(k as ScreenKey)).map(label);
    const parts = [nowHidden.length ? `hidden: ${nowHidden.join(', ')}` : '', nowShown.length ? `shown again: ${nowShown.join(', ')}` : ''].filter(Boolean).join('; ');
    await audit(t, auth, {
      organizationId: role.organizationId,
      action: 'platform.screens_changed',
      entityType: 'role',
      entityId: role.id,
      summary: `Screens for ${role.name} ${parts || 'unchanged'}`,
      before: { hiddenScreens: role.hiddenScreens.join(', ') },
      after: { hiddenScreens: hidden.join(', ') },
    });
    return { id: role.id, hiddenScreens: hidden };
  }),
);

// Support mode: a platform administrator opens a salon and works in it as its owner would, for an hour at most.
// The token keeps the salon's own tenant rules; every action is recorded in the salon's activity log, marked as support.
platform.post('/organizations/:id/support', { summary: 'Open a salon in support mode', auth: 'platform', status: 200 }, async ({ tx, auth, params }) => {
  if (auth.supportMode) throw new AppError(409, 'CONFLICT', 'Leave the salon you are in before opening another.');
  const org = await tx(async (t) => {
    const row = await t.selectFrom('organizations').select(['id', 'name', 'status']).where('id', '=', params.id!).executeTakeFirst();
    if (!row) throw notFound('Organization');
    if (row.status === 'archived') throw new AppError(409, 'CONFLICT', 'This salon is archived. Restore it before opening it.');
    await audit(t, auth, { organizationId: row.id, action: 'platform.support_opened', entityType: 'organization', entityId: row.id, summary: `${auth.fullName} (platform administrator) opened the salon in support mode` });
    return row;
  });
  const accessToken = await issueSupportToken(auth.userId, org.id);
  const expiresAt = new Date(Date.now() + SUPPORT_SESSION_SECONDS * 1000);
  const supportAuth = await authenticateBearer(`Bearer ${accessToken}`, { requestId: auth.requestId, ip: auth.ip, userAgent: auth.userAgent });
  return { accessToken, expiresIn: SUPPORT_SESSION_SECONDS, expiresAt: expiresAt.toISOString(), user: await buildSession(auth.userId, supportAuth, expiresAt) };
});

// ───────────── Screen releases ─────────────
// The developer's release switch, for every salon at once (see screen-releases in @salon/shared). It sits on top of the
// per-salon, per-role hiding above: a screen shows only when it is live and not hidden for that role.
platform.get('/screens', { summary: 'Release status of every screen', auth: 'platform' }, async ({ tx }) =>
  tx(async (t) => {
    const rows = await t
      .selectFrom('screenReleases as r')
      .leftJoin('users as u', 'u.id', 'r.updatedBy')
      .select(['r.screenKey', 'r.status', 'r.note', 'r.updatedAt', 'u.fullName as updatedByName'])
      .execute();
    const set = new Map(rows.map((r) => [r.screenKey, r]));
    const releases: ScreenRelease[] = SCREEN_KEYS.map((key) => {
      const row = set.get(key);
      const defaultStatus = defaultScreenStatus(key);
      const status: ScreenStatus = row?.status === 'live' || row?.status === 'development' ? row.status : defaultStatus;
      return {
        key,
        label: SCREENS[key].label,
        group: SCREENS[key].group,
        status,
        defaultStatus,
        apiEnforced: Boolean(SCREEN_API[key]?.length),
        note: row?.note ?? null,
        updatedAt: row ? new Date(row.updatedAt).toISOString() : null,
        updatedByName: row?.updatedByName ?? null,
      };
    });
    return releases;
  }),
);

platform.put('/screens/:key', { summary: 'Release a screen (live) or take it back into development', auth: 'platform', body: screenReleaseSchema }, async ({ tx, auth, params, body }) =>
  tx(async (t) => {
    const key = params.key!;
    if (!isScreenKey(key)) throw notFound('Screen');
    const label = SCREENS[key].label;
    const before = await t.selectFrom('screenReleases').select('status').where('screenKey', '=', key).executeTakeFirst();
    const now = new Date();
    await t
      .insertInto('screenReleases')
      .values({ screenKey: key, status: body.status, note: body.note, updatedBy: auth.userId, updatedAt: now })
      .onConflict((oc) => oc.column('screenKey').doUpdateSet({ status: body.status, note: body.note, updatedBy: auth.userId, updatedAt: now }))
      .execute();
    invalidateReleases();
    await audit(t, auth, {
      organizationId: null,
      action: 'platform.screen_release_changed',
      entityType: 'screen',
      entityId: key,
      summary: body.status === 'live' ? `Screen "${label}" released: live for everyone` : `Screen "${label}" taken back into development`,
      before: { status: before?.status ?? defaultScreenStatus(key) },
      after: { status: body.status, note: body.note },
    });
    return { key, status: body.status, note: body.note };
  }),
);

// ───────────── Organization (owner) ─────────────
const org = createRouter('/organization', 'Salon profile & settings');

org.get('/', { summary: 'Salon profile', permissions: ['settings.manage'] }, async ({ tx, auth }) =>
  tx(async (t) => {
    const row = await t.selectFrom('organizations').selectAll().where('id', '=', requireOrgId(auth)).executeTakeFirstOrThrow();
    return row;
  }),
);

org.put('/', { summary: 'Update salon profile', permissions: ['settings.manage'], body: organizationProfileSchema }, async ({ tx, auth, body }) =>
  tx(async (t) => {
    const orgId = requireOrgId(auth);
    const ctx = await loadOrg(t, orgId);
    const before = await t.selectFrom('organizations').selectAll().where('id', '=', orgId).executeTakeFirstOrThrow();
    const after = await t
      .updateTable('organizations')
      .set({ ...body, phone: optionalPhone(body.phone, ctx.callingCode, 'phone') })
      .where('id', '=', orgId)
      .returningAll()
      .executeTakeFirstOrThrow();
    await audit(t, auth, { action: 'organization.profile_updated', entityType: 'organization', entityId: orgId, before, after });
    return after;
  }),
);

org.get('/settings', { summary: 'Salon settings', permissions: ['settings.manage'] }, async ({ tx, auth }) =>
  tx((t) => t.selectFrom('organizationSettings').selectAll().where('organizationId', '=', requireOrgId(auth)).executeTakeFirstOrThrow()),
);

org.patch('/settings', { summary: 'Update salon settings', permissions: ['settings.manage'], body: organizationSettingsSchema }, async ({ tx, auth, body }) =>
  tx(async (t) => {
    const orgId = requireOrgId(auth);
    const before = await t.selectFrom('organizationSettings').selectAll().where('organizationId', '=', orgId).executeTakeFirstOrThrow();
    const policyChanged = body.twoFactorRequirement !== undefined && body.twoFactorRequirement !== before.twoFactorRequirement;
    if (policyChanged && auth.roleKey !== 'owner') {
      throw new AppError(403, 'FORBIDDEN', 'Only an owner can change who must use two-step sign-in.');
    }
    const after = await t
      .updateTable('organizationSettings')
      .set({
        ...body,
        ...(body.reminderOffsetsMinutes ? { reminderOffsetsMinutes: [...new Set(body.reminderOffsetsMinutes)].sort((a, b) => b - a) } : {}),
      })
      .where('organizationId', '=', orgId)
      .returningAll()
      .executeTakeFirstOrThrow();
    // Who must use two-step sign-in is decided when the principal is loaded, so every cached principal is now out of date.
    if (policyChanged) invalidatePrincipal();
    await audit(t, auth, { action: 'organization.settings_updated', entityType: 'organization_settings', entityId: orgId, before, after });
    return after;
  }),
);

org.get('/onboarding', { summary: 'Onboarding checklist with progress', permissions: ['settings.manage'] }, async ({ tx, auth }) =>
  tx(async (t) => {
    const orgId = requireOrgId(auth);
    const row = await t.selectFrom('organizations').select(['onboardingState', 'onboardingCompletedAt']).where('id', '=', orgId).executeTakeFirstOrThrow();
    const state = (row.onboardingState ?? {}) as Record<string, string>;
    const counts = await t
      .selectNoFrom([
        sql<number>`(select count(*) from branches where organization_id = ${orgId} and status = 'active')`.as('branches'),
        sql<number>`(select count(*) from services where organization_id = ${orgId} and status = 'active')`.as('services'),
        sql<number>`(select count(*) from staff where organization_id = ${orgId} and employment_status = 'active')`.as('staff'),
        sql<number>`(select count(*) from staff_services where organization_id = ${orgId} and is_active)`.as('mappings'),
        sql<number>`(select count(*) from staff_shifts where organization_id = ${orgId})`.as('shifts'),
        sql<number>`(select count(*) from organization_integrations where organization_id = ${orgId} and kind in ('whatsapp','email','sms') and status = 'active')`.as('messaging'),
      ])
      .executeTakeFirstOrThrow();
    const detected: Record<string, boolean> = {
      salon: true,
      branches: counts.branches > 0,
      services: counts.services > 0,
      staff: counts.staff > 0,
      expertise: counts.mappings > 0,
      hours: counts.shifts > 0,
      messaging: counts.messaging > 0,
      ready: row.onboardingCompletedAt !== null,
    };
    const steps = ONBOARDING_STEPS.map((step) => ({
      step,
      status: detected[step] ? 'done' : (state[step] as 'done' | 'skipped' | undefined) ?? 'pending',
    }));
    return { steps, completed: steps.filter((s) => s.status !== 'pending').length, total: steps.length, completedAt: row.onboardingCompletedAt, counts };
  }),
);

org.post('/onboarding/step', { summary: 'Mark an onboarding step done or skipped', permissions: ['settings.manage'], body: onboardingStepSchema, status: 204 }, async ({ tx, auth, body }) =>
  tx(async (t) => {
    const orgId = requireOrgId(auth);
    await t
      .updateTable('organizations')
      .set({
        onboardingState: sql`onboarding_state || jsonb_build_object(${body.step}::text, ${body.status}::text)`,
        ...(body.step === 'ready' ? { onboardingCompletedAt: new Date() } : {}),
      })
      .where('id', '=', orgId)
      .execute();
    await audit(t, auth, { action: 'organization.onboarding_step', entityType: 'organization', entityId: orgId, summary: `Onboarding: ${body.step} ${body.status}` });
    return undefined;
  }),
);

export const platformRoutes = platform;
export const organizationRoutes = org;
