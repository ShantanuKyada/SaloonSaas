import { randomUUID } from 'node:crypto';
import { SCREEN_API, SCREEN_KEYS } from '@salon/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { invalidateReleases } from '../src/core/releases.js';
import { hashPassword } from '../src/core/passwords.js';
import { withSystem } from '../src/db/tenant.js';
import { authed, createTenant, login, PASSWORD, type Tenant } from './helpers.js';

// The platform administrator is the developer: they decide, for every salon at once, which screens are live and which are
// still in development, and they see every screen themselves, also from inside a salon in support mode. The release
// switches used here belong to a screen with no endpoints of its own, so flipping it cannot disturb tests running at the
// same time; API enforcement is covered separately in release-gating.test.ts.
const SWITCHED_SCREEN = 'customer_groups';

let t: Tenant;
let developerId: string;
let developer: ReturnType<typeof authed>;
let owner: ReturnType<typeof authed>;

beforeAll(async () => {
  t = await createTenant('rel');
  owner = authed(t.owner.token);
  const email = `developer-${randomUUID().slice(0, 8)}@test.example`;
  const row = await withSystem(async (tx) =>
    tx.insertInto('users').values({ email, fullName: 'VSCodesLabs', passwordHash: await hashPassword(PASSWORD), isPlatformAdmin: true, organizationId: null, roleId: null }).returning('id').executeTakeFirstOrThrow(),
  );
  developerId = row.id;
  developer = authed(await login(email));
});

afterAll(async () => {
  await withSystem((tx) => tx.deleteFrom('screenReleases').where('screenKey', '=', SWITCHED_SCREEN).execute());
  invalidateReleases();
});

/** The developer inside the test salon, through the platform's support mode. */
async function supportSession() {
  const res = await developer.post(`/platform/organizations/${t.orgId}/support`);
  expect(res.status).toBe(200);
  return authed(res.body.data.accessToken as string);
}

describe('releasing screens', () => {
  it('lists every screen with its status, and only platform administrators can see or change it', async () => {
    const list = await developer.get('/platform/screens');
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(SCREEN_KEYS.length);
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
    // Separate from the platform's per-role hiding, which stays as it was.
    expect(me.body.data.hiddenScreens).toEqual([]);
    // Nothing else is affected: the screen has no endpoints of its own, other roles in the salon carry on.
    expect((await owner.get('/customers')).status).toBe(200);

    const row = (await developer.get('/platform/screens')).body.data.find((s: { key: string }) => s.key === SWITCHED_SCREEN);
    expect(row).toMatchObject({ status: 'development', note: 'Testing the filters', updatedByName: 'VSCodesLabs' });

    // Releasing it puts it in front of everyone at once.
    expect((await developer.put(`/platform/screens/${SWITCHED_SCREEN}`).send({ status: 'live' })).status).toBe(200);
    expect((await owner.get('/auth/me')).body.data.developmentScreens).not.toContain(SWITCHED_SCREEN);
  });

  it('lets the developer use unreleased screens from inside a salon (support mode), and nobody else', async () => {
    const { body } = await developer.get('/platform/screens');
    const automations = body.data.find((s: { key: string }) => s.key === 'automations');
    expect(automations).toMatchObject({ status: 'development', defaultStatus: 'development', apiEnforced: true });

    const support = await supportSession();
    const me = await support.get('/auth/me');
    expect(me.body.data).toMatchObject({ developer: true, isPlatformAdmin: true, support: expect.any(Object), organization: { id: t.orgId } });
    expect(me.body.data.developmentScreens).toContain('automations');
    expect((await support.get('/notification-automations')).status).toBe(200);
    // The salon's own owner is kept out of the same endpoints until the screen is released.
    const refused = await owner.get('/notification-automations');
    expect(refused.status).toBe(403);
    expect(refused.body.errorCode).toBe('SCREEN_NOT_RELEASED');
  });

  it('records every release decision in the activity log, with who made it', async () => {
    const entries = await withSystem((tx) =>
      tx.selectFrom('auditLogs').select(['userId', 'organizationId', 'summary']).where('action', '=', 'platform.screen_release_changed').where('entityId', '=', SWITCHED_SCREEN).orderBy('createdAt').execute(),
    );
    expect(entries.length).toBeGreaterThanOrEqual(2);
    expect(entries.every((e) => e.userId === developerId && e.organizationId === null)).toBe(true);
    expect(entries.map((e) => e.summary)).toEqual(expect.arrayContaining([expect.stringMatching(/taken back into development/), expect.stringMatching(/released: live for everyone/)]));
  });

  it('only enforces a screen in the API where nothing else uses its endpoints', () => {
    expect(Object.keys(SCREEN_API).sort()).toEqual(['activity', 'automations', 'campaigns', 'offers', 'templates']);
  });
});
