-- Applied to the live database on 2026-12-21 as
-- display_album_confirmed_people_rules and recorded here on 2026-12-27.
-- The rules themselves are private rows, never kept in this repository. After
-- a rebuild, restore display_people_rules before any album is shown.
--
-- Album-specific eligibility. Existing approvals, files and tags remain intact.
-- Each named album still requires an effective non-placeholder file tag.
-- A configured album additionally requires a matching, uncontested face
-- other than the person who must have company. Any exclusion wins.
create table if not exists public.display_people_rules (
  album_id uuid primary key references public.display_albums(id) on delete cascade,
  blocked text[] not null check (cardinality(blocked)>0 and array_position(blocked,null) is null),
  requires_company text not null check (requires_company <> '')
);
alter table public.display_people_rules enable row level security;
revoke all on public.display_people_rules from public, anon, authenticated, service_role;
grant select on public.display_people_rules to service_role;

-- Use a single consensus scan for both the name requirement and exclusions.
-- Joining per hash and normalized name keeps file-only labels from counting
-- as an identified face and avoids counting more frames as more people.
-- The live migration of the same day, display_people_single_pass_matching,
-- replaced the first form of this view. Only that later form is kept here.
create or replace view public.display_allowed_people with (security_invoker = true) as
with per_item as materialized (
with evidence as materialized (
  select pp.hash, public.name_key(pp.name) as who, true as tagged, false as confirmed
  from public.photo_people pp
  union all
  select f.hash, g.who, false, g.confirmed
  from public.faces f join (
    select group_id, public.name_key(name) as who, not contested as confirmed
    from public.group_names where name is not null offset 0
  ) g using(group_id)
), per_person as (
  select hash,who,bool_or(tagged) as tagged,bool_or(confirmed) as confirmed
  from evidence where who not in ('','unknown','unidentified','unidentifiable')
  group by hash,who
)
select hash, bool_or(tagged) as has_tag, array_agg(who) as names,
       array_agg(who) filter(where tagged and confirmed) as verified
from per_person group by hash
)
select a.id as album_id, p.hash
from public.display_albums a
left join public.display_people_rules r on r.album_id=a.id
cross join per_item p
where p.has_tag and (r.album_id is null or (
  not (p.names && r.blocked)
  and cardinality(array_remove(p.verified,r.requires_company)) > 0
));
revoke all on public.display_allowed_people from public, anon, authenticated, service_role;
grant select on public.display_allowed_people to service_role;

-- Same pinned source, visibility, type and version checks as 0024 and 0025.
-- The named candidate predicates are inlined here to avoid a second full
-- photo_people evaluation for every image and video range.
create or replace view public.display_eligible with (security_invoker=true) as
select i.id, i.album_id, i.photo_hash, i.caption, i.date_label,
       p.drive_id, p.md5, p.turn, p.width, p.height
from public.display_items i join public.photos p on p.hash=i.photo_hash
join public.display_albums a on a.id=i.album_id
where p.visible and p.media='photo' and p.drive_id is not null
  and p.drive_id=i.approved_drive_id and p.md5 is not distinct from i.approved_md5
  and ((a.named_batch_at is null and not exists
          (select 1 from public.display_people_rules r where r.album_id=a.id))
       or (i.album_id,i.photo_hash) in (select album_id,hash from public.display_allowed_people));
create or replace view public.display_video_eligible with (security_invoker=true) as
select i.id, i.album_id, p.drive_id, p.md5, v.mime, p.width, p.height
from public.display_video_items i
join public.photos p on p.hash=i.video_hash
join public.video_checks v on v.hash=p.hash
join public.display_albums a on a.id=i.album_id
where a.named_batch_at is not null and a.video_batch_at is not null and not a.video_batch_closed
  and a.revoked_at is null and a.expires_at>now()
  and p.visible and p.media='video' and p.drive_id is not null and nullif(p.md5,'') is not null
  and v.status='ok' and v.mime in ('video/mp4','video/webm')
  and p.drive_id=i.approved_drive_id and p.md5=i.approved_md5 and v.mime=i.approved_mime
  and ((i.album_id,i.video_hash) in (select album_id,hash from public.display_allowed_people)) is true;
revoke all on public.display_eligible, public.display_video_eligible from public, anon, authenticated;
