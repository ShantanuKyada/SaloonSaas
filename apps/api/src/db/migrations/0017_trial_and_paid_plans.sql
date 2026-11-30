-- 0017 Two plans, and screens per role.
-- * Plans: a free trial (the first two months) and the paid plan. Salons on the old paid plans (starter, growth,
--   enterprise) become "paid"; each plan's end is trial_ends_at or current_period_ends_at ("paid until"). Where a salon
--   stands (ending soon, ended) is worked out from these dates, not stored.
-- * roles.hidden_screens: screens the platform hides from that role in that salon (see SCREENS in
--   packages/shared/src/screens.ts). Permissions are unchanged; this only decides what the role sees.

alter table organizations drop constraint if exists organizations_subscription_plan_check;
update organizations set subscription_plan = 'paid' where subscription_plan in ('starter', 'growth', 'enterprise');
alter table organizations add constraint organizations_subscription_plan_check check (subscription_plan in ('trial', 'paid'));

-- A free trial lasts two months from the day the salon joined (it used to be 30 days).
update organizations
set trial_ends_at = created_at + interval '2 months'
where subscription_plan = 'trial' and (trial_ends_at is null or trial_ends_at < created_at + interval '2 months');

-- Keep the older status column in step with the plan.
update organizations set subscription_status = case subscription_plan when 'paid' then 'active' else 'trialing' end;

alter table roles add column hidden_screens text[] not null default '{}';
