import { z } from 'zod';
import { BRAND } from './brand.js';
import { optionalId, paginationQuery } from './schemas/common.js';

// Support tickets: a business asks the AMS team for help and both sides talk in a thread.

export const TICKET_STATUSES = ['raised', 'in_progress', 'pending', 'resolved', 'not_needed'] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];
export const TICKET_STATUS_LABELS: Record<TicketStatus, string> = { raised: 'Raised', in_progress: 'In progress', pending: 'Pending', resolved: 'Resolved', not_needed: 'Not needed' };
/** What each status means, in a sentence for each side. */
export const TICKET_STATUS_HELP: Record<TicketStatus, string> = {
  raised: `Waiting for the ${BRAND.team}.`,
  in_progress: `The ${BRAND.team} is working on it.`,
  pending: 'Waiting for a reply from the salon.',
  resolved: 'Sorted.',
  not_needed: 'Closed without a change (no longer needed, a duplicate, or not something we will change).',
};
export const OPEN_TICKET_STATUSES: readonly TicketStatus[] = ['raised', 'in_progress', 'pending'];
export const isOpenTicket = (s: string) => (OPEN_TICKET_STATUSES as readonly string[]).includes(s);

export const TICKET_CATEGORIES = ['question', 'bug', 'billing', 'feature', 'account', 'other'] as const;
export type TicketCategory = (typeof TICKET_CATEGORIES)[number];
export const TICKET_CATEGORY_LABELS: Record<TicketCategory, string> = {
  question: 'A question (how do I…?)',
  bug: 'Something is not working',
  billing: 'My plan or payment',
  feature: 'An idea or a request',
  account: 'Sign-in or accounts',
  other: 'Something else',
};

export const TICKET_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export type TicketPriority = (typeof TICKET_PRIORITIES)[number];
export const TICKET_PRIORITY_LABELS: Record<TicketPriority, string> = { low: 'Low', normal: 'Normal', high: 'High', urgent: 'Urgent: we cannot work' };

const body = z.string().trim().min(1, 'Write a message').max(5000, 'Keep it under 5,000 characters');

export const createTicketSchema = z.object({
  subject: z.string().trim().min(3, 'Give it a short title').max(200),
  category: z.enum(TICKET_CATEGORIES),
  priority: z.enum(TICKET_PRIORITIES).default('normal'),
  body,
  /** The screen they were on, to help reproduce a problem. */
  pageUrl: z.string().trim().max(500).optional(),
  branchId: optionalId,
});
export type CreateTicketInput = z.input<typeof createTicketSchema>;

export const ticketReplySchema = z.object({ body });

/** The salon closes its own ticket. */
export const salonTicketStatusSchema = z.object({ status: z.enum(['resolved', 'not_needed']) });

/** The AMS team replies and/or moves the ticket on. */
export const platformTicketReplySchema = z
  .object({ body: body.optional(), status: z.enum(TICKET_STATUSES).optional(), priority: z.enum(TICKET_PRIORITIES).optional() })
  .refine((v) => v.body || v.status || v.priority, { message: 'Write a reply or change the status' });

export const TICKET_FILTERS = ['open', 'all', ...TICKET_STATUSES] as const;
export const ticketListQuery = paginationQuery.extend({ status: z.enum(TICKET_FILTERS).default('open') });
export const PLATFORM_TICKET_FILTERS = ['needs_reply', ...TICKET_FILTERS] as const;
export type PlatformTicketFilter = (typeof PLATFORM_TICKET_FILTERS)[number];
export const platformTicketListQuery = paginationQuery.extend({ status: z.enum(PLATFORM_TICKET_FILTERS).default('needs_reply'), organizationId: optionalId });

export interface SupportTicketDto {
  id: string;
  number: number;
  subject: string;
  category: TicketCategory;
  priority: TicketPriority;
  status: TicketStatus;
  branchName: string | null;
  createdByName: string;
  createdAt: string;
  lastMessageAt: string;
  lastMessageSide: 'salon' | 'platform';
  /** The other side wrote since this side last looked. */
  unread: boolean;
  closedAt: string | null;
  messageCount: number;
  /** Platform views only. */
  organization?: { id: string; name: string; code: string };
}

export interface SupportMessageDto {
  id: string;
  side: 'salon' | 'platform';
  authorName: string;
  body: string;
  createdAt: string;
}

export interface SupportTicketDetail extends SupportTicketDto {
  pageUrl: string | null;
  messages: SupportMessageDto[];
}
