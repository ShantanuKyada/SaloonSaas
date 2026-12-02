import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { beforeAll, describe, expect, it } from 'vitest';
import { withSystem } from '../src/db/tenant.js';
import { authed, createCustomer, createService, createStaff, createTenant, createUserWithRole, hashPassword, login, PASSWORD, type Tenant } from './helpers.js';

// Memberships: "Gold" for a year at ₹5,000 — 10% off services, 2 free hair spas, and a free facial after ₹3,000 spent.

let t: Tenant;
let owner: ReturnType<typeof authed>;
let reception: ReturnType<typeof authed>;
let hairSpa: string;
let facial: string;
let rahul: string;
let gold: { id: string; memberOfferId: string };
let member: string;

const svc = (serviceId: string) => ({ type: 'service', key: randomUUID(), serviceId, staffId: rahul, quantity: 1 });
const custom = (unitPrice: number) => ({ type: 'custom', key: randomUUID(), description: 'Products', unitPrice, quantity: 1 });
const sell = (planId: string) => ({ type: 'package_sale', key: randomUUID(), packageId: planId, quantity: 1 });
const bill = (customerId: string, lines: unknown[], extra: Record<string, unknown> = {}, api = owner) => api.post('/billing/invoices').send({ branchId: t.branchId, customerId, lines, ...extra });
const preview = (customerId: string, lines: unknown[]) => owner.post('/billing/preview').send({ branchId: t.branchId, customerId, lines });
const card = async (customerId: string) => (await owner.get(`/memberships/customers/${customerId}`)).body.data;

beforeAll(async () => {
  t = await createTenant('members');
  owner = authed(t.owner.token);
  reception = authed((await createUserWithRole(t, 'receptionist')).token);
  // No tax so the sums are easy to read.
  await owner.patch('/organization/settings').send({ defaultTaxRateBp: 0 });
  hairSpa = await createService(t, { name: 'Hair Spa', code: 'HSPA', price: 120000, durationMinutes: 60 });
  facial = await createService(t, { name: 'Facial', code: 'FACE', price: 80000, durationMinutes: 45, categoryName: 'Skin' });
  rahul = await createStaff(t, 'Rahul Shah', 'E001', [hairSpa, facial]);
  member = await createCustomer(t, 'Meera Patel', '9876500011');
});

describe('membership plans', () => {
  it('the owner creates Gold: a year, 10% off, 2 free hair spas, a facial after ₹3,000 spent', async () => {
    const res = await owner.post('/memberships/plans').send({
      code: 'GOLD',
      name: 'Gold',
      price: 500000,
      months: 12,
      discountBp: 1000,
      items: [{ serviceId: hairSpa, quantity: 2 }],
      rewards: [{ spendThreshold: 300000, serviceId: facial, quantity: 1 }],
    });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ name: 'Gold', months: 12, validityDays: 365, discountBp: 1000, activeMembers: 0, items: [{ serviceName: 'Hair Spa', quantity: 2 }], rewards: [{ spendThreshold: 300000, serviceName: 'Facial', quantity: 1 }] });
    gold = res.body.data;
    expect(gold.memberOfferId).toEqual(expect.any(String));
  });

  it('the member discount is an offer only Gold members get, applied by itself', async () => {
    const offers = await owner.get('/offers');
    const offer = offers.body.data.find((o: { id: string }) => o.id === gold.memberOfferId);
    expect(offer).toMatchObject({ name: 'Gold member discount', eligibility: 'members', autoApply: true, discountValue: 1000, membershipPlanIds: [gold.id] });
    const edit = await owner.put(`/offers/${gold.memberOfferId}`).send({ ...offer, discountValue: 5000 });
    expect(edit.status).toBe(409);
    expect(edit.body.message).toContain('Services → Memberships');
  });

  it('plans are not listed or edited as packages', async () => {
    const packages = await owner.get('/packages');
    expect(packages.body.data.some((p: { id: string }) => p.id === gold.id)).toBe(false);
    expect((await owner.put(`/packages/${gold.id}`).send({ code: 'GOLD', name: 'Gold', price: 1, validityDays: 30, items: [{ serviceId: hairSpa, quantity: 1 }] })).status).toBe(409);
  });

  it('the front desk sees the plans (to sell them) but cannot change them', async () => {
    expect((await reception.get('/memberships/plans')).body.data.map((p: { name: string }) => p.name)).toEqual(['Gold']);
    expect((await reception.post('/memberships/plans').send({ code: 'SILVER', name: 'Silver', price: 1000, months: 1 })).status).toBe(403);
  });
});

