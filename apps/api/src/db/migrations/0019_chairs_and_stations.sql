-- 0019 Chairs and stations: how many of each a branch has, so it never books more services at once than it has places
-- for (15 stylists but 8 hair chairs → at most 8 hair services at the same time).
-- * resource_types: the kinds of place, named by the salon ("Hair chair", "Facial bed", "Pedicure station").
-- * branch_resources: how many of each a branch has. No row means no limit at that branch.
-- * services.resource_type_id: the kind of place a service needs while it is done (none: no limit).
-- A service holds its place from its start until its cleaning time ends, exactly like the team member's time.

create table resource_types (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations (id),
  name            citext not null check (length(btrim(name)) between 2 and 60),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (organization_id, name),
  unique (organization_id, id)
);
select app_enable_tenant_rls('resource_types');

create table branch_resources (
  organization_id  uuid not null,
  branch_id        uuid not null,
  resource_type_id uuid not null,
  quantity         int not null check (quantity between 0 and 500),
  updated_at       timestamptz not null default now(),
  primary key (branch_id, resource_type_id),
  foreign key (organization_id, branch_id) references branches (organization_id, id),
  foreign key (organization_id, resource_type_id) references resource_types (organization_id, id) on delete cascade
);
select app_enable_tenant_rls('branch_resources');

alter table services add column resource_type_id uuid;
alter table services add constraint services_resource_type_fk foreign key (organization_id, resource_type_id) references resource_types (organization_id, id);
create index services_resource_type on services (organization_id, resource_type_id) where resource_type_id is not null;
