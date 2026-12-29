import { createHmac, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { buildMetaTemplate, WHATSAPP_TEMPLATE_CATEGORY, type NotificationEventType } from '@salon/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { env } from '../src/config/env.js';
import { settleBackground } from '../src/core/background.js';
import { withSystem } from '../src/db/tenant.js';
import { cleanParam, clearProviderCache, deliver } from '../src/modules/notifications/dispatcher.js';
import { syncAllWhatsApp } from '../src/modules/notifications/whatsapp.js';
import { api, at, authed, createCustomer, createService, createStaff, createTenant, futureDate, type Tenant } from './helpers.js';

// WhatsApp on autopilot, proven against a simulated Meta. The fake below answers like Meta's Graph API does: it checks the
// token and the Phone number ID, reports the number's health, takes template submissions, keeps their approval status,
// and refuses a template message whose wording it has not approved. A salon gives only its Phone number ID and access
// token; everything after that (finding the business account, submitting wording, following approval, sending with the
// approved wording, delivery ticks) has to happen by itself.

vi.mock('../src/core/releases.js', () => ({
  getReleaseMap: async () => new Map(),
  invalidateReleases: () => undefined,
  isScreenLive: async () => true,
  developmentScreens: async () => [],
}));

interface FakePhone { token: string; wabaId: string; display: string; name: string; canSend: 'AVAILABLE' | 'LIMITED' | 'BLOCKED'; errors: Array<{ error_code: number; error_description: string; possible_solution?: string }> }
interface FakeTemplate { id: string; wabaId: string; name: string; language: string; category: string; text: string; examples: string[]; status: string; rejectedReason?: string }
interface Sent { phoneNumberId: string; body: { to: string; type: string; text?: { body: string }; template?: { name: string; language: { code: string }; components: Array<{ parameters: Array<{ text: string }> }> } } }

const meta = {
  phones: new Map<string, FakePhone>(),
  templates: [] as FakeTemplate[],
  sent: [] as Sent[],
  subscribed: new Set<string>(),
  statusOnSubmit: 'PENDING',
  /** Every request, as "GET 1000000001" or "POST 2000000001/message_templates". */
  calls: [] as string[],
};

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}

