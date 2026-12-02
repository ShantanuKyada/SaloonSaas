import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../src/core/passwords.js';
import { withSystem } from '../src/db/tenant.js';
import { authed, createBranch, createTenant, createUserWithRole, login, PASSWORD, type Tenant } from './helpers.js';

// Support tickets: the salon raises, the SalonOS team answers, both see what is new.

let t: Tenant;
let other: Tenant;
let admin: ReturnType<typeof authed>;
let owner: ReturnType<typeof authed>;
let reception: ReturnType<typeof authed>;
let reception2: ReturnType<typeof authed>;
let manager: ReturnType<typeof authed>;
let ticketId: string;

beforeAll(async () => {
  t = await createTenant('support');
  other = await createTenant('support2');
  owner = authed(t.owner.token);
  reception = authed((await createUserWithRole(t, 'receptionist', { name: 'Riya Desk' })).token);
  reception2 = authed((await createUserWithRole(t, 'receptionist', { name: 'Ravi Desk' })).token);
  manager = authed((await createUserWithRole(t, 'branch_manager')).token);
  const email = `admin-${randomUUID().slice(0, 6)}@platform.test`;
  await withSystem(async (tx) => tx.insertInto('users').values({ email, fullName: 'Priya Platform', passwordHash: await hashPassword(PASSWORD), isPlatformAdmin: true }).execute());
  admin = authed(await login(email));
});

