import { integrationSchema, SAMPLE_TEMPLATE_VALUES, type IntegrationKind, type WhatsAppHealth } from '@salon/shared';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { audit } from '../../core/audit.js';
import { runInBackground } from '../../core/background.js';
import { checkPhoneNumber, MetaApiError } from '../../integrations/whatsapp/meta.js';
import { checkWhatsAppConnection, loadWhatsAppConnectionById, planWhatsAppSend, syncWhatsAppTemplates } from '../notifications/whatsapp.js';
import { assertBranchAccess, requireOrgId } from '../../core/auth-context.js';
import { decryptSecret, encryptSecret, randomToken } from '../../core/crypto.js';
import { AppError, notFound } from '../../core/errors.js';
import { assertPublicUrl } from '../../core/net.js';
import { createRouter } from '../../core/router.js';
import { withSystem, type Tx } from '../../db/tenant.js';
import { BIOMETRIC_PROVIDERS } from '../../integrations/biometric/providers.js';
import { PAYMENT_GATEWAYS } from '../../integrations/payments/gateway.js';
import { ConsoleProvider, organizationProvider, ProviderError, WhatsAppCloudProvider, type ProviderConfig } from '../../integrations/notifications/providers.js';
import { cleanParam, clearProviderCache } from '../notifications/dispatcher.js';
import { availableChannels } from '../notifications/outbox.js';
import { syncIntegration } from '../attendance/service.js';

const r = createRouter('/integrations', 'Integrations');

type Input = z.output<typeof integrationSchema>;

const PROVIDERS: Record<IntegrationKind, readonly string[]> = {
  whatsapp: ['meta_cloud'],
  email: ['smtp'],
  sms: ['http'],
  biometric: BIOMETRIC_PROVIDERS,
  payment_gateway: PAYMENT_GATEWAYS,
};

const REQUIRED: Record<string, { config: string[]; secrets: string[] }> = {
  'whatsapp:meta_cloud': { config: ['phoneNumberId'], secrets: ['accessToken'] },
  'email:smtp': { config: ['host', 'from'], secrets: [] },
  'sms:http': { config: ['apiUrl'], secrets: ['apiKey'] },
  'biometric:generic_http': { config: ['apiUrl'], secrets: [] },
  'biometric:push_webhook': { config: [], secrets: [] },
};

function issue(path: string, message: string): AppError {
  return new AppError(400, 'VALIDATION_ERROR', message, { issues: [{ path, message }] });
}

async function validate(input: Input, existingSecretKeys: string[] = []): Promise<void> {
  if (!PROVIDERS[input.kind].includes(input.provider)) throw issue('provider', 'This provider is not supported.');
  const need = REQUIRED[`${input.kind}:${input.provider}`];
  for (const key of need?.config ?? []) if (!input.config[key]) throw issue(`config.${key}`, `${key} is required.`);
  for (const key of need?.secrets ?? []) if (!input.secrets?.[key] && !existingSecretKeys.includes(key)) throw issue(`secrets.${key}`, `${key} is required.`);
  if (typeof input.config.apiUrl === 'string') await assertPublicUrl(input.config.apiUrl, 'config.apiUrl');
  if (input.kind === 'whatsapp') {
    // People paste IDs with spaces or the "+" of a phone number; the ID is digits only.
    for (const key of ['phoneNumberId', 'wabaId'] as const) {
      const value = input.config[key];
      if (value === undefined || value === '') continue;
      const digits = String(value).replace(/\s+/g, '');
      if (!/^\d{5,25}$/.test(digits)) throw issue(`config.${key}`, key === 'phoneNumberId' ? 'The Phone number ID is a long number with digits only (not the phone number itself).' : 'The WhatsApp Business Account ID is a long number with digits only.');
      input.config[key] = digits;
    }
  }
}

/**
 * WhatsApp: asks Meta whether the Phone number ID and token are right before saving them, so a mistake is shown on the
 * field it is about instead of as messages that never arrive. Account problems (payment method, verification, …) do not
 * stop the save: they are stored with the connection and shown on it. In test mode nothing is checked.
 */
