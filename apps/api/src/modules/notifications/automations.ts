import {
  AUTOMATIONS,
  automationTestSchema,
  automationUpdateSchema,
  NOTIFICATION_CHANNELS,
  NOTIFICATION_EVENT_CATEGORY,
  NOTIFICATION_EVENT_LABELS,
  normalizePhone,
  renderTemplate,
  SAMPLE_TEMPLATE_VALUES,
  buildMetaTemplate,
  type AutomationItem,
  type AutomationOverview,
  type ChannelReadiness,
  type NotificationChannel,
  type NotificationEventType,
  type WhatsAppHealth,
} from '@salon/shared';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { audit } from '../../core/audit.js';
import { requireOrgId } from '../../core/auth-context.js';
import { AppError, notFound } from '../../core/errors.js';
import { createRouter } from '../../core/router.js';
import { availableChannels } from './outbox.js';
import { ensureDefaultTemplates } from './templates.js';
import { syncWhatsAppTemplatesSoon, whatsappTemplateStates } from './whatsapp.js';

// One screen for every automatic message: which ones are on, on which channels, how they have been doing, and a way to try
// each one on your own phone. A channel switch is the message template's `isActive`, the same switch the outbox honours.

const r = createRouter('/notification-automations', 'Notifications');
const TEST_LIMIT_PER_HOUR = 10;

r.get('/', { summary: 'Every automatic message with its channels, recent results and connection status', permissions: ['notifications.view', 'notifications.manage'] }, async ({ tx, auth }) =>
  tx(async (t): Promise<AutomationOverview> => {
    const orgId = requireOrgId(auth);
    await ensureDefaultTemplates(t, orgId);
    const [templates, stats, connected, approvals, whatsappConnection] = await Promise.all([
      t.selectFrom('notificationTemplates').select(['id', 'eventType', 'channel', 'body', 'isActive', 'providerTemplateName']).where('organizationId', '=', orgId).execute(),
      t
        .selectFrom('notifications')
        .select(['eventType', 'status', (eb) => eb.fn.countAll<number>().as('n')])
        .where('organizationId', '=', orgId)
        .where('createdAt', '>', sql<Date>`now() - interval '7 days'`)
        .groupBy(['eventType', 'status'])
        .execute(),
      availableChannels(t, orgId),
      whatsappTemplateStates(t, orgId),
      t.selectFrom('organizationIntegrations').select(['health', 'lastError']).where('organizationId', '=', orgId).where('kind', '=', 'whatsapp').where('status', '=', 'active').executeTakeFirst(),
    ]);
    const whatsappHealth = (whatsappConnection?.health ?? null) as WhatsAppHealth | null;
    // Any problem with the connection (token refused, Meta unreachable, account blocked) means messages may not arrive.
    const whatsappIssue = whatsappConnection?.lastError ?? null;

    const mode = env.NOTIFICATIONS_MODE === 'live' ? 'live' : env.NOTIFICATIONS_MODE === 'console' ? 'console' : 'disabled';
    const readiness = (channel: NotificationChannel): ChannelReadiness => {
      if (mode === 'console') return 'test_mode';
      if (mode !== 'live' || !connected.has(channel)) return 'not_connected';
      return channel === 'whatsapp' && (whatsappHealth?.canSend === 'BLOCKED' || whatsappIssue) ? 'needs_attention' : 'ready';
    };

    const items: AutomationItem[] = AUTOMATIONS.map((a) => {
      const whatsapp = templates.find((x) => x.eventType === a.eventType && x.channel === 'whatsapp');
      // Exactly what is submitted to Meta automatically (also shown for salons that prefer to manage templates by hand).
      const meta = whatsapp ? buildMetaTemplate(whatsapp.body) : null;
      return {
        eventType: a.eventType,
        label: NOTIFICATION_EVENT_LABELS[a.eventType],
        how: a.how,
        when: a.when,
        buttonAt: a.buttonAt ?? null,
        settings: a.settings ?? null,
        channels: NOTIFICATION_CHANNELS.map((channel) => {
          const row = templates.find((x) => x.eventType === a.eventType && x.channel === channel);
          return { channel, templateId: row?.id ?? null, isActive: row?.isActive ?? false, providerTemplateName: row?.providerTemplateName ?? null };
        }),
        last7Days: Object.fromEntries(stats.filter((s) => s.eventType === a.eventType).map((s) => [s.status, Number(s.n)])),
        whatsappForMeta: meta ? { text: meta.text, examples: meta.params.map((n) => SAMPLE_TEMPLATE_VALUES[n] ?? '-') } : null,
        whatsappTemplate: approvals.get(a.eventType) ?? { status: 'not_connected', reason: null, usingEarlierWording: false },
      };
    });

    return {
      mode,
      channels: { whatsapp: readiness('whatsapp'), email: readiness('email'), sms: readiness('sms') },
      whatsappWebhookPath: '/api/v1/webhooks/whatsapp',
      whatsappHealth: connected.has('whatsapp') ? whatsappHealth : null,
      whatsappIssue: connected.has('whatsapp') && mode === 'live' ? whatsappIssue : null,
      items,
    };
  }),
);

