import {
  buildMetaTemplate,
  isMessageTemplateName,
  metaTemplateName,
  SAMPLE_TEMPLATE_VALUES,
  WHATSAPP_TEMPLATE_CATEGORY,
  type NotificationEventType,
  type WhatsAppHealth,
  type WhatsAppTemplateState,
} from '@salon/shared';
import { env } from '../../config/env.js';
import { runInBackground } from '../../core/background.js';
import { decryptSecret } from '../../core/crypto.js';
import { logger } from '../../core/logger.js';
import { withSystem, type Tx } from '../../db/tenant.js';
import {
  checkPhoneNumber,
  explainRejection,
  fetchTemplateStatus,
  isAlreadyExists,
  MetaApiError,
  submitTemplate,
  subscribeApp,
  type MetaCredentials,
} from '../../integrations/whatsapp/meta.js';

// WhatsApp on autopilot. Once a salon has pasted its Phone number ID and access token, everything else happens here:
//  1. the connection is checked with Meta (right ID and token? which number? does WhatsApp let it send? why not?);
//  2. every switched-on message's wording is submitted to the salon's WhatsApp Business Account for approval;
//  3. approvals are followed (by polling, and instantly when the webhook is set up);
//  4. the dispatcher sends each message with its approved wording, and holds it briefly while approval is pending.
// Editing a message creates a new submission; the earlier approved wording is used until the new one is approved.

const HEALTH_MAX_AGE_MS = 6 * 60 * 60 * 1000;
const APPROVED_RECHECK_MS = 6 * 60 * 60 * 1000;
const FAILED_CHECK_RETRY_MS = 30 * 60 * 1000;

export interface WhatsAppConnection {
  id: string;
  organizationId: string;
  config: Record<string, unknown>;
  creds: MetaCredentials;
  wabaId: string | null;
  language: string;
  appSecret: string | null;
  webhookSecret: string | null;
  health: WhatsAppHealth | null;
}

type Row = { id: string; organizationId: string; config: unknown; secretsEncrypted: string | null; webhookSecret: string | null; health: unknown };

function toConnection(row: Row): WhatsAppConnection | null {
  const config = (row.config ?? {}) as Record<string, unknown>;
  const secrets = row.secretsEncrypted ? (JSON.parse(decryptSecret(row.secretsEncrypted)) as Record<string, string>) : {};
  if (!config.phoneNumberId || !secrets.accessToken) return null;
  const health = (row.health ?? null) as WhatsAppHealth | null;
  return {
    id: row.id,
    organizationId: row.organizationId,
    config,
    creds: { phoneNumberId: String(config.phoneNumberId), accessToken: secrets.accessToken, apiVersion: config.apiVersion ? String(config.apiVersion) : undefined },
    wabaId: (config.wabaId ? String(config.wabaId) : null) || health?.wabaId || null,
    language: config.languageCode ? String(config.languageCode) : 'en',
    appSecret: secrets.appSecret || null,
    webhookSecret: row.webhookSecret,
    health,
  };
}

const CONNECTION_COLUMNS = ['id', 'organizationId', 'config', 'secretsEncrypted', 'webhookSecret', 'health'] as const;

/** The salon's active WhatsApp (Meta Cloud API) connection, with its token decrypted, or null. */
export async function loadWhatsAppConnection(orgId: string): Promise<WhatsAppConnection | null> {
  const row = await withSystem((tx) =>
    tx
      .selectFrom('organizationIntegrations')
      .select([...CONNECTION_COLUMNS])
      .where('organizationId', '=', orgId)
      .where('kind', '=', 'whatsapp')
      .where('provider', '=', 'meta_cloud')
      .where('status', '=', 'active')
      .executeTakeFirst(),
  );
  return row ? toConnection(row) : null;
}

export async function loadWhatsAppConnectionById(id: string): Promise<WhatsAppConnection | null> {
  const row = await withSystem((tx) => tx.selectFrom('organizationIntegrations').select([...CONNECTION_COLUMNS]).where('id', '=', id).where('kind', '=', 'whatsapp').where('provider', '=', 'meta_cloud').executeTakeFirst());
  return row ? toConnection(row) : null;
}

