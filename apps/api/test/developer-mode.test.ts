import { randomUUID } from 'node:crypto';
import { ALL_PERMISSIONS, SCREENS } from '@salon/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { invalidateReleases } from '../src/core/releases.js';
import { hashPassword } from '../src/core/passwords.js';
import { withSystem } from '../src/db/tenant.js';
import { api, authed, createCustomer, createTenant, login, PASSWORD, type Tenant } from './helpers.js';

// The platform administrator is the developer: they can open any salon and work inside it with the owner's rights, and
// they decide which screens are live for everyone else. The release switches used here belong to a screen with no
// endpoints of its own, so flipping it cannot disturb tests running at the same time; API enforcement is covered
// separately in release-gating.test.ts.
const SWITCHED_SCREEN = 'customer-groups';

let t: Tenant;
let other: Tenant;
let developerId: string;
let developer: ReturnType<typeof authed>;
let developerToken: string;
let owner: ReturnType<typeof authed>;

/** The developer's requests when working inside a salon: the same token plus the header the browser sends. */
const inside = (orgId: string) => {
  const call = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string) => api()[method](`/api/v1${url}`).set('Authorization', `Bearer ${developerToken}`).set('X-Acting-Organization', orgId);
  return { get: (u: string) => call('get', u), post: (u: string) => call('post', u), put: (u: string) => call('put', u), patch: (u: string) => call('patch', u), delete: (u: string) => call('delete', u) };
};

beforeAll(async () => {
  t = await createTenant('dev');
  other = await createTenant('devother');
  owner = authed(t.owner.token);
  const email = `developer-${randomUUID().slice(0, 8)}@test.example`;
  const row = await withSystem(async (tx) =>
    tx.insertInto('users').values({ email, fullName: 'VSCodesLabs', passwordHash: await hashPassword(PASSWORD), isPlatformAdmin: true, organizationId: null, roleId: null }).returning('id').executeTakeFirstOrThrow(),
  );
  developerId = row.id;
  developerToken = await login(email);
  developer = authed(developerToken);
});

afterAll(async () => {
  await withSystem((tx) => tx.deleteFrom('screenReleases').where('screenKey', '=', SWITCHED_SCREEN).execute());
  invalidateReleases();
});

