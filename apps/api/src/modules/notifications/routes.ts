import {
  campaignSchema,
  NOTIFICATION_EVENT_LABELS,
  notificationListQuery,
  renderTemplate,
  SAMPLE_TEMPLATE_VALUES,
  segmentFilterSchema,
  TEMPLATE_VARIABLES,
  templateUpdateSchema,
  type NotificationEventType,
  type NotificationLogItem,
} from '@salon/shared';
import { createHmac } from 'node:crypto';
import { sql } from 'kysely';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { audit } from '../../core/audit.js';
import { nonEmpty, requireOrgId, type AuthContext } from '../../core/auth-context.js';
import { safeEqual } from '../../core/crypto.js';
import { AppError, notFound } from '../../core/errors.js';
import { createRouter, paged } from '../../core/router.js';
import { localDateConditions } from '../../core/sql.js';
import { loadSettings } from '../../core/validation.js';
import { canSeeContact, customerInBranches, customerScope, customerSearchCondition } from '../customers/service.js';
import { cancelCampaign, countRecipients, launchCampaign } from './campaigns.js';
import { explainMetaError } from '../../integrations/whatsapp/meta.js';
import { applyDeliveryStatus } from './dispatcher.js';
import { availableChannels } from './outbox.js';
import { ensureDefaultTemplates } from './templates.js';
import { applyTemplateStatusUpdate, loadWhatsAppConnectionById, syncWhatsAppTemplatesSoon, whatsappTemplateStates } from './whatsapp.js';

// ───────────── Templates ─────────────
const templates = createRouter('/notification-templates', 'Notifications');

templates.get('/', { summary: 'Message templates for every event and channel', permissions: ['notifications.view', 'notifications.manage'] }, async ({ tx, auth }) =>
  tx(async (t) => {
    await ensureDefaultTemplates(t, requireOrgId(auth));
    const rows = await t.selectFrom('notificationTemplates').selectAll().where('organizationId', '=', requireOrgId(auth)).orderBy('eventType').orderBy('channel').execute();
    const whatsapp = await whatsappTemplateStates(t, requireOrgId(auth));
    return rows.map((r) => ({
      /** WhatsApp only: whether WhatsApp approved this wording (it is submitted automatically). */
      whatsappApproval: r.channel === 'whatsapp' ? (whatsapp.get(r.eventType) ?? null) : null,
      id: r.id,
      eventType: r.eventType,
      eventLabel: NOTIFICATION_EVENT_LABELS[r.eventType as NotificationEventType] ?? r.eventType,
      channel: r.channel,
      name: r.name,
      subject: r.subject,
      body: r.body,
      isActive: r.isActive,
      providerTemplateName: r.providerTemplateName,
      variables: TEMPLATE_VARIABLES[r.eventType as NotificationEventType] ?? [],
    }));
  }),
);

/**
 * Messages a login may see: those of their branches, and salon-wide ones (offers, birthdays). For logins limited to
 * some branches, salon-wide messages only to customers of those branches. Needs notifications as n, customers as c.
 */
function visibleMessages(auth: AuthContext) {
  const scope = customerScope(auth);
  const mine = sql<boolean>`n.branch_id = any(${nonEmpty(auth.branchIds)}::uuid[])`;
  return scope ? sql<boolean>`(${mine} or (n.branch_id is null and c.id is not null and ${customerInBranches(scope)}))` : sql<boolean>`(n.branch_id is null or ${mine})`;
}

function checkPlaceholders(eventType: NotificationEventType, ...texts: Array<string | null | undefined>): string[] {
  const allowed = new Set(TEMPLATE_VARIABLES[eventType]);
  const unknown = new Set<string>();
  for (const text of texts) for (const m of (text ?? '').matchAll(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g)) if (!allowed.has(m[1]!)) unknown.add(m[1]!);
  return [...unknown];
}

templates.put('/:id', { summary: 'Edit a message template (new WhatsApp wording is sent for approval automatically)', permissions: ['notifications.manage'], body: templateUpdateSchema }, async ({ tx, auth, params, body }) => {
  const saved = await tx(async (t) => {
    const orgId = requireOrgId(auth);
    const before = await t.selectFrom('notificationTemplates').selectAll().where('organizationId', '=', orgId).where('id', '=', params.id!).executeTakeFirst();
    if (!before) throw notFound('Template');
    const unknown = checkPlaceholders(before.eventType as NotificationEventType, body.body, body.subject);
    if (unknown.length) {
      throw new AppError(400, 'VALIDATION_ERROR', `These placeholders are not available for this message: ${unknown.map((u) => `{{${u}}}`).join(', ')}.`, { issues: [{ path: 'body', message: 'Unknown placeholder' }], allowed: TEMPLATE_VARIABLES[before.eventType as NotificationEventType] });
    }
    const after = await t.updateTable('notificationTemplates').set({ subject: body.subject, body: body.body, isActive: body.isActive, providerTemplateName: body.providerTemplateName }).where('id', '=', before.id).returningAll().executeTakeFirstOrThrow();
    await audit(t, auth, { action: 'template.updated', entityType: 'notification_template', entityId: before.id, summary: `Template "${before.name}" (${before.channel}) updated`, before, after });
    return after;
  });
  // Saved: send the new wording to WhatsApp for approval (the earlier approved wording keeps being used meanwhile).
  if (saved.channel === 'whatsapp') syncWhatsAppTemplatesSoon(saved.organizationId);
  return saved;
});