function problemSummary(health: WhatsAppHealth): string | null {
  if (health.canSend !== 'BLOCKED' || !health.problems.length) return health.canSend === 'BLOCKED' ? 'WhatsApp is not letting this number send messages.' : null;
  return `WhatsApp is not delivering messages: ${health.problems.map((p) => p.message).join(' ')}`.slice(0, 500);
}

/**
 * Checks the connection with Meta, lets the app receive its webhooks, and stores the result on the connection.
 * Returns the health, or throws MetaApiError when the ID or token are wrong (the connection then shows that error).
 */
export async function checkWhatsAppConnection(conn: WhatsAppConnection): Promise<WhatsAppHealth> {
  let health: WhatsAppHealth;
  try {
    health = await checkPhoneNumber(conn.creds, conn.wabaId);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await withSystem((tx) => tx.updateTable('organizationIntegrations').set({ lastError: message.slice(0, 500), lastErrorAt: new Date(), lastSyncAt: new Date() }).where('id', '=', conn.id).execute());
    throw error;
  }
  if (health.wabaId && health.webhookSubscribed !== true) {
    try {
      await subscribeApp(conn.creds, health.wabaId);
      health = { ...health, webhookSubscribed: true };
    } catch (error) {
      logger.info({ err: error, integrationId: conn.id }, 'could not subscribe the app to the WhatsApp business account');
    }
  }
  const problem = problemSummary(health);
  const config = health.wabaId && !conn.config.wabaId ? { ...conn.config, wabaId: health.wabaId } : conn.config;
  await withSystem((tx) =>
    tx
      .updateTable('organizationIntegrations')
      .set({
        health: JSON.stringify(health),
        config: JSON.stringify(config),
        lastSyncAt: new Date(),
        ...(problem ? { lastError: problem, lastErrorAt: new Date() } : { lastError: null, lastErrorAt: null, lastSuccessAt: new Date() }),
      })
      .where('id', '=', conn.id)
      .execute(),
  );
  conn.health = health;
  conn.wabaId = health.wabaId ?? conn.wabaId;
  conn.config = config;
  return health;
}

export interface TemplateSyncResult {
  submitted: number;
  approved: number;
  pending: number;
  rejected: number;
  needsChange: number;
  skipped?: string;
}

async function upsertTemplateRow(values: {
  organizationId: string;
  wabaId: string;
  eventType: string;
  name: string;
  language: string;
  category: 'UTILITY' | 'MARKETING';
  body: string;
  params: string[];
  status: 'pending' | 'approved' | 'rejected' | 'paused' | 'disabled' | 'error';
  reason: string | null;
  metaTemplateId: string | null;
}): Promise<void> {
  await withSystem((tx) =>
    tx
      .insertInto('whatsappTemplates')
      .values({
        ...values,
        params: JSON.stringify(values.params),
        checkedAt: new Date(),
        approvedAt: values.status === 'approved' ? new Date() : null,
      })
      .onConflict((oc) => oc.columns(['organizationId', 'wabaId', 'name', 'language']).doNothing())
      .execute(),
  );
}

type SubmitOutcome = { kind: 'submitted' | 'already_known' | 'needs_change' | 'retry_later' } | { kind: 'connection_problem'; message: string };

/**
 * Sends one wording to the salon's WhatsApp Business Account for approval and records Meta's answer. Wording Meta would
 * refuse is recorded with the reason instead of being sent; a temporary failure is left for the next run.
 */
