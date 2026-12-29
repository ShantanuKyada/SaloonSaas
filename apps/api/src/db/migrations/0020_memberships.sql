-- 0020 Memberships: a salon sells a membership (say a year of "Gold") and members get perks:
-- * a member discount: an offer only members can use, applied by itself on their bills;
-- * free services included with it, used like a package's sessions;
-- * rewards for spending: after a set amount billed during the membership, more free services unlock.
-- A membership plan is a package of kind 'membership'. Selling it on a bill makes the customer a member until it ends.

alter table packages add column kind text not null default 'package' check (kind in ('package', 'membership'));
-- The member discount offer the plan looks after (null: no member discount).
alter table packages add column member_offer_id uuid;
alter table packages add constraint packages_member_offer_fk foreign key (organization_id, member_offer_id) references offers (organization_id, id);

-- A renewal bought before the current membership ends starts the day it ends (null: from the purchase).
alter table customer_packages add column starts_at timestamptz;
alter table customer_packages add constraint customer_packages_starts_check check (starts_at is null or expires_at > starts_at);

create table membership_rewards (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  package_id      uuid not null,
  spend_threshold bigint not null check (spend_threshold > 0),
  service_id      uuid not null,
  quantity        int not null check (quantity between 1 and 20),
  created_at      timestamptz not null default now(),
  foreign key (organization_id, package_id) references packages (organization_id, id) on delete cascade,
  foreign key (organization_id, service_id) references services (organization_id, id),
  unique (organization_id, id)
);
create index membership_rewards_package on membership_rewards (organization_id, package_id);
select app_enable_tenant_rls('membership_rewards');

-- Rewards a member has unlocked: the free sessions were added to their membership's services.
create table membership_reward_grants (
  id                       uuid primary key default gen_random_uuid(),
  organization_id          uuid not null,
  customer_package_id      uuid not null,
  reward_id                uuid,
  customer_package_item_id uuid not null,
  quantity                 int not null check (quantity > 0),
  spend_threshold          bigint not null,
  granted_at               timestamptz not null default now(),
  foreign key (organization_id, customer_package_id) references customer_packages (organization_id, id),
  foreign key (organization_id, reward_id) references membership_rewards (organization_id, id) on delete set null (reward_id),
  foreign key (organization_id, customer_package_item_id) references customer_package_items (organization_id, id),
  unique (customer_package_id, reward_id)
);
select app_enable_tenant_rls('membership_reward_grants');

-- Offers only members can use. Plans listed: members of those plans; none listed: any member.
alter table offers drop constraint offers_eligibility_check;
alter table offers add constraint offers_eligibility_check check (eligibility in ('all', 'first_visit', 'birthday', 'loyalty', 'specific_customers', 'members'));
create table offer_membership_plans (
  organization_id uuid not null,
  offer_id        uuid not null,
  package_id      uuid not null,
  primary key (offer_id, package_id),
  foreign key (organization_id, offer_id) references offers (organization_id, id) on delete cascade,
  foreign key (organization_id, package_id) references packages (organization_id, id) on delete cascade
);
select app_enable_tenant_rls('offer_membership_plans');
