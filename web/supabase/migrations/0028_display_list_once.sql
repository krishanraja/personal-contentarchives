-- The same people rules as 0027, answered with less work. photo_people is read
-- once and each distinct name normalised once. labels (first names, for the
-- display's own choices) costs nothing for a reader that does not ask for it.
create or replace view public.display_allowed_people with (security_invoker = true) as
with people as materialized (
  select hash, name from public.photo_people where name is not null
), keyed as materialized (
  select d.name, public.name_key(d.name) as who from (select distinct name from people) d
), evidence as materialized (
  select p.hash, k.who, true as tagged, false as confirmed
  from people p join keyed k on k.name = p.name
  union all
  select f.hash, g.who, false, g.confirmed
  from public.faces f join (
    select group_id, public.name_key(name) as who, not contested as confirmed
    from public.group_names where name is not null offset 0
  ) g using (group_id)
), per_person as (
  select hash, who, bool_or(tagged) as tagged, bool_or(confirmed) as confirmed
  from evidence where who not in ('','unknown','unidentified','unidentifiable')
  group by hash, who
), per_item as materialized (
  select hash, bool_or(tagged) as has_tag, array_agg(who) as names,
         array_agg(who) filter (where tagged and confirmed) as verified
  from per_person group by hash
), labels as (
  select p.hash, array_agg(distinct split_part(btrim(p.name), ' ', 1)
    order by split_part(btrim(p.name), ' ', 1)) as labels
  from people p join keyed k on k.name = p.name
  where k.who not in ('','unknown','unidentified','unidentifiable')
  group by p.hash
)
select a.id as album_id, p.hash, l.labels
from public.display_albums a
left join public.display_people_rules r on r.album_id = a.id
cross join per_item p
left join labels l on l.hash = p.hash
where p.has_tag and (r.album_id is null or (
  not (p.names && r.blocked)
  and cardinality(array_remove(p.verified, r.requires_company)) > 0
));

-- The whole live selection of a named album, photos and clips, with the people
-- rules worked out once for both. Keep every condition equal to
-- display_eligible and display_video_eligible; scripts/check-display.cjs
-- compares them. Those views still decide every picture and clip that is sent.
create or replace view public.display_focus_rows with (security_invoker = true) as
with allowed as materialized (
  select album_id, hash, labels from public.display_allowed_people
)
select i.id, i.album_id, 'photo'::text as kind, i.caption, i.date_label,
       p.turn, p.width, p.height,
       md5(json_build_array(p.drive_id, p.md5)::text) as version, w.labels as names
from public.display_items i join public.photos p on p.hash = i.photo_hash
join public.display_albums a on a.id = i.album_id
join allowed w on w.album_id = i.album_id and w.hash = i.photo_hash
where a.named_batch_at is not null
  and p.visible and p.media = 'photo' and p.drive_id is not null
  and p.drive_id = i.approved_drive_id and p.md5 is not distinct from i.approved_md5
union all
select i.id, i.album_id, 'video', null, null, 0, p.width, p.height,
       md5(json_build_array(p.drive_id, p.md5, v.mime)::text), w.labels
from public.display_video_items i join public.photos p on p.hash = i.video_hash
join public.video_checks v on v.hash = p.hash
join public.display_albums a on a.id = i.album_id
join allowed w on w.album_id = i.album_id and w.hash = i.video_hash
where a.named_batch_at is not null and a.video_batch_at is not null and not a.video_batch_closed
  and a.revoked_at is null and a.expires_at > now()
  and p.visible and p.media = 'video' and p.drive_id is not null and nullif(p.md5, '') is not null
  and v.status = 'ok' and v.mime in ('video/mp4', 'video/webm')
  and p.drive_id = i.approved_drive_id and p.md5 = i.approved_md5 and v.mime = i.approved_mime;
revoke all on public.display_focus_rows from public, anon, authenticated, service_role;
grant select on public.display_focus_rows to service_role;
