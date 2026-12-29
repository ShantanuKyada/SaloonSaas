import { beforeAll, describe, expect, it } from 'vitest';
import { at, authed, bookingDate, createService, createStaff, createTenant, createUserWithRole, type Tenant } from './helpers.js';

// A business's own questions on clients and appointments (AMS phase 4b): defined by the owner, answered on the client and
// booking forms, checked by the API on every write, and kept when a question is archived.

let t: Tenant;
let other: Tenant;
let owner: ReturnType<typeof authed>;
let hairSpa: string;
let rahul: string;
const date = bookingDate(5);

const addField = (body: Record<string, unknown>, who = () => owner) => who().post('/custom-fields').send(body);

beforeAll(async () => {
  t = await createTenant('cf');
  other = await createTenant('cf2');
  owner = authed(t.owner.token);
  hairSpa = await createService(t, { name: 'Hair Spa', code: 'HSPA', price: 120000, durationMinutes: 60 });
  rahul = await createStaff(t, 'Rahul Shah', 'E001', [hairSpa]);
});

describe('defining questions', () => {
  it('the owner adds client questions; each gets a key made from its label', async () => {
    const allergies = await addField({ entity: 'client', label: 'Allergies', type: 'long_text', required: true });
    expect(allergies.status).toBe(201);
    expect(allergies.body.data).toMatchObject({ entity: 'client', key: 'allergies', label: 'Allergies', type: 'long_text', required: true, status: 'active', position: 0 });
    const blood = await addField({ entity: 'client', label: 'Blood group', type: 'choice', options: ['A+', 'B+', 'O+'] });
    expect(blood.body.data).toMatchObject({ key: 'blood_group', options: ['A+', 'B+', 'O+'], position: 1 });
    expect((await addField({ entity: 'client', label: 'Has insurance', type: 'yes_no' })).status).toBe(201);
    expect((await addField({ entity: 'appointment', label: 'Room needed', type: 'yes_no' })).status).toBe(201);
    expect((await addField({ entity: 'appointment', label: 'Referred by doctor', type: 'text' })).status).toBe(201);

    const list = await owner.get('/custom-fields?entity=client');
    expect(list.body.data.map((f: { key: string }) => f.key)).toEqual(['allergies', 'blood_group', 'has_insurance']);
  });

  it('refuses a second question with the same label, a list without choices, and other businesses', async () => {
    const dup = await addField({ entity: 'client', label: 'allergies', type: 'text' });
    expect(dup.status).toBe(409);
    expect(dup.body.message).toMatch(/already a client field called/);
    expect((await addField({ entity: 'client', label: 'Shift', type: 'choice', options: [] })).status).toBe(400);
    const theirs = authed(other.owner.token);
    expect((await theirs.get('/custom-fields')).body.data).toEqual([]);
    const mine = (await owner.get('/custom-fields?entity=client')).body.data[0];
    expect((await theirs.patch(`/custom-fields/${mine.id}`).send({ label: 'Hacked' })).status).toBe(404);
  });

  it('the front desk reads the questions but cannot change them', async () => {
    const desk = authed((await createUserWithRole(t, 'receptionist')).token);
    expect((await desk.get('/custom-fields?entity=client')).status).toBe(200);
    expect((await addField({ entity: 'client', label: 'Shoe size', type: 'number' }, () => desk)).status).toBe(403);
  });

  it('reorders questions', async () => {
    const fields = (await owner.get('/custom-fields?entity=client')).body.data as Array<{ id: string; key: string }>;
    const res = await owner.put('/custom-fields/order').send({ entity: 'client', ids: [fields[2]!.id, fields[0]!.id] });
    expect(res.status).toBe(200);
    expect(res.body.data.map((f: { key: string }) => f.key)).toEqual(['has_insurance', 'allergies', 'blood_group']);
  });
});

