# Entity-relationship diagrams

Generated from the live schema by `npm run db:erd -w @salon/api` (78 tables, 29 migrations applied). Do not edit by hand:
re-run the script after adding a migration. Only key columns are shown; the SQL migrations in
`apps/api/src/db/migrations` are the full definition.

Conventions that hold for every table below:

* UUID primary keys; `timestamptz` for every instant; money in integer minor units (paise); statuses are text with CHECK constraints.
* Tenant-owned tables have `organization_id` and **row-level security** (74 tables). The runtime database role is not the table owner, so
  the policies always apply; migrations run as a separate owner role.
* Foreign keys to tenant-owned tables are composite `(organization_id, id)`, so a row can never point at another tenant's data.

## Tenancy, users and access control

Every tenant-owned table carries `organization_id`; branch-scoped data also carries `branch_id`. Users reach branches through `user_branches` and permissions through their role.

A business's own setup lives on `organizations`: its `industry` (whose words and starting setup it uses) and the `preset_version` it started on, the words it changed (`wording`, overrides only), its brand colour and light/dark default (`theme_primary`, `theme_mode`), the addresses of its logo and browser tab icon (`logo_url`, `favicon_url`; the image bytes are in `organization_assets`), the features the platform switched off (`disabled_features`) and its plan. Booking times, tax and document prefixes are in `organization_settings`. The platform's *Add a business* wizard creates the organization, its owner, its locations and their `branch_hours`, its settings, starter service groups and skills, its custom fields and its logo in one transaction.

```mermaid
erDiagram
  branches ||--o{ branch_hours : "branch_id"
  branches ||--o{ holidays : "branch_id"
  branches ||--o{ organization_integrations : "branch_id"
  branches ||--o{ user_branches : "branch_id"
  organizations ||--o{ branches : "org"
  organizations ||--o{ holidays : "org"
  organizations ||--o{ organization_assets : "org"
  organizations ||--o{ organization_integrations : "org"
  organizations ||--o{ organization_settings : "org"
  organizations ||--o{ roles : "org"
  organizations ||--o{ user_recovery_codes : "org"
  organizations ||--o{ users : "org"
  permissions ||--o{ role_permissions : "permission_key"
  roles ||--o{ role_permissions : "role_id"
  roles ||--o{ users : "role_id"
  users ||--o{ branches : "manager_user_id"
  users ||--o{ refresh_tokens : "user_id"
  users ||--o{ user_branches : "user_id"
  users ||--o{ user_recovery_codes : "user_id"
  organizations {
    uuid id PK
    citext code
    text name
    citext email
    text logo_url
    text status
    text subscription_plan
    int max_branches
    array disabled_features
    text industry
    smallint preset_version
    jsonb wording
    text theme_primary
    text theme_mode
    text favicon_url
  }
  organization_settings {
    uuid organization_id PK
    int slot_interval_minutes
    int default_buffer_minutes
  }
  organization_integrations {
    uuid id PK
    uuid branch_id FK
    text status
  }
  organization_assets {
    uuid organization_id PK
    text kind PK
    text content_type
    text sha256
  }
  branches {
    uuid id PK
    citext code
    text name
    citext email
    uuid manager_user_id FK
    text status
  }
  branch_hours {
    uuid branch_id PK
    smallint weekday PK
  }
  holidays {
    uuid id PK
    uuid branch_id FK
    date date
    text name
  }
  users {
    uuid id PK
    uuid role_id FK
    citext email
    text full_name
    text status
  }
  user_branches {
    uuid user_id PK
    uuid branch_id PK
  }
  user_recovery_codes {
    uuid id PK
    uuid user_id FK
  }
  roles {
    uuid id PK
    text name
  }
  role_permissions {
    uuid role_id PK
    text permission_key PK
  }
  permissions {
    text key PK
  }
  refresh_tokens {
    uuid id PK
    uuid user_id FK
  }
```

## Services, chairs and stations, packages and offers

The catalogue. Services belong to a category, require expertise and are priced per branch when needed. A service may need a kind of chair or station (`resource_types`); `branch_resources` says how many each branch has. Packages bundle services; offers discount bills. A membership plan is a package of kind `membership`: its member discount is an offer for members (`member_offer_id`, `offer_membership_plans`), and `membership_rewards` add free services once a member has spent enough.

