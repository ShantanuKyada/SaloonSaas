import type { WhatsAppHealth, WhatsAppProblem } from '@salon/shared';
import { env } from '../../config/env.js';
import { fetchWithTimeout } from '../../core/net.js';

// The one place that talks to Meta's WhatsApp Business (Graph) API for account work: checking a number, finding its
// business account, submitting message templates and reading their approval. Sending lives in the notification provider.
// Every Meta error is translated here into words a salon owner can act on, and into the form field it is about.

export interface MetaCredentials {
  phoneNumberId: string;
  accessToken: string;
  apiVersion?: string;
}

export class MetaApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: number | null,
    readonly subcode: number | null,
    /** The connection field the person should correct, when the error is about what they typed. */
    readonly field: 'accessToken' | 'phoneNumberId' | 'wabaId' | null,
    /** Whether trying again later could help (Meta or the network was down, or a rate limit). */
    readonly retryable: boolean,
    readonly detail: string,
  ) {
    super(message);
    this.name = 'MetaApiError';
  }
}

interface MetaErrorBody {
  error?: { message?: string; code?: number; error_subcode?: number; type?: string; error_user_msg?: string; error_data?: { details?: string } | string };
}

/** Meta error codes in plain words. Codes not listed fall back to Meta's own message. */
export function explainMetaError(code: number | null, subcode: number | null, metaMessage: string): { message: string; field: MetaApiError['field']; retryable: boolean } {
  const lower = metaMessage.toLowerCase();
  if (code === 190) return { message: 'WhatsApp did not accept the access token: it is wrong or has expired. Create a permanent system-user token and paste it again.', field: 'accessToken', retryable: false };
  if (code === 100 && (subcode === 33 || lower.includes('does not exist') || lower.includes('unsupported get request') || lower.includes('unsupported post request'))) {
    return { message: 'WhatsApp does not know this Phone number ID. Copy the "Phone number ID" from WhatsApp → API setup (not the WhatsApp Business Account ID or the phone number itself).', field: 'phoneNumberId', retryable: false };
  }
  if (code === 10 || code === 200 || code === 294 || (code !== null && code >= 200 && code < 300)) {
    return { message: 'The access token is missing a permission. Give the system user the whatsapp_business_messaging and whatsapp_business_management permissions, then create a new token.', field: 'accessToken', retryable: false };
  }
  if (code === 4 || code === 17 || code === 32 || code === 613 || code === 80007 || code === 130429 || code === 131056) return { message: 'WhatsApp is limiting how fast messages can be sent. It will be tried again shortly.', field: null, retryable: true };
  if (code === 1 || code === 2 || code === 131000 || code === 131016) return { message: 'WhatsApp had a temporary problem. It will be tried again shortly.', field: null, retryable: true };
  if (code === 131030) return { message: 'This number is not on the test number\'s allowed list. Add it under WhatsApp → API setup → "To", or connect your own business number.', field: null, retryable: false };
  if (code === 131026) return { message: 'WhatsApp could not deliver to this number: it may not use WhatsApp, or has not accepted WhatsApp\'s latest terms.', field: null, retryable: false };
  if (code === 131047) return { message: 'More than 24 hours have passed since the customer last wrote, so WhatsApp only accepts approved message wording.', field: null, retryable: false };
  if (code === 131031) return { message: 'WhatsApp has locked this business account. Check WhatsApp Manager for the reason.', field: null, retryable: false };
  if (code === 131042 || code === 141006) return { message: 'WhatsApp reports a problem with the payment method of the business account. Add or fix the card in WhatsApp Manager → Payment settings.', field: null, retryable: false };
  if (code === 132000) return { message: 'The message does not match its approved wording (different number of placeholders). It will be sent to WhatsApp again for approval.', field: null, retryable: false };
  if (code === 132001) return { message: 'WhatsApp does not have this approved message wording (in this language).', field: null, retryable: false };
  if (code === 132015 || code === 132016) return { message: 'WhatsApp paused or disabled this message wording because of low quality ratings. Reword it on the Message templates screen.', field: null, retryable: false };
  if (code === 133010) return { message: 'This phone number is not registered with WhatsApp Business yet. Finish registering it in WhatsApp Manager.', field: 'phoneNumberId', retryable: false };
  if (code === 368 || code === 131048) return { message: 'WhatsApp has temporarily restricted this number because of reports or policy issues. Check WhatsApp Manager.', field: null, retryable: false };
  return { message: `WhatsApp refused the request: ${metaMessage}`.slice(0, 300), field: null, retryable: false };
}

