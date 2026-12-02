-- 0022 Custom fields (AMS phase 4b): a business adds its own questions to clients and appointments, such as a clinic's
-- "Allergies" or a law firm's "Matter number". The answers live on the client or appointment row, keyed by the field's
-- key; the API checks them against these definitions (type, required, choices) on every write. Archiving a field hides it
-- but keeps the answers already given.

create table custom_fields (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations (id),
  entity          text not null check (entity in ('client', 'appointment')),
  -- Made from the label when the field is added and never changed, so stored answers always find their field.
  key             text not null check (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  label           text not null check (length(btrim(label)) between 1 and 60),
  type            text not null check (type in ('text', 'long_text', 'number', 'date', 'yes_no', 'choice')),
  -- The choices, for type 'choice'.
  options         text[] not null default '{}',
  required        boolean not null default false,
  position        integer not null default 0,
  status          text not null default 'active' check (status in ('active', 'archived')),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, entity, key),
  check (type <> 'choice' or cardinality(options) between 1 and 50)
);
create index custom_fields_entity on custom_fields (organization_id, entity, position);
select app_enable_tenant_rls('custom_fields');

alter table customers add column custom_values jsonb not null default '{}'::jsonb check (jsonb_typeof(custom_values) = 'object');
alter table appointments add column custom_values jsonb not null default '{}'::jsonb check (jsonb_typeof(custom_values) = 'object');