templates.post('/preview', { summary: 'Preview a template with sample data', permissions: ['notifications.manage'], body: z.object({ eventType: z.string(), body: z.string().max(4000), subject: z.string().max(200).nullish() }), status: 200 }, async ({ body }) => ({
  body: renderTemplate(body.body, SAMPLE_TEMPLATE_VALUES),
  subject: body.subject ? renderTemplate(body.subject, SAMPLE_TEMPLATE_VALUES) : null,
  unknownPlaceholders: checkPlaceholders(body.eventType as NotificationEventType, body.body, body.subject),
}));

// ───────────── Delivery log ─────────────
const logs = createRouter('/notifications', 'Notifications');

logs.get('/', { summary: 'Delivery log (sent, delivered, read, failed)', permissions: ['notifications.view'], query: notificationListQuery }, async ({ tx, auth, query }) =>
  tx(async (t) => {
    const orgId = requireOrgId(auth);
    const settings = await loadSettings(t, orgId);
    const visible = canSeeContact(auth, settings);
    let base = t
      .selectFrom('notifications as n')
      .leftJoin('customers as c', 'c.id', 'n.customerId')
      .leftJoin('staff as st', 'st.id', 'n.staffId')
      .innerJoin('organizations as o', 'o.id', 'n.organizationId')
      .where('n.organizationId', '=', orgId)
      .where(visibleMessages(auth));
    if (query.status.length) base = base.where('n.status', 'in', query.status);
    if (query.channel) base = base.where('n.channel', '=', query.channel);
    if (query.eventType) base = base.where('n.eventType', '=', query.eventType);
    if (query.customerId) base = base.where('n.customerId', '=', query.customerId);
    for (const cond of localDateConditions('n.created_at', 'o.timezone', query.from, query.to)) base = base.where(cond);
    if (query.search) base = base.where(customerSearchCondition(query.search));
    const { n } = await base.select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirstOrThrow();
    const rows = await base
      .select(['n.id', 'n.createdAt', 'n.eventType', 'n.category', 'n.channel', 'n.recipient', 'n.customerId', 'c.fullName as customerName', 'st.displayName as staffName', 'n.status', 'n.statusReason', 'n.attempts', 'n.scheduledFor', 'n.sentAt', 'n.deliveredAt', 'n.readAt', 'n.lastError', 'n.provider', 'n.body'])
      .orderBy('n.createdAt', 'desc')
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize)
      .execute();
    const items: NotificationLogItem[] = rows.map((r) => ({
      id: r.id,
      createdAt: r.createdAt.toISOString(),
      eventType: r.eventType,
      category: r.category as NotificationLogItem['category'],
      channel: r.channel as NotificationLogItem['channel'],
      recipient: visible ? r.recipient : '••••••',
      customerId: r.customerId,
      // Messages to a team member (new booking) show who on the team received them.
      customerName: r.customerName ?? (r.staffName ? `${r.staffName} (team)` : null),
      status: r.status as NotificationLogItem['status'],
      statusReason: r.statusReason,
      attempts: r.attempts,
      scheduledFor: r.scheduledFor.toISOString(),
      sentAt: r.sentAt?.toISOString() ?? null,
      deliveredAt: r.deliveredAt?.toISOString() ?? null,
      readAt: r.readAt?.toISOString() ?? null,
      lastError: r.lastError,
      provider: r.provider,
      body: r.body,
    }));
    return paged(items, n, query.page, query.pageSize);
  }),
);

logs.get('/summary', { summary: 'Delivery counts for the last 7 days and connected channels', permissions: ['notifications.view'] }, async ({ tx, auth }) =>
  tx(async (t) => {
    const orgId = requireOrgId(auth);
    const rows = await t
      .selectFrom('notifications as n')
      .leftJoin('customers as c', 'c.id', 'n.customerId')
      .select(['n.status', (eb) => eb.fn.countAll<number>().as('n')])
      .where('n.organizationId', '=', orgId)
      .where(visibleMessages(auth))
      .where('n.createdAt', '>', sql<Date>`now() - interval '7 days'`)
      .groupBy('n.status')
      .execute();
    const channels = await availableChannels(t, orgId);
    return { last7Days: Object.fromEntries(rows.map((r) => [r.status, Number(r.n)])), connectedChannels: [...channels], mode: env.NOTIFICATIONS_MODE };
  }),
);

