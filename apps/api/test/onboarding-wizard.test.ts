import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../src/core/passwords.js';
import { withSystem } from '../src/db/tenant.js';
import { api, authed, createTenant, login, PASSWORD } from './helpers.js';

// The platform's "Add a business" wizard (AMS phase 5): a new business starts with its industry's setup (features,
// hours, booking times, starter groups and skills), or with what the platform chose instead, all in one step.

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
let admin: ReturnType<typeof authed>;

beforeAll(async () => {
  const email = `wizard-${randomUUID().slice(0, 6)}@platform.test`;
  await withSystem(async (tx) => tx.insertInto('users').values({ email, fullName: 'Platform Pia', passwordHash: await hashPassword(PASSWORD), isPlatformAdmin: true }).execute());
  admin = authed(await login(email));
});

const unique = (prefix: string) => `${prefix}-${randomUUID().slice(0, 6)}`;
const base = (prefix: string, extra: Record<string, unknown> = {}) => {
  const code = unique(prefix);
  return { code, ownerEmail: `${code}@test.example`, body: { name: `Business ${code}`, code, owner: { fullName: 'New Owner', email: `${code}@test.example`, password: PASSWORD }, firstBranch: { name: 'Main', code: 'MAIN', city: 'Rajkot' }, ...extra } };
};

describe('starting setup from the industry', () => {
  it('a clinic starts with the clinic’s features, hours, booking times, groups and skills', async () => {
    const { body, ownerEmail } = base('clinic', { industry: 'clinic' });
    const created = await admin.post('/platform/organizations').send(body);
    expect(created.status).toBe(201);
    const owner = authed(await login(ownerEmail));

    const detail = (await admin.get(`/platform/organizations/${created.body.data.organizationId}`)).body.data;
    expect(detail.disabledFeatures.sort()).toEqual(['memberships', 'packages']);
    const [branch] = (await owner.get('/branches')).body.data;
    expect(branch.hours.find((h: { weekday: number }) => h.weekday === 7)).toMatchObject({ isClosed: true });
    expect(branch.hours.find((h: { weekday: number }) => h.weekday === 1)).toMatchObject({ isClosed: false, openTime: '09:00', closeTime: '18:00' });
    expect((await owner.get('/organization/settings')).body.data).toMatchObject({ slotIntervalMinutes: 15, defaultBufferMinutes: 5 });
    expect((await owner.get('/service-categories')).body.data.map((c: { name: string }) => c.name)).toContain('Consultations');
    expect((await owner.get('/expertise')).body.data.map((e: { name: string }) => e.name)).toContain('Physiotherapy');
    // Suggested fields are only created when the wizard sends them.
    expect((await owner.get('/custom-fields')).body.data).toEqual([]);
    // The password the platform gave is a temporary one.
    expect((await owner.get('/auth/me')).body.data.mustChangePassword).toBe(true);
  });

  it('a salon still starts exactly as before', async () => {
    const t = await createTenant('wiz-salon');
    const owner = authed(t.owner.token);
    const [branch] = (await owner.get('/branches')).body.data;
    expect(branch.hours.find((h: { weekday: number }) => h.weekday === 7)).toMatchObject({ isClosed: false, openTime: '10:00', closeTime: '18:00' });
    expect((await owner.get('/service-categories')).body.data.map((c: { name: string }) => c.name)).toEqual(expect.arrayContaining(['Hair', 'Skin', 'Packages']));
    expect((await owner.get('/organization/settings')).body.data).toMatchObject({ slotIntervalMinutes: 15, defaultBufferMinutes: 0 });
  });
});

