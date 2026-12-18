-- 0010 Release switch per screen.
--
-- The developer (the platform administrator) decides which screens are `live` for everyone and which are still in
-- `development` (visible only to developers). One row per screen that has been set; a screen without a row uses the
-- default in the shared screen catalogue. This is platform-wide configuration, not salon data, so it has no
-- organization_id and no row-level security: only platform routes write it.

create table screen_releases (
  screen_key text primary key check (length(screen_key) between 2 and 60),
  status     text not null check (status in ('development', 'live')),
  note       text check (note is null or length(note) <= 300),
  updated_by uuid references users (id),
  updated_at timestamptz not null default now()
);