describe('a developer working inside a salon', () => {
  it('is a platform administrator with no salon until they open one', async () => {
    const me = await developer.get('/auth/me');
    expect(me.body.data).toMatchObject({ fullName: 'VSCodesLabs', developer: true, isPlatformAdmin: true, organization: null, actingAs: null });
    // Without a salon the salon routes stay closed to them, as before.
    const salonRoute = await developer.get('/customers');
    expect(salonRoute.status).toBe(403);
  });

  it('opens a salon through the platform, which is recorded, and unknown or foreign ids are refused', async () => {
    const opened = await developer.post(`/platform/organizations/${t.orgId}/open`).send({});
    expect(opened.status).toBe(200);
    expect(opened.body.data).toMatchObject({ id: t.orgId, code: t.code });
    const audited = await withSystem((tx) => tx.selectFrom('auditLogs').select(['userId', 'summary']).where('organizationId', '=', t.orgId).where('action', '=', 'platform.developer_opened_salon').execute());
    expect(audited).toHaveLength(1);
    expect(audited[0]!.userId).toBe(developerId);

    expect((await developer.post(`/platform/organizations/${randomUUID()}/open`).send({})).status).toBe(404);
    expect((await owner.post(`/platform/organizations/${t.orgId}/open`).send({})).status).toBe(403);
  });

  it('sees the salon as its owner would, with every permission, branch and screen', async () => {
    const me = await inside(t.orgId).get('/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.data).toMatchObject({ developer: true, actingAs: { id: t.orgId, code: t.code }, role: { key: 'owner' }, allBranches: true });
    expect(me.body.data.organization.id).toBe(t.orgId);
    expect(me.body.data.permissions).toHaveLength(ALL_PERMISSIONS.length);
    expect(me.body.data.branches.map((b: { id: string }) => b.id)).toContain(t.branchId);
    expect((await inside(t.orgId).get('/customers')).status).toBe(200);
    expect((await inside(t.orgId).get('/users')).status).toBe(200);
  });

  it('does real work in the salon, recorded under the developer’s own name', async () => {
    const created = await inside(t.orgId).post('/customers').send({ fullName: 'Made By Developer', mobile: '9811100001' });
    expect(created.status).toBe(201);
    const seenByOwner = await owner.get(`/customers/${created.body.data.id}`);
    expect(seenByOwner.status).toBe(200);
    const row = await withSystem((tx) => tx.selectFrom('customers').select(['organizationId', 'createdBy']).where('id', '=', created.body.data.id).executeTakeFirstOrThrow());
    expect(row).toEqual({ organizationId: t.orgId, createdBy: developerId });
    const audited = await withSystem((tx) => tx.selectFrom('auditLogs').select(['userId', 'organizationId']).where('entityId', '=', created.body.data.id).where('action', 'like', 'customer.%').execute());
    expect(audited.length).toBeGreaterThan(0);
    expect(audited.every((a) => a.userId === developerId && a.organizationId === t.orgId)).toBe(true);
  });

  it('is held to the salon’s row-level security, so another salon stays out of reach', async () => {
    const theirs = await createCustomer(other, 'Someone Elses Customer');
    const mine = await createCustomer(t, 'Developer Salon Customer');
    expect((await inside(t.orgId).get(`/customers/${theirs}`)).status).toBe(404);
    expect((await inside(t.orgId).get(`/customers/${mine}`)).status).toBe(200);
    const list = await inside(t.orgId).get('/customers?search=Someone%20Elses');
    expect(list.body.data).toEqual([]);
  });

  it('ignores the salon header for everyone who is not a developer', async () => {
    const mine = await createCustomer(t, 'Owner Salon Customer');
    const theirs = await createCustomer(other, 'Other Salon Customer');
    const asOwner = await api().get(`/api/v1/customers/${theirs}`).set('Authorization', `Bearer ${t.owner.token}`).set('X-Acting-Organization', other.orgId);
    expect(asOwner.status).toBe(404);
    expect((await api().get(`/api/v1/customers/${mine}`).set('Authorization', `Bearer ${t.owner.token}`).set('X-Acting-Organization', other.orgId)).status).toBe(200);
    const me = await api().get('/api/v1/auth/me').set('Authorization', `Bearer ${t.owner.token}`).set('X-Acting-Organization', other.orgId);
    expect(me.body.data).toMatchObject({ developer: false, actingAs: null });
    expect(me.body.data.organization.id).toBe(t.orgId);
  });

  it('ignores a malformed or unknown salon id and stays outside any salon', async () => {
    for (const value of ['not-a-uuid', randomUUID(), '']) {
      const res = await api().get('/api/v1/auth/me').set('Authorization', `Bearer ${developerToken}`).set('X-Acting-Organization', value);
      expect(res.body.data).toMatchObject({ developer: true, actingAs: null, organization: null });
    }
  });
});

describe('releasing screens', () => {
  it('lists every screen with its status, and only platform administrators can see or change it', async () => {
    const list = await developer.get('/platform/screens');
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(SCREENS.length);
    expect(list.body.data.find((s: { key: string }) => s.key === SWITCHED_SCREEN)).toMatchObject({ status: 'live', apiEnforced: false });
    expect(list.body.data.find((s: { key: string }) => s.key === 'offers')).toMatchObject({ status: 'live', apiEnforced: true });
    expect((await owner.get('/platform/screens')).status).toBe(403);
    expect((await owner.put(`/platform/screens/${SWITCHED_SCREEN}`).send({ status: 'development' })).status).toBe(403);
    expect((await developer.put('/platform/screens/not-a-screen').send({ status: 'live' })).status).toBe(404);
    expect((await developer.put(`/platform/screens/${SWITCHED_SCREEN}`).send({ status: 'finished' })).status).toBe(400);
  });

  it('tells owners and staff which screens are unfinished, and shows developers the same list so they can mark them', async () => {
    const set = await developer.put(`/platform/screens/${SWITCHED_SCREEN}`).send({ status: 'development', note: 'Testing the filters' });
    expect(set.status).toBe(200);
    expect(set.body.data).toMatchObject({ key: SWITCHED_SCREEN, status: 'development', note: 'Testing the filters' });

    const me = await owner.get('/auth/me');
    expect(me.body.data.developmentScreens).toContain(SWITCHED_SCREEN);
    expect(me.body.data.developer).toBe(false);
    // Nothing else is affected: the screen has no endpoints of its own, other roles in the salon carry on.
    expect((await owner.get('/customers')).status).toBe(200);

    expect((await inside(t.orgId).get('/auth/me')).body.data).toMatchObject({ developer: true, developmentScreens: expect.arrayContaining([SWITCHED_SCREEN]) });
    const row = (await developer.get('/platform/screens')).body.data.find((s: { key: string }) => s.key === SWITCHED_SCREEN);
    expect(row).toMatchObject({ status: 'development', note: 'Testing the filters', updatedByName: 'VSCodesLabs' });

    // Releasing it puts it in front of everyone at once.
    expect((await developer.put(`/platform/screens/${SWITCHED_SCREEN}`).send({ status: 'live' })).status).toBe(200);
    expect((await owner.get('/auth/me')).body.data.developmentScreens).not.toContain(SWITCHED_SCREEN);
  });

  it('records every release decision in the activity log, with who made it', async () => {
    const entries = await withSystem((tx) =>
      tx.selectFrom('auditLogs').select(['userId', 'organizationId', 'summary']).where('action', '=', 'platform.screen_release_changed').where('entityId', '=', SWITCHED_SCREEN).orderBy('createdAt').execute(),
    );
    expect(entries.length).toBeGreaterThanOrEqual(2);
    expect(entries.every((e) => e.userId === developerId && e.organizationId === null)).toBe(true);
    expect(entries.map((e) => e.summary)).toEqual(expect.arrayContaining([expect.stringMatching(/taken back into development/), expect.stringMatching(/released: live for everyone/)]));
  });

  it('only enforces a screen in the API where nothing else uses its endpoints', async () => {
    const enforced = SCREENS.filter((screen) => 'api' in screen && screen.api.length > 0).map((screen) => screen.key);
    expect(enforced.sort()).toEqual(['activity-log', 'automations', 'campaigns', 'message-templates', 'offers']);
  });
});
