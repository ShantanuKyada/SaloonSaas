import { DateTime } from 'luxon';
import { sql } from 'kysely';
import { audit } from '../../core/audit.js';
import { assertBranchAccess, type AuthContext } from '../../core/auth-context.js';
import { AppError, notFound } from '../../core/errors.js';
import type { OrgSettings } from '../../core/validation.js';
import type { Tx } from '../../db/tenant.js';
import { createCustomerLink } from '../customer-portal/links.js';
import { availableChannels, cancelPendingNotifications, enqueueNotification } from '../notifications/outbox.js';
import { ensureDefaultTemplates } from '../notifications/templates.js';

const MINUTE = 60_000;
const REMINDER_EVENTS = ['appointment_reminder'] as const;

async function loadContext(tx: Tx, orgId: string, appointmentId: string) {
  const a = await tx
    .selectFrom('appointments as a')
    .innerJoin('branches as b', 'b.id', 'a.branchId')
    .innerJoin('organizations as o', 'o.id', 'a.organizationId')
    .select(['a.id', 'a.bookingNumber', 'a.customerId', 'a.branchId', 'a.startAt', 'a.status', 'a.version', 'b.name as branchName', 'b.phone as branchPhone', 'b.timezone', 'o.name as salonName'])
    .where('a.organizationId', '=', orgId)
    .where('a.id', '=', appointmentId)
    .executeTakeFirstOrThrow();
  const items = await tx
    .selectFrom('appointmentItems as ai')
    .innerJoin('services as s', 's.id', 'ai.serviceId')
    .leftJoin('staff as st', 'st.id', 'ai.staffId')
    .select(['s.name as serviceName', 'st.displayName as staffName', 'ai.sortOrder'])
    .where('ai.appointmentId', '=', appointmentId)
    .orderBy('ai.sortOrder')
    .execute();
  const local = a.startAt ? DateTime.fromJSDate(a.startAt).setZone(a.timezone) : null;
  return {
    appointment: a,
    variables: {
      salonName: a.salonName,
      branchName: a.branchName,
      branchPhone: a.branchPhone ?? '',
      bookingNumber: a.bookingNumber,
      services: items.map((i) => i.serviceName).join(', '),
      staff: [...new Set(items.map((i) => i.staffName).filter(Boolean))].join(', ') || 'our team',
      date: local ? local.toFormat('ccc, d LLLL') : '',
      time: local ? local.toFormat('h:mm a') : '',
      manageLink: '',
    },
  };
}

export type AppointmentMessage = 'confirmation' | 'cancellation' | 'rescheduled';

/**
 * Queues customer messages for an appointment inside the caller's transaction. Delivery happens later in the
 * worker; if no channel is configured or the customer opted out, nothing is queued and booking still succeeds.
 */
export async function queueAppointmentMessages(
  tx: Tx,
  auth: AuthContext,
  orgId: string,
  settings: OrgSettings,
  appointmentId: string,
  kind: AppointmentMessage,
  options: { reminders: boolean; message: boolean } = { reminders: kind !== 'cancellation', message: true },
): Promise<void> {
  const { appointment: a, variables } = await loadContext(tx, orgId, appointmentId);
  const startMs = a.startAt?.getTime() ?? 0;
  // The customer's private link (see, move or cancel it, and their other visits) goes with the booking's messages.
  // It is only made when the salon has a channel that can deliver it.
  if (kind !== 'cancellation' && (options.message || options.reminders) && (await availableChannels(tx, orgId)).size > 0) {
    variables.manageLink = await createCustomerLink(tx, orgId, a.id, a.customerId);
  }
  const base = { orgId, branchId: a.branchId, customerId: a.customerId, sourceType: 'appointment', sourceId: a.id, variables, createdBy: auth.userId || null };

  if (options.message) {
    if (kind === 'confirmation') {
      await enqueueNotification(tx, { ...base, eventType: 'appointment_confirmation', dedupeKey: `appt:${a.id}:confirm:${startMs}` });
    } else if (kind === 'rescheduled') {
      await enqueueNotification(tx, { ...base, eventType: 'appointment_rescheduled', dedupeKey: `appt:${a.id}:resched:${startMs}` });
    } else {
      await enqueueNotification(tx, { ...base, eventType: 'appointment_cancellation', dedupeKey: `appt:${a.id}:cancel:${a.version}` });
    }
  }

  if (options.reminders && a.startAt) {
    const now = Date.now();
    for (const offset of settings.reminderOffsetsMinutes) {
      const when = startMs - offset * MINUTE;
      if (when <= now + MINUTE) continue;
      await enqueueNotification(tx, {
        ...base,
        eventType: 'appointment_reminder',
        dedupeKey: `appt:${a.id}:reminder:${offset}:${startMs}`,
        scheduledFor: new Date(when),
      });
    }
  }
}

