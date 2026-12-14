-- Private display approval is independent of the writer's derived index.
-- No row, token, or approval is created by this migration.
create table if not exists display_albums (
  id uuid primary key default gen_random_uuid(),
  token_sha256 text unique not null check (token_sha256 ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  rate_minute timestamptz,
  rate_count int not null default 0
);

create table if not exists display_items (
  id uuid primary key default gen_random_uuid(),
  album_id uuid not null references display_albums(id) on delete cascade,
  photo_hash text not null references photos(hash) on delete cascade,
  approved_drive_id text not null,
  approved_md5 text,
  caption text check (char_length(caption) between 1 and 120),
  date_label text check (char_length(date_label) between 1 and 32),
  approved_at timestamptz not null default now(),
  unique (album_id, photo_hash)
);

alter table display_albums enable row level security;
alter table display_items enable row level security;
revoke all on display_albums, display_items from public, anon, authenticated;

-- Only the server can join these. No refresh interval or materialized snapshot.
-- Any hold imposed by a person, a private rule or moderation wins over approval.
create or replace view display_eligible with (security_invoker = true) as
select i.id, i.album_id, i.photo_hash, i.caption, i.date_label,
       p.drive_id, p.md5, p.turn, p.width, p.height
  from display_items i join photos p on p.hash = i.photo_hash
 where p.visible and p.media = 'photo'
   and p.drive_id = i.approved_drive_id and p.md5 is not distinct from i.approved_md5;
revoke all on display_eligible from public, anon, authenticated;
