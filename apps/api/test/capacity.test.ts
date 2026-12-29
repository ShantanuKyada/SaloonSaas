import { beforeAll, describe, expect, it } from 'vitest';
import { at, authed, bookingDate, createBranch, createCustomer, createService, createStaff, createTenant, createUserWithRole, type Tenant } from './helpers.js';

// Chairs and stations: 3 stylists but 2 hair chairs → never more than 2 hair services at the same time.

let t: Tenant;
let owner: ReturnType<typeof authed>;
let reception: ReturnType<typeof authed>;
let haircut: string;
let colour: string;
let facial: string;
let asha: string;
let bina: string;
let chirag: string;
let customerId: string;
let chairs: string;
const date = bookingDate(4);

const book = (items: Array<Record<string, unknown>>, api = owner) => api.post('/appointments').send({ branchId: t.branchId, customerId, notifyCustomer: false, items });
const item = (serviceId: string, staffId: string, time: string) => ({ serviceId, staffId, startAt: at(date, time) });
const freeAt = (serviceId: string, time: string) => owner.get(`/scheduling/availability?branchId=${t.branchId}&date=${date}&serviceIds=${serviceId}&startAt=${encodeURIComponent(at(date, time))}`);

beforeAll(async () => {
  t = await createTenant('chairs');
  owner = authed(t.owner.token);
  reception = authed((await createUserWithRole(t, 'receptionist')).token);
  haircut = await createService(t, { name: 'Haircut', code: 'HCUT', price: 50000, durationMinutes: 45, bufferMinutes: 15 });
  colour = await createService(t, { name: 'Colour', code: 'HCOL', price: 150000, durationMinutes: 60 });
  facial = await createService(t, { name: 'Facial', code: 'FACE', price: 80000, durationMinutes: 45, categoryName: 'Skin' });
  asha = await createStaff(t, 'Asha Rao', 'E001', [haircut, colour, facial]);
  bina = await createStaff(t, 'Bina Shah', 'E002', [haircut, colour, facial]);
  chirag = await createStaff(t, 'Chirag Jain', 'E003', [haircut, colour, facial]);
  customerId = await createCustomer(t, 'Meera Patel', '9876500001');
});

describe('setting up chairs', () => {
  it('the owner adds "Hair chair": 2 at the branch, needed by haircut and colour', async () => {
    const res = await owner.post('/resources').send({ name: 'Hair chair', quantities: [{ branchId: t.branchId, quantity: 2 }], serviceIds: [haircut, colour] });
    expect(res.status).toBe(201);
    chairs = res.body.data.id;
    expect(res.body.data).toMatchObject({ name: 'Hair chair', quantities: [{ branchId: t.branchId, quantity: 2 }] });
    expect(res.body.data.serviceIds.sort()).toEqual([haircut, colour].sort());
    const service = await owner.get(`/services/${haircut}`);
    expect(service.body.data.resourceTypeId).toBe(chairs);
  });

  it('refuses a second kind with the same name', async () => {
    const res = await owner.post('/resources').send({ name: 'hair chair' });
    expect(res.status).toBe(409);
  });

  it('the front desk can see the numbers but not change them', async () => {
    const list = await reception.get('/resources');
    expect(list.status).toBe(200);
    expect(list.body.data[0]).toMatchObject({ name: 'Hair chair', quantities: [{ quantity: 2 }] });
    expect((await reception.put(`/resources/${chairs}`).send({ name: 'Chair' })).status).toBe(403);
  });
});