```mermaid
erDiagram
  expertise ||--o{ service_expertise : "expertise_id"
  offers ||--o{ offer_branches : "offer_id"
  offers ||--o{ offer_categories : "offer_id"
  offers ||--o{ offer_customers : "offer_id"
  offers ||--o{ offer_membership_plans : "offer_id"
  offers ||--o{ offer_services : "offer_id"
  offers ||--o{ packages : "member_offer_id"
  packages ||--o{ membership_rewards : "package_id"
  packages ||--o{ offer_membership_plans : "package_id"
  packages ||--o{ package_branches : "package_id"
  packages ||--o{ package_items : "package_id"
  resource_types ||--o{ branch_resources : "resource_type_id"
  resource_types ||--o{ services : "resource_type_id"
  service_categories ||--o{ offer_categories : "category_id"
  service_categories ||--o{ services : "category_id"
  services ||--o{ membership_rewards : "service_id"
  services ||--o{ offer_services : "service_id"
  services ||--o{ package_items : "service_id"
  services ||--o{ service_branches : "service_id"
  services ||--o{ service_expertise : "service_id"
  service_categories {
    uuid id PK
    text name
    text status
  }
  services {
    uuid id PK
    uuid category_id FK
    citext code
    text name
    text status
    uuid created_by FK
    uuid resource_type_id FK
  }
  service_branches {
    uuid service_id PK
    uuid branch_id PK
  }
  service_expertise {
    uuid service_id PK
    uuid expertise_id PK
  }
  expertise {
    uuid id PK
    text name
    text status
  }
  resource_types {
    uuid id PK
    citext name
  }
  branch_resources {
    uuid branch_id PK
    uuid resource_type_id PK
  }
  packages {
    uuid id PK
    citext code
    text name
    text status
    uuid created_by FK
    uuid member_offer_id FK
  }
  package_items {
    uuid package_id PK
    uuid service_id PK
  }
  package_branches {
    uuid package_id PK
    uuid branch_id PK
  }
  membership_rewards {
    uuid id PK
    uuid package_id FK
    uuid service_id FK
  }
  offers {
    uuid id PK
    text name
    citext code
    text status
    uuid created_by FK
  }
  offer_services {
    uuid offer_id PK
    uuid service_id PK
  }
  offer_categories {
    uuid offer_id PK
    uuid category_id PK
  }
  offer_branches {
    uuid offer_id PK
    uuid branch_id PK
  }
  offer_customers {
    uuid offer_id PK
    uuid customer_id PK
  }
  offer_membership_plans {
    uuid offer_id PK
    uuid package_id PK
  }
```

## Staff, schedules and attendance

Availability (shifts, breaks, leave, blocked time) is separate from attendance (what actually happened, from punches).

```mermaid
erDiagram
  staff ||--o{ attendance_days : "staff_id"
  staff ||--o{ attendance_punches : "staff_id"
  staff ||--o{ staff_breaks : "staff_id"
  staff ||--o{ staff_expertise : "staff_id"
  staff ||--o{ staff_leaves : "staff_id"
  staff ||--o{ staff_schedule_overrides : "staff_id"
  staff ||--o{ staff_services : "staff_id"
  staff ||--o{ staff_shifts : "staff_id"
  staff ||--o{ staff_time_blocks : "staff_id"
  staff {
    uuid id PK
    uuid branch_id FK
    uuid user_id FK
    text full_name
    citext email
    uuid created_by FK
  }
  staff_expertise {
    uuid staff_id PK
    uuid expertise_id PK
  }
  staff_services {
    uuid staff_id PK
    uuid service_id PK
  }
  staff_shifts {
    uuid id PK
    uuid staff_id FK
  }
  staff_breaks {
    uuid id PK
    uuid staff_id FK
  }
  staff_schedule_overrides {
    uuid id PK
    uuid staff_id FK
    date date
    uuid created_by FK
  }
  staff_leaves {
    uuid id PK
    uuid staff_id FK
    text status
    uuid decided_by FK
    uuid created_by FK
  }
  staff_time_blocks {
    uuid id PK
    uuid branch_id FK
    uuid staff_id FK
    timestamptz start_at
    timestamptz end_at
    uuid created_by FK
  }
  attendance_punches {
    uuid id PK
    uuid branch_id FK
    uuid integration_id FK
    uuid staff_id FK
    uuid created_by FK
  }
  attendance_days {
    uuid id PK
    uuid branch_id FK
    uuid staff_id FK
    date date
    text status
    uuid overridden_by FK
  }
```

## Customers and appointments

`appointment_items` holds one row per service; an exclusion constraint on (staff, time range) makes double-booking impossible at the database level. `appointment_series` links repeating visits; `appointment_change_requests` are team members asking the front desk to move a booking; `customer_links` are customers' private self-service links. `custom_fields` are a business's own fields on clients and appointments; the answers live in `customers.custom_values` and `appointments.custom_values`, keyed by the field's key.