describe('selling Gold and member perks', () => {
  it('a customer who is not a member does not get the member discount', async () => {
    const p = await preview(member, [svc(hairSpa)]);
    expect(p.body.data.applicableOffers.some((o: { id: string }) => o.id === gold.memberOfferId)).toBe(false);
    expect(await card(member)).toBeNull();
  });

  it('selling Gold on a bill makes them a member, and that same bill already gets 10% off services', async () => {
    const p = await preview(member, [sell(gold.id), svc(hairSpa)]);
    expect(p.body.data.applicableOffers[0]).toMatchObject({ id: gold.memberOfferId, autoApply: true, estimatedDiscount: 12000 });
    const res = await bill(member, [sell(gold.id), svc(hairSpa)], { offerId: gold.memberOfferId });
    expect(res.status).toBe(201);
    // ₹5,000 membership + ₹1,200 hair spa − ₹120 member discount.
    expect(res.body.data).toMatchObject({ grandTotal: 608000, offerDiscount: 12000 });
    expect(res.body.data.lines[0].description).toBe('Membership: Gold');

    const m = await card(member);
    expect(m).toMatchObject({ planName: 'Gold', discountBp: 1000, spend: 108000, renewal: null });
    expect(m.freeServices).toEqual([expect.objectContaining({ serviceName: 'Hair Spa', total: 2, remaining: 2 })]);
    expect(m.nextReward).toEqual({ spendThreshold: 300000, serviceName: 'Facial', quantity: 1, toGo: 192000 });
    expect((await owner.get(`/memberships/plans/${gold.id}`)).body.data).toMatchObject({ activeMembers: 1, soldCount: 1 });
  });

  it('a member cannot buy a second membership while this one has more than 30 days left', async () => {
    const res = await bill(member, [sell(gold.id)]);
    expect(res.status).toBe(422);
    expect(res.body.message).toMatch(/^Already a Gold member until .+\. Gold can be sold as a renewal from .+\.$/);
  });

  it('free hair spas are used like package sessions, and the membership stays when they run out', async () => {
    const owned = await owner.get(`/customers/${member}/packages?activeOnly=true`);
    expect(owned.body.data[0]).toMatchObject({ kind: 'membership', packageName: 'Gold' });
    const itemId = owned.body.data[0].items[0].id;
    const use = await bill(member, [{ type: 'package_redemption', key: 'r', customerPackageItemId: itemId, staffId: rahul, quantity: 2 }]);
    expect(use.status).toBe(201);
    expect(use.body.data.lines[0].description).toBe('Hair Spa (membership: Gold)');
    const m = await card(member);
    expect(m.freeServices[0].remaining).toBe(0);
    expect(m.planName).toBe('Gold');
    // Still a member: the discount still applies.
    expect((await preview(member, [svc(facial)])).body.data.applicableOffers[0]).toMatchObject({ id: gold.memberOfferId, estimatedDiscount: 8000 });
  });

  it('spending ₹3,000 during the membership unlocks the free facial', async () => {
    const res = await bill(member, [custom(200000)]);
    expect(res.status).toBe(201);
    const m = await card(member);
    expect(m.spend).toBe(308000);
    expect(m.rewards).toEqual([{ spendThreshold: 300000, serviceName: 'Facial', quantity: 1, unlocked: true }]);
    expect(m.nextReward).toBeNull();
    expect(m.freeServices.find((s: { serviceName: string }) => s.serviceName === 'Facial')).toMatchObject({ total: 1, remaining: 1 });
    // Spending more does not give the same reward twice.
    await bill(member, [custom(100000)]);
    expect((await card(member)).freeServices.find((s: { serviceName: string }) => s.serviceName === 'Facial').total).toBe(1);
    await owner.post(`/billing/invoices/${(await bill(member, [custom(1000)])).body.data.id}/void`).send({ reason: 'Entered twice' });
  });

  it('cancelling bills that bring spend below ₹3,000 takes back an unused reward', async () => {
    const all = await owner.get(`/billing/invoices?customerId=${member}`);
    const productBills = all.body.data.filter((i: { grandTotal: number; status: string }) => [200000, 100000].includes(i.grandTotal) && i.status !== 'void');
    for (const b of productBills) expect((await owner.post(`/billing/invoices/${b.id}/void`).send({ reason: 'Wrong customer' })).status).toBe(200);
    const m = await card(member);
    expect(m.spend).toBe(108000);
    expect(m.rewards[0].unlocked).toBe(false);
    expect(m.freeServices.some((s: { serviceName: string }) => s.serviceName === 'Facial')).toBe(false);
  });
});