async function fakeMeta(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://meta.test');
  const [version, id, edge] = url.pathname.split('/').filter(Boolean);
  const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
  const body = await readJson(req);
  const reply = (status: number, json: unknown) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(json));
  };
  const fail = (status: number, code: number, message: string, subcode?: number, userMsg?: string) =>
    reply(status, { error: { message, type: 'OAuthException', code, error_subcode: subcode, error_user_msg: userMsg, fbtrace_id: 'trace' } });
  if (version !== env.WHATSAPP_API_VERSION || !id) return fail(400, 2500, 'Unknown path components');
  meta.calls.push(`${req.method} ${id}${edge ? `/${edge}` : ''}`);

  const phone = meta.phones.get(id);
  if (phone) {
    if (phone.token !== token) return fail(401, 190, 'Invalid OAuth access token - Cannot parse access token');
    if (!edge && req.method === 'GET') {
      return reply(200, {
        id,
        display_phone_number: phone.display,
        verified_name: phone.name,
        quality_rating: 'GREEN',
        messaging_limit_tier: 'TIER_250',
        health_status: {
          can_send_message: phone.canSend,
          entities: [
            { entity_type: 'PHONE_NUMBER', id, can_send_message: 'AVAILABLE' },
            { entity_type: 'WABA', id: phone.wabaId, can_send_message: phone.canSend, ...(phone.errors.length ? { errors: phone.errors } : {}) },
            { entity_type: 'APP', id: 'app-1', can_send_message: 'AVAILABLE', additional_info: meta.subscribed.has(phone.wabaId) ? [] : ['Your app is not subscribed to webhooks for this WABA.'] },
          ],
        },
      });
    }
    if (edge === 'messages' && req.method === 'POST') {
      const sent = body as unknown as Sent['body'];
      meta.sent.push({ phoneNumberId: id, body: sent });
      if (sent.type === 'template') {
        const t = meta.templates.find((x) => x.wabaId === phone.wabaId && x.name === sent.template!.name && x.language === sent.template!.language.code);
        if (!t || t.status !== 'APPROVED') return fail(404, 132001, '(#132001) Template name does not exist in the translation');
        const expected = (t.text.match(/\{\{\d+\}\}/g) ?? []).length;
        if ((sent.template!.components[0]?.parameters.length ?? 0) !== expected) return fail(400, 132000, '(#132000) Number of parameters does not match the expected number of params');
      }
      return reply(200, { messaging_product: 'whatsapp', contacts: [{ input: sent.to, wa_id: sent.to }], messages: [{ id: `wamid.${meta.sent.length}` }] });
    }
  }

  const ownerPhones = [...meta.phones.values()].filter((p) => p.wabaId === id);
  if (ownerPhones.length) {
    if (!ownerPhones.some((p) => p.token === token)) return fail(401, 190, 'Invalid OAuth access token');
    if (edge === 'subscribed_apps' && req.method === 'POST') {
      meta.subscribed.add(id);
      return reply(200, { success: true });
    }
    if (edge === 'message_templates' && req.method === 'POST') {
      const { name, language, category, components } = body as { name: string; language: string; category: string; components: Array<{ type: string; text: string; example?: { body_text: string[][] } }> };
      if (meta.templates.some((t) => t.wabaId === id && t.name === name && t.language === language)) return fail(400, 100, 'Invalid parameter', 2388024, 'Content in this language already exists');
      const bodyComponent = components.find((c) => c.type === 'BODY');
      const placeholders = (bodyComponent?.text.match(/\{\{\d+\}\}/g) ?? []).length;
      if (!/^[a-z0-9_]{1,512}$/.test(name) || !bodyComponent || /\{\{[^\d]/.test(bodyComponent.text) || (bodyComponent.example?.body_text[0]?.length ?? 0) !== placeholders) {
        return fail(400, 100, 'Invalid parameter', 2388043, 'Message template has invalid placeholders or examples');
      }
      const template: FakeTemplate = { id: `tpl_${meta.templates.length + 1}`, wabaId: id, name, language, category, text: bodyComponent.text, examples: bodyComponent.example?.body_text[0] ?? [], status: meta.statusOnSubmit };
      meta.templates.push(template);
      return reply(200, { id: template.id, status: template.status, category });
    }
    if (edge === 'message_templates' && req.method === 'GET') {
      const name = url.searchParams.get('name');
      return reply(200, {
        data: meta.templates.filter((t) => t.wabaId === id && (!name || t.name === name)).map((t) => ({ id: t.id, name: t.name, language: t.language, status: t.status, category: t.category, rejected_reason: t.rejectedReason ?? 'NONE' })),
      });
    }
  }
  return fail(400, 100, `Unsupported ${req.method?.toLowerCase()} request. Object with ID '${id}' does not exist, cannot be loaded due to missing permissions, or does not support this operation.`, 33);
}

/** Meta approves (or rejects) wording in its own time; tests decide when. */
function review(wabaId: string, status: 'APPROVED' | 'REJECTED' | 'PAUSED', filter: (t: FakeTemplate) => boolean = () => true, rejectedReason?: string) {
  for (const t of meta.templates.filter((x) => x.wabaId === wabaId && filter(x))) {
    t.status = status;
    if (rejectedReason) t.rejectedReason = rejectedReason;
  }
}
const submittedFor = (wabaId: string, eventType?: string) => meta.templates.filter((t) => t.wabaId === wabaId && (!eventType || t.name.startsWith(`salonos_${eventType}_`)));

const PHONE_A = '1000000001';
const WABA_A = '2000000001';
const PHONE_B = '1000000002';
const WABA_B = '2000000002';
const PHONE_C = '1000000003';
const WABA_C = '2000000003';

let server: Server;
let saved: { mode: typeof env.NOTIFICATIONS_MODE; url: string };
let t: Tenant;
let owner: ReturnType<typeof authed>;
let service: string;
let staff: string;
let meera: string;
let connectionId: string;
let verifyToken: string;
const date = futureDate(6);

const connect = (who: ReturnType<typeof authed>, phoneNumberId: string, accessToken: string, config: Record<string, string> = {}) =>
  who.post('/integrations').send({ kind: 'whatsapp', provider: 'meta_cloud', displayName: 'WhatsApp', config: { phoneNumberId, ...config }, secrets: { accessToken }, status: 'active' });

async function bookAndFindWhatsApp(tenant: Tenant, customerId: string, serviceId: string, staffId: string, time: string): Promise<{ appointmentId: string; notificationId: string }> {
  const res = await authed(tenant.owner.token).post('/appointments').send({ branchId: tenant.branchId, customerId, items: [{ serviceId, staffId, startAt: at(date, time) }] });
  expect(res.status).toBe(201);
  const row = await withSystem((tx) =>
    tx.selectFrom('notifications').select('id').where('sourceId', '=', res.body.data.id).where('channel', '=', 'whatsapp').where('eventType', '=', 'appointment_confirmation').executeTakeFirstOrThrow(),
  );
  return { appointmentId: res.body.data.id, notificationId: row.id };
}

const notification = (id: string) => withSystem((tx) => tx.selectFrom('notifications').selectAll().where('id', '=', id).executeTakeFirstOrThrow());
const activeWhatsAppTemplates = (orgId: string) =>
  withSystem((tx) => tx.selectFrom('notificationTemplates').select(['id', 'eventType', 'body']).where('organizationId', '=', orgId).where('channel', '=', 'whatsapp').where('isActive', '=', true).where('providerTemplateName', 'is', null).execute());
const overview = async (who = owner) => (await who.get('/notification-automations')).body.data;
const itemOf = (o: { items: Array<{ eventType: string }> }, eventType: string) => o.items.find((i) => i.eventType === eventType) as unknown as { whatsappTemplate: { status: string; reason: string | null; usingEarlierWording: boolean } };

function signed(connection: string, payload: unknown, secret: string) {
  const raw = JSON.stringify(payload);
  return api()
    .post(`/api/v1/webhooks/whatsapp/${connection}`)
    .set('Content-Type', 'application/json')
    .set('x-hub-signature-256', `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`)
    .send(raw);
}
const receipt = (wabaId: string, wamid: string, status: string) => ({ object: 'whatsapp_business_account', entry: [{ id: wabaId, changes: [{ field: 'messages', value: { statuses: [{ id: wamid, status, timestamp: String(Math.floor(Date.now() / 1000)) }] } }] }] });

beforeAll(async () => {
  server = createServer((req, res) => void fakeMeta(req, res));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  saved = { mode: env.NOTIFICATIONS_MODE, url: env.WHATSAPP_GRAPH_URL };
  env.NOTIFICATIONS_MODE = 'live';
  env.WHATSAPP_GRAPH_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  clearProviderCache();

  meta.phones.set(PHONE_A, { token: 'token-a', wabaId: WABA_A, display: '+91 98250 00001', name: 'Glow Studio', canSend: 'AVAILABLE', errors: [] });
  t = await createTenant('wauto');
  owner = authed(t.owner.token);
  service = await createService(t, { name: 'Hair Spa', code: 'HSPA', price: 120000, durationMinutes: 60 });
  staff = await createStaff(t, 'Rahul Shah', 'E001', [service]);
  meera = await createCustomer(t, 'Meera Patel', '9876543210');
});

afterAll(async () => {
  await settleBackground();
  env.NOTIFICATIONS_MODE = saved.mode;
  env.WHATSAPP_GRAPH_URL = saved.url;
  clearProviderCache();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('connecting WhatsApp takes only the Phone number ID and the access token', () => {
  it('says which of the two is wrong when Meta refuses it, and saves nothing', async () => {
    const badToken = await connect(owner, PHONE_A, 'not-the-token');
    expect(badToken.status).toBe(400);
    expect(badToken.body.details.issues[0]).toMatchObject({ path: 'secrets.accessToken', message: expect.stringContaining('access token') });

    const badId = await connect(owner, '1999999999', 'token-a');
    expect(badId.status).toBe(400);
    expect(badId.body.details.issues[0]).toMatchObject({ path: 'config.phoneNumberId', message: expect.stringContaining('Phone number ID') });

    const phoneNumberItself = await connect(owner, '+91 98250 00001', 'token-a');
    expect(phoneNumberItself.status).toBe(400);
    expect(phoneNumberItself.body.details.issues[0].path).toBe('config.phoneNumberId');

    expect((await owner.get('/integrations')).body.data.items.filter((i: { kind: string }) => i.kind === 'whatsapp')).toEqual([]);
  });

  it('checks the number, finds the business account by itself, and lets the app receive updates', async () => {
    const res = await connect(owner, '10000 00001', 'token-a');
    expect(res.status).toBe(201);
    connectionId = res.body.data.id;
    verifyToken = res.body.data.webhookVerifyToken;
    expect(res.body.data).toMatchObject({
      config: { phoneNumberId: PHONE_A, wabaId: WABA_A },
      health: { displayPhoneNumber: '+91 98250 00001', verifiedName: 'Glow Studio', canSend: 'AVAILABLE', wabaId: WABA_A, problems: [] },
      webhookUrl: expect.stringMatching(new RegExp(`/api/v1/webhooks/whatsapp/${connectionId}$`)),
      lastError: null,
    });
    expect(verifyToken).toMatch(/^\S{20,}$/);
    await settleBackground();
    expect(meta.subscribed.has(WABA_A)).toBe(true);
  });

  it('sends every switched-on message to WhatsApp for approval, in the form and category Meta expects', async () => {
    const active = await activeWhatsAppTemplates(t.orgId);
    expect(active.length).toBeGreaterThan(3);
    const submitted = submittedFor(WABA_A);
    expect(submitted.map((s) => s.name.replace(/_[0-9a-f]{8}$/, '')).sort()).toEqual(active.map((a) => `salonos_${a.eventType}`).sort());
    for (const a of active) {
      const s = submitted.find((x) => x.name.startsWith(`salonos_${a.eventType}_`))!;
      const draft = buildMetaTemplate(a.body);
      expect(s).toMatchObject({ language: 'en', category: WHATSAPP_TEMPLATE_CATEGORY[a.eventType as NotificationEventType], text: draft.text, status: 'PENDING' });
      expect(s.examples).toHaveLength(draft.params.length);
      expect(s.examples.every((e) => e.trim().length > 0)).toBe(true);
    }
    // The thank-you message starts switched off, so it is not submitted.
    expect(submittedFor(WABA_A, 'visit_thank_you')).toEqual([]);

    const list = await owner.get('/integrations');
    expect(list.body.data.items.find((i: { id: string }) => i.id === connectionId).whatsappTemplates).toEqual({ pending: active.length });
    const o = await overview();
    expect(o.channels.whatsapp).toBe('ready');
    expect(itemOf(o, 'appointment_confirmation').whatsappTemplate).toEqual({ status: 'pending', reason: null, usingEarlierWording: false });
  });
});

describe('sending with the approved wording', () => {
  let first: { appointmentId: string; notificationId: string };

  it('holds a booking confirmation while WhatsApp reviews the wording, without using up an attempt', async () => {
    first = await bookAndFindWhatsApp(t, meera, service, staff, '10:00');
    expect(await deliver(first.notificationId)).toBe('skipped');
    const row = await notification(first.notificationId);
    expect(row).toMatchObject({ status: 'queued', attempts: 0, lastError: null, statusReason: expect.stringContaining('Waiting for WhatsApp to approve') });
    expect(row.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 60_000);
    expect(meta.sent).toEqual([]);
  });

  it('sends it once WhatsApp approves, with the values in the order of the wording', async () => {
    // Everything is approved except the cancellation, which the next test has WhatsApp reject.
    review(WABA_A, 'APPROVED', (x) => !x.name.startsWith('salonos_appointment_cancellation_'));
    const check = await owner.post(`/integrations/${connectionId}/check`);
    expect(check.status).toBe(200);
    expect(check.body.data).toMatchObject({ ok: true, detail: 'Connected: sending as +91 98250 00001 (Glow Studio).' });
    expect(check.body.data.templates).toMatchObject({ submitted: 0, pending: 1, approved: submittedFor(WABA_A).length - 1 });

    expect(await deliver(first.notificationId)).toBe('sent');
    const row = await notification(first.notificationId);
    const approved = await withSystem((tx) => tx.selectFrom('whatsappTemplates').selectAll().where('organizationId', '=', t.orgId).where('eventType', '=', 'appointment_confirmation').executeTakeFirstOrThrow());
    const params = approved.params as string[];
    const variables = row.templateVariables as Record<string, unknown>;
    expect(meta.sent).toHaveLength(1);
    expect(meta.sent[0]).toEqual({
      phoneNumberId: PHONE_A,
      body: {
        messaging_product: 'whatsapp',
        to: '919876543210',
        type: 'template',
        template: { name: approved.name, language: { code: 'en' }, components: [{ type: 'body', parameters: params.map((p) => ({ type: 'text', text: cleanParam(variables[p]) })) }] },
      },
    });
    expect(params[0]).toBe('customerName');
    expect(meta.sent[0]!.body.template!.components[0]!.parameters[0]!.text).toMatch(/^Meera/);
    expect(row).toMatchObject({ status: 'sent', provider: 'meta_cloud', providerMessageId: 'wamid.1', statusReason: null });
    expect(itemOf(await overview(), 'appointment_confirmation').whatsappTemplate.status).toBe('approved');
  });

  it('fails a message whose wording WhatsApp rejected, saying why and what to do', async () => {
    review(WABA_A, 'REJECTED', (x) => x.name.startsWith('salonos_appointment_cancellation_'), 'PROMOTIONAL');
    await owner.post(`/integrations/${connectionId}/check`);
    expect(itemOf(await overview(), 'appointment_cancellation').whatsappTemplate).toMatchObject({ status: 'rejected', reason: expect.stringContaining('promotional') });

    const cancelled = await owner.post(`/appointments/${first.appointmentId}/status`).send({ status: 'cancelled', reason: 'Customer called' });
    expect(cancelled.status).toBe(200);
    const row = await withSystem((tx) => tx.selectFrom('notifications').select('id').where('sourceId', '=', first.appointmentId).where('channel', '=', 'whatsapp').where('eventType', '=', 'appointment_cancellation').executeTakeFirstOrThrow());
    expect(await deliver(row.id)).toBe('failed');
    const failed = await notification(row.id);
    expect(failed.lastError).toContain('WhatsApp has not approved');
    expect(failed.lastError).toContain('promotional');
    expect(failed.lastError).toContain('Message templates');
    expect(meta.sent).toHaveLength(1);
  });

  it('lets a test go out as plain text while the wording is not approved, and says it may not arrive', async () => {
    const res = await owner.post('/notification-automations/test').send({ eventType: 'appointment_cancellation', channel: 'whatsapp', to: '98765 00000' });
    expect(res.status).toBe(200);
    expect(await deliver(res.body.data.id)).toBe('sent');
    expect(meta.sent.at(-1)).toMatchObject({ phoneNumberId: PHONE_A, body: { type: 'text', to: '919876500000' } });
    expect((await notification(res.body.data.id)).statusReason).toContain('24 hours');
  });

  it('sends edited wording for approval, and keeps using the approved wording until WhatsApp approves the new one', async () => {
    const templates = (await owner.get('/notification-templates')).body.data as Array<{ id: string; eventType: string; channel: string; body: string; whatsappApproval: { status: string } | null }>;
    const confirmation = templates.find((x) => x.eventType === 'appointment_confirmation' && x.channel === 'whatsapp')!;
    expect(confirmation.whatsappApproval).toMatchObject({ status: 'approved' });
    const oldName = submittedFor(WABA_A, 'appointment_confirmation')[0]!.name;

    const edit = await owner.put(`/notification-templates/${confirmation.id}`).send({ body: 'Hello {{customerName}}, you are booked at {{salonName}} for {{services}} on {{date}} at {{time}}. See you soon!', isActive: true });
    expect(edit.status).toBe(200);
    await settleBackground();
    const versions = submittedFor(WABA_A, 'appointment_confirmation');
    expect(versions).toHaveLength(2);
    expect(versions[1]!.text).toBe('Hello {{1}}, you are booked at {{2}} for {{3}} on {{4}} at {{5}}. See you soon!');
    expect(versions[1]!.examples).toEqual(['Meera', 'Glow Salon', 'Hair Spa', 'Sat, 15 October', '5:00 PM']);
    expect(itemOf(await overview(), 'appointment_confirmation').whatsappTemplate).toEqual({ status: 'pending', reason: null, usingEarlierWording: true });

    const next = await bookAndFindWhatsApp(t, meera, service, staff, '13:00');
    expect(await deliver(next.notificationId)).toBe('sent');
    expect(meta.sent.at(-1)!.body.template!.name).toBe(oldName);
  });

  it('switching a message on sends its wording for approval straight away, as Marketing when it promotes', async () => {
    expect((await owner.put('/notification-automations/visit_thank_you').send({ whatsapp: true })).status).toBe(200);
    await settleBackground();
    expect(submittedFor(WABA_A, 'visit_thank_you')).toEqual([expect.objectContaining({ category: 'MARKETING', status: 'PENDING' })]);
  });
});

describe('delivery ticks and approvals at the salon’s own webhook address', () => {
  it('answers Meta’s verification only with this connection’s verify token', async () => {
    const ok = await api().get(`/api/v1/webhooks/whatsapp/${connectionId}`).query({ 'hub.mode': 'subscribe', 'hub.verify_token': verifyToken, 'hub.challenge': '8812' });
    expect(ok.status).toBe(200);
    expect(ok.text).toBe('8812');
    expect((await api().get(`/api/v1/webhooks/whatsapp/${connectionId}`).query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'guess', 'hub.challenge': '1' })).status).toBe(403);
    expect((await api().get(`/api/v1/webhooks/whatsapp/${randomUUID()}`).query({ 'hub.mode': 'subscribe', 'hub.verify_token': verifyToken, 'hub.challenge': '1' })).status).toBe(403);
    expect((await api().get('/api/v1/webhooks/whatsapp/not-an-id').query({ 'hub.mode': 'subscribe', 'hub.verify_token': verifyToken, 'hub.challenge': '1' })).status).toBe(404);
  });

  it('ignores receipts until the App secret is saved, then accepts only ones signed with it', async () => {
    expect((await signed(connectionId, receipt(WABA_A, 'wamid.1', 'delivered'), 'app-secret-a')).status).toBe(401);
    const save = await owner.put(`/integrations/${connectionId}`).send({ kind: 'whatsapp', provider: 'meta_cloud', displayName: 'WhatsApp', config: { phoneNumberId: PHONE_A }, secrets: { appSecret: 'app-secret-a' }, status: 'active' });
    expect(save.status).toBe(200);
    expect(save.body.data.secretKeys.sort()).toEqual(['accessToken', 'appSecret']);
    expect(save.body.data.config.wabaId).toBe(WABA_A);
    expect((await signed(connectionId, receipt(WABA_A, 'wamid.1', 'delivered'), 'wrong-secret')).status).toBe(401);

    const res = await signed(connectionId, receipt(WABA_A, 'wamid.1', 'delivered'), 'app-secret-a');
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ received: true, applied: 1 });
    const row = await withSystem((tx) => tx.selectFrom('notifications').select(['status', 'deliveredAt']).where('organizationId', '=', t.orgId).where('providerMessageId', '=', 'wamid.1').executeTakeFirstOrThrow());
    expect(row.status).toBe('delivered');
    expect(row.deliveredAt).toBeTruthy();
  });

  it('turns WhatsApp’s approval of the new wording into the wording that is sent', async () => {
    const newest = submittedFor(WABA_A, 'appointment_confirmation')[1]!;
    review(WABA_A, 'APPROVED', (x) => x.name === newest.name);
    const update = { object: 'whatsapp_business_account', entry: [{ id: WABA_A, changes: [{ field: 'message_template_status_update', value: { event: 'APPROVED', message_template_id: 1, message_template_name: newest.name, message_template_language: 'en', reason: null } }] }] };
    const res = await signed(connectionId, update, 'app-secret-a');
    expect(res.body.data).toEqual({ received: true, applied: 1 });
    expect(itemOf(await overview(), 'appointment_confirmation').whatsappTemplate).toEqual({ status: 'approved', reason: null, usingEarlierWording: false });

    const next = await bookAndFindWhatsApp(t, meera, service, staff, '15:00');
    expect(await deliver(next.notificationId)).toBe('sent');
    expect(meta.sent.at(-1)!.body.template).toMatchObject({ name: newest.name, components: [{ parameters: [{ text: expect.stringMatching(/^Meera/) }, {}, { text: 'Hair Spa' }, {}, {}] }] });
  });

  it('explains a failed delivery in plain words', async () => {
    const failed = { object: 'whatsapp_business_account', entry: [{ id: WABA_A, changes: [{ field: 'messages', value: { statuses: [{ id: `wamid.${meta.sent.length}`, status: 'failed', timestamp: String(Math.floor(Date.now() / 1000)), errors: [{ code: 131026, title: 'Message undeliverable' }] }] } }] }] };
    expect((await signed(connectionId, failed, 'app-secret-a')).body.data.applied).toBe(1);
    const row = await withSystem((tx) => tx.selectFrom('notifications').select(['status', 'lastError']).where('organizationId', '=', t.orgId).where('providerMessageId', '=', `wamid.${meta.sent.length}`).executeTakeFirstOrThrow());
    expect(row).toMatchObject({ status: 'failed', lastError: expect.stringContaining('may not use WhatsApp') });
  });
});