```mermaid
erDiagram
  appointment_series ||--o{ appointments : "series_id"
  appointments ||--o{ appointment_change_requests : "appointment_id"
  appointments ||--o{ appointment_events : "appointment_id"
  appointments ||--o{ appointment_items : "appointment_id"
  appointments ||--o{ customer_links : "appointment_id"
  customer_package_items ||--o{ appointment_items : "customer_package_item_id"
  customer_package_items ||--o{ membership_reward_grants : "customer_package_item_id"
  customer_packages ||--o{ customer_package_items : "customer_package_id"
  customer_packages ||--o{ membership_reward_grants : "customer_package_id"
  customers ||--o{ appointment_series : "customer_id"
  customers ||--o{ appointments : "customer_id"
  customers ||--o{ customer_links : "customer_id"
  customers ||--o{ customer_packages : "customer_id"
  customers ||--o{ customer_stats : "customer_id"
  custom_fields {
    uuid id PK
    text entity
    text key
    text type
    bool required
    int position
    text status
  }
  customers {
    uuid id PK
    text full_name
    citext email
    uuid preferred_branch_id FK
    uuid preferred_staff_id FK
    uuid registered_branch_id FK
    uuid referred_by_id FK
    text status
    uuid created_by FK
    jsonb custom_values
  }
  customer_stats {
    uuid customer_id PK
  }
  customer_links {
    uuid id PK
    uuid customer_id FK
    uuid appointment_id FK
  }
  customer_packages {
    uuid id PK
    uuid customer_id FK
    uuid package_id FK
    uuid branch_id FK
    uuid invoice_id FK
    uuid invoice_item_id FK
    text status
  }
  customer_package_items {
    uuid id PK
    uuid customer_package_id FK
    uuid service_id FK
  }
  membership_reward_grants {
    uuid id PK
    uuid customer_package_id FK
    uuid reward_id FK
    uuid customer_package_item_id FK
  }
  segments {
    uuid id PK
    text name
    uuid created_by FK
  }
  appointment_series {
    uuid id PK
    uuid branch_id FK
    uuid customer_id FK
    uuid created_by FK
  }
  appointments {
    uuid id PK
    uuid branch_id FK
    text booking_number
    uuid customer_id FK
    text status
    timestamptz start_at
    timestamptz end_at
    uuid cancelled_by FK
    uuid invoice_id FK
    uuid created_by FK
    uuid updated_by FK
    uuid series_id FK
    jsonb custom_values
  }
  appointment_items {
    uuid id PK
    uuid branch_id FK
    uuid appointment_id FK
    uuid service_id FK
    uuid staff_id FK
    timestamptz start_at
    timestamptz end_at
    timestamptz blocked_until
    uuid customer_package_item_id FK
    text status
    uuid buy_package_id FK
  }
  appointment_events {
    bigint id PK
    uuid appointment_id FK
    uuid actor_user_id FK
  }
  appointment_change_requests {
    uuid id PK
    uuid branch_id FK
    uuid appointment_id FK
    uuid staff_id FK
    uuid requested_by FK
    text status
    uuid decided_by FK
  }
```

## Billing, payments and the ledger

Invoices and payments are immutable once issued. `ledger_entries` is append-only and `customer_accounts` is maintained by a trigger, so balances are always derivable from the ledger.

```mermaid
erDiagram
  invoice_items ||--o{ package_redemptions : "invoice_item_id"
  invoices ||--o{ invoice_items : "invoice_id"
  invoices ||--o{ ledger_adjustments : "invoice_id"
  invoices ||--o{ offer_redemptions : "invoice_id"
  invoices ||--o{ package_redemptions : "invoice_id"
  invoices ||--o{ payment_allocations : "invoice_id"
  payments ||--o{ payment_allocations : "payment_id"
  payments ||--o{ refunds : "payment_id"
  invoices {
    uuid id PK
    uuid branch_id FK
    uuid customer_id FK
    text invoice_number
    uuid appointment_id FK
    text status
    bigint grand_total
    uuid offer_id FK
    uuid created_by FK
    uuid voided_by FK
  }
  invoice_items {
    uuid id PK
    uuid invoice_id FK
    uuid service_id FK
    uuid package_id FK
    uuid customer_package_item_id FK
    uuid appointment_item_id FK
    uuid staff_id FK
  }
  payments {
    uuid id PK
    uuid branch_id FK
    uuid customer_id FK
    bigint amount
    uuid received_by FK
    text status
    uuid voided_by FK
  }
  payment_allocations {
    uuid id PK
    uuid payment_id FK
    uuid invoice_id FK
    bigint amount
    uuid created_by FK
    uuid reversed_by FK
  }
  refunds {
    uuid id PK
    uuid branch_id FK
    uuid customer_id FK
    uuid payment_id FK
    bigint amount
    uuid created_by FK
  }
  ledger_entries {
    bigint id PK
    uuid branch_id FK
    uuid customer_id FK
    uuid created_by FK
  }
  ledger_adjustments {
    uuid id PK
    uuid branch_id FK
    uuid customer_id FK
    uuid invoice_id FK
    bigint amount
    uuid created_by FK
  }
  customer_accounts {
    uuid customer_id PK
  }
  offer_redemptions {
    uuid id PK
    uuid offer_id FK
    uuid invoice_id FK
    uuid customer_id FK
  }
  package_redemptions {
    uuid id PK
    uuid customer_package_item_id FK
    uuid invoice_id FK
    uuid invoice_item_id FK
    uuid branch_id FK
    uuid redeemed_by FK
    uuid reversed_by FK
  }
  document_sequences {
    uuid organization_id PK
    text scope_key PK
    text doc_type PK
    text period_key PK
  }
```

