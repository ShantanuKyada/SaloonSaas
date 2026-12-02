import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../src/core/passwords.js';
import { withSystem } from '../src/db/tenant.js';
import { api, authed, createTenant, createUserWithRole, login, PASSWORD, type Tenant } from './helpers.js';

// A business's own words, colour, light/dark default, logo and favicon (AMS phase 4a), and the platform choosing its
// industry.

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]).toString('base64');

let t: Tenant;
let other: Tenant;
let owner: ReturnType<typeof authed>;
let admin: ReturnType<typeof authed>;
const adminEmail = `admin-${randomUUID().slice(0, 6)}@platform.test`;

beforeAll(async () => {
  t = await createTenant('brand');
  other = await createTenant('brand2');
  owner = authed(t.owner.token);
  await withSystem(async (tx) => tx.insertInto('users').values({ email: adminEmail, fullName: 'Platform Pat', passwordHash: await hashPassword(PASSWORD), isPlatformAdmin: true }).execute());
  admin = authed(await login(adminEmail));
});

describe('business words and colours', () => {
  it('a business starts with the Salon words, the product colour and the device’s light/dark choice', async () => {
    const res = await owner.get('/organization/branding');
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ industry: 'salon', industryLabel: 'Salon', presetVersion: 1, wording: {}, themePrimary: null, themeMode: 'system', logoUrl: null, faviconUrl: null });
    const me = await owner.get('/auth/me');
    expect(me.body.data.organization).toMatchObject({ industry: 'salon', wording: {}, theme: { primary: null, mode: 'system' }, faviconUrl: null });
  });

  it('the owner changes words, colour and light/dark default, and everyone’s session follows', async () => {
    const res = await owner.put('/organization/branding').send({ wording: { client: 'Guest', clients: 'Guests', location: '' }, themePrimary: '#0F766E', themeMode: 'dark' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ wording: { client: 'Guest', clients: 'Guests' }, themePrimary: '#0f766e', themeMode: 'dark' });
    const me = await owner.get('/auth/me');
    expect(me.body.data.organization).toMatchObject({ wording: { client: 'Guest', clients: 'Guests' }, theme: { primary: '#0f766e', mode: 'dark' } });
    // Another business is untouched.
    const theirs = await authed(other.owner.token).get('/organization/branding');
    expect(theirs.body.data).toMatchObject({ wording: {}, themePrimary: null });
  });

  it('refuses a colour white text cannot sit on, unknown words and markup', async () => {
    expect((await owner.put('/organization/branding').send({ wording: {}, themePrimary: '#fde047', themeMode: 'system' })).status).toBe(400);
    expect((await owner.put('/organization/branding').send({ wording: { colour: 'Blue' }, themeMode: 'system' })).status).toBe(400);
    expect((await owner.put('/organization/branding').send({ wording: { client: '<script>' }, themeMode: 'system' })).status).toBe(400);
    expect((await owner.put('/organization/branding').send({ wording: { client: 'x'.repeat(41) }, themeMode: 'system' })).status).toBe(400);
    expect((await owner.get('/organization/branding')).body.data.themePrimary).toBe('#0f766e');
  });

  it('only people who manage settings may change it', async () => {
    const desk = await createUserWithRole(t, 'receptionist');
    expect((await authed(desk.token).get('/organization/branding')).status).toBe(403);
    expect((await authed(desk.token).put('/organization/branding').send({ wording: {}, themeMode: 'light' })).status).toBe(403);
    expect((await authed(desk.token).put('/organization/branding/logo').send({ contentType: 'image/png', data: PNG })).status).toBe(403);
  });
});

