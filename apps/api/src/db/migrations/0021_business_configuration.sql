-- 0021 Business configuration (AMS phase 4a). Every new column defaults to what the app does today, so existing
-- businesses see no change:
-- * which industry's words the business uses, the preset version it was set up with, and the words it changed itself;
-- * its brand colour and whether the app opens light, dark or as the device prefers;
-- * its logo and favicon, uploaded into the app (PNG, JPEG or WebP, up to 512 KB; no SVG, which can carry scripts).

alter table organizations
  add column industry text not null default 'salon'
    check (industry in ('salon', 'clinic', 'law_firm', 'consultancy', 'general')),
  add column preset_version smallint not null default 1 check (preset_version >= 1),
  -- Only the words this business changed, e.g. {"client": "Guest"}; the rest come from the industry preset.
  add column wording jsonb not null default '{}'::jsonb check (jsonb_typeof(wording) = 'object'),
  -- null: the product colour. Hex only, so the app can check it for contrast before saving.
  add column theme_primary text check (theme_primary ~ '^#[0-9a-f]{6}$'),
  add column theme_mode text not null default 'system' check (theme_mode in ('system', 'light', 'dark')),
  add column favicon_url text;

-- The uploaded images. logo_url and favicon_url point at the public address that serves them, which carries the
-- image's hash, so browsers can keep a copy for good and a new upload gets a new address.
create table organization_assets (
  organization_id uuid not null references organizations (id),
  kind            text not null check (kind in ('logo', 'favicon')),
  content_type    text not null check (content_type in ('image/png', 'image/jpeg', 'image/webp')),
  data            bytea not null check (octet_length(data) between 1 and 524288),
  sha256          text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  updated_at      timestamptz not null default now(),
  primary key (organization_id, kind)
);
select app_enable_tenant_rls('organization_assets');
