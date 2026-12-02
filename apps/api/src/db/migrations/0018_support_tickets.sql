-- 0018 Support tickets: a salon asks the SalonOS team for help (a question, a bug, billing, a feature) and the two sides
-- talk in a thread until it is resolved or not needed.
-- Statuses: raised (waiting for the SalonOS team), in_progress (the team is on it), pending (waiting for the salon's
-- reply), resolved, not_needed. A salon reply on a pending, resolved or not-needed ticket raises it again.
-- Each side has an unread flag so both know when the other has written.

create table support_tickets (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references organizations (id),
  number            bigint generated always as identity unique,
  branch_id         uuid,
  subject           text not null check (length(btrim(subject)) between 3 and 200),
  category          text not null check (category in ('question', 'bug', 'billing', 'feature', 'account', 'other')),
  priority          text not null default 'normal' check (priority in ('low', 'normal', 'high', 'urgent')),
  status            text not null default 'raised' check (status in ('raised', 'in_progress', 'pending', 'resolved', 'not_needed')),
  page_url          text check (page_url is null or length(page_url) <= 500),
  created_by        uuid references users (id),
  created_by_name   text not null,
  salon_unread      boolean not null default false,
  platform_unread   boolean not null default true,
  last_message_at   timestamptz not null default now(),
  last_message_side text not null default 'salon' check (last_message_side in ('salon', 'platform')),
  closed_at         timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  foreign key (organization_id, branch_id) references branches (organization_id, id),
  unique (organization_id, id)
);
create index support_tickets_org on support_tickets (organization_id, last_message_at desc);
create index support_tickets_open on support_tickets (status, last_message_at desc) where status in ('raised', 'in_progress', 'pending');
select app_enable_tenant_rls('support_tickets');

create table support_ticket_messages (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  ticket_id       uuid not null,
  side            text not null check (side in ('salon', 'platform')),
  author_id       uuid references users (id),
  -- Kept as written: the salon cannot look up platform users, and names should read as they were.
  author_name     text not null,
  body            text not null check (length(btrim(body)) between 1 and 5000),
  created_at      timestamptz not null default now(),
  foreign key (organization_id, ticket_id) references support_tickets (organization_id, id)
);
create index support_ticket_messages_ticket on support_ticket_messages (ticket_id, created_at);
select app_enable_tenant_rls('support_ticket_messages');

-- Who may use it: everyone who runs the desk can raise tickets and follow their own; owners and branch managers follow
-- all of their salon's. (The permission catalogue is synced after migrations, so the two keys are added here first.)
insert into permissions (key, module, label) values
  ('support.raise', 'Administration', 'Raise support tickets and follow their own'),
  ('support.manage', 'Administration', 'See and answer all of the salon''s support tickets')
on conflict (key) do nothing;
insert into role_permissions (organization_id, role_id, permission_key)
select r.organization_id, r.id, p.key
from roles r
cross join (values ('support.raise'), ('support.manage')) as p (key)
where r.key = 'branch_manager' or (r.key = 'receptionist' and p.key = 'support.raise')
on conflict do nothing;
