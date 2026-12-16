-- Only the verified owner can opt an empty, dedicated grant into one snapshot.
-- A withdrawal cannot be undone by another bulk click. Manual approvals still work.
alter table display_albums add column if not exists named_batch_at timestamptz;
alter table display_albums add column if not exists named_batch_closed boolean not null default false;

-- Use the live consensus, including corrections. No person names are kept.
create or replace view display_named_candidates with (security_invoker = true) as
select p.hash, p.drive_id, p.md5
from photos p
join (
  select distinct pp.hash from photo_people pp
  where name_key(pp.name) not in ('', 'unknown', 'unidentified', 'unidentifiable')
) n on n.hash = p.hash
where p.visible and p.media = 'photo' and p.drive_id is not null;
revoke all on display_named_candidates from public, anon, authenticated;

-- Enforce the snapshot's people rule for every consumer, including a reader
-- which omits the optional header. Never loosen an existing approval.
create or replace view display_eligible with (security_invoker = true) as
select i.id, i.album_id, i.photo_hash, i.caption, i.date_label,
       p.drive_id, p.md5, p.turn, p.width, p.height
  from display_items i join photos p on p.hash = i.photo_hash
  join display_albums a on a.id = i.album_id
 where p.visible and p.media = 'photo'
   and p.drive_id = i.approved_drive_id and p.md5 is not distinct from i.approved_md5
   and (a.named_batch_at is null or p.hash in (select hash from display_named_candidates));
revoke all on display_eligible from public, anon, authenticated;