logs.post('/:id/retry', { summary: 'Try a failed message again', permissions: ['notifications.manage'], status: 200 }, async ({ tx, auth, params }) =>
  tx(async (t) => {
    const row = await t
      .updateTable('notifications')
      .set({ status: 'queued', attempts: 0, nextAttemptAt: new Date(), failedAt: null, statusReason: 'Retry requested', lastError: null })
      .where('organizationId', '=', requireOrgId(auth))
      .where('id', '=', params.id!)
      .where('status', '=', 'failed')
      .returning('id')
      .executeTakeFirst();
    if (!row) throw new AppError(409, 'CONFLICT', 'Only failed messages can be retried.');
    return { id: row.id, status: 'queued' };
  }),
);

logs.post('/:id/cancel', { summary: 'Stop a message that has not been sent yet', permissions: ['notifications.manage'], status: 200 }, async ({ tx, auth, params }) =>
  tx(async (t) => {
    const row = await t
      .updateTable('notifications')
      .set({ status: 'cancelled', statusReason: 'Cancelled by a team member' })
      .where('organizationId', '=', requireOrgId(auth))
      .where('id', '=', params.id!)
      .where('status', '=', 'queued')
      .returning('id')
      .executeTakeFirst();
    if (!row) throw new AppError(409, 'CONFLICT', 'Only messages waiting to be sent can be cancelled.');
    return { id: row.id, status: 'cancelled' };
  }),
);

// ───────────── Campaigns ─────────────
const campaigns = createRouter('/campaigns', 'Notifications');

campaigns.get('/', { summary: 'Campaigns with delivery results', permissions: ['campaigns.manage', 'notifications.view'] }, async ({ tx, auth }) =>
  tx(async (t) => {
    const orgId = requireOrgId(auth);
    const rows = await t.selectFrom('campaigns').selectAll().where('organizationId', '=', orgId).orderBy('createdAt', 'desc').limit(200).execute();
    const stats = rows.length
      ? await t.selectFrom('notifications').select(['campaignId', 'status', (eb) => eb.fn.countAll<number>().as('n')]).where('campaignId', 'in', rows.map((r) => r.id)).groupBy(['campaignId', 'status']).execute()
      : [];
    return rows.map((c) => ({ ...c, results: Object.fromEntries(stats.filter((s) => s.campaignId === c.id).map((s) => [s.status, Number(s.n)])) }));
  }),
);

campaigns.post('/', { summary: 'Create a campaign for a customer segment', permissions: ['campaigns.manage'], body: campaignSchema }, async ({ tx, auth, body }) =>
  tx(async (t) => {
    const orgId = requireOrgId(auth);
    const recipients = await countRecipients(t, orgId, body.segmentFilter, body.channel);
    const row = await t
      .insertInto('campaigns')
      .values({ organizationId: orgId, name: body.name, eventType: body.eventType, channel: body.channel, segmentFilter: JSON.stringify(body.segmentFilter), subject: body.subject, body: body.body, status: body.scheduledAt ? 'scheduled' : 'draft', scheduledAt: body.scheduledAt ? new Date(body.scheduledAt) : null, recipientsCount: recipients, createdBy: auth.userId })
      .returningAll()
      .executeTakeFirstOrThrow();
    await audit(t, auth, { action: 'campaign.created', entityType: 'campaign', entityId: row.id, summary: `Campaign "${body.name}" created for ${recipients} customers` });
    return row;
  }),
);

campaigns.post('/audience', { summary: 'How many customers would receive a message on a channel?', permissions: ['campaigns.manage'], body: z.object({ channel: z.enum(['whatsapp', 'email', 'sms']), segmentFilter: segmentFilterSchema }), status: 200 }, async ({ tx, auth, body }) =>
  tx(async (t) => ({ recipients: await countRecipients(t, requireOrgId(auth), body.segmentFilter, body.channel) })),
);

campaigns.post('/:id/send', { summary: 'Send a campaign now', permissions: ['campaigns.manage'], status: 200 }, async ({ tx, auth, params }) =>
  tx(async (t) => ({ queued: await launchCampaign(t, auth, params.id!) })),
);

campaigns.post('/:id/cancel', { summary: 'Cancel a campaign and its unsent messages', permissions: ['campaigns.manage'], status: 204 }, async ({ tx, auth, params }) =>
  tx(async (t) => {
    await cancelCampaign(t, auth, params.id!);
    return undefined;
  }),
);

