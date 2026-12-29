import {
  BRAND,
  createTicketSchema,
  isOpenTicket,
  OPEN_TICKET_STATUSES,
  platformTicketListQuery,
  platformTicketReplySchema,
  salonTicketStatusSchema,
  ticketListQuery,
  ticketReplySchema,
  TICKET_STATUS_LABELS,
  type SupportMessageDto,
  type SupportTicketDetail,
  type SupportTicketDto,
  type TicketStatus,
} from '@salon/shared';
import { sql, type SelectQueryBuilder } from 'kysely';
import { audit } from '../../core/audit.js';
import { assertBranchAccess, hasPermission, requireOrgId, type AuthContext } from '../../core/auth-context.js';
import { AppError, notFound } from '../../core/errors.js';
import { createRouter, paged } from '../../core/router.js';
import type { DB } from '../../db/schema.generated.js';
import type { Tx } from '../../db/tenant.js';

// Support tickets. A salon raises a ticket (question, bug, billing, idea), the AMS team answers in the same thread
// and moves it through raised → in progress → pending (waiting for the salon) → resolved or not needed. A salon reply on
// a pending or closed ticket raises it again. Each side has an unread flag.

const ANY = ['support.raise', 'support.manage'] as const;
const CLOSED: TicketStatus[] = ['resolved', 'not_needed'];

type TicketQuery = SelectQueryBuilder<DB & { t: DB['supportTickets'] }, 't', object>;

function ticketColumns(q: TicketQuery) {
  return q
    .leftJoin('branches as b', 'b.id', 't.branchId')
    .select([
      't.id',
      't.number',
      't.subject',
      't.category',
      't.priority',
      't.status',
      'b.name as branchName',
      't.createdByName',
      't.createdAt',
      't.lastMessageAt',
      't.lastMessageSide',
      't.salonUnread',
      't.platformUnread',
      't.closedAt',
      't.pageUrl',
      't.organizationId',
      sql<number>`(select count(*) from support_ticket_messages m where m.ticket_id = t.id)`.as('messageCount'),
    ]);
}

type TicketRow = Awaited<ReturnType<ReturnType<typeof ticketColumns>['execute']>>[number];
const toDto = (r: TicketRow, side: 'salon' | 'platform', org?: { id: string; name: string; code: string }): SupportTicketDto => ({
  id: r.id,
  number: Number(r.number),
  subject: r.subject,
  category: r.category as SupportTicketDto['category'],
  priority: r.priority as SupportTicketDto['priority'],
  status: r.status as TicketStatus,
  branchName: r.branchName,
  createdByName: r.createdByName,
  createdAt: r.createdAt.toISOString(),
  lastMessageAt: r.lastMessageAt.toISOString(),
  lastMessageSide: r.lastMessageSide as 'salon' | 'platform',
  unread: side === 'salon' ? r.salonUnread : r.platformUnread,
  closedAt: r.closedAt?.toISOString() ?? null,
  messageCount: Number(r.messageCount),
  ...(org ? { organization: org } : {}),
});

async function messagesOf(t: Tx, ticketId: string): Promise<SupportMessageDto[]> {
  const rows = await t.selectFrom('supportTicketMessages').select(['id', 'side', 'authorName', 'body', 'createdAt']).where('ticketId', '=', ticketId).orderBy('createdAt').orderBy('id').execute();
  // The product's name is added here, not stored: replies saved under an earlier name ("Priya (… support)") follow it too.
  const author = (m: (typeof rows)[number]) => (m.side === 'platform' ? `${m.authorName.replace(/ \([^)]*\)$/, '')} (${BRAND.full})` : m.authorName);
  return rows.map((m) => ({ id: m.id, side: m.side as 'salon' | 'platform', authorName: author(m), body: m.body, createdAt: m.createdAt.toISOString() }));
}

const statusFilter = (status: string) => (status === 'open' ? [...OPEN_TICKET_STATUSES] : status === 'all' ? null : [status]);

// ───────────── The salon's side ─────────────
const r = createRouter('/support', 'Help & support');