async function submitWording(conn: WhatsAppConnection, eventType: NotificationEventType, body: string, kind: 'message' | 'campaign' = 'message'): Promise<SubmitOutcome> {
  const wabaId = conn.wabaId!;
  const draft = buildMetaTemplate(body);
  const name = metaTemplateName(eventType, draft.text, conn.language, kind);
  const base = { organizationId: conn.organizationId, wabaId, eventType, name, language: conn.language, category: WHATSAPP_TEMPLATE_CATEGORY[eventType], body: draft.text.slice(0, 1024), params: draft.params, metaTemplateId: null };
  if (draft.problems.length) {
    await upsertTemplateRow({ ...base, status: 'error', reason: draft.problems.join(' ').slice(0, 500) });
    return { kind: 'needs_change' };
  }
  try {
    const verdict = await submitTemplate(conn.creds, wabaId, { name, language: conn.language, category: base.category, text: draft.text, examples: draft.params.map((p) => SAMPLE_TEMPLATE_VALUES[p] ?? 'Example') });
    await upsertTemplateRow({ ...base, status: verdict.status, reason: verdict.reason, metaTemplateId: verdict.id });
    return { kind: 'submitted' };
  } catch (error) {
    if (isAlreadyExists(error)) {
      const verdict = await fetchTemplateStatus(conn.creds, wabaId, name, conn.language).catch(() => null);
      await upsertTemplateRow({ ...base, status: verdict?.status ?? 'pending', reason: verdict?.reason ?? null, metaTemplateId: verdict?.id ?? null });
      return { kind: 'already_known' };
    }
    if (error instanceof MetaApiError && error.field) {
      // The token or account is wrong for every message alike: report it once, on the connection.
      const message = error.field === 'phoneNumberId' ? 'WhatsApp does not know this WhatsApp Business Account ID. Check it on the WhatsApp connection.' : error.message;
      await withSystem((tx) => tx.updateTable('organizationIntegrations').set({ lastError: message, lastErrorAt: new Date() }).where('id', '=', conn.id).execute());
      return { kind: 'connection_problem', message };
    }
    if (error instanceof MetaApiError && !error.retryable) {
      await upsertTemplateRow({ ...base, status: 'error', reason: `${error.message}${error.detail && !error.message.includes(error.detail) ? ` (${error.detail})` : ''}`.slice(0, 500) });
      return { kind: 'needs_change' };
    }
    logger.warn({ err: error, orgId: conn.organizationId, eventType }, 'WhatsApp template submission will be retried');
    return { kind: 'retry_later' };
  }
}

async function syncTemplatesNow(orgId: string): Promise<TemplateSyncResult> {
  const result: TemplateSyncResult = { submitted: 0, approved: 0, pending: 0, rejected: 0, needsChange: 0 };
  if (env.NOTIFICATIONS_MODE !== 'live') return { ...result, skipped: 'Messages are in test mode.' };
  const conn = await loadWhatsAppConnection(orgId);
  if (!conn) return { ...result, skipped: 'WhatsApp is not connected.' };
  if (!conn.wabaId) {
    try {
      await checkWhatsAppConnection(conn);
    } catch {
      return { ...result, skipped: 'The WhatsApp connection could not be checked.' };
    }
    if (!conn.wabaId) return { ...result, skipped: 'The WhatsApp Business Account ID is not known. Enter it on the WhatsApp connection.' };
  }
  const wabaId = conn.wabaId;

  const [templates, existing] = await Promise.all([
    withSystem((tx) =>
      tx.selectFrom('notificationTemplates').select(['eventType', 'body', 'providerTemplateName']).where('organizationId', '=', orgId).where('channel', '=', 'whatsapp').where('isActive', '=', true).execute(),
    ),
    withSystem((tx) => tx.selectFrom('whatsappTemplates').select(['id', 'name', 'language', 'status', 'checkedAt']).where('organizationId', '=', orgId).where('wabaId', '=', wabaId).execute()),
  ]);
  const known = new Set(existing.map((e) => `${e.name}|${e.language}`));

  // 1. Submit every switched-on message whose current wording was never submitted to this business account.
  for (const t of templates) {
    if (t.providerTemplateName) continue; // the salon manages this one by hand
    const eventType = t.eventType as NotificationEventType;
    const name = metaTemplateName(eventType, buildMetaTemplate(t.body).text, conn.language);
    if (known.has(`${name}|${conn.language}`)) continue;
    known.add(`${name}|${conn.language}`);
    const outcome = await submitWording(conn, eventType, t.body);
    if (outcome.kind === 'submitted') result.submitted += 1;
    if (outcome.kind === 'connection_problem') return { ...result, skipped: outcome.message };
  }

  // 2. Follow up on everything still under review (and, now and then, on approved ones: Meta can pause them later).
  const toCheck = await withSystem((tx) =>
    tx
      .selectFrom('whatsappTemplates')
      .select(['id', 'name', 'language', 'status', 'checkedAt'])
      .where('organizationId', '=', orgId)
      .where('wabaId', '=', wabaId)
      .where((eb) => eb.or([eb('status', '=', 'pending'), eb.and([eb('status', 'in', ['approved', 'paused']), eb('checkedAt', '<', new Date(Date.now() - APPROVED_RECHECK_MS))])]))
      .execute(),
  );
  for (const row of toCheck) {
    try {
      const verdict = await fetchTemplateStatus(conn.creds, wabaId, row.name, row.language);
      if (!verdict) {
        // Deleted at Meta: forget it so the wording is submitted again on the next run.
        await withSystem((tx) => tx.deleteFrom('whatsappTemplates').where('id', '=', row.id).execute());
        continue;
      }
      await applyTemplateVerdict(orgId, row.id, row.status, verdict);
    } catch (error) {
      logger.warn({ err: error, orgId, template: row.name }, 'WhatsApp template status check failed');
    }
  }

  const counts = await withSystem((tx) =>
    tx.selectFrom('whatsappTemplates').select(['status', (eb) => eb.fn.countAll<number>().as('n')]).where('organizationId', '=', orgId).where('wabaId', '=', wabaId).groupBy('status').execute(),
  );
  for (const c of counts) {
    const n = Number(c.n);
    if (c.status === 'approved') result.approved += n;
    else if (c.status === 'pending') result.pending += n;
    else if (c.status === 'error') result.needsChange += n;
    else result.rejected += n;
  }
  return result;
}

