import { randomUUID } from 'node:crypto';
import { AUTOMATIONS, NOTIFICATION_CHANNELS } from '@salon/shared';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { withSystem } from '../src/db/tenant.js';
import { deliver, orderedVariables } from '../src/modules/notifications/dispatcher.js';
import { at, authed, createCustomer, createService, createStaff, createTenant, createUserWithRole, futureDate, type Tenant } from './helpers.js';

// The Automations screen starts in development (see packages/shared/src/screens.ts), which keeps it from salons until the
// developer releases it. These tests are about what it does, so the release lookup is replaced by one that says "released".
vi.mock('../src/core/releases.js', () => ({
  getReleaseMap: async () => new Map(),
  invalidateReleases: () => undefined,
  isScreenLive: async () => true,
  developmentScreens: async () => [],
}));

let t: Tenant;
let other: Tenant;
let owner: ReturnType<typeof authed>;
let hairSpa: string;
let rahul: string;
let meera: string;
const date = futureDate(5);

const book = (customerId: string, time: string, extra: Record<string, unknown> = {}) =>
  owner.post('/appointments').send({ branchId: t.branchId, customerId, items: [{ serviceId: hairSpa, staffId: rahul, startAt: at(date, time) }], ...extra });
const rowsFor = (sourceId: string) => withSystem((tx) => tx.selectFrom('notifications').selectAll().where('sourceId', '=', sourceId).orderBy('createdAt').execute());
const setChannels = (eventType: string, channels: Record<string, boolean>) => owner.put(`/notification-automations/${eventType}`).send(channels);
const custom = (description: string, unitPrice: number) => ({ type: 'custom', key: randomUUID(), description, unitPrice, quantity: 1 });

beforeAll(async () => {
  t = await createTenant('auto');
  other = await createTenant('autoother');
  owner = authed(t.owner.token);
  hairSpa = await createService(t, { name: 'Hair Spa', code: 'HSPA', price: 120000, durationMinutes: 60 });
  rahul = await createStaff(t, 'Rahul Shah', 'E001', [hairSpa]);
  meera = await createCustomer(t, 'Meera Patel', '9876543210');
  await owner.put(`/customers/${meera}`).send({ email: 'meera@example.test' });
});