async function checkWhatsAppBeforeSave(input: Input, secrets: Record<string, string>): Promise<{ health: WhatsAppHealth | null; warning: string | null }> {
  if (input.kind !== 'whatsapp' || input.provider !== 'meta_cloud' || input.status !== 'active' || env.NOTIFICATIONS_MODE !== 'live') return { health: null, warning: null };
  try {
    const health = await checkPhoneNumber(
      { phoneNumberId: String(input.config.phoneNumberId), accessToken: secrets.accessToken!, apiVersion: input.config.apiVersion ? String(input.config.apiVersion) : undefined },
      input.config.wabaId ? String(input.config.wabaId) : null,
    );
    return { health, warning: null };
  } catch (error) {
    if (error instanceof MetaApiError && error.field) throw issue(error.field === 'accessToken' ? 'secrets.accessToken' : `config.${error.field}`, error.message);
    // Meta unreachable or an account-level refusal: save anyway; the connection shows the problem and is checked again later.
    return { health: null, warning: error instanceof Error ? error.message : String(error) };
  }
}

function blockedMessage(health: WhatsAppHealth | null): string | null {
  if (health?.canSend !== 'BLOCKED') return null;
  return `WhatsApp is not delivering messages: ${health.problems.map((p) => p.message).join(' ') || 'it reports that this number may not send.'}`.slice(0, 500);
}

/** Approval progress of the salon's WhatsApp message wordings, for the connection card. */
async function templateSummary(t: Tx, orgId: string, wabaId: string | null): Promise<Record<string, number> | null> {
  if (!wabaId) return null;
  const rows = await t.selectFrom('whatsappTemplates').select(['status', (eb) => eb.fn.countAll<number>().as('n')]).where('organizationId', '=', orgId).where('wabaId', '=', wabaId).groupBy('status').execute();
  return Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]));
}

type IntegrationRow = { id: string; kind: string; provider: string; displayName: string; branchId: string | null; config: unknown; secretsEncrypted: string | null; webhookSecret: string | null; status: string; lastSyncAt: Date | null; lastSuccessAt: Date | null; lastError: string | null; lastErrorAt: Date | null; createdAt: Date; health: unknown };

const isWhatsApp = (row: { kind: string; provider: string }) => row.kind === 'whatsapp' && row.provider === 'meta_cloud';

const dto = (row: IntegrationRow) => ({
  id: row.id,
  kind: row.kind,
  provider: row.provider,
  displayName: row.displayName,
  branchId: row.branchId,
  config: row.config as Record<string, unknown>,
  // Secrets are write-only: only the names of the ones that are set are returned.
  secretKeys: row.secretsEncrypted ? Object.keys(JSON.parse(decryptSecret(row.secretsEncrypted)) as Record<string, string>) : [],
  hasWebhookSecret: !!row.webhookSecret,
  webhookUrl:
    row.provider === 'push_webhook' ? `${env.API_BASE_URL}/api/v1/webhooks/biometric/${row.id}` : isWhatsApp(row) ? `${env.API_BASE_URL}/api/v1/webhooks/whatsapp/${row.id}` : null,
  /** WhatsApp only: what to type as "Verify token" when adding the callback URL in Meta (it only proves the handshake). */
  webhookVerifyToken: isWhatsApp(row) ? row.webhookSecret : null,
  /** WhatsApp only: what Meta last said about the number (who it sends as, whether it may send, what blocks it). */
  health: (row.health ?? null) as WhatsAppHealth | null,
  status: row.status,
  lastSyncAt: row.lastSyncAt?.toISOString() ?? null,
  lastSuccessAt: row.lastSuccessAt?.toISOString() ?? null,
  lastError: row.lastError,
  lastErrorAt: row.lastErrorAt?.toISOString() ?? null,
  createdAt: row.createdAt.toISOString(),
});

async function load(tx: Tx, orgId: string, id: string) {
  const row = await tx.selectFrom('organizationIntegrations').selectAll().where('organizationId', '=', orgId).where('id', '=', id).executeTakeFirst();
  if (!row) throw notFound('Connection');
  return row;
}

