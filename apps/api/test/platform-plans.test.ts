import { randomUUID } from 'node:crypto';
import { DateTime } from 'luxon';
import { beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../src/core/passwords.js';
import { withSystem } from '../src/db/tenant.js';
import { authed, createTenant, createUserWithRole, login, PASSWORD, type Tenant } from './helpers.js';

// The platform's side of selling SalonOS: a two-month free trial, the paid plan, a dashboard of who needs attention,
// and screens shown or hidden per role of each salon.

const TZ = 'Asia/Kolkata';
const day = (offset: number) => DateTime.now().setZone(TZ).plus({ days: offset }).toISODate()!;

let admin: ReturnType<typeof authed>;
let ending: Tenant; // trial ending in 5 days
let ended: Tenant; // trial ended yesterday
let renewSoon: Tenant; // paid, ending in 3 days
let paidLong: Tenant; // paid for six months

beforeAll(async () => {
  const email = `admin-${randomUUID().slice(0, 6)}@platform.test`;
  await withSystem(async (tx) => tx.insertInto('users').values({ email, fullName: 'Platform Pat', passwordHash: await hashPassword(PASSWORD), isPlatformAdmin: true }).execute());
  admin = authed(await login(email));
  [ending, ended, renewSoon, paidLong] = await Promise.all([createTenant('plan-a'), createTenant('plan-b'), createTenant('plan-c'), createTenant('plan-d')]);
  await admin.put(`/platform/organizations/${ending.orgId}/plan`).send({ plan: 'trial', endsOn: day(5) });
  await admin.put(`/platform/organizations/${ended.orgId}/plan`).send({ plan: 'trial', endsOn: day(-1) });
  await admin.put(`/platform/organizations/${renewSoon.orgId}/plan`).send({ plan: 'paid', endsOn: day(3) });
  await admin.put(`/platform/organizations/${paidLong.orgId}/plan`).send({ plan: 'paid', endsOn: day(180) });
});

const detail = async (t: Tenant) => (await admin.get(`/platform/organizations/${t.orgId}`)).body.data;

describe('plans', () => {
  it('a new salon starts on a two-month free trial; one created as paid runs to its paid-until day', async () => {
    const fresh = await createTenant('plan-new');
    const d = await detail(fresh);
    expect(d.subscription).toMatchObject({ plan: 'trial', state: 'trial' });
    expect(d.subscription.daysLeft).toBeGreaterThanOrEqual(58);
    expect(d.subscription.daysLeft).toBeLessThanOrEqual(62);

    const code = `paid-${randomUUID().slice(0, 6)}`;
    const created = await admin.post('/platform/organizations').send({ name: `Paid ${code}`, code, subscriptionPlan: 'paid', paidUntil: day(90), owner: { fullName: 'Paid Owner', email: `${code}@test.example`, password: PASSWORD }, firstBranch: { name: 'Main', code: 'MAIN' } });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const p = (await admin.get(`/platform/organizations/${created.body.data.organizationId}`)).body.data;
    expect(p.subscription).toMatchObject({ plan: 'paid', state: 'paid', daysLeft: 90 });
  });

  it('works out where each salon stands: ending soon, ended, renewal due', async () => {
    expect((await detail(ending)).subscription).toMatchObject({ plan: 'trial', state: 'trial_ending', daysLeft: 5 });
    expect((await detail(ended)).subscription).toMatchObject({ plan: 'trial', state: 'trial_ended' });
    expect((await detail(renewSoon)).subscription).toMatchObject({ plan: 'paid', state: 'paid_ending', daysLeft: 3 });
    expect((await detail(paidLong)).subscription).toMatchObject({ plan: 'paid', state: 'paid' });
  });

  it('the salon owner sees their own plan in their session', async () => {
    const me = (await authed(ending.owner.token).get('/auth/me')).body.data;
    expect(me.organization.subscription).toMatchObject({ plan: 'trial', state: 'trial_ending', daysLeft: 5 });
  });

  it('records each plan change in words, with an optional note', async () => {
    const t = await createTenant('plan-log');
    await admin.put(`/platform/organizations/${t.orgId}/plan`).send({ plan: 'trial', endsOn: day(70) });
    await admin.put(`/platform/organizations/${t.orgId}/plan`).send({ plan: 'paid', endsOn: day(30), note: 'Paid ₹2,499 by UPI' });
    await admin.put(`/platform/organizations/${t.orgId}/plan`).send({ plan: 'paid', endsOn: day(395) });
    const history = (await detail(t)).history.map((h: { summary: string }) => h.summary);
    expect(history[0]).toMatch(/^Paid plan renewed until \d+ \w+ \d{4}$/);
    expect(history[1]).toMatch(/^Moved to the paid plan until \d+ \w+ \d{4} · Paid ₹2,499 by UPI$/);
    expect(history[2]).toMatch(/^Free trial extended to /);
    expect((await admin.put(`/platform/organizations/${t.orgId}/plan`).send({ plan: 'gold', endsOn: day(1) })).status).toBe(400);
  });

  it('only platform administrators change plans', async () => {
    expect((await authed(ending.owner.token).put(`/platform/organizations/${ending.orgId}/plan`).send({ plan: 'paid', endsOn: day(365) })).status).toBe(403);
  });
});

describe('platform dashboard and salon list', () => {
  it('counts salons by plan and lists the ones that need attention, ended first', async () => {
    const o = (await admin.get('/platform/overview')).body.data;
    expect(o.salons.onTrial + o.salons.paid).toBe(o.salons.total);
    expect(o.states.trial_ending).toBeGreaterThanOrEqual(1);
    expect(o.states.trial_ended).toBeGreaterThanOrEqual(1);
    expect(o.states.paid_ending).toBeGreaterThanOrEqual(1);
    const ids = o.attention.map((a: { id: string }) => a.id);
    expect(ids).toEqual(expect.arrayContaining([ending.orgId, ended.orgId, renewSoon.orgId]));
    expect(ids).not.toContain(paidLong.orgId);
    expect(ids.indexOf(ended.orgId)).toBeLessThan(ids.indexOf(renewSoon.orgId));
    expect(ids.indexOf(renewSoon.orgId)).toBeLessThan(ids.indexOf(ending.orgId));
    expect(o.attention.find((a: { id: string }) => a.id === ending.orgId)).toMatchObject({ ownerName: 'Test Owner', ownerEmail: ending.owner.email });
  });

  it('filters the salon list by plan and by what needs attention', async () => {
    const list = async (filter: string) => (await admin.get(`/platform/organizations?filter=${filter}&pageSize=100&search=plan-`)).body.data.map((r: { id: string }) => r.id);
    const trial = await list('trial');
    expect(trial).toEqual(expect.arrayContaining([ending.orgId, ended.orgId]));
    expect(trial).not.toContain(renewSoon.orgId);
    const paid = await list('paid');
    expect(paid).toEqual(expect.arrayContaining([renewSoon.orgId, paidLong.orgId]));
    expect(paid).not.toContain(ending.orgId);
    const attention = await list('attention');
    expect(attention).toEqual(expect.arrayContaining([ending.orgId, ended.orgId, renewSoon.orgId]));
    expect(attention).not.toContain(paidLong.orgId);
  });

  it('shows a salon in full: plan, roles, counts and the platform’s history with it', async () => {
    const d = await detail(renewSoon);
    expect(d.roles.map((r: { key: string }) => r.key).slice(0, 3)).toEqual(['owner', 'branch_manager', 'receptionist']);
    expect(d.roles[0]).toMatchObject({ userCount: 1, hiddenScreens: [] });
    expect(d.counts).toMatchObject({ branches: 1, users: 1 });
    expect(d.owners[0].email).toBe(renewSoon.owner.email);
    expect(d.history[0].summary).toMatch(/^Moved to the paid plan until/);
  });
});

describe('screens per role', () => {
  it('hides screens from one role of one salon only, and logs it', async () => {
    const manager = await createUserWithRole(ending, 'branch_manager');
    const otherManager = await createUserWithRole(paidLong, 'branch_manager');
    const res = await admin.put(`/platform/organizations/${ending.orgId}/roles/${ending.roleIds.branch_manager}/screens`).send({ hiddenScreens: ['reports', 'bills', 'reports'] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.hiddenScreens).toEqual(['bills', 'reports']);

    expect((await authed(manager.token).get('/auth/me')).body.data.hiddenScreens).toEqual(['bills', 'reports']);
    expect((await authed(ending.owner.token).get('/auth/me')).body.data.hiddenScreens).toEqual([]);
    expect((await authed(otherManager.token).get('/auth/me')).body.data.hiddenScreens).toEqual([]);

    const history = (await detail(ending)).history.map((h: { summary: string }) => h.summary);
    expect(history[0]).toMatch(/^Screens for .+ hidden: Bills, Reports$/);

    await admin.put(`/platform/organizations/${ending.orgId}/roles/${ending.roleIds.branch_manager}/screens`).send({ hiddenScreens: ['reports'] });
    expect((await detail(ending)).history[0].summary).toMatch(/shown again: Bills$/);
  });

  it('refuses unknown screens, roles of another salon, and anyone but platform administrators', async () => {
    const url = `/platform/organizations/${ending.orgId}/roles/${ending.roleIds.receptionist}/screens`;
    expect((await admin.put(url).send({ hiddenScreens: ['teleport'] })).status).toBe(400);
    expect((await admin.put(`/platform/organizations/${ending.orgId}/roles/${paidLong.roleIds.receptionist}/screens`).send({ hiddenScreens: [] })).status).toBe(404);
    expect((await authed(ending.owner.token).put(url).send({ hiddenScreens: ['reports'] })).status).toBe(403);
  });

  it('support mode shows every screen, whatever the owner role hides', async () => {
    await admin.put(`/platform/organizations/${paidLong.orgId}/roles/${paidLong.roleIds.owner}/screens`).send({ hiddenScreens: ['settings'] });
    expect((await authed(paidLong.owner.token).get('/auth/me')).body.data.hiddenScreens).toEqual(['settings']);
    const support = (await admin.post(`/platform/organizations/${paidLong.orgId}/support`)).body.data;
    expect(support.user.hiddenScreens).toEqual([]);
  });
});