async function applyTemplateVerdict(orgId: string, rowId: string, before: string, verdict: { status: string; reason: string | null; id: string | null }): Promise<void> {
  await withSystem((tx) =>
    tx
      .updateTable('whatsappTemplates')
      .set({
        status: verdict.status,
        reason: verdict.reason,
        checkedAt: new Date(),
        updatedAt: new Date(),
        ...(verdict.id ? { metaTemplateId: verdict.id } : {}),
        ...(verdict.status === 'approved' && before !== 'approved' ? { approvedAt: new Date() } : {}),
      })
      .where('organizationId', '=', orgId)
      .where('id', '=', rowId)
      .execute(),
  );
}

const inFlight = new Map<string, { promise: Promise<TemplateSyncResult>; again: boolean }>();

/**
 * Submits and follows the salon's WhatsApp message wordings. Calls that arrive while one is running are folded into a
 * single extra run afterwards, so a burst of edits costs at most two passes.
 */
export function syncWhatsAppTemplates(orgId: string): Promise<TemplateSyncResult> {
  const current = inFlight.get(orgId);
  if (current) {
    current.again = true;
    return current.promise;
  }
  const entry = { promise: Promise.resolve() as unknown as Promise<TemplateSyncResult>, again: false };
  entry.promise = (async () => {
    try {
      let result = await syncTemplatesNow(orgId);
      while (entry.again) {
        entry.again = false;
        result = await syncTemplatesNow(orgId);
      }
      return result;
    } finally {
      inFlight.delete(orgId);
    }
  })();
  inFlight.set(orgId, entry);
  return entry.promise;
}

/** Starts a sync without waiting for it (after a connection is saved, a message is edited or switched on). */
export function syncWhatsAppTemplatesSoon(orgId: string): void {
  if (env.NOTIFICATIONS_MODE !== 'live') return;
  runInBackground(`whatsapp.sync:${orgId}`, () => syncWhatsAppTemplates(orgId));
}