describe('what the platform chose in the wizard', () => {
  it('creates a law firm with its own features, words, colour, logo, hours, locations and fields', async () => {
    const hours = [1, 2, 3, 4, 5, 6, 7].map((weekday) => (weekday >= 6 ? { weekday, isClosed: true } : { weekday, isClosed: false, openTime: '10:00', closeTime: '19:00' }));
    const { body, ownerEmail } = base('law', {
      industry: 'law_firm',
      disabledFeatures: ['walk_ins', 'campaigns'],
      wording: { client: 'Matter client', clients: 'Matter clients' },
      themePrimary: '#0F766E',
      themeMode: 'light',
      logo: { contentType: 'image/png', data: PNG },
      hours,
      slotIntervalMinutes: 60,
      defaultBufferMinutes: 10,
      starterCatalogue: false,
      moreBranches: [{ name: 'High Court office', code: 'HC', city: 'Ahmedabad' }, { name: 'City office', code: 'CITY' }],
      customFields: [
        { entity: 'client', label: 'Company', type: 'text' },
        { entity: 'appointment', label: 'Matter number', type: 'text', required: true },
        { entity: 'appointment', label: 'Matter type', type: 'choice', options: ['Advice', 'Litigation'] },
      ],
    });
    const created = await admin.post('/platform/organizations').send(body);
    expect(created.status).toBe(201);
    const orgId = created.body.data.organizationId as string;
    const owner = authed(await login(ownerEmail));

    const org = (await owner.get('/auth/me')).body.data.organization;
    expect(org).toMatchObject({ industry: 'law_firm', wording: { client: 'Matter client', clients: 'Matter clients' }, theme: { primary: '#0f766e', mode: 'light' } });
    expect(org.logoUrl).toMatch(new RegExp(`/public/brand-assets/${orgId}/logo/`));
    const image = await api().get(org.logoUrl);
    expect(image.status).toBe(200);
    expect(image.headers['content-type']).toBe('image/png');

    const detail = (await admin.get(`/platform/organizations/${orgId}`)).body.data;
    expect(detail.disabledFeatures.sort()).toEqual(['campaigns', 'walk_ins']);
    expect(detail.history[0].summary).toBe(`Business "${body.name}" (Law firm) onboarded with 3 locations`);

    const branches = (await owner.get('/branches')).body.data as Array<{ code: string; hours: Array<{ weekday: number; isClosed: boolean; openTime: string | null }> }>;
    expect(branches.map((b) => b.code).sort()).toEqual(['CITY', 'HC', 'MAIN']);
    for (const b of branches) {
      expect(b.hours.find((h) => h.weekday === 1)).toMatchObject({ isClosed: false, openTime: '10:00' });
      expect(b.hours.find((h) => h.weekday === 6)).toMatchObject({ isClosed: true, openTime: null });
    }
    expect((await owner.get('/organization/settings')).body.data).toMatchObject({ slotIntervalMinutes: 60, defaultBufferMinutes: 10 });
    expect((await owner.get('/service-categories')).body.data).toEqual([]);
    expect((await owner.get('/expertise')).body.data).toEqual([]);

    const fields = (await owner.get('/custom-fields')).body.data as Array<{ entity: string; key: string; required: boolean; position: number; options: string[] }>;
    expect(fields.map((f) => [f.entity, f.key, f.position])).toEqual([
      ['appointment', 'matter_number', 0],
      ['appointment', 'matter_type', 1],
      ['client', 'company', 0],
    ]);
    expect(fields[0]!.required).toBe(true);
    expect(fields[1]!.options).toEqual(['Advice', 'Litigation']);
  });

  it('refuses mistakes before creating anything', async () => {
    const send = (extra: Record<string, unknown>) => admin.post('/platform/organizations').send(base('bad', extra).body);
    const paths = async (extra: Record<string, unknown>) => ((await send(extra)).body.details?.issues ?? []).map((i: { path: string }) => i.path);

    expect(await paths({ moreBranches: [{ name: 'Second', code: 'main' }] })).toContain('moreBranches.0.code');
    expect(await paths({ themePrimary: '#fde047' })).toContain('themePrimary');
    expect(await paths({ customFields: [{ entity: 'client', label: 'Company', type: 'text' }, { entity: 'client', label: 'company', type: 'text' }] })).toContain('customFields');
    expect(await paths({ hours: [{ weekday: 1, isClosed: false, openTime: '18:00', closeTime: '09:00' }] })).toEqual(expect.arrayContaining([expect.stringMatching(/^hours/)]));
    expect((await send({ maxBranches: 1, moreBranches: [{ name: 'Second', code: 'TWO' }] })).status).toBe(400);

    // Not really an image: nothing is created, so the same web code can be used once it is fixed.
    const attempt = base('img', { logo: { contentType: 'image/png', data: Buffer.from('not an image at all').toString('base64') } });
    const refused = await admin.post('/platform/organizations').send(attempt.body);
    expect(refused.status).toBe(400);
    expect(refused.body.message).toMatch(/not a PNG, JPEG or WebP/);
    expect((await admin.post('/platform/organizations').send({ ...attempt.body, logo: { contentType: 'image/png', data: PNG } })).status).toBe(201);
  });
});