describe('logo and favicon uploads', () => {
  it('stores an uploaded logo and serves it publicly, cached for good at its own address', async () => {
    const res = await owner.put('/organization/branding/logo').send({ contentType: 'image/png', data: PNG });
    expect(res.status).toBe(200);
    const url = res.body.data.logoUrl as string;
    expect(url).toMatch(new RegExp(`^/api/v1/public/brand-assets/${t.orgId}/logo/[0-9a-f]{16}$`));
    expect((await owner.get('/auth/me')).body.data.organization.logoUrl).toBe(url);

    const image = await api().get(url);
    expect(image.status).toBe(200);
    expect(image.headers['content-type']).toBe('image/png');
    expect(image.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(image.headers['content-disposition']).toMatch(/^inline/);
    expect(Buffer.from(image.body as Buffer).equals(Buffer.from(PNG, 'base64'))).toBe(true);

    // A page still holding an older address gets today's image, kept only briefly.
    const stale = await api().get(url.replace(/[0-9a-f]{16}$/, '0000000000000000'));
    expect(stale.status).toBe(200);
    expect(stale.headers['cache-control']).toBe('public, max-age=300');
  });

  it('a new upload gets a new address; the favicon is separate from the logo', async () => {
    const before = (await owner.get('/organization/branding')).body.data.logoUrl;
    const logo = await owner.put('/organization/branding/logo').send({ contentType: 'image/jpeg', data: JPEG });
    expect(logo.status).toBe(200);
    expect(logo.body.data.logoUrl).not.toBe(before);
    expect((await api().get(logo.body.data.logoUrl)).headers['content-type']).toBe('image/jpeg');
    const icon = await owner.put('/organization/branding/favicon').send({ contentType: 'image/png', data: PNG });
    expect(icon.body.data.faviconUrl).toMatch(/\/favicon\/[0-9a-f]{16}$/);
    expect((await owner.get('/auth/me')).body.data.organization.faviconUrl).toBe(icon.body.data.faviconUrl);
  });

  it('refuses files that are not the image they claim to be, SVG, and anything over 512 KB', async () => {
    const html = Buffer.from('<html><script>alert(1)</script></html>').toString('base64');
    const fake = await owner.put('/organization/branding/logo').send({ contentType: 'image/png', data: html });
    expect(fake.status).toBe(400);
    expect(fake.body.message).toMatch(/not a PNG, JPEG or WebP/);
    expect((await owner.put('/organization/branding/logo').send({ contentType: 'image/svg+xml', data: html })).status).toBe(400);
    const big = Buffer.concat([Buffer.from(PNG, 'base64'), Buffer.alloc(512 * 1024)]).toString('base64');
    expect((await owner.put('/organization/branding/logo').send({ contentType: 'image/png', data: big })).status).toBe(400);
    expect((await owner.put('/organization/branding/banner').send({ contentType: 'image/png', data: PNG })).status).toBe(404);
  });

  it('saving the business profile keeps the uploaded logo (the profile no longer takes a logo link)', async () => {
    const logoUrl = (await owner.get('/organization/branding')).body.data.logoUrl;
    const profile = (await owner.get('/organization')).body.data;
    const res = await owner.put('/organization').send({ name: profile.name, timezone: profile.timezone, taxLabel: 'GST', logoUrl: 'https://evil.example/x.png' });
    expect(res.status).toBe(200);
    expect(res.body.data.logoUrl).toBe(logoUrl);
  });

  it('the public booking page shows the business’s logo and colour', async () => {
    await owner.patch('/organization/settings').send({ onlineBookingEnabled: true });
    const branding = (await owner.get('/organization/branding')).body.data;
    const page = await api().get(`/api/v1/public/${t.code}`);
    expect(page.status).toBe(200);
    expect(page.body.data.salon).toMatchObject({ logoUrl: branding.logoUrl, themePrimary: '#0f766e' });
  });

  it('removing an image takes it off the public address', async () => {
    const url = (await owner.get('/organization/branding')).body.data.faviconUrl;
    const res = await owner.delete('/organization/branding/favicon');
    expect(res.status).toBe(200);
    expect(res.body.data.faviconUrl).toBeNull();
    expect((await api().get(url)).status).toBe(404);
    expect((await api().get(`/api/v1/public/brand-assets/not-a-uuid/logo/x`)).status).toBe(404);
  });
});

describe('industry', () => {
  it('the platform creates a business in an industry, and its people see that industry’s words', async () => {
    const ownerEmail = `clinic-${randomUUID().slice(0, 6)}@test.example`;
    const created = await admin.post('/platform/organizations').send({
      name: 'Sunrise Clinic',
      code: `sun-${randomUUID().slice(0, 6)}`,
      industry: 'clinic',
      owner: { fullName: 'Dr Rao', email: ownerEmail, password: PASSWORD },
      firstBranch: { name: 'Main', code: 'MAIN' },
    });
    expect(created.status).toBe(201);
    const me = await authed(await login(ownerEmail)).get('/auth/me');
    expect(me.body.data.organization.industry).toBe('clinic');
    expect((await admin.post('/platform/organizations').send({ industry: 'spaceship' })).status).toBe(400);
  });

  it('the platform switches a business to another industry; the words it changed itself stay', async () => {
    const res = await admin.patch(`/platform/organizations/${t.orgId}`).send({ industry: 'law_firm' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ industry: 'law_firm', presetVersion: 1 });
    const branding = (await owner.get('/organization/branding')).body.data;
    expect(branding).toMatchObject({ industry: 'law_firm', industryLabel: 'Law firm', wording: { client: 'Guest', clients: 'Guests' } });
    const detail = await admin.get(`/platform/organizations/${t.orgId}`);
    expect(detail.body.data.history[0].summary).toMatch(/now uses the Law firm words/);
    // A business cannot pick its own industry here: that is the platform's (and, later, the setup wizard's).
    expect((await owner.patch(`/platform/organizations/${t.orgId}`).send({ industry: 'salon' })).status).toBe(403);
  });
});