describe('the automations overview', () => {
  it('lists every automatic message with its channels, and starts the thank-you switched off', async () => {
    const res = await owner.get('/notification-automations');
    expect(res.status).toBe(200);
    expect(res.body.data.items.map((i: { eventType: string }) => i.eventType)).toEqual(AUTOMATIONS.map((a) => a.eventType));
    const byEvent = (e: string) => res.body.data.items.find((i: { eventType: string }) => i.eventType === e);
    expect(byEvent('appointment_confirmation').channels.map((c: { channel: string }) => c.channel)).toEqual([...NOTIFICATION_CHANNELS]);
    expect(byEvent('appointment_confirmation').channels.every((c: { isActive: boolean }) => c.isActive)).toBe(true);
    expect(byEvent('visit_thank_you').channels.every((c: { isActive: boolean }) => !c.isActive)).toBe(true);
    expect(byEvent('outstanding_reminder')).toMatchObject({ how: 'button', buttonAt: expect.stringContaining('Remind') });
    expect(byEvent('invoice_sent')).toMatchObject({ how: 'button' });
  });

  it('reports the connection as test mode here, and where Meta should send delivery receipts', async () => {
    const res = await owner.get('/notification-automations');
    expect(res.body.data).toMatchObject({ mode: 'console', channels: { whatsapp: 'test_mode', email: 'test_mode', sms: 'test_mode' }, whatsappWebhookPath: '/api/v1/webhooks/whatsapp' });
  });

  it('gives the WhatsApp message in Meta’s numbered form, with an example for every number', async () => {
    const res = await owner.get('/notification-automations');
    const confirmation = res.body.data.items.find((i: { eventType: string }) => i.eventType === 'appointment_confirmation');
    expect(confirmation.whatsappForMeta.text).toMatch(/^Hi \{\{1\}\}, your appointment at \{\{2\}\} \(\{\{3\}\}\)/);
    expect(confirmation.whatsappForMeta.text).not.toMatch(/\{\{[a-z]/i);
    const numbers = [...confirmation.whatsappForMeta.text.matchAll(/\{\{(\d+)\}\}/g)].length;
    expect(confirmation.whatsappForMeta.examples).toHaveLength(numbers);
    expect(confirmation.whatsappForMeta.examples[0]).toBe('Meera');
  });

  it('gives salons created before the new messages existed their templates the first time it is opened', async () => {
    await withSystem((tx) => tx.deleteFrom('notificationTemplates').where('organizationId', '=', other.orgId).where('eventType', 'in', ['visit_thank_you', 'invoice_sent']).execute());
    const res = await authed(other.owner.token).get('/notification-automations');
    const thanks = res.body.data.items.find((i: { eventType: string }) => i.eventType === 'visit_thank_you');
    expect(thanks.channels.every((c: { templateId: string | null; isActive: boolean }) => c.templateId && !c.isActive)).toBe(true);
    expect(res.body.data.items.find((i: { eventType: string }) => i.eventType === 'invoice_sent').channels.every((c: { isActive: boolean }) => c.isActive)).toBe(true);
  });

  it('is open to people who can view messages, but only the owner-level role can change it', async () => {
    const desk = await createUserWithRole(t, 'receptionist');
    expect((await authed(desk.token).get('/notification-automations')).status).toBe(200);
    expect((await authed(desk.token).put('/notification-automations/appointment_confirmation').send({ whatsapp: false })).status).toBe(403);
    expect((await authed(desk.token).post('/notification-automations/test').send({ eventType: 'appointment_confirmation', channel: 'whatsapp', to: '9876543210' })).status).toBe(403);
    const stylist = await createUserWithRole(t, 'staff');
    expect((await authed(stylist.token).get('/notification-automations')).status).toBe(403);
  });
});

describe('switching a message on and off', () => {
  it('stops the confirmation on one channel only, and starts it again when switched back on', async () => {
    const off = await setChannels('appointment_confirmation', { whatsapp: false });
    expect(off.status).toBe(200);
    expect(off.body.data.changed).toEqual(['whatsapp']);
    const first = await book(meera, '10:00');
    expect((await rowsFor(first.body.data.id)).filter((n) => n.eventType === 'appointment_confirmation').map((n) => n.channel)).toEqual(['email']);

    await setChannels('appointment_confirmation', { whatsapp: true });
    const second = await book(meera, '11:00');
    expect((await rowsFor(second.body.data.id)).filter((n) => n.eventType === 'appointment_confirmation').map((n) => n.channel).sort()).toEqual(['email', 'whatsapp']);
  });

  it('records who changed what, and changes nothing when asked for what already is', async () => {
    const same = await setChannels('payment_receipt', { whatsapp: true });
    expect(same.body.data.changed).toEqual([]);
    await setChannels('payment_receipt', { sms: false });
    const logged = await withSystem((tx) => tx.selectFrom('auditLogs').select(['userId', 'summary']).where('organizationId', '=', t.orgId).where('action', '=', 'automation.updated').where('entityId', '=', 'payment_receipt').execute());
    expect(logged).toHaveLength(1);
    expect(logged[0]!.userId).toBe(t.owner.id);
    expect(logged[0]!.summary).toMatch(/sms off/);
  });

  it('refuses a message that does not exist, or a request that names no channel', async () => {
    expect((await setChannels('offer', { whatsapp: false })).status).toBe(404);
    expect((await setChannels('appointment_confirmation', {})).status).toBe(400);
  });

  it('keeps each salon’s switches to itself', async () => {
    await setChannels('appointment_reminder', { whatsapp: false });
    const theirs = await authed(other.owner.token).get('/notification-automations');
    const reminder = theirs.body.data.items.find((i: { eventType: string }) => i.eventType === 'appointment_reminder');
    expect(reminder.channels.find((c: { channel: string }) => c.channel === 'whatsapp').isActive).toBe(true);
    await setChannels('appointment_reminder', { whatsapp: true });
  });
});

describe('thank you after the visit', () => {
  const complete = async (id: string) => {
    for (const status of ['checked_in', 'in_service', 'completed']) {
      const res = await owner.post(`/appointments/${id}/status`).send({ status });
      if (res.status !== 200) throw new Error(`${status}: ${JSON.stringify(res.body)}`);
    }
  };

  it('sends nothing while it is off, which is how every salon starts', async () => {
    const res = await book(meera, '12:00');
    await complete(res.body.data.id);
    expect((await rowsFor(res.body.data.id)).filter((n) => n.eventType === 'visit_thank_you')).toHaveLength(0);
  });

  it('sends one when switched on and the service is finished, and never a second for the same visit', async () => {
    await setChannels('visit_thank_you', { whatsapp: true });
    const res = await book(meera, '13:00');
    await complete(res.body.data.id);
    const sent = (await rowsFor(res.body.data.id)).filter((n) => n.eventType === 'visit_thank_you');
    expect(sent.map((n) => n.channel)).toEqual(['whatsapp']);
    expect(sent[0]!.body).toMatch(/Hair Spa/);
    expect(sent[0]!.body).toMatch(/Rahul/);
    // Putting the visit back and finishing it again does not thank the customer twice.
    await owner.post(`/appointments/${res.body.data.id}/status`).send({ status: 'in_service' });
    await owner.post(`/appointments/${res.body.data.id}/status`).send({ status: 'completed' });
    expect((await rowsFor(res.body.data.id)).filter((n) => n.eventType === 'visit_thank_you')).toHaveLength(1);
    await setChannels('visit_thank_you', { whatsapp: false });
  });
});

describe('the send-again buttons on an appointment', () => {
  it('sends the confirmation again or a reminder now, but not twice within ten minutes', async () => {
    const res = await book(meera, '14:00', { notifyCustomer: false });
    const id = res.body.data.id as string;
    expect((await rowsFor(id)).filter((n) => n.eventType === 'appointment_confirmation')).toHaveLength(0);

    const again = await owner.post(`/appointments/${id}/message`).send({ kind: 'confirmation' });
    expect(again.status).toBe(200);
    expect(again.body.data.queued).toBe(2); // WhatsApp and email
    expect((await rowsFor(id)).filter((n) => n.eventType === 'appointment_confirmation').map((n) => n.channel).sort()).toEqual(['email', 'whatsapp']);

    const tooSoon = await owner.post(`/appointments/${id}/message`).send({ kind: 'confirmation' });
    expect(tooSoon.status).toBe(429);
    const reminder = await owner.post(`/appointments/${id}/message`).send({ kind: 'reminder' });
    expect(reminder.status).toBe(200);
    expect((await rowsFor(id)).some((n) => n.eventType === 'appointment_reminder' && n.createdAt && n.scheduledFor.getTime() <= Date.now() + 5000 && n.sourceId === id)).toBe(true);
  });

  it('explains why when nothing can be sent, and refuses a booking that is over or someone else’s', async () => {
    const stranger = await createCustomer(t, 'No Contact');
    await withSystem((tx) => tx.updateTable('customers').set({ mobile: null, whatsappNumber: null, email: null }).where('id', '=', stranger).execute());
    const res = await book(stranger, '15:00', { notifyCustomer: false });
    const none = await owner.post(`/appointments/${res.body.data.id}/message`).send({ kind: 'confirmation' });
    expect(none.status).toBe(409);
    expect(none.body.message).toMatch(/Automations/);

    const cancelled = await book(meera, '16:00');
    await owner.post(`/appointments/${cancelled.body.data.id}/status`).send({ status: 'cancelled', reason: 'test' });
    expect((await owner.post(`/appointments/${cancelled.body.data.id}/message`).send({ kind: 'confirmation' })).status).toBe(409);

    expect((await authed(other.owner.token).post(`/appointments/${res.body.data.id}/message`).send({ kind: 'confirmation' })).status).toBe(404);
    expect((await owner.post(`/appointments/${res.body.data.id}/message`).send({ kind: 'offer' })).status).toBe(400);
  });
});

describe('sending a bill', () => {
  it('queues the bill by WhatsApp and email with its number, total, paid and balance', async () => {
    const created = await owner.post('/billing/invoices').send({ branchId: t.branchId, customerId: meera, lines: [custom('Bridal makeup', 500000)] });
    expect(created.status).toBe(201);
    const id = created.body.data.id as string;
    const sent = await owner.post(`/billing/invoices/${id}/send`).send({});
    expect(sent.status).toBe(200);
    expect(sent.body.data.queued).toBe(2);
    const rows = (await rowsFor(id)).filter((n) => n.eventType === 'invoice_sent');
    const whatsapp = rows.find((n) => n.channel === 'whatsapp')!;
    expect(whatsapp.body).toContain(created.body.data.invoiceNumber);
    // ₹5,000 plus 18% tax, nothing paid yet.
    expect(whatsapp.body).toContain('total ₹5,900, paid ₹0, balance ₹5,900');
    expect((await owner.post(`/billing/invoices/${id}/send`).send({})).status).toBe(429);
  });

  it('refuses a cancelled bill and a bill from another salon', async () => {
    const created = await owner.post('/billing/invoices').send({ branchId: t.branchId, customerId: meera, lines: [custom('Void me', 100000)] });
    await owner.post(`/billing/invoices/${created.body.data.id}/void`).send({ reason: 'Entered by mistake' });
    expect((await owner.post(`/billing/invoices/${created.body.data.id}/send`).send({})).status).toBe(409);
    expect((await authed(other.owner.token).post(`/billing/invoices/${created.body.data.id}/send`).send({})).status).toBe(404);
  });
});

describe('testing a message on your own phone', () => {
  const test = (body: Record<string, unknown>, token = t.owner.token) => authed(token).post('/notification-automations/test').send(body);

  it('queues the real wording filled with sample data to the number, tidied into international form', async () => {
    const res = await test({ eventType: 'appointment_confirmation', channel: 'whatsapp', to: '98250 11223' });
    expect(res.status).toBe(200);
    const row = await withSystem((tx) => tx.selectFrom('notifications').selectAll().where('id', '=', res.body.data.id).executeTakeFirstOrThrow());
    expect(row).toMatchObject({ recipient: '+919825011223', sourceType: 'test', customerId: null, channel: 'whatsapp', status: 'queued' });
    expect(row.body).toMatch(/^Hi Meera, your appointment at Glow Salon/);
    expect(row.templateId).toBeTruthy();
  });

  it('delivers like any other message, and says what happened', async () => {
    const res = await test({ eventType: 'payment_receipt', channel: 'whatsapp', to: '+91 98765 43210' });
    expect((await owner.get(`/notification-automations/test/${res.body.data.id}`)).body.data.status).toBe('queued');
    expect(await deliver(res.body.data.id)).toBe('sent');
    const after = await owner.get(`/notification-automations/test/${res.body.data.id}`);
    expect(after.body.data).toMatchObject({ status: 'sent', provider: 'console' });
    expect((await authed(other.owner.token).get(`/notification-automations/test/${res.body.data.id}`)).status).toBe(404);
  });

  it('works for email too, and refuses a number or address that cannot be right', async () => {
    expect((await test({ eventType: 'invoice_sent', channel: 'email', to: 'Me@Example.test' })).status).toBe(200);
    expect((await test({ eventType: 'invoice_sent', channel: 'email', to: 'not an email' })).status).toBe(400);
    expect((await test({ eventType: 'invoice_sent', channel: 'whatsapp', to: '12345' })).status).toBe(400);
    expect((await test({ eventType: 'offer', channel: 'whatsapp', to: '9876543210' })).status).toBe(404);
  });

  it('is limited to ten tests an hour so it cannot be used to message people', async () => {
    const limited = await createTenant('autolimit');
    for (let i = 0; i < 10; i += 1) expect((await test({ eventType: 'payment_receipt', channel: 'sms', to: '9876543210' }, limited.owner.token)).status).toBe(200);
    const eleventh = await test({ eventType: 'payment_receipt', channel: 'sms', to: '9876543210' }, limited.owner.token);
    expect(eleventh.status).toBe(429);
  });
});

describe('the values sent to a WhatsApp template', () => {
  it('come from the template, in the order its placeholders appear', () => {
    const values = orderedVariables('Hi {{customerName}}, {{services}} on {{date}} at {{time}}. Bye {{customerName}}!', 'appointment_confirmation', { customerName: 'Meera', services: 'Hair Spa', date: 'Sat, 15 October', time: '5:00 PM' });
    expect(values).toEqual(['Meera', 'Hair Spa', 'Sat, 15 October', '5:00 PM', 'Meera']);
  });

  it('are never empty or broken over several lines, which WhatsApp refuses', () => {
    const values = orderedVariables('{{customerName}} {{branchPhone}} {{services}}', 'appointment_confirmation', { customerName: 'Meera', branchPhone: '', services: 'Hair\nSpa\t and    more' });
    expect(values).toEqual(['Meera', '-', 'Hair Spa  and   more']);
  });

  it('is empty for a message that has no placeholders, such as a campaign text', () => {
    expect(orderedVariables('Diwali offer: 20% off this week!', 'offer', {})).toEqual([]);
  });
});