/** Worker job: keeps every salon's WhatsApp health and approvals up to date. */
export async function syncAllWhatsApp(): Promise<Record<string, number>> {
  if (env.NOTIFICATIONS_MODE !== 'live') return { salons: 0 };
  const rows = await withSystem((tx) =>
    tx
      .selectFrom('organizationIntegrations as i')
      .innerJoin('organizations as o', 'o.id', 'i.organizationId')
      .select(['i.organizationId', 'i.health', 'i.lastSyncAt'])
      .where('i.kind', '=', 'whatsapp')
      .where('i.provider', '=', 'meta_cloud')
      .where('i.status', '=', 'active')
      .where('o.status', '=', 'active')
      .execute(),
  );
  let checked = 0;
  let submitted = 0;
  let waiting = 0;
  for (const row of rows) {
    try {
      const checkedAt = (row.health as WhatsAppHealth | null)?.checkedAt;
      // Never successfully checked (wrong or expired token, unknown number) and tried recently: leave it alone for a while
      // instead of asking Meta every few minutes. Saving the connection or pressing "Check now" tries again at once.
      if (!checkedAt && row.lastSyncAt && Date.now() - row.lastSyncAt.getTime() < FAILED_CHECK_RETRY_MS) {
        waiting += 1;
        continue;
      }
      if (!checkedAt || Date.now() - new Date(checkedAt).getTime() > HEALTH_MAX_AGE_MS) {
        const conn = await loadWhatsAppConnection(row.organizationId);
        if (conn) {
          await checkWhatsAppConnection(conn).catch(() => undefined);
          checked += 1;
        }
      }
      submitted += (await syncWhatsAppTemplates(row.organizationId)).submitted;
    } catch (error) {
      logger.warn({ err: error, orgId: row.organizationId }, 'WhatsApp sync failed for a salon');
    }
  }
  return { salons: rows.length, checked, submitted, waiting };
}

/** Applies a template approval update that Meta pushed to a webhook (APPROVED, REJECTED, PAUSED, …). */
export async function applyTemplateStatusUpdate(args: { wabaId: string; name: string; language: string | null; event: string; reason: string | null; orgId?: string }): Promise<number> {
  const status = ({ APPROVED: 'approved', REJECTED: 'rejected', PAUSED: 'paused', DISABLED: 'disabled', PENDING: 'pending', FLAGGED: 'approved', REINSTATED: 'approved' } as Record<string, string>)[args.event.toUpperCase()];
  if (!status) return 0;
  const rows = await withSystem((tx) => {
    let q = tx.selectFrom('whatsappTemplates').select(['id', 'organizationId', 'status']).where('wabaId', '=', args.wabaId).where('name', '=', args.name);
    if (args.language) q = q.where('language', '=', args.language);
    if (args.orgId) q = q.where('organizationId', '=', args.orgId);
    return q.execute();
  });
  for (const row of rows) await applyTemplateVerdict(row.organizationId, row.id, row.status, { status, reason: status === 'rejected' || status === 'paused' ? explainRejection(args.reason) : null, id: null });
  return rows.length;
}

/** What the dispatcher should do with one WhatsApp message. */
export type WhatsAppSendPlan =
  | { kind: 'template'; name: string; language: string; params: string[] }
  | { kind: 'text'; note: string }
  | { kind: 'wait'; reason: string }
  | { kind: 'fail'; reason: string };

const TEXT_NOTE = 'Sent as plain text because WhatsApp has not approved this wording yet: it only arrives if this phone wrote to the salon\'s WhatsApp number in the last 24 hours.';

/**
 * Picks the approved wording for a message. Tests may fall back to plain text (handy within WhatsApp's 24-hour window);
 * real messages never do, because WhatsApp would accept them and then silently not deliver them.
 */
