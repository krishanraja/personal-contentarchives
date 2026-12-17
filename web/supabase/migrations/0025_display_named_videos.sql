-- Optional scope for a display with an existing named photo snapshot.
-- No grants or approvals are created, and no photo approval becomes a video.
alter table display_albums add column if not exists video_batch_at timestamptz;
alter table display_albums add column if not exists video_batch_closed boolean not null default false;

create table if not exists display_video_items (
  id uuid primary key default gen_random_uuid(),
  album_id uuid not null references display_albums(id) on delete cascade,
  video_hash text not null references photos(hash) on delete cascade,
  approved_drive_id text not null,
  approved_md5 text not null,
  approved_mime text not null check (approved_mime in ('video/mp4', 'video/webm')),
  approved_at timestamptz not null default now(),
  unique (album_id, video_hash)
);
alter table display_video_items enable row level security;
revoke all on display_video_items from public, anon, authenticated;

-- A poster is insufficient. Require the whole-video verdict, a versioned
-- source and at least one current non-placeholder name, including groups.
create or replace view display_named_video_candidates with (security_invoker = true) as
select p.hash, p.drive_id, p.md5, v.mime, p.width, p.height
from photos p join video_checks v on v.hash = p.hash
where p.visible and p.media = 'video' and p.drive_id is not null and nullif(p.md5, '') is not null
  and v.status = 'ok' and v.mime in ('video/mp4', 'video/webm')
  and exists (select 1 from photo_people pp where pp.hash = p.hash
    and name_key(pp.name) not in ('', 'unknown', 'unidentified', 'unidentifiable'));
revoke all on display_named_video_candidates from public, anon, authenticated;

create or replace view display_video_eligible with (security_invoker = true) as
select i.id, i.album_id, v.drive_id, v.md5, v.mime, v.width, v.height
from display_video_items i join display_named_video_candidates v on v.hash = i.video_hash
join display_albums a on a.id = i.album_id
where a.named_batch_at is not null and a.video_batch_at is not null and not a.video_batch_closed
  and a.revoked_at is null and a.expires_at > now()
  and v.drive_id = i.approved_drive_id and v.md5 = i.approved_md5 and v.mime = i.approved_mime;
revoke all on display_video_eligible from public, anon, authenticated;
