import { formatMoney } from '@salon/shared';
import { DateTime } from 'luxon';
import { sql } from 'kysely';
import { audit } from '../../core/audit.js';
import { requireOrgId, type AuthContext } from '../../core/auth-context.js';
import { AppError } from '../../core/errors.js';
import type { Tx } from '../../db/tenant.js';
import { enqueueNotification } from '../notifications/outbox.js';
import { ensureDefaultTemplates } from '../notifications/templates.js';
import { loadInvoiceDto } from './invoices.js';

/**
 * The "Send bill" button: the bill's number, total, what was paid and what is still due, by WhatsApp or email depending
 * on what the customer has agreed to. A bill can be sent again, but not more than once every ten minutes.
 */
export async function sendInvoiceMessage(tx: Tx, auth: AuthContext, invoiceId: string): Promise<{ queued: number }> {
  const orgId = requireOrgId(auth);
  const bill = await loadInvoiceDto(tx, auth, invoiceId);
  if (bill.status === 'void') throw new AppError(409, 'CONFLICT', 'A cancelled bill cannot be sent.');
  await ensureDefaultTemplates(tx, orgId);

  const recent = await tx
    .selectFrom('notifications')
    .select('createdAt')
    .where('organizationId', '=', orgId)
    .where('sourceType', '=', 'invoice')
    .where('sourceId', '=', invoiceId)
    .where('status', 'not in', ['cancelled', 'skipped'])
    .where('createdAt', '>', sql<Date>`now() - interval '10 minutes'`)
    .executeTakeFirst();
  if (recent) throw new AppError(429, 'RATE_LIMITED', 'This bill was just sent. Please wait a few minutes before sending it again.');

  const currency = bill.organization.currency;
  const queued = await enqueueNotification(tx, {
    orgId,
    branchId: bill.branchId,
    customerId: bill.customer.id,
    eventType: 'invoice_sent',
    sourceType: 'invoice',
    sourceId: bill.id,
    dedupeKey: `invoice:${bill.id}:send:${Date.now()}`,
    createdBy: auth.userId || null,
    variables: {
      salonName: bill.organization.name,
      branchName: bill.branch.name,
      branchPhone: bill.branch.phone ?? '',
      billNumber: bill.invoiceNumber,
      amount: formatMoney(bill.grandTotal, currency),
      paid: formatMoney(bill.amountPaid, currency),
      balance: formatMoney(Math.max(bill.balanceDue, 0), currency),
      date: DateTime.fromISO(bill.invoiceDate).toFormat('d LLL yyyy'),
    },
  });
  if (queued === 0) {
    throw new AppError(409, 'CONFLICT', `Nothing could be queued: ${bill.customer.fullName} has opted out or has no WhatsApp or email on file, this message is switched off under Messages → Automations, or messaging is not connected yet.`);
  }
  await audit(tx, auth, { action: 'invoice.sent', entityType: 'invoice', entityId: bill.id, branchId: bill.branchId, summary: `Bill ${bill.invoiceNumber} sent to ${bill.customer.fullName}` });
  return { queued };
}