r.put('/:eventType', { summary: 'Switch an automatic message on or off for each channel', permissions: ['notifications.manage'], body: automationUpdateSchema }, async ({ tx, auth, params, body }) => {
  const result = await tx(async (t) => {
    const orgId = requireOrgId(auth);
    const def = AUTOMATIONS.find((a) => a.eventType === params.eventType);
    if (!def) throw notFound('Automatic message');
    await ensureDefaultTemplates(t, orgId);
    const changed: Record<string, { before: boolean; after: boolean }> = {};
    for (const channel of NOTIFICATION_CHANNELS) {
      const wanted = body[channel];
      if (wanted === undefined) continue;
      const row = await t.selectFrom('notificationTemplates').select(['id', 'isActive']).where('organizationId', '=', orgId).where('eventType', '=', def.eventType).where('channel', '=', channel).executeTakeFirstOrThrow();
      if (row.isActive === wanted) continue;
      await t.updateTable('notificationTemplates').set({ isActive: wanted }).where('id', '=', row.id).execute();
      changed[channel] = { before: row.isActive, after: wanted };
    }
    if (Object.keys(changed).length) {
      await audit(t, auth, {
        action: 'automation.updated',
        entityType: 'notification_template',
        entityId: def.eventType,
        summary: `"${NOTIFICATION_EVENT_LABELS[def.eventType]}": ${Object.entries(changed).map(([c, v]) => `${c} ${v.after ? 'on' : 'off'}`).join(', ')}`,
        before: Object.fromEntries(Object.entries(changed).map(([c, v]) => [c, v.before])),
        after: Object.fromEntries(Object.entries(changed).map(([c, v]) => [c, v.after])),
      });
    }
    return { eventType: def.eventType, changed: Object.keys(changed) };
  });
  // A message switched on for WhatsApp needs its wording approved: send it for approval now rather than at the next sync.
  if (body.whatsapp === true && result.changed.includes('whatsapp')) syncWhatsAppTemplatesSoon(requireOrgId(auth));
  return result;
});

/**
 * Sends one message, worded as the template says and filled with sample data, to a number or address the person types.
 * It is queued like any other message, so it travels the same path as real ones (the delivery log shows what happened).
 */
r.post('/test', { summary: 'Send a test of one automatic message to your own phone or email', permissions: ['notifications.manage'], body: automationTestSchema, status: 200 }, async ({ tx, auth, body }) =>
  tx(async (t) => {
    const orgId = requireOrgId(auth);
    const eventType: NotificationEventType = body.eventType;
    if (!AUTOMATIONS.some((a) => a.eventType === eventType)) throw notFound('Automatic message');

    let to: string;
    if (body.channel === 'email') {
      const email = z.email().safeParse(body.to);
      if (!email.success) throw new AppError(400, 'VALIDATION_ERROR', 'Enter a valid email address.', { issues: [{ path: 'to', message: 'Enter a valid email address' }] });
      to = email.data.toLowerCase();
    } else {
      const phone = normalizePhone(body.to);
      if (!phone) throw new AppError(400, 'VALIDATION_ERROR', 'Enter a valid mobile number, for example +91 98765 43210.', { issues: [{ path: 'to', message: 'Enter a valid mobile number' }] });
      to = phone;
    }

    const recent = await t
      .selectFrom('notifications')
      .select((eb) => eb.fn.countAll<number>().as('n'))
      .where('organizationId', '=', orgId)
      .where('sourceType', '=', 'test')
      .where('createdAt', '>', sql<Date>`now() - interval '1 hour'`)
      .executeTakeFirstOrThrow();
    if (Number(recent.n) >= TEST_LIMIT_PER_HOUR) throw new AppError(429, 'RATE_LIMITED', `You have sent ${TEST_LIMIT_PER_HOUR} test messages in the last hour. Please wait a little before sending more.`);

    await ensureDefaultTemplates(t, orgId);
    const template = await t.selectFrom('notificationTemplates').select(['id', 'subject', 'body']).where('organizationId', '=', orgId).where('eventType', '=', eventType).where('channel', '=', body.channel).executeTakeFirst();
    if (!template) throw notFound('Message template');

    const row = await t
      .insertInto('notifications')
      .values({
        organizationId: orgId,
        branchId: null,
        customerId: null,
        eventType,
        category: NOTIFICATION_EVENT_CATEGORY[eventType],
        channel: body.channel,
        recipient: to,
        subject: body.channel === 'email' && template.subject ? renderTemplate(template.subject, SAMPLE_TEMPLATE_VALUES) : null,
        body: renderTemplate(template.body, SAMPLE_TEMPLATE_VALUES),
        templateId: template.id,
        templateVariables: JSON.stringify(SAMPLE_TEMPLATE_VALUES),
        sourceType: 'test',
        sourceId: null,
        dedupeKey: `test:${randomUUID()}`,
        createdBy: auth.userId || null,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await audit(t, auth, { action: 'automation.test_sent', entityType: 'notification', entityId: row.id, summary: `Test of "${NOTIFICATION_EVENT_LABELS[eventType]}" queued on ${body.channel}` });
    return { id: row.id, mode: env.NOTIFICATIONS_MODE };
  }),
);

r.get('/test/:id', { summary: 'What happened to a test message', permissions: ['notifications.manage'] }, async ({ tx, auth, params }) =>
  tx(async (t) => {
    const row = await t
      .selectFrom('notifications')
      .select(['id', 'status', 'statusReason', 'lastError', 'provider', 'sentAt'])
      .where('organizationId', '=', requireOrgId(auth))
      .where('sourceType', '=', 'test')
      .where('id', '=', params.id!)
      .executeTakeFirst();
    if (!row) throw notFound('Test message');
    return { ...row, sentAt: row.sentAt?.toISOString() ?? null };
  }),
);

export const automationRoutes = r;
