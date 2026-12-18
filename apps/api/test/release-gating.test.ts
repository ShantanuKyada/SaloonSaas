import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { hashPassword } from '../src/core/passwords.js';
import { withSystem } from '../src/db/tenant.js';
import { api, authed, createTenant, createUserWithRole, login, PASSWORD, type Tenant } from './helpers.js';

// The API refuses the endpoints of a screen that is still in development, except to developers. The release lookup is
// replaced here by a switch this file controls, so nothing is written to the shared database and tests running at the
// same time never see a screen disappear.
const releases = vi.hoisted(() => ({ development: new Set<string>() }));
vi.mock('../src/core/releases.js', () => ({
  getReleaseMap: async () => new Map(),
  invalidateReleases: () => undefined,
  isScreenLive: async (key: string) => !releases.development.has(key),
  developmentScreens: async () => [...releases.development],
}));

let t: Tenant;
let owner: ReturnType<typeof authed>;
let developerToken: string;

beforeAll(async () => {
  t = await createTenant('gate');
  owner = authed(t.owner.token);
  const email = `developer-${randomUUID().slice(0, 8)}@test.example`;
  await withSystem(async (tx) =>
    tx.insertInto('users').values({ email, fullName: 'VSCodesLabs', passwordHash: await hashPassword(PASSWORD), isPlatformAdmin: true, organizationId: null, roleId: null }).execute(),
  );
  developerToken = await login(email);
});

const asDeveloperInside = (url: string) => api().get(`/api/v1${url}`).set('Authorization', `Bearer ${developerToken}`).set('X-Acting-Organization', t.orgId);

describe('endpoints of a screen in development', () => {
  it('answer everyone while the screen is live', async () => {
    releases.development.clear();
    expect((await owner.get('/offers')).status).toBe(200);
    expect((await owner.get('/audit')).status).toBe(200);
  });

  it('are refused to owners and staff with a plain reason, whatever their permissions', async () => {
    releases.development.add('offers').add('activity-log');
    const refused = await owner.get('/offers');
    expect(refused.status).toBe(403);
    expect(refused.body.errorCode).toBe('SCREEN_NOT_RELEASED');
    expect(refused.body.message).toMatch(/not available yet/);
    expect((await owner.get('/audit')).body.errorCode).toBe('SCREEN_NOT_RELEASED');
    const staff = await createUserWithRole(t, 'branch_manager');
    expect((await authed(staff.token).get('/offers')).body.errorCode).toBe('SCREEN_NOT_RELEASED');
    // Writes are refused too, not only reads.
    expect((await owner.post('/offers').send({})).body.errorCode).toBe('SCREEN_NOT_RELEASED');
  });

  it('stay open to a developer working inside any salon', async () => {
    releases.development.add('offers');
    expect((await asDeveloperInside('/offers')).status).toBe(200);
  });

  it('leave every other screen alone, even though they are in the same salon', async () => {
    releases.development.add('offers').add('campaigns').add('message-templates').add('activity-log');
    for (const url of ['/customers', '/services', '/service-categories', '/staff']) {
      expect((await owner.get(url)).status, url).toBe(200);
    }
  });

  it('come back the moment the screen is released', async () => {
    releases.development.clear();
    expect((await owner.get('/offers')).status).toBe(200);
    expect((await owner.get('/campaigns')).status).toBe(200);
  });

  it('are reported in the owner’s session so the app can hide the screen', async () => {
    releases.development.add('campaigns');
    const me = await owner.get('/auth/me');
    expect(me.body.data.developmentScreens).toEqual(['campaigns']);
    releases.development.clear();
  });
});