/** Which tickets this login may see: managers see their salon's (within their branches), others their own. */
function visible(q: TicketQuery, auth: AuthContext): TicketQuery {
  const orgId = requireOrgId(auth);
  let scoped = q.where('t.organizationId', '=', orgId);
  if (hasPermission(auth, 'support.manage')) {
    if (!auth.allBranches) scoped = scoped.where((eb) => eb.or([eb('t.branchId', 'is', null), auth.branchIds.length ? eb('t.branchId', 'in', auth.branchIds) : eb.val(false), eb('t.createdBy', '=', auth.userId)]));
  } else {
    scoped = scoped.where('t.createdBy', '=', auth.userId);
  }
  return scoped;
}

async function visibleTicket(t: Tx, auth: AuthContext, id: string) {
  const row = await ticketColumns(visible(t.selectFrom('supportTickets as t'), auth)).where('t.id', '=', id).executeTakeFirst();
  if (!row) throw notFound('Ticket');
  return row;
}

r.get('/summary', { summary: 'Unread replies and open tickets, for the menu badge', permissions: [...ANY] }, async ({ tx, auth }) =>
  tx(async (t) => {
    const row = await visible(t.selectFrom('supportTickets as t'), auth)
      .select([sql<number>`count(*) filter (where t.salon_unread)`.as('unread'), sql<number>`count(*) filter (where t.status in ('raised', 'in_progress', 'pending'))`.as('open'), sql<number>`count(*) filter (where t.status = 'pending')`.as('waitingForYou')])
      .executeTakeFirstOrThrow();
    return { unread: Number(row.unread), open: Number(row.open), waitingForYou: Number(row.waitingForYou) };
  }),
);