## Notifications, support and platform tables

`notifications` is a transactional outbox: rows are written in the same transaction as the business change and delivered by the worker. `staff_notifications` is the team's in-app bell. `support_tickets` and their messages are the salon's conversations with the AMS team.

```mermaid
erDiagram
  campaigns ||--o{ notifications : "campaign_id"
  support_tickets ||--o{ support_ticket_messages : "ticket_id"
  notification_templates {
    uuid id PK
    text name
  }
  whatsapp_templates {
    uuid id PK
    text name
    text status
  }
  notifications {
    uuid id PK
    uuid branch_id FK
    uuid customer_id FK
    uuid campaign_id FK
    text status
    uuid created_by FK
    uuid staff_id FK
  }
  staff_notifications {
    uuid id PK
    uuid branch_id FK
    uuid staff_id FK
    uuid appointment_id FK
  }
  campaigns {
    uuid id PK
    text name
    text status
    uuid created_by FK
  }
  customer_notification_preferences {
    uuid customer_id PK
    text channel PK
    text category PK
  }
  consent_events {
    uuid id PK
    uuid customer_id FK
    uuid recorded_by FK
  }
  support_tickets {
    uuid id PK
    uuid branch_id FK
    text status
    uuid created_by FK
  }
  support_ticket_messages {
    uuid id PK
    uuid ticket_id FK
    uuid author_id FK
  }
  audit_logs {
    bigint id PK
  }
  screen_releases {
    text screen_key PK
    text status
    uuid updated_by FK
  }
  idempotency_keys {
    uuid organization_id PK
    text key PK
  }
  job_state {
    text name PK
  }
```

## Where each rule is enforced

| Rule | Enforced by |
| --- | --- |
| No double-booking of a team member | exclusion constraint `appointment_items_no_staff_overlap` (gist on staff + time range) plus a per-staff advisory lock in the service layer |
| No more services at once than a branch has chairs or stations | every booking path counts overlapping services of that kind under a per-branch, per-kind advisory lock (taken after the staff locks) |
| A customer holds one membership at a time (renewals start when it ends) | billing checks the customer's open memberships under the per-customer ledger lock before selling; free sessions of a renewal are refused before `starts_at` |
| Tenant isolation | row-level security policies on `app.org_id`; composite foreign keys `(organization_id, id)` |
| Ledger and audit trail can never be edited or deleted | the runtime role has no UPDATE or DELETE on `ledger_entries`, `audit_logs`, `appointment_events`, `invoice_items`, `refunds`, `ledger_adjustments`, and no DELETE on `invoices`, `payments`, `payment_allocations` |
| Customer balance equals the sum of their ledger | `customer_accounts` is written only by a security-definer trigger on `ledger_entries`; `GET /ledger/reconcile` and the restore script verify it |
| Invoice and payment totals add up | deferred constraint triggers verify settlement at commit |
| Gapless invoice / receipt / booking numbers | `document_sequences` row locked inside the issuing transaction |
| A request is never processed twice | `idempotency_keys` unique per organization and key |
| A new business is created whole or not at all | `provisionOrganization` writes the business, owner, locations, hours, settings, starter lists, custom fields and logo in one transaction, after checking the logo's bytes |
| A logo or tab icon is a real PNG, JPEG or WebP of at most 512 KB, and a brand colour can carry white text | CHECK constraints on `organization_assets` (type, size, hash) and `organizations.theme_primary` (hex); the API also checks the image's first bytes and the colour's contrast before saving |
| Each custom field's answers stay valid | `custom_fields` keys unique per organization and kind; a field's type never changes after it is added; the API checks `custom_values` against the active fields on every write |