// ───────────── Provider webhooks (public, signature-verified) ─────────────
const webhooks = createRouter('/webhooks', 'Webhooks');

webhooks.get('/whatsapp', { summary: 'WhatsApp webhook verification handshake', auth: 'public', status: 200 }, async ({ req, res }) => {
  const mode = req.query['hub.mode'];
  const token = String(req.query['hub.verify_token'] ?? '');
  if (mode === 'subscribe' && env.WHATSAPP_WEBHOOK_VERIFY_TOKEN && safeEqual(token, env.WHATSAPP_WEBHOOK_VERIFY_TOKEN)) {
    res.status(200).type('text/plain').send(String(req.query['hub.challenge'] ?? ''));
    return undefined;
  }
  throw new AppError(403, 'FORBIDDEN', 'Verification failed.');
});

webhooks.post('/whatsapp', { summary: 'WhatsApp delivery receipts (sent, delivered, read, failed)', auth: 'public', status: 200 }, async ({ req }) => {
  if (!validSignature(req, env.WHATSAPP_APP_SECRET)) throw new AppError(401, 'UNAUTHENTICATED', 'Invalid signature.');
  return processWhatsAppWebhook(req.body as WhatsAppWebhook);
});

// One address per salon's WhatsApp connection: each salon's Meta app signs with its own App secret, and the salon types
// the connection's verify token into Meta. Nothing about one salon can be changed through another salon's address.
webhooks.get('/whatsapp/:connectionId', { summary: 'WhatsApp webhook verification handshake for one salon', auth: 'public', status: 200 }, async ({ req, res, params }) => {
  const conn = await loadWhatsAppConnectionById(params.connectionId!).catch(() => null);
  const token = String(req.query['hub.verify_token'] ?? '');
  if (req.query['hub.mode'] === 'subscribe' && conn?.webhookSecret && safeEqual(token, conn.webhookSecret)) {
    res.status(200).type('text/plain').send(String(req.query['hub.challenge'] ?? ''));
    return undefined;
  }
  throw new AppError(403, 'FORBIDDEN', 'Verification failed.');
});

webhooks.post('/whatsapp/:connectionId', { summary: 'WhatsApp delivery receipts and approval updates for one salon', auth: 'public', status: 200 }, async ({ req, params }) => {
  const conn = await loadWhatsAppConnectionById(params.connectionId!).catch(() => null);
  if (!conn || !validSignature(req, conn.appSecret)) throw new AppError(401, 'UNAUTHENTICATED', 'Invalid signature.');
  return processWhatsAppWebhook(req.body as WhatsAppWebhook, conn.organizationId);
});

function validSignature(req: { get(name: string): string | undefined }, secret: string | null | undefined): boolean {
  const raw = (req as unknown as { rawBody?: Buffer }).rawBody;
  const signature = req.get('x-hub-signature-256') ?? '';
  return !!secret && !!raw && safeEqual(signature, `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`);
}

interface WhatsAppWebhook {
  entry?: Array<{
    id?: string;
    changes?: Array<{
      field?: string;
      value?: {
        statuses?: Array<{ id: string; status: string; timestamp?: string; errors?: Array<{ code?: number; title?: string; message?: string; error_data?: { details?: string } }> }>;
        event?: string;
        message_template_name?: string;
        message_template_language?: string;
        reason?: string | null;
      };
    }>;
  }>;
}

async function processWhatsAppWebhook(payload: WhatsAppWebhook, orgId?: string): Promise<{ received: true; applied: number }> {
  let applied = 0;
  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value;
      for (const s of value?.statuses ?? []) {
        if (!['sent', 'delivered', 'read', 'failed'].includes(s.status)) continue;
        const e = s.errors?.[0];
        const error = e ? (e.code ? explainMetaError(e.code, null, [e.title, e.message, e.error_data?.details].filter(Boolean).join(' — ')).message : (e.title ?? e.message)) : undefined;
        const ok = await applyDeliveryStatus({ provider: 'meta_cloud', providerMessageId: s.id, status: s.status as 'sent' | 'delivered' | 'read' | 'failed', at: s.timestamp ? new Date(Number(s.timestamp) * 1000) : new Date(), error, orgId });
        if (ok) applied += 1;
      }
      if (change.field === 'message_template_status_update' && entry.id && value?.event && value.message_template_name) {
        applied += await applyTemplateStatusUpdate({ wabaId: entry.id, name: value.message_template_name, language: value.message_template_language ?? null, event: value.event, reason: value.reason ?? null, orgId });
      }
    }
  }
  return { received: true, applied };
}

export const templateRoutes = templates;
export const notificationRoutes = logs;
export const campaignRoutes = campaigns;
export const webhookRoutes = webhooks;