r.get('/', { summary: 'Connections: WhatsApp, email, SMS, attendance devices (secrets are never returned)', permissions: ['integrations.manage'] }, async ({ tx, auth }) =>
  tx(async (t) => {
    const orgId = requireOrgId(auth);
    const rows = await t.selectFrom('organizationIntegrations').selectAll().where('organizationId', '=', orgId).where('status', '!=', 'inactive').orderBy('kind').orderBy('displayName').execute();
    const items = await Promise.all(
      rows.map(async (row) => {
        if (!isWhatsApp(row)) return { ...dto(row), whatsappTemplates: null };
        const wabaId = String((row.config as Record<string, unknown>)?.wabaId ?? '') || (row.health as WhatsAppHealth | null)?.wabaId || null;
        return { ...dto(row), whatsappTemplates: await templateSummary(t, orgId, wabaId) };
      }),
    );
    return { items, platformChannels: [...(await availableChannels(t, orgId))], providers: PROVIDERS, mode: env.NOTIFICATIONS_MODE };
  }),
);

r.post('/', { summary: 'Add a connection (WhatsApp is checked with Meta first)', permissions: ['integrations.manage'], body: integrationSchema }, async ({ tx, auth, body }) => {
  if (body.branchId) assertBranchAccess(auth, body.branchId);
  await validate(body);
  const secrets = Object.fromEntries(Object.entries(body.secrets ?? {}).filter(([, v]) => v));
  const { health, warning } = await checkWhatsAppBeforeSave(body, secrets);
  const config = health?.wabaId && !body.config.wabaId ? { ...body.config, wabaId: health.wabaId } : body.config;
  const created = await tx(async (t) => {
    const orgId = requireOrgId(auth);
    // Biometric push devices sign their posts with this secret; WhatsApp uses it as the webhook's verify token.
    const webhookSecret = body.provider === 'push_webhook' ? randomToken(32) : body.kind === 'whatsapp' ? randomToken(24) : null;
    const row = await t
      .insertInto('organizationIntegrations')
      .values({
        organizationId: orgId,
        branchId: body.branchId,
        kind: body.kind,
        provider: body.provider,
        displayName: body.displayName,
        config: JSON.stringify(config),
        secretsEncrypted: Object.keys(secrets).length ? encryptSecret(JSON.stringify(secrets)) : null,
        webhookSecret,
        status: body.status,
        createdBy: auth.userId,
        health: health ? JSON.stringify(health) : null,
        lastSyncAt: health || warning ? new Date() : null,
        lastError: warning ?? blockedMessage(health),
        lastErrorAt: warning || blockedMessage(health) ? new Date() : null,
        lastSuccessAt: health && health.canSend !== 'BLOCKED' ? new Date() : null,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    clearProviderCache();
    await audit(t, auth, { action: 'integration.created', entityType: 'integration', entityId: row.id, branchId: body.branchId, summary: `${body.kind} connection "${body.displayName}" added`, after: { kind: body.kind, provider: body.provider, config } });
    // The device webhook secret is shown once, at creation, so it can be entered on the device.
    return { ...dto(row), webhookSecretOnce: body.provider === 'push_webhook' ? webhookSecret : null };
  });
  // Saved: now let WhatsApp deliver receipts to the app and send every message's wording for approval.
  if (isWhatsApp(body) && body.status === 'active') afterWhatsAppSaved(requireOrgId(auth), created.id);
  return created;
});

function afterWhatsAppSaved(orgId: string, integrationId: string): void {
  if (env.NOTIFICATIONS_MODE !== 'live') return;
  runInBackground(`whatsapp.connected:${integrationId}`, async () => {
    const conn = await loadWhatsAppConnectionById(integrationId);
    if (conn && (!conn.health || conn.health.webhookSubscribed !== true)) await checkWhatsAppConnection(conn).catch(() => undefined);
    await syncWhatsAppTemplates(orgId);
  });
}

r.put('/:id', { summary: 'Edit a connection (leave a secret empty to keep the saved one)', permissions: ['integrations.manage'], body: integrationSchema }, async ({ tx, auth, params, body }) => {
  const orgId = requireOrgId(auth);
  const before = await tx((t) => load(t, orgId, params.id!));
  const existing = before.secretsEncrypted ? (JSON.parse(decryptSecret(before.secretsEncrypted)) as Record<string, string>) : {};
  await validate(body, Object.keys(existing));
  const merged = { ...existing, ...Object.fromEntries(Object.entries(body.secrets ?? {}).filter(([, v]) => v)) };
  const { health, warning } = await checkWhatsAppBeforeSave(body, merged);
  // A different number or account means a different set of approvals: keep the found account ID only for the same number.
  const samePhone = String((before.config as Record<string, unknown>)?.phoneNumberId ?? '') === String(body.config.phoneNumberId ?? '');
  const config = health?.wabaId && !body.config.wabaId ? { ...body.config, wabaId: health.wabaId } : body.config;
  const updated = await tx(async (t) => {
    const row = await t
      .updateTable('organizationIntegrations')
      .set({
        displayName: body.displayName,
        branchId: body.branchId,
        config: JSON.stringify(config),
        secretsEncrypted: Object.keys(merged).length ? encryptSecret(JSON.stringify(merged)) : null,
        status: body.status,
        updatedAt: new Date(),
        ...(body.status === 'active' ? { lastError: warning ?? blockedMessage(health), lastErrorAt: warning || blockedMessage(health) ? new Date() : null } : {}),
        ...(health ? { health: JSON.stringify(health), lastSyncAt: new Date() } : isWhatsApp(body) && !samePhone ? { health: null } : {}),
        // Older WhatsApp connections had no verify token for the webhook yet.
        ...(isWhatsApp(body) && !before.webhookSecret ? { webhookSecret: randomToken(24) } : {}),
      })
      .where('id', '=', before.id)
      .returningAll()
      .executeTakeFirstOrThrow();
    clearProviderCache();
    await audit(t, auth, { action: 'integration.updated', entityType: 'integration', entityId: row.id, summary: `${row.kind} connection "${row.displayName}" updated`, before: { config: before.config, status: before.status }, after: { config, status: body.status, secretsChanged: Object.keys(body.secrets ?? {}).filter((k) => body.secrets?.[k]) } });
    return dto(row);
  });
  if (isWhatsApp(body) && body.status === 'active') afterWhatsAppSaved(orgId, updated.id);
  return updated;
});

r.post('/:id/check', { summary: 'WhatsApp: check the number with Meta now and send any wording still waiting for approval', permissions: ['integrations.manage'], status: 200 }, async ({ tx, auth, params }) => {
  const orgId = requireOrgId(auth);
  const row = await tx((t) => load(t, orgId, params.id!));
  if (!isWhatsApp(row)) throw new AppError(409, 'CONFLICT', 'Only WhatsApp connections can be checked this way.');
  if (env.NOTIFICATIONS_MODE !== 'live') return { ok: true, detail: 'Messages are in test mode, so WhatsApp is not contacted.', health: null, templates: null };
  const conn = await loadWhatsAppConnectionById(row.id);
  if (!conn) throw issue('secrets.accessToken', 'This connection is missing its Phone number ID or access token.');
  try {
    const health = await checkWhatsAppConnection(conn);
    const templates = await syncWhatsAppTemplates(orgId);
    clearProviderCache();
    const blocked = health.canSend === 'BLOCKED';
    return {
      ok: !blocked,
      detail: blocked ? `WhatsApp is not delivering messages: ${health.problems.map((p) => p.message).join(' ')}` : `Connected: sending as ${health.displayPhoneNumber ?? 'your number'}${health.verifiedName ? ` (${health.verifiedName})` : ''}.`,
      health,
      templates,
    };
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message : String(error), health: null, templates: null };
  }
});

r.delete('/:id', { summary: 'Disconnect', permissions: ['integrations.manage'], status: 204 }, async ({ tx, auth, params }) =>
  tx(async (t) => {
    const row = await t.updateTable('organizationIntegrations').set({ status: 'inactive' }).where('organizationId', '=', requireOrgId(auth)).where('id', '=', params.id!).returning(['id', 'displayName', 'kind']).executeTakeFirst();
    if (!row) throw notFound('Connection');
    clearProviderCache();
    await audit(t, auth, { action: 'integration.disconnected', entityType: 'integration', entityId: row.id, summary: `${row.kind} connection "${row.displayName}" disconnected` });
    return undefined;
  }),
);

r.post('/:id/rotate-secret', { summary: 'Generate a new device webhook secret (shown once)', permissions: ['integrations.manage'], status: 200 }, async ({ tx, auth, params }) =>
  tx(async (t) => {
    const row = await load(t, requireOrgId(auth), params.id!);
    if (row.provider !== 'push_webhook') throw new AppError(409, 'CONFLICT', 'Only push connections have a webhook secret.');
    const secret = randomToken(32);
    await t.updateTable('organizationIntegrations').set({ webhookSecret: secret }).where('id', '=', row.id).execute();
    await audit(t, auth, { action: 'integration.secret_rotated', entityType: 'integration', entityId: row.id, summary: `Webhook secret rotated for "${row.displayName}"` });
    return { webhookSecret: secret };
  }),
);

r.post('/:id/test', { summary: 'Send a test message or check the device connection', permissions: ['integrations.manage'], body: z.object({ to: z.string().trim().min(5).max(120).optional() }), status: 200 }, async ({ tx, auth, params, body }) => {
  const orgId = requireOrgId(auth);
  const row = await tx((t) => load(t, orgId, params.id!));
  const secrets = row.secretsEncrypted ? (JSON.parse(decryptSecret(row.secretsEncrypted)) as Record<string, string>) : {};
  const config = (row.config ?? {}) as ProviderConfig;

  if (row.kind === 'biometric') {
    if (row.provider === 'push_webhook') return { ok: true, detail: row.lastSuccessAt ? `Last punches received ${row.lastSuccessAt.toISOString()}` : 'Waiting for the first punches from the device.' };
    const outcome = await syncIntegration(row.id);
    return { ok: outcome.ok, detail: outcome.ok ? `Connected. ${outcome.inserted} new punches.` : outcome.error };
  }
  if (!['whatsapp', 'email', 'sms'].includes(row.kind)) return { ok: true, detail: 'Nothing to test for this connection.' };
  if (!body.to) throw issue('to', 'Enter a phone number or email to send the test to.');
  const channel = row.kind as 'whatsapp' | 'email' | 'sms';
  const provider = env.NOTIFICATIONS_MODE === 'console' ? new ConsoleProvider(channel) : organizationProvider(channel, row.provider, config, secrets);
  if (!provider) throw issue('provider', 'This connection is missing some details.');
  try {
    const message = { notificationId: 'test', organizationId: orgId, channel, to: body.to, subject: 'Test message', body: 'This is a test message from your salon software. If you can read this, messaging is working.', providerTemplateName: null as string | null, providerTemplateLanguage: null as string | null, orderedVariables: [] as string[] };
    let detail = 'Test message sent.';
    if (provider instanceof WhatsAppCloudProvider) {
      // Use the booking confirmation's approved wording when there is one: plain text only arrives within WhatsApp's 24-hour window.
      const template = await tx((t) => t.selectFrom('notificationTemplates').select('body').where('organizationId', '=', orgId).where('eventType', '=', 'appointment_confirmation').where('channel', '=', 'whatsapp').executeTakeFirst());
      const plan = template ? await planWhatsAppSend({ orgId, wabaId: provider.wabaId, language: provider.languageCode, eventType: 'appointment_confirmation', templateBody: template.body, isTest: true }) : null;
      if (plan?.kind === 'template') {
        Object.assign(message, { providerTemplateName: plan.name, providerTemplateLanguage: plan.language, orderedVariables: plan.params.map((p) => cleanParam(SAMPLE_TEMPLATE_VALUES[p])) });
        detail = 'Test sent with the approved booking-confirmation wording (filled with example details).';
      } else if (plan?.kind === 'text') {
        detail = `Test sent. ${plan.note}`;
      }
    }
    await provider.send(message);
    await withSystem((t) => t.updateTable('organizationIntegrations').set({ lastSuccessAt: new Date(), lastError: null, lastErrorAt: null, status: 'active' }).where('id', '=', row.id).execute());
    return { ok: true, detail };
  } catch (error) {
    const detail = error instanceof ProviderError ? error.message : (error as Error).message;
    await withSystem((t) => t.updateTable('organizationIntegrations').set({ lastError: detail.slice(0, 500), lastErrorAt: new Date() }).where('id', '=', row.id).execute());
    return { ok: false, detail };
  }
});

export const integrationRoutes = r;