describe('a brand-new salon: two values pasted, and WhatsApp messages go out', () => {
  let u: Tenant;
  let uConnection: string;

  it('goes from sign-up to a sent booking confirmation with nothing else to set up', async () => {
    meta.phones.set(PHONE_B, { token: 'token-b', wabaId: WABA_B, display: '+91 97120 00002', name: 'Shine Salon', canSend: 'AVAILABLE', errors: [] });
    u = await createTenant('wanew');
    const uOwner = authed(u.owner.token);
    const res = await connect(uOwner, PHONE_B, 'token-b');
    expect(res.status).toBe(201);
    uConnection = res.body.data.id;
    await settleBackground();
    expect(submittedFor(WABA_B).length).toBe((await activeWhatsAppTemplates(u.orgId)).length);

    // Meta approves later; the worker's regular WhatsApp job picks that up.
    review(WABA_B, 'APPROVED');
    const job = await syncAllWhatsApp();
    expect(job.salons).toBeGreaterThanOrEqual(2);
    expect(itemOf(await overview(uOwner), 'appointment_confirmation').whatsappTemplate.status).toBe('approved');

    const uService = await createService(u, { name: 'Facial', code: 'FAC', price: 90000, durationMinutes: 45 });
    const uStaff = await createStaff(u, 'Anita Rao', 'E001', [uService]);
    const uCustomer = await createCustomer(u, 'Kavya Mehta', '9812345678');
    const booking = await bookAndFindWhatsApp(u, uCustomer, uService, uStaff, '11:00');
    expect(await deliver(booking.notificationId)).toBe('sent');
    expect(meta.sent.at(-1)).toMatchObject({ phoneNumberId: PHONE_B, body: { to: '919812345678', type: 'template', template: { name: expect.stringMatching(/^salonos_appointment_confirmation_/) } } });
  });

  it('keeps each salon’s approvals and receipts to itself', async () => {
    const rows = await withSystem((tx) => tx.selectFrom('whatsappTemplates').select(['organizationId', 'wabaId']).where('organizationId', 'in', [t.orgId, u.orgId]).execute());
    expect(rows.filter((r) => r.organizationId === t.orgId).every((r) => r.wabaId === WABA_A)).toBe(true);
    expect(rows.filter((r) => r.organizationId === u.orgId).every((r) => r.wabaId === WABA_B)).toBe(true);

    // Salon B's own address, correctly signed with salon B's secret, cannot touch salon A's message.
    await authed(u.owner.token).put(`/integrations/${uConnection}`).send({ kind: 'whatsapp', provider: 'meta_cloud', displayName: 'WhatsApp', config: { phoneNumberId: PHONE_B }, secrets: { appSecret: 'app-secret-b' }, status: 'active' });
    const res = await signed(uConnection, receipt(WABA_A, 'wamid.1', 'read'), 'app-secret-b');
    expect(res.body.data.applied).toBe(0);
    const row = await withSystem((tx) => tx.selectFrom('notifications').select('status').where('organizationId', '=', t.orgId).where('providerMessageId', '=', 'wamid.1').executeTakeFirstOrThrow());
    expect(row.status).toBe('delivered');
    // Nor can salon A's secret be used at salon B's address.
    expect((await signed(uConnection, receipt(WABA_B, 'wamid.1', 'read'), 'app-secret-a')).status).toBe(401);
  });
});