/** Meta's health "errors" that matter for sending messages (calling/SIP problems are left out). */
const IRRELEVANT_PROBLEMS = new Set([138024, 138025, 138026]);

const HEALTH_FIXES: Record<number, string> = {
  141006: 'Add or fix the card in WhatsApp Manager → Account tools → Payment settings.',
  141010: 'Start or finish business verification in Meta Business settings → Security center.',
  131000: 'Fill in the legal name, country and website in Meta Business Suite → Settings → Business info.',
};

function graphUrl(path: string, version: string, query?: Record<string, string>): URL {
  const url = new URL(`${env.WHATSAPP_GRAPH_URL.replace(/\/$/, '')}/${version}/${path.replace(/^\//, '')}`);
  for (const [k, v] of Object.entries(query ?? {})) url.searchParams.set(k, v);
  return url;
}

async function metaRequest<T>(creds: { accessToken: string; apiVersion?: string }, method: 'GET' | 'POST', path: string, options: { query?: Record<string, string>; body?: unknown } = {}): Promise<T> {
  const version = creds.apiVersion || env.WHATSAPP_API_VERSION;
  let response: Response;
  try {
    response = await fetchWithTimeout(graphUrl(path, version, options.query), {
      method,
      headers: { Authorization: `Bearer ${creds.accessToken}`, ...(options.body ? { 'Content-Type': 'application/json' } : {}) },
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
  } catch (error) {
    throw new MetaApiError('WhatsApp could not be reached. It will be tried again shortly.', 0, null, null, null, true, error instanceof Error ? error.message : String(error));
  }
  const text = await response.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // Meta always answers JSON; anything else is treated as a temporary fault below.
  }
  if (!response.ok) {
    const err = (json as MetaErrorBody | null)?.error;
    const metaMessage = [err?.error_user_msg, err?.message, typeof err?.error_data === 'object' ? err.error_data?.details : err?.error_data].filter(Boolean).join(' — ') || `HTTP ${response.status}`;
    const explained = explainMetaError(err?.code ?? null, err?.error_subcode ?? null, metaMessage);
    const retryable = explained.retryable || response.status >= 500;
    throw new MetaApiError(explained.message, response.status, err?.code ?? null, err?.error_subcode ?? null, explained.field, retryable, metaMessage.slice(0, 500));
  }
  return json as T;
}

interface PhoneNumberInfo {
  id: string;
  display_phone_number?: string;
  verified_name?: string;
  quality_rating?: string;
  messaging_limit_tier?: string;
  health_status?: {
    can_send_message?: string;
    entities?: Array<{ entity_type?: string; id?: string; can_send_message?: string; errors?: Array<{ error_code?: number; error_description?: string; possible_solution?: string }>; additional_info?: string[] }>;
  };
}

/**
 * Asks Meta about the number: that the ID and token are right, which number it sends from, which business account it
 * belongs to, and whether WhatsApp currently lets it send. Throws MetaApiError when the ID or token are wrong.
 */
export async function checkPhoneNumber(creds: MetaCredentials, knownWabaId?: string | null): Promise<WhatsAppHealth> {
  const info = await metaRequest<PhoneNumberInfo>(creds, 'GET', creds.phoneNumberId, {
    query: { fields: 'display_phone_number,verified_name,quality_rating,messaging_limit_tier,health_status' },
  });
  const entities = info.health_status?.entities ?? [];
  const wabaId = knownWabaId || entities.find((e) => e.entity_type === 'WABA')?.id || null;
  const problems: WhatsAppProblem[] = [];
  for (const entity of entities) {
    for (const e of entity.errors ?? []) {
      if (e.error_code && IRRELEVANT_PROBLEMS.has(e.error_code)) continue;
      const code = e.error_code ?? null;
      const explained = code ? explainMetaError(code, null, e.error_description ?? '') : null;
      problems.push({
        code,
        message: code && (code === 141006 || code === 131042) ? explained!.message : (e.error_description ?? 'Unknown problem'),
        fix: (code && HEALTH_FIXES[code]) || e.possible_solution || null,
      });
    }
  }
  const webhookInfo = entities.find((e) => e.entity_type === 'APP')?.additional_info ?? [];
  const raw = info.health_status?.can_send_message;
  return {
    checkedAt: new Date().toISOString(),
    displayPhoneNumber: info.display_phone_number ?? null,
    verifiedName: info.verified_name ?? null,
    wabaId,
    canSend: raw === 'AVAILABLE' || raw === 'LIMITED' || raw === 'BLOCKED' ? raw : 'UNKNOWN',
    problems,
    qualityRating: info.quality_rating ?? null,
    messagingLimit: info.messaging_limit_tier ?? null,
    webhookSubscribed: webhookInfo.some((t) => /not subscribed/i.test(t)) ? false : entities.some((e) => e.entity_type === 'APP') ? true : null,
  };
}

/** Lets the app receive delivery receipts and approval updates for this business account (harmless to repeat). */
export async function subscribeApp(creds: MetaCredentials, wabaId: string): Promise<void> {
  await metaRequest(creds, 'POST', `${wabaId}/subscribed_apps`);
}

export interface TemplateSubmission {
  name: string;
  language: string;
  category: 'UTILITY' | 'MARKETING';
  text: string;
  examples: string[];
}

export interface TemplateStatus {
  id: string | null;
  status: 'pending' | 'approved' | 'rejected' | 'paused' | 'disabled';
  reason: string | null;
}

function mapStatus(raw: string | undefined): TemplateStatus['status'] {
  switch ((raw ?? '').toUpperCase()) {
    case 'APPROVED':
      return 'approved';
    case 'REJECTED':
      return 'rejected';
    case 'PAUSED':
      return 'paused';
    case 'DISABLED':
      return 'disabled';
    default:
      return 'pending'; // PENDING, IN_APPEAL, PENDING_DELETION, … — still under review from the salon's point of view
  }
}

const REJECTION_REASONS: Record<string, string> = {
  INVALID_FORMAT: 'WhatsApp found the format invalid (for example placeholders in the wrong place).',
  ABUSIVE_CONTENT: 'WhatsApp considered the wording against its policies.',
  PROMOTIONAL: 'WhatsApp considered the wording promotional for this category.',
  TAG_CONTENT_MISMATCH: 'WhatsApp found that the wording does not fit its category.',
  SCAM: 'WhatsApp considered the wording misleading.',
  NONE: 'WhatsApp did not give a reason.',
};

export function explainRejection(reason: string | null | undefined): string | null {
  if (!reason) return null;
  return REJECTION_REASONS[reason.toUpperCase()] ?? reason;
}

/** Submits one message wording for approval. Returns Meta's verdict (often "pending", sometimes approved at once). */
export async function submitTemplate(creds: MetaCredentials, wabaId: string, t: TemplateSubmission): Promise<TemplateStatus> {
  const result = await metaRequest<{ id?: string; status?: string }>(creds, 'POST', `${wabaId}/message_templates`, {
    body: {
      name: t.name,
      language: t.language,
      category: t.category,
      components: [{ type: 'BODY', text: t.text, ...(t.examples.length ? { example: { body_text: [t.examples] } } : {}) }],
    },
  });
  return { id: result.id ?? null, status: mapStatus(result.status), reason: null };
}

/** Meta's current verdict on a submitted wording, or null when Meta has no template by that name and language. */
export async function fetchTemplateStatus(creds: MetaCredentials, wabaId: string, name: string, language: string): Promise<TemplateStatus | null> {
  const result = await metaRequest<{ data?: Array<{ id?: string; name?: string; language?: string; status?: string; rejected_reason?: string }> }>(creds, 'GET', `${wabaId}/message_templates`, {
    query: { name, fields: 'id,name,language,status,rejected_reason', limit: '50' },
  });
  const row = (result.data ?? []).find((d) => d.name === name && (!d.language || d.language === language));
  if (!row) return null;
  const status = mapStatus(row.status);
  return { id: row.id ?? null, status, reason: status === 'rejected' ? explainRejection(row.rejected_reason) : null };
}

/** True when Meta refused a submission only because a template with that name and language already exists. */
export function isAlreadyExists(error: unknown): boolean {
  return error instanceof MetaApiError && (error.subcode === 2388024 || /already exists/i.test(error.detail));
}
