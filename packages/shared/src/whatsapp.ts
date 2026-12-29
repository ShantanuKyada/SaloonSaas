import type { NotificationEventType } from './constants.js';

// WhatsApp (Meta) only delivers a message a business starts when its wording was approved beforehand: a "message
// template". The application submits every message's wording for each salon by itself; these rules turn our wording into
// what Meta accepts, and decide the name and category it is filed under.

export const WHATSAPP_TEMPLATE_STATUSES = ['pending', 'approved', 'rejected', 'paused', 'disabled', 'error'] as const;
export type WhatsAppTemplateStatus = (typeof WHATSAPP_TEMPLATE_STATUSES)[number];

/** Meta prices and reviews by category: service messages are UTILITY, anything promotional is MARKETING. */
export const WHATSAPP_TEMPLATE_CATEGORY: Record<NotificationEventType, 'UTILITY' | 'MARKETING'> = {
  appointment_confirmation: 'UTILITY',
  appointment_reminder: 'UTILITY',
  appointment_cancellation: 'UTILITY',
  appointment_rescheduled: 'UTILITY',
  payment_receipt: 'UTILITY',
  outstanding_reminder: 'UTILITY',
  invoice_sent: 'UTILITY',
  // A booking notice to the team member who will serve it.
  staff_new_booking: 'UTILITY',
  visit_thank_you: 'MARKETING',
  offer: 'MARKETING',
  birthday: 'MARKETING',
  re_engagement: 'MARKETING',
};

export interface MetaTemplateDraft {
  /** Wording with Meta's numbered placeholders {{1}}, {{2}}… */
  text: string;
  /** Which of our placeholders each number stands for, in order. */
  params: string[];
  /** Why Meta would refuse it, in plain words. Empty when it can be submitted. */
  problems: string[];
}

const PLACEHOLDER = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;

/**
 * Turns one of our messages into a template Meta accepts. Small things Meta refuses are fixed on the way (a placeholder at
 * the very end gets a full stop after it, two placeholders side by side get a space, runs of blank lines are shortened);
 * anything that needs a person to reword it is reported in `problems` instead of being changed silently.
 */
export function buildMetaTemplate(body: string): MetaTemplateDraft {
  const problems: string[] = [];
  let source = body.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  source = source.replace(/\}\}(\s*)\{\{/g, (_, gap: string) => `}}${gap || ' '}{{`);
  if (/\{\{\s*[a-zA-Z0-9_]+\s*\}\}$/.test(source)) source = `${source}.`;
  if (/^\{\{/.test(source)) problems.push('WhatsApp does not accept a message that starts with a placeholder. Add a word before it, such as "Hi".');

  const params: string[] = [];
  const text = source.replace(PLACEHOLDER, (_, name: string) => {
    params.push(name);
    return `{{${params.length}}}`;
  });
  if (text.length > 1024) problems.push(`WhatsApp allows at most 1024 characters; this message has ${text.length}. Make it shorter.`);
  const fixedWords = text.replace(/\{\{\d+\}\}/g, ' ').split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
  if (params.length > 0 && fixedWords < params.length) {
    problems.push('WhatsApp refuses messages that are mostly placeholders. Add more of your own words around them.');
  }
  return { text, params, problems };
}

/**
 * The name a message's wording is filed under at Meta. It is derived from the wording itself, so the same wording always
 * gets the same name (submitting twice is harmless) and new wording always gets a new one (Meta never mixes them up).
 */
export function metaTemplateName(eventType: NotificationEventType, text: string, language: string, kind: 'message' | 'campaign' = 'message'): string {
  // FNV-1a, 32 bit: tiny, stable on server and browser, and plenty to tell two wordings of one message apart.
  let hash = 0x811c9dc5;
  for (const ch of `${language}\u0000${text}`) {
    hash ^= ch.codePointAt(0)!;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  // Campaign wordings get their own prefix so they are never mistaken for an automatic message's approved wording.
  return `salonos_${kind === 'campaign' ? 'campaign_' : ''}${eventType}_${hash.toString(16).padStart(8, '0')}`;
}

/** True for the names of automatic messages' wordings (as opposed to campaigns') for one event. */
export function isMessageTemplateName(name: string, eventType: NotificationEventType): boolean {
  return name.startsWith(`salonos_${eventType}_`);
}

/** What the Automations and Message templates screens show about one message's WhatsApp approval. */
export interface WhatsAppTemplateState {
  /**
   * not_connected: WhatsApp is not connected (or its business account is not known yet). not_submitted: waiting for the
   * next automatic submission. manual: the salon typed its own approved template name. The rest are Meta's answers.
   */
  status: 'not_connected' | 'not_submitted' | 'manual' | WhatsAppTemplateStatus;
  /** Meta's reason for a rejection or pause, or why the wording could not be submitted. */
  reason: string | null;
  /** True when an earlier approved wording is used while the newest one is still being reviewed. */
  usingEarlierWording: boolean;
}

export interface WhatsAppProblem {
  code: number | null;
  message: string;
  fix: string | null;
}

/** What Meta last said about a salon's WhatsApp number. */
export interface WhatsAppHealth {
  checkedAt: string;
  displayPhoneNumber: string | null;
  verifiedName: string | null;
  wabaId: string | null;
  /** AVAILABLE: WhatsApp delivers. LIMITED: it delivers with restrictions. BLOCKED: it accepts messages but does not deliver them. */
  canSend: 'AVAILABLE' | 'LIMITED' | 'BLOCKED' | 'UNKNOWN';
  problems: WhatsAppProblem[];
  qualityRating: string | null;
  messagingLimit: string | null;
  /** Whether delivery receipts and approval updates for this account reach the app's webhook. */
  webhookSubscribed: boolean | null;
}