r.get('/tickets', { summary: 'Support tickets', permissions: [...ANY], query: ticketListQuery }, async ({ tx, auth, query }) =>
  tx(async (t) => {
    let q = visible(t.selectFrom('supportTickets as t'), auth);
    const statuses = statusFilter(query.status);
    if (statuses) q = q.where('t.status', 'in', statuses);
    if (query.search) q = q.where((eb) => eb.or([eb('t.subject', 'ilike', `%${query.search}%`), eb(sql`t.number::text`, '=', query.search!.replace(/^#/, ''))]));
    const total = await q.select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirstOrThrow();
    const rows = await ticketColumns(q).orderBy('t.lastMessageAt', 'desc').limit(query.pageSize).offset((query.page - 1) * query.pageSize).execute();
    return paged(rows.map((x) => toDto(x, 'salon')), Number(total.n), query.page, query.pageSize);
  }),
);

r.post('/tickets', { summary: 'Raise a support ticket', permissions: [...ANY], body: createTicketSchema }, async ({ tx, auth, body }) =>
  tx(async (t) => {
    const orgId = requireOrgId(auth);
    const branchId = body.branchId ?? (auth.branchIds.length === 1 ? auth.branchIds[0]! : null);
    if (branchId) assertBranchAccess(auth, branchId);
    const ticket = await t
      .insertInto('supportTickets')
      .values({ organizationId: orgId, branchId, subject: body.subject, category: body.category, priority: body.priority, pageUrl: body.pageUrl || null, createdBy: auth.userId, createdByName: auth.fullName, platformUnread: true, lastMessageSide: 'salon' })
      .returning(['id', 'number'])
      .executeTakeFirstOrThrow();
    await t.insertInto('supportTicketMessages').values({ organizationId: orgId, ticketId: ticket.id, side: 'salon', authorId: auth.userId, authorName: auth.fullName, body: body.body }).execute();
    await audit(t, auth, { action: 'support.ticket_raised', entityType: 'support_ticket', entityId: ticket.id, branchId, summary: `Support ticket #${ticket.number} raised: ${body.subject}` });
    const row = await visibleTicket(t, auth, ticket.id);
    return { ...toDto(row, 'salon'), pageUrl: row.pageUrl, messages: await messagesOf(t, ticket.id) } satisfies SupportTicketDetail;
  }),
);

r.get('/tickets/:id', { summary: 'A support ticket and its conversation', permissions: [...ANY] }, async ({ tx, auth, params }) =>
  tx(async (t) => {
    const row = await visibleTicket(t, auth, params.id!);
    // Seen: the AMS team's reply is no longer new for the salon.
    if (row.salonUnread) await t.updateTable('supportTickets').set({ salonUnread: false }).where('id', '=', row.id).execute();
    return { ...toDto({ ...row, salonUnread: false }, 'salon'), pageUrl: row.pageUrl, messages: await messagesOf(t, row.id) } satisfies SupportTicketDetail;
  }),
);

r.post('/tickets/:id/messages', { summary: 'Reply on a ticket (a pending or closed ticket is raised again)', permissions: [...ANY], body: ticketReplySchema }, async ({ tx, auth, params, body }) =>
  tx(async (t) => {
    const row = await visibleTicket(t, auth, params.id!);
    await t.insertInto('supportTicketMessages').values({ organizationId: row.organizationId, ticketId: row.id, side: 'salon', authorId: auth.userId, authorName: auth.fullName, body: body.body }).execute();
    const reopen = row.status === 'pending' || !isOpenTicket(row.status);
    await t
      .updateTable('supportTickets')
      .set({ platformUnread: true, lastMessageAt: new Date(), lastMessageSide: 'salon', updatedAt: new Date(), ...(reopen ? { status: 'raised', closedAt: null } : {}) })
      .where('id', '=', row.id)
      .execute();
    const after = await visibleTicket(t, auth, row.id);
    return { ...toDto(after, 'salon'), pageUrl: after.pageUrl, messages: await messagesOf(t, row.id) } satisfies SupportTicketDetail;
  }),
);

r.post('/tickets/:id/status', { summary: 'Close a ticket: resolved, or not needed any more', permissions: [...ANY], body: salonTicketStatusSchema, status: 200 }, async ({ tx, auth, params, body }) =>
  tx(async (t) => {
    const row = await visibleTicket(t, auth, params.id!);
    if (!isOpenTicket(row.status)) throw new AppError(409, 'CONFLICT', 'This ticket is already closed. Write a reply to raise it again.');
    const note = body.status === 'resolved' ? 'Marked as resolved.' : 'Marked as not needed any more.';
    await t.insertInto('supportTicketMessages').values({ organizationId: row.organizationId, ticketId: row.id, side: 'salon', authorId: auth.userId, authorName: auth.fullName, body: note }).execute();
    await t.updateTable('supportTickets').set({ status: body.status, closedAt: new Date(), platformUnread: true, lastMessageAt: new Date(), lastMessageSide: 'salon', updatedAt: new Date() }).where('id', '=', row.id).execute();
    const after = await visibleTicket(t, auth, row.id);
    return { ...toDto(after, 'salon'), pageUrl: after.pageUrl, messages: await messagesOf(t, row.id) } satisfies SupportTicketDetail;
  }),
);

// ───────────── The AMS team's side ─────────────
const p = createRouter('/platform/support', 'Platform support');

/** Waiting for the AMS team: newly raised, or the salon wrote again on a ticket the team already picked up. */
const NEEDS_REPLY = sql<boolean>`(t.status = 'raised' or (t.platform_unread and t.status in ('in_progress', 'pending')))`;

async function platformTicket(t: Tx, id: string) {
  const row = await ticketColumns(t.selectFrom('supportTickets as t')).where('t.id', '=', id).executeTakeFirst();
  if (!row) throw notFound('Ticket');
  const org = await t.selectFrom('organizations').select(['id', 'name', 'code']).where('id', '=', row.organizationId).executeTakeFirstOrThrow();
  return { row, org: { id: org.id, name: org.name, code: String(org.code) } };
}

p.get('/summary', { summary: 'Tickets waiting for the AMS team', auth: 'platform' }, async ({ tx }) =>
  tx(async (t) => {
    const row = await t
      .selectFrom('supportTickets as t')
      .select([
        sql<number>`count(*) filter (where ${NEEDS_REPLY})`.as('needsReply'),
        sql<number>`count(*) filter (where t.status in ('raised', 'in_progress', 'pending'))`.as('open'),
        sql<number>`count(*) filter (where t.status in ('raised', 'in_progress', 'pending') and t.priority = 'urgent')`.as('urgent'),
      ])
      .executeTakeFirstOrThrow();
    return { needsReply: Number(row.needsReply), open: Number(row.open), urgent: Number(row.urgent) };
  }),
);

p.get('/tickets', { summary: 'Every salon’s support tickets', auth: 'platform', query: platformTicketListQuery }, async ({ tx, query }) =>
  tx(async (t) => {
    let q: TicketQuery = t.selectFrom('supportTickets as t');
    if (query.status === 'needs_reply') q = q.where(NEEDS_REPLY);
    else {
      const statuses = statusFilter(query.status);
      if (statuses) q = q.where('t.status', 'in', statuses);
    }
    if (query.organizationId) q = q.where('t.organizationId', '=', query.organizationId);
    if (query.search) {
      const term = `%${query.search}%`;
      q = q.where((eb) =>
        eb.or([
          eb('t.subject', 'ilike', term),
          eb('t.organizationId', 'in', eb.selectFrom('organizations').select('id').where((o) => o.or([o('name', 'ilike', term), o('code', 'ilike', term)]))),
          eb(sql`t.number::text`, '=', query.search!.replace(/^#/, '')),
        ]),
      );
    }
    const total = await q.select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirstOrThrow();
    const rows = await ticketColumns(q)
      // Urgent open tickets first, then the longest-waiting (or the newest, outside "needs a reply").
      .orderBy(sql`case when t.priority = 'urgent' and t.status in ('raised', 'in_progress', 'pending') then 0 else 1 end`)
      .orderBy('t.lastMessageAt', query.status === 'needs_reply' ? 'asc' : 'desc')
      .limit(query.pageSize)
      .offset((query.page - 1) * query.pageSize)
      .execute();
    const orgIds = [...new Set(rows.map((x) => x.organizationId))];
    const orgs = orgIds.length ? await t.selectFrom('organizations').select(['id', 'name', 'code']).where('id', 'in', orgIds).execute() : [];
    const orgOf = (id: string) => {
      const o = orgs.find((x) => x.id === id)!;
      return { id: o.id, name: o.name, code: String(o.code) };
    };
    return paged(rows.map((x) => toDto(x, 'platform', orgOf(x.organizationId))), Number(total.n), query.page, query.pageSize);
  }),
);

p.get('/tickets/:id', { summary: 'A ticket and its conversation', auth: 'platform' }, async ({ tx, params }) =>
  tx(async (t) => {
    const { row, org } = await platformTicket(t, params.id!);
    if (row.platformUnread) await t.updateTable('supportTickets').set({ platformUnread: false }).where('id', '=', row.id).execute();
    return { ...toDto({ ...row, platformUnread: false }, 'platform', org), pageUrl: row.pageUrl, messages: await messagesOf(t, row.id) } satisfies SupportTicketDetail;
  }),
);

p.post('/tickets/:id/reply', { summary: 'Reply to the salon and/or move the ticket on', auth: 'platform', body: platformTicketReplySchema, status: 200 }, async ({ tx, auth, params, body }) =>
  tx(async (t) => {
    const { row, org } = await platformTicket(t, params.id!);
    const now = new Date();
    const changes: string[] = [];
    if (body.body) {
      await t.insertInto('supportTicketMessages').values({ organizationId: row.organizationId, ticketId: row.id, side: 'platform', authorId: auth.userId, authorName: auth.fullName.split(' ')[0]!, body: body.body }).execute();
    }
    if (body.status && body.status !== row.status) changes.push(`status ${TICKET_STATUS_LABELS[row.status as TicketStatus]} → ${TICKET_STATUS_LABELS[body.status]}`);
    await t
      .updateTable('supportTickets')
      .set({
        updatedAt: now,
        platformUnread: false,
        ...(body.body ? { salonUnread: true, lastMessageAt: now, lastMessageSide: 'platform' } : {}),
        ...(body.status && body.status !== row.status ? { status: body.status, closedAt: CLOSED.includes(body.status) ? now : null, salonUnread: true } : {}),
        ...(body.priority ? { priority: body.priority } : {}),
      })
      .where('id', '=', row.id)
      .execute();
    if (changes.length) {
      await audit(t, auth, { organizationId: row.organizationId, action: 'support.ticket_updated', entityType: 'support_ticket', entityId: row.id, summary: `Support ticket #${row.number}: ${changes.join(', ')}` });
    }
    const after = await platformTicket(t, row.id);
    return { ...toDto(after.row, 'platform', org), pageUrl: after.row.pageUrl, messages: await messagesOf(t, row.id) } satisfies SupportTicketDetail;
  }),
);

export const supportRoutes = r;
export const platformSupportRoutes = p;