export async function planWhatsAppSend(args: {
  orgId: string;
  wabaId: string | null;
  language: string;
  eventType: string;
  /** The wording with its {{placeholders}} (the message template, or a campaign's text). */
  templateBody: string;
  isTest: boolean;
  isCampaign?: boolean;
  /** Internal: set on the second look after submitting, so a submission is never repeated within one send. */
  resubmitted?: boolean;
}): Promise<WhatsAppSendPlan> {
  if (!args.wabaId) {
    if (args.isTest) return { kind: 'text', note: TEXT_NOTE };
    syncWhatsAppTemplatesSoon(args.orgId);
    return { kind: 'wait', reason: 'Waiting for the WhatsApp connection to be checked.' };
  }
  const rows = await withSystem((tx) =>
    tx
      .selectFrom('whatsappTemplates')
      .select(['name', 'language', 'params', 'status', 'reason', 'approvedAt'])
      .where('organizationId', '=', args.orgId)
      .where('wabaId', '=', args.wabaId!)
      .where('eventType', '=', args.eventType as NotificationEventType)
      .execute(),
  );
  const eventType = args.eventType as NotificationEventType;
  const kind = args.isCampaign ? 'campaign' : 'message';
  const draft = buildMetaTemplate(args.templateBody);
  const currentName = metaTemplateName(eventType, draft.text, args.language, kind);
  const current = rows.find((r) => r.name === currentName && r.language === args.language);
  const approved = rows
    .filter((r) => r.status === 'approved' && isMessageTemplateName(r.name, eventType))
    .sort((a, b) => (b.approvedAt?.getTime() ?? 0) - (a.approvedAt?.getTime() ?? 0));
  // A campaign's own wording is only ever used for that campaign: never fall back to another campaign's approval.
  const use = current?.status === 'approved' ? current : args.isCampaign ? undefined : approved[0];
  if (use) return { kind: 'template', name: use.name, language: use.language, params: (use.params as string[]) ?? [] };
  if (args.isTest) return { kind: 'text', note: TEXT_NOTE };
  if (!current) {
    if (args.resubmitted) return { kind: 'wait', reason: 'Waiting for WhatsApp to approve the message wording (it has been sent for approval).' };
    // Never submitted (new wording, or a campaign): submit it now, then hold the message until Meta answers.
    const conn = await loadWhatsAppConnection(args.orgId);
    if (conn?.wabaId === args.wabaId) {
      const outcome = await submitWording(conn, eventType, args.templateBody, kind);
      if (outcome.kind === 'connection_problem') return { kind: 'fail', reason: outcome.message };
      if (outcome.kind !== 'retry_later') return planWhatsAppSend({ ...args, resubmitted: true });
    }
    return { kind: 'wait', reason: 'Waiting for WhatsApp to approve the message wording (it has been sent for approval).' };
  }
  if (current.status === 'pending') return { kind: 'wait', reason: 'Waiting for WhatsApp to approve the message wording (usually a few minutes, at most a day).' };
  const why = current.reason ? ` ${current.reason}` : '';
  return { kind: 'fail', reason: `WhatsApp has not approved this message's wording (${current.status}).${why} Change the wording under Messages → Message templates; it is sent for approval again automatically.`.slice(0, 500) };
}

/** Approval state of each WhatsApp message, for the Automations and Message templates screens. */
export async function whatsappTemplateStates(tx: Tx, orgId: string): Promise<Map<string, WhatsAppTemplateState>> {
  const states = new Map<string, WhatsAppTemplateState>();
  const templates = await tx.selectFrom('notificationTemplates').select(['eventType', 'body', 'providerTemplateName']).where('organizationId', '=', orgId).where('channel', '=', 'whatsapp').execute();
  const conn = await tx
    .selectFrom('organizationIntegrations')
    .select(['config', 'health'])
    .where('organizationId', '=', orgId)
    .where('kind', '=', 'whatsapp')
    .where('provider', '=', 'meta_cloud')
    .where('status', '=', 'active')
    .executeTakeFirst();
  const config = (conn?.config ?? {}) as Record<string, unknown>;
  const wabaId = (config.wabaId ? String(config.wabaId) : null) || (conn?.health as WhatsAppHealth | null)?.wabaId || null;
  const language = config.languageCode ? String(config.languageCode) : 'en';
  const rows = wabaId ? await tx.selectFrom('whatsappTemplates').select(['eventType', 'name', 'language', 'status', 'reason']).where('organizationId', '=', orgId).where('wabaId', '=', wabaId).execute() : [];
  for (const t of templates) {
    if (t.providerTemplateName) {
      states.set(t.eventType, { status: 'manual', reason: null, usingEarlierWording: false });
      continue;
    }
    if (!conn || !wabaId) {
      states.set(t.eventType, { status: 'not_connected', reason: null, usingEarlierWording: false });
      continue;
    }
    const draft = buildMetaTemplate(t.body);
    const name = metaTemplateName(t.eventType as NotificationEventType, draft.text, language);
    const current = rows.find((r) => r.name === name && r.language === language);
    const earlierApproved = rows.some((r) => r.status === 'approved' && r.name !== name && isMessageTemplateName(r.name, t.eventType as NotificationEventType));
    if (current) {
      states.set(t.eventType, { status: current.status as WhatsAppTemplateState['status'], reason: current.reason, usingEarlierWording: current.status !== 'approved' && earlierApproved });
    } else {
      states.set(t.eventType, { status: draft.problems.length ? 'error' : 'not_submitted', reason: draft.problems.join(' ') || null, usingEarlierWording: earlierApproved });
    }
  }
  return states;
}