describe('when Meta cannot be reached while a salon connects', () => {
  it('saves the connection, does not keep asking Meta, and catches up by itself later', async () => {
    const PHONE_D = '1000000004';
    const WABA_D = '2000000004';
    meta.phones.set(PHONE_D, { token: 'token-d', wabaId: WABA_D, display: '+91 90990 00004', name: 'Later Salon', canSend: 'AVAILABLE', errors: [] });
    const d = await createTenant('wadown');
    const dOwner = authed(d.owner.token);

    // A port nobody listens on: the connection is refused, as when Meta or the network is down.
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const deadUrl = `http://127.0.0.1:${(closed.address() as AddressInfo).port}`;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    const liveUrl = env.WHATSAPP_GRAPH_URL;
    env.WHATSAPP_GRAPH_URL = deadUrl;
    const res = await connect(dOwner, PHONE_D, 'token-d');
    await settleBackground();
    env.WHATSAPP_GRAPH_URL = liveUrl;
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ health: null, lastError: expect.stringContaining('could not be reached') });
    // Not shown as working while it has not been checked.
    expect(await overview(dOwner)).toMatchObject({ channels: { whatsapp: 'needs_attention' }, whatsappIssue: expect.stringContaining('could not be reached') });

    // Tried moments ago: the regular job leaves it alone for a while.
    const before = meta.calls.length;
    await syncAllWhatsApp();
    expect(meta.calls.slice(before).filter((c) => c.includes(PHONE_D) || c.includes(WABA_D))).toEqual([]);

    // Half an hour later it is checked again, and everything that was skipped happens.
    await withSystem((tx) => tx.updateTable('organizationIntegrations').set({ lastSyncAt: new Date(Date.now() - 31 * 60 * 1000) }).where('id', '=', res.body.data.id).execute());
    await syncAllWhatsApp();
    const list = (await dOwner.get('/integrations')).body.data.items.find((i: { id: string }) => i.id === res.body.data.id);
    expect(list).toMatchObject({ lastError: null, health: { canSend: 'AVAILABLE', wabaId: WABA_D }, config: { wabaId: WABA_D } });
    expect(submittedFor(WABA_D).length).toBe((await activeWhatsAppTemplates(d.orgId)).length);
    expect(await overview(dOwner)).toMatchObject({ channels: { whatsapp: 'ready' }, whatsappIssue: null });
  });

  it('shows a token that stopped working (for example a temporary one) as needing attention', async () => {
    meta.phones.get(PHONE_A)!.token = 'token-a-rotated';
    const check = await owner.post(`/integrations/${connectionId}/check`);
    expect(check.body.data).toMatchObject({ ok: false, detail: expect.stringContaining('access token') });
    expect(await overview()).toMatchObject({ channels: { whatsapp: 'needs_attention' }, whatsappIssue: expect.stringContaining('access token') });
    meta.phones.get(PHONE_A)!.token = 'token-a';
    expect((await owner.post(`/integrations/${connectionId}/check`)).body.data.ok).toBe(true);
    expect(await overview()).toMatchObject({ channels: { whatsapp: 'ready' }, whatsappIssue: null });
  });
});