describe('a ticket from raising to resolved', () => {
  it('the desk raises a ticket; it waits for the SalonOS team', async () => {
    const res = await reception.post('/support/tickets').send({ subject: 'Bill prints twice', category: 'bug', priority: 'high', body: 'Every bill prints two copies since yesterday.', pageUrl: '/billing/bills' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    ticketId = res.body.data.id;
    expect(res.body.data).toMatchObject({ status: 'raised', category: 'bug', priority: 'high', createdByName: 'Riya Desk', branchName: 'Main Branch', messageCount: 1, unread: false });
    expect(res.body.data.number).toBeGreaterThan(0);
    expect(res.body.data.messages).toEqual([expect.objectContaining({ side: 'salon', authorName: 'Riya Desk', body: 'Every bill prints two copies since yesterday.' })]);

    const log = await owner.get('/audit?action=support.ticket_raised');
    expect(log.body.data[0].summary).toBe(`Support ticket #${res.body.data.number} raised: Bill prints twice`);
  });

  it('the SalonOS team sees it under "needs a reply", answers and sets it pending', async () => {
    expect((await admin.get('/platform/support/summary')).body.data.needsReply).toBeGreaterThanOrEqual(1);
    const inbox = await admin.get(`/platform/support/tickets?status=needs_reply&organizationId=${t.orgId}`);
    expect(inbox.body.data.map((x: { id: string }) => x.id)).toContain(ticketId);
    expect(inbox.body.data[0]).toMatchObject({ unread: true, organization: { id: t.orgId } });

    const opened = await admin.get(`/platform/support/tickets/${ticketId}`);
    expect(opened.body.data).toMatchObject({ unread: false, pageUrl: '/billing/bills' });
    const reply = await admin.post(`/platform/support/tickets/${ticketId}/reply`).send({ body: 'Which printer do you use?', status: 'pending' });
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    expect(reply.body.data.status).toBe('pending');
    expect(reply.body.data.messages.at(-1)).toMatchObject({ side: 'platform', authorName: 'Priya (SalonOS support)' });
    // Answered: no longer waiting for the team.
    const after = await admin.get(`/platform/support/tickets?status=needs_reply&organizationId=${t.orgId}`);
    expect(after.body.data.map((x: { id: string }) => x.id)).not.toContain(ticketId);
  });

  it('the salon sees the reply as new until it opens the ticket', async () => {
    expect((await reception.get('/support/summary')).body.data).toMatchObject({ unread: 1, open: 1, waitingForYou: 1 });
    const list = await reception.get('/support/tickets');
    expect(list.body.data[0]).toMatchObject({ id: ticketId, unread: true, status: 'pending', lastMessageSide: 'platform' });
    await reception.get(`/support/tickets/${ticketId}`);
    expect((await reception.get('/support/summary')).body.data.unread).toBe(0);
  });

  it('a salon reply on a pending ticket raises it again for the SalonOS team', async () => {
    const res = await reception.post(`/support/tickets/${ticketId}/messages`).send({ body: 'An Epson TM-T82.' });
    expect(res.body.data.status).toBe('raised');
    const inbox = await admin.get(`/platform/support/tickets?status=needs_reply&organizationId=${t.orgId}`);
    expect(inbox.body.data.map((x: { id: string }) => x.id)).toContain(ticketId);
  });

  it('the salon closes it as resolved; a later reply opens it again', async () => {
    const closed = await reception.post(`/support/tickets/${ticketId}/status`).send({ status: 'resolved' });
    expect(closed.status).toBe(200);
    expect(closed.body.data).toMatchObject({ status: 'resolved', closedAt: expect.any(String) });
    expect(closed.body.data.messages.at(-1).body).toBe('Marked as resolved.');
    expect((await reception.post(`/support/tickets/${ticketId}/status`).send({ status: 'not_needed' })).status).toBe(409);
    const reopened = await reception.post(`/support/tickets/${ticketId}/messages`).send({ body: 'It is back again.' });
    expect(reopened.body.data).toMatchObject({ status: 'raised', closedAt: null });
  });

  it('the SalonOS team closes it as not needed, and the change is logged for the salon', async () => {
    const res = await admin.post(`/platform/support/tickets/${ticketId}/reply`).send({ body: 'This is the printer driver; please update it.', status: 'not_needed' });
    expect(res.body.data.status).toBe('not_needed');
    const log = await owner.get('/audit?action=support.ticket_updated');
    expect(log.body.data[0].summary).toMatch(/: status Raised → Not needed$/);
  });
});

describe('who sees which tickets', () => {
  it('the desk sees only its own; managers and owners see the salon’s; other salons see none', async () => {
    const mine = await reception2.post('/support/tickets').send({ subject: 'How do I add a holiday?', category: 'question', body: 'Diwali is coming.' });
    expect(mine.status).toBe(201);
    const riya = (await reception.get('/support/tickets?status=all')).body.data.map((x: { id: string }) => x.id);
    expect(riya).not.toContain(mine.body.data.id);
    expect((await reception.get(`/support/tickets/${mine.body.data.id}`)).status).toBe(404);

    expect((await manager.get('/support/tickets?status=all')).body.data.map((x: { id: string }) => x.id)).toEqual(expect.arrayContaining([mine.body.data.id, ticketId]));
    expect((await owner.get('/support/tickets?status=all')).body.data.length).toBeGreaterThanOrEqual(2);
    expect((await authed(other.owner.token).get('/support/tickets?status=all')).body.data).toEqual([]);
    expect((await authed(other.owner.token).get(`/support/tickets/${ticketId}`)).status).toBe(404);
  });

  it('a branch manager sees tickets of their own branches only', async () => {
    const second = await createBranch(t, 'Second', 'SEC');
    const res = await owner.post('/support/tickets').send({ subject: 'Second branch printer', category: 'bug', body: 'Broken.', branchId: second });
    expect(res.status).toBe(201);
    expect((await manager.get('/support/tickets?status=all')).body.data.map((x: { id: string }) => x.id)).not.toContain(res.body.data.id);
  });

  it('stylists cannot raise tickets by default, and salon users cannot use the platform inbox', async () => {
    const stylist = authed((await createUserWithRole(t, 'staff')).token);
    expect((await stylist.post('/support/tickets').send({ subject: 'Hello there', category: 'other', body: 'Hi' })).status).toBe(403);
    expect((await owner.get('/platform/support/tickets')).status).toBe(403);
    expect((await owner.post(`/platform/support/tickets/${ticketId}/reply`).send({ body: 'x' })).status).toBe(403);
  });

  it('refuses tickets without a proper subject, category or message', async () => {
    expect((await reception.post('/support/tickets').send({ subject: 'Hi', category: 'bug', body: 'x' })).status).toBe(400);
    expect((await reception.post('/support/tickets').send({ subject: 'Hello there', category: 'complaint', body: 'x' })).status).toBe(400);
    expect((await reception.post('/support/tickets').send({ subject: 'Hello there', category: 'bug', body: '   ' })).status).toBe(400);
    expect((await admin.post(`/platform/support/tickets/${ticketId}/reply`).send({})).status).toBe(400);
  });
});