describe('renewals', () => {
  it('in the last 30 days, Gold can be renewed: the renewal starts when the current one ends', async () => {
    await withSystem((tx) => sql`update customer_packages set starts_at = now() - interval '345 days', expires_at = now() + interval '20 days' where customer_id = ${member} and package_id = ${gold.id}`.execute(tx));
    const res = await bill(member, [sell(gold.id)]);
    expect(res.status).toBe(201);
    const m = await card(member);
    expect(m.renewal).toMatchObject({ planName: 'Gold' });
    expect(Date.parse(m.renewal.startsAt)).toBe(Date.parse(m.expiresAt));
    expect(Date.parse(m.renewal.expiresAt) - Date.parse(m.renewal.startsAt)).toBeGreaterThan(364 * 86_400_000);
  });

  it("the renewal's free services cannot be used before it starts, and it cannot be renewed twice", async () => {
    const owned = await owner.get(`/customers/${member}/packages`);
    const renewal = owned.body.data.find((p: { kind: string; startsAt: string }) => p.kind === 'membership' && Date.parse(p.startsAt) > Date.now());
    const early = await bill(member, [{ type: 'package_redemption', key: 'r', customerPackageItemId: renewal.items[0].id, quantity: 1 }]);
    expect(early.status).toBe(422);
    expect(early.body.message).toMatch(/^Gold starts on .+; its free services can be used from then\.$/);
    expect((await owner.get(`/customers/${member}/packages?activeOnly=true`)).body.data.every((p: { id: string }) => p.id !== renewal.id)).toBe(true);
    const twice = await bill(member, [sell(gold.id)]);
    expect(twice.status).toBe(422);
    expect(twice.body.message).toMatch(/^Already renewed: Gold runs from/);
  });

  it('the members list shows who is a member now and who has renewed', async () => {
    const current = await owner.get('/memberships/members?state=current');
    expect(current.body.data).toEqual([expect.objectContaining({ customerName: 'Meera Patel', planName: 'Gold', state: 'current', spend: 108000 })]);
    const renewals = await owner.get('/memberships/members?state=renewal');
    expect(renewals.body.data).toEqual([expect.objectContaining({ customerName: 'Meera Patel', state: 'renewal' })]);
    expect((await reception.get('/memberships/members')).status).toBe(403);
  });
});

describe('members-only offers and switching memberships off', () => {
  it('an offer for Gold members only applies to Gold members', async () => {
    const offer = await owner.post('/offers').send({ name: 'Members spa week', discountType: 'percentage', discountValue: 2000, appliesTo: 'all_services', eligibility: 'members', membershipPlanIds: [gold.id], validFrom: '2020-01-01', validTo: '2099-01-01' });
    expect(offer.status).toBe(201);
    const stranger = await createCustomer(t, 'Not A Member');
    const forStranger = await owner.post('/billing/preview').send({ branchId: t.branchId, customerId: stranger, lines: [svc(hairSpa)], offerId: offer.body.data.id });
    expect(forStranger.body.data.offerMessage).toBe('This offer is only for members.');
    const forMember = await owner.post('/billing/preview').send({ branchId: t.branchId, customerId: member, lines: [svc(hairSpa)], offerId: offer.body.data.id });
    expect(forMember.body.data.offerDiscount).toBe(24000);
  });

  it('a discount of 0 switches the member discount off', async () => {
    const plan = (await owner.get(`/memberships/plans/${gold.id}`)).body.data;
    const res = await owner.put(`/memberships/plans/${gold.id}`).send({ code: plan.code, name: plan.name, price: plan.price, months: 12, discountBp: 0, items: [{ serviceId: hairSpa, quantity: 2 }], rewards: plan.rewards.map((r: { id: string; spendThreshold: number; serviceId: string; quantity: number }) => ({ id: r.id, spendThreshold: r.spendThreshold, serviceId: r.serviceId, quantity: r.quantity })) });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ discountBp: null, memberOfferId: null, rewards: [{ spendThreshold: 300000 }] });
    expect((await card(member)).discountBp).toBeNull();
  });

  it('when the platform switches memberships off, they cannot be sold', async () => {
    const adminEmail = `admin-${randomUUID().slice(0, 6)}@platform.test`;
    await withSystem(async (tx) => tx.insertInto('users').values({ email: adminEmail, fullName: 'Platform Pat', passwordHash: await hashPassword(PASSWORD), isPlatformAdmin: true }).execute());
    const admin = authed(await login(adminEmail));
    expect((await admin.patch(`/platform/organizations/${t.orgId}`).send({ disabledFeatures: ['memberships'] })).status).toBe(200);
    const res = await bill(await createCustomer(t, 'Late Joiner'), [sell(gold.id)]);
    expect(res.status).toBe(403);
    expect(res.body.errorCode).toBe('FEATURE_OFF');
    await admin.patch(`/platform/organizations/${t.orgId}`).send({ disabledFeatures: [] });
  });
});