describe('an account WhatsApp is blocking', () => {
  it('is saved with the reasons and what to do, instead of messages silently not arriving', async () => {
    meta.phones.set(PHONE_C, {
      token: 'token-c',
      wabaId: WABA_C,
      display: '+91 99090 00003',
      name: 'Blocked Salon',
      canSend: 'BLOCKED',
      errors: [
        { error_code: 141006, error_description: 'There is an error with the payment method.' },
        { error_code: 141010, error_description: 'The Business has not passed business verification.' },
      ],
    });
    const b = await createTenant('wablock');
    const bOwner = authed(b.owner.token);
    const res = await connect(bOwner, PHONE_C, 'token-c');
    expect(res.status).toBe(201);
    expect(res.body.data.lastError).toContain('payment method');
    expect(res.body.data.health.canSend).toBe('BLOCKED');
    expect(res.body.data.health.problems).toEqual([
      expect.objectContaining({ code: 141006, fix: expect.stringContaining('Payment settings') }),
      expect.objectContaining({ code: 141010, fix: expect.stringContaining('business verification') }),
    ]);
    await settleBackground();

    const o = await overview(bOwner);
    expect(o.channels.whatsapp).toBe('needs_attention');
    expect(o.whatsappHealth.problems).toHaveLength(2);
    const check = await bOwner.post(`/integrations/${res.body.data.id}/check`);
    expect(check.body.data).toMatchObject({ ok: false, detail: expect.stringContaining('not delivering') });
  });
});
