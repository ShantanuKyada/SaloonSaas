-- 0025 Two more message triggers: a thank-you after a finished visit and a bill sent on request.
--
-- Templates for existing salons are added by the application the first time the salon opens Messages → Automations
-- (or uses one of the new buttons), from the same default wording that new salons receive, so the wording lives in one place.
--
-- The list keeps every type allowed before (0012 added staff_new_booking, the message to the team member).

alter table notification_templates drop constraint notification_templates_event_type_check;
alter table notification_templates add constraint notification_templates_event_type_check check (event_type in (
  'appointment_confirmation', 'appointment_reminder', 'appointment_cancellation', 'appointment_rescheduled',
  'payment_receipt', 'outstanding_reminder', 'offer', 'birthday', 're_engagement', 'staff_new_booking', 'visit_thank_you', 'invoice_sent'));
