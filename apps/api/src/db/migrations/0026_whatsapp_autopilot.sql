-- 0026 WhatsApp works on its own once a salon connects.
--
-- WhatsApp only delivers a business-initiated message when its wording was approved by Meta beforehand (a "message
-- template"). Instead of asking every salon to create those by hand, the application submits each message's wording to
-- the salon's WhatsApp Business Account, follows the approval, and sends with the approved version. One row per wording
-- that was submitted: editing a message creates a new row, and the last approved row keeps being used until the new
-- wording is approved, so sending never stops while Meta reviews a change.

create table whatsapp_templates (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references organizations (id),
  -- Templates belong to one WhatsApp Business Account; switching accounts starts the approvals again.
  waba_id          text not null check (length(waba_id) between 1 and 40),
  event_type       text not null check (event_type in (
                     'appointment_confirmation', 'appointment_reminder', 'appointment_cancellation', 'appointment_rescheduled',
                     'payment_receipt', 'outstanding_reminder', 'offer', 'birthday', 're_engagement', 'staff_new_booking',
                     'visit_thank_you', 'invoice_sent')),
  name             text not null check (name ~ '^[a-z0-9_]{1,512}$'),
  language         text not null check (length(language) between 2 and 10),
  category         text not null check (category in ('UTILITY', 'MARKETING')),
  -- The wording exactly as submitted, with Meta's numbered placeholders {{1}}, {{2}}…
  body             text not null check (length(body) between 1 and 1024),
  -- Which of our placeholders each number stands for, in order (["customerName", "salonName", …]).
  params           jsonb not null default '[]'::jsonb,
  status           text not null check (status in ('pending', 'approved', 'rejected', 'paused', 'disabled', 'error')),
  -- Why Meta rejected or paused it, or why it could not be submitted, in words a salon owner understands.
  reason           text check (reason is null or length(reason) <= 500),
  meta_template_id text,
  submitted_at     timestamptz not null default now(),
  checked_at       timestamptz,
  approved_at      timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (organization_id, waba_id, name, language),
  unique (organization_id, id)
);
create index whatsapp_templates_lookup on whatsapp_templates (organization_id, waba_id, event_type, status, approved_at desc);
create index whatsapp_templates_pending on whatsapp_templates (status) where status = 'pending';
select app_enable_tenant_rls('whatsapp_templates');

-- What Meta last said about a WhatsApp connection: the number it sends from, whether WhatsApp lets it send, and every
-- problem that blocks it (payment method, business verification, …), so the salon sees it instead of missing messages.
alter table organization_integrations add column health jsonb;