/** Reminders for a booking that was cancelled or moved must never go out. */
export async function cancelAppointmentReminders(tx: Tx, orgId: string, appointmentId: string, reason: string): Promise<void> {
  await cancelPendingNotifications(tx, orgId, 'appointment', appointmentId, [...REMINDER_EVENTS], reason);
}

/** A thank-you after the service is finished. Off until the owner switches it on (Messages → Automations). */
export async function queueVisitThankYou(tx: Tx, auth: AuthContext, orgId: string, appointmentId: string): Promise<void> {
  const { appointment: a, variables } = await loadContext(tx, orgId, appointmentId);
  await enqueueNotification(tx, {
    orgId,
    branchId: a.branchId,
    customerId: a.customerId,
    eventType: 'visit_thank_you',
    sourceType: 'appointment',
    sourceId: a.id,
    variables,
    createdBy: auth.userId || null,
    dedupeKey: `appt:${a.id}:thanks`,
  });
}

/**
 * The "Send confirmation again" and "Send reminder now" buttons. Unlike the automatic messages these are sent on request,
 * so the same booking can be messaged again, but not more than once every ten minutes.
 */
export async function sendAppointmentMessageNow(tx: Tx, auth: AuthContext, orgId: string, appointmentId: string, kind: 'confirmation' | 'reminder'): Promise<{ queued: number }> {
  const exists = await tx.selectFrom('appointments').select(['id', 'branchId', 'status', 'startAt']).where('organizationId', '=', orgId).where('id', '=', appointmentId).executeTakeFirst();
  if (!exists) throw notFound('Appointment');
  assertBranchAccess(auth, exists.branchId);
  if (!['scheduled', 'confirmed', 'checked_in'].includes(exists.status) || !exists.startAt || exists.startAt.getTime() < Date.now()) {
    throw new AppError(409, 'CONFLICT', 'Messages can only be sent for a booking that is still coming up.');
  }
  await ensureDefaultTemplates(tx, orgId);
  const eventType = kind === 'confirmation' ? 'appointment_confirmation' : 'appointment_reminder';
  const recent = await tx
    .selectFrom('notifications')
    .select('createdAt')
    .where('organizationId', '=', orgId)
    .where('sourceType', '=', 'appointment')
    .where('sourceId', '=', appointmentId)
    .where('eventType', '=', eventType)
    .where('dedupeKey', 'like', '%:manual:%')
    .where('status', 'not in', ['cancelled', 'skipped'])
    .where('createdAt', '>', sql<Date>`now() - interval '10 minutes'`)
    .executeTakeFirst();
  if (recent) throw new AppError(429, 'RATE_LIMITED', 'This message was just sent. Please wait a few minutes before sending it again.');

  const { appointment: a, variables } = await loadContext(tx, orgId, appointmentId);
  const queued = await enqueueNotification(tx, {
    orgId,
    branchId: a.branchId,
    customerId: a.customerId,
    eventType,
    sourceType: 'appointment',
    sourceId: a.id,
    variables,
    createdBy: auth.userId || null,
    dedupeKey: `appt:${a.id}:${kind}:manual:${Date.now()}`,
  });
  if (queued === 0) {
    throw new AppError(409, 'CONFLICT', 'Nothing could be queued: the customer has opted out or has no WhatsApp or email on file, this message is switched off under Messages → Automations, or messaging is not connected yet.');
  }
  await audit(tx, auth, { action: `appointment.message_${kind}`, entityType: 'appointment', entityId: appointmentId, branchId: a.branchId, summary: `${kind === 'confirmation' ? 'Confirmation' : 'Reminder'} sent again for booking ${a.bookingNumber}` });
  return { queued };
}