describe('answers on clients', () => {
  let customerId: string;

  it('stores answers from the client form, cleaned and typed', async () => {
    const res = await owner.post('/customers').send({ fullName: 'Meera Patel', customValues: { allergies: ' Penicillin ', blood_group: 'O+', has_insurance: true } });
    expect(res.status).toBe(201);
    customerId = res.body.data.id;
    expect(res.body.data.customValues).toEqual({ allergies: 'Penicillin', blood_group: 'O+', has_insurance: true });
    expect((await owner.get(`/customers/${customerId}`)).body.data.customValues).toEqual({ allergies: 'Penicillin', blood_group: 'O+', has_insurance: true });
  });

  it('says which answer is wrong, beside its box', async () => {
    const res = await owner.post('/customers').send({ fullName: 'Kiran Rao', customValues: { allergies: '', blood_group: 'Z+', shoe_size: 9 } });
    expect(res.status).toBe(400);
    const paths = (res.body.details.issues as Array<{ path: string }>).map((i) => i.path).sort();
    expect(paths).toEqual(['customValues.allergies', 'customValues.blood_group', 'customValues.shoe_size']);
  });

  it('quick add from booking skips the questions, even required ones', async () => {
    const res = await owner.post('/customers/quick').send({ fullName: 'Walk In Guest' });
    expect(res.status).toBe(201);
    expect(res.body.data.customValues).toEqual({});
  });

  it('archiving a question hides it but keeps the answers given', async () => {
    const blood = ((await owner.get('/custom-fields?entity=client')).body.data as Array<{ id: string; key: string }>).find((f) => f.key === 'blood_group')!;
    expect((await owner.patch(`/custom-fields/${blood.id}`).send({ status: 'archived' })).body.data.status).toBe('archived');
    // The form no longer sends blood_group; the stored answer stays.
    const edit = await owner.put(`/customers/${customerId}`).send({ customValues: { allergies: 'Penicillin, latex', has_insurance: false } });
    expect(edit.status).toBe(200);
    expect(edit.body.data.customValues).toEqual({ allergies: 'Penicillin, latex', has_insurance: false, blood_group: 'O+' });
    // Brought back, the answer is there again.
    expect((await owner.patch(`/custom-fields/${blood.id}`).send({ status: 'active' })).status).toBe(200);
    expect((await owner.get('/custom-fields?entity=client')).body.data.map((f: { key: string }) => f.key)).toContain('blood_group');
  });

  it('a choice removed from the list stays on clients who have it, until changed', async () => {
    const blood = ((await owner.get('/custom-fields?entity=client')).body.data as Array<{ id: string; key: string }>).find((f) => f.key === 'blood_group')!;
    await owner.patch(`/custom-fields/${blood.id}`).send({ options: ['A+', 'B+'] });
    expect((await owner.put(`/customers/${customerId}`).send({ customValues: { allergies: 'None', has_insurance: false, blood_group: 'O+' } })).status).toBe(200);
    expect((await owner.put(`/customers/${customerId}`).send({ customValues: { allergies: 'None', has_insurance: false, blood_group: 'AB+' } })).status).toBe(400);
  });

  it('editing other details leaves the answers alone', async () => {
    const res = await owner.put(`/customers/${customerId}`).send({ city: 'Rajkot' });
    expect(res.status).toBe(200);
    expect(res.body.data.customValues).toMatchObject({ allergies: 'None', blood_group: 'O+' });
  });
});

describe('answers on appointments', () => {
  it('a booking stores its answers, shows them, and checks them on edit', async () => {
    const customer = await owner.post('/customers/quick').send({ fullName: 'Asha Rao' });
    const res = await owner.post('/appointments').send({
      branchId: t.branchId,
      customerId: customer.body.data.id,
      items: [{ serviceId: hairSpa, staffId: rahul, startAt: at(date, '11:00') }],
      notifyCustomer: false,
      customValues: { room_needed: true, referred_by_doctor: 'Dr Mehta' },
    });
    expect(res.status).toBe(201);
    expect(res.body.data.customValues).toEqual({ room_needed: true, referred_by_doctor: 'Dr Mehta' });
    const id = res.body.data.id as string;

    const bad = await owner.put(`/appointments/${id}`).send({ version: res.body.data.version, customValues: { room_needed: 'maybe' } });
    expect(bad.status).toBe(400);
    expect(bad.body.details.issues[0].path).toBe('customValues.room_needed');

    const good = await owner.put(`/appointments/${id}`).send({ version: res.body.data.version, customValues: { room_needed: false } });
    expect(good.status).toBe(200);
    expect(good.body.data.customValues).toEqual({ room_needed: false });

    // Repeats of the booking carry its answers.
    const repeat = await owner.post(`/appointments/${id}/repeat`).send({ everyWeeks: 1, times: 2 });
    expect(repeat.status).toBe(200);
    const next = repeat.body.data.booked[0].id as string;
    expect((await owner.get(`/appointments/${next}`)).body.data.customValues).toEqual({ room_needed: false });
  });

  it('a business can use up to 30 questions of a kind at once', async () => {
    const tenant = await createTenant('cf3');
    const theirs = authed(tenant.owner.token);
    for (let i = 1; i <= 30; i++) expect((await theirs.post('/custom-fields').send({ entity: 'appointment', label: `Q${i}`, type: 'text' })).status).toBe(201);
    const over = await theirs.post('/custom-fields').send({ entity: 'appointment', label: 'Q31', type: 'text' });
    expect(over.status).toBe(409);
    expect(over.body.message).toMatch(/up to 30/);
    // Client questions are counted separately.
    expect((await theirs.post('/custom-fields').send({ entity: 'client', label: 'Q1', type: 'text' })).status).toBe(201);
  });
});