describe('booking with 2 hair chairs', () => {
  it('takes two hair services at 11:00 and refuses a third, saying why', async () => {
    expect((await book([item(haircut, asha, '11:00')])).status).toBe(201);
    expect((await book([item(colour, bina, '11:00')])).status).toBe(201);
    const third = await book([item(haircut, chirag, '11:00')], reception);
    expect(third.status).toBe(409);
    expect(third.body.errorCode).toBe('CAPACITY_FULL');
    expect(third.body.message).toBe('No Hair chair is free at 11:00 AM: all 2 are in use. Choose another time.');
  });

  it('a chair stays in use through the cleaning time, then frees up', async () => {
    // The haircut holds its chair 11:00–12:00 (45 minutes + 15 cleaning); the colour holds one 11:00–12:00.
    expect((await book([item(haircut, chirag, '11:45')])).body.errorCode).toBe('CAPACITY_FULL');
    expect((await book([item(haircut, chirag, '12:00')])).status).toBe(201);
  });

  it('services that need no chair are not limited', async () => {
    expect((await book([item(facial, chirag, '11:00')])).status).toBe(201);
  });

  it('free times leave out the moments with no chair, and say so', async () => {
    const res = await freeAt(haircut, '11:00');
    expect(res.status).toBe(200);
    const free = res.body.data.staff.filter((s: { state: string }) => s.state === 'available');
    expect(free).toEqual([]);
    const day = await owner.get(`/scheduling/availability?branchId=${t.branchId}&date=${date}&serviceIds=${haircut}`);
    const times = day.body.data.slots.map((s: { startAt: string }) => s.startAt);
    expect(times).not.toContain(at(date, '11:00'));
    expect(times).not.toContain(at(date, '10:30')); // 10:30–11:30 would run into the full chairs
    expect(times).toContain(at(date, '10:00'));
    const later = await freeAt(colour, '12:15');
    const label = later.body.data.staff.find((s: { staffId: string }) => s.staffId === bina);
    expect(label.state).toBe('available');
  });

  it('two hair services in one booking need two chairs', async () => {
    // 14:00: nothing booked yet, one chair taken by someone else first.
    expect((await book([item(haircut, asha, '14:00')])).status).toBe(201);
    const pair = await book([item(haircut, bina, '14:00'), item(colour, chirag, '14:00')]);
    expect(pair.status).toBe(409);
    expect(pair.body.errorCode).toBe('CAPACITY_FULL');
    expect((await book([item(haircut, bina, '14:00')])).status).toBe(201);
  });

  it('moving a booking does not count against itself', async () => {
    const res = await book([item(haircut, asha, '16:00')]);
    const id = res.body.data.id;
    const second = await book([item(haircut, bina, '16:00')]);
    expect(second.status).toBe(201);
    const moved = await owner.put(`/appointments/${id}`).send({ version: res.body.data.version, items: [item(haircut, asha, '16:15')] });
    expect(moved.status).toBe(200);
  });

  it('only one of two bookings for the last chair wins', async () => {
    const first = await book([item(haircut, asha, '17:30')]);
    expect(first.status, first.body.message).toBe(201);
    const results = await Promise.all([book([item(haircut, bina, '17:30')]), book([item(colour, chirag, '17:30')])]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
  });

  it('another branch without a number for hair chairs has no limit', async () => {
    const branch2 = await createBranch(t, 'Second', 'SEC');
    const list = await owner.get('/resources');
    expect(list.body.data[0].quantities.map((q: { branchId: string }) => q.branchId)).not.toContain(branch2);
  });

  it('removing the number lifts the limit; removing the kind frees its services', async () => {
    // Asha (16:15) and Bina (16:00) hold both chairs: Chirag's 16:00 haircut fits only without a limit.
    expect((await book([item(haircut, chirag, '16:00')])).body.errorCode).toBe('CAPACITY_FULL');
    expect((await owner.put(`/resources/${chairs}`).send({ name: 'Hair chair', quantities: [{ branchId: t.branchId, quantity: null }] })).status).toBe(200);
    expect((await book([item(haircut, chirag, '16:00')])).status).toBe(201);
    expect((await owner.delete(`/resources/${chairs}`)).status).toBe(204);
    const service = await owner.get(`/services/${haircut}`);
    expect(service.body.data.resourceTypeId).toBeNull();
  });
});
