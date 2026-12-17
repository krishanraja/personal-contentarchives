import { NextRequest } from "next/server";
import { sql } from "@/lib/db";
import { displayId, mayCurate } from "@/lib/display-auth";
import { json, MAX_ITEMS, unavailable, uuid } from "@/lib/display";
import { COOKIE, DISPLAY, verifyDisplay } from "@/lib/session";

const label = (v: unknown, size: number) => v == null ||
  (typeof v === "string" && !!v.trim() && v.length <= size && !/[\u0000-\u001f\u007f]/.test(v));
const photoKey = /^[\w:.-]{8,80}$/;

async function review(req: NextRequest, albumId: string, limited: boolean) {
  const db = sql();
  const [album] = await db`select named_batch_at is not null as batch, named_batch_closed,
      to_jsonb(a)->>'video_batch_at' as video_at, to_jsonb(a)->>'video_batch_closed' as video_closed
    from display_albums a where id = ${albumId} and revoked_at is null and expires_at > now()`;
  if (!album) return unavailable(404);
  // A server upgrade can precede 0025. Only a migrated, open grant may opt in.
  const videoBatch = !!album.video_at;
  const [{ count: videoCount }] = videoBatch
    ? await db`select count(*)::int as count from display_video_items where album_id = ${albumId}`
    : [{ count: 0 }];
  const videos = { videoCount, videoBatch, canVideos: !!album.batch && !videoBatch &&
    album.video_closed === "false" && albumId === displayId() };
  if (limited) {
    // Display-only owners can approve and withdraw snapshots. They receive
    // counts only, with no archive hashes, captions or individual item identifiers.
    const [{ total }] = await db`select count(*)::int as total from display_items where album_id = ${albumId}`;
    return json({ albumId, ...videos, batch: album.batch, position: 0, total, items: [],
      canBatch: !total && !album.batch && !album.named_batch_closed });
  }
  if (album.batch) {
    // Return one picture for review, not the entire addressable archive.
    const wanted = req.headers.get("x-display-photo");
    const raw = req.nextUrl.searchParams.get("position") ?? "0";
    if (!/^\d{1,8}$/.test(raw) || (wanted !== null && !photoKey.test(wanted))) return unavailable(400);
    const [row] = await db`with ordered as (
        select i.id, row_number() over (order by i.id) - 1 as position, count(*) over () as total
        from display_items i where i.album_id = ${albumId}
      )
      select i.id, d.photo_hash as hash, i.position::int, i.total::int
      from ordered i left join display_eligible d on d.id = i.id
      order by (d.photo_hash = ${wanted}::text) desc nulls last,
        (i.position = least(${Number(raw)}::int, i.total - 1)) desc, i.position
      limit 1`;
    return json({ albumId, ...videos, batch: true, total: row?.total ?? 0, position: row?.position ?? 0,
      items: row ? [{ id: row.id, hash: row.hash, caption: null, date: null }] : [] });
  }
  // A hidden approval can be removed by id but exposes no photo details.
  const rows = await db`select i.id, d.photo_hash as hash, d.caption, d.date_label as date
    from display_items i left join display_eligible d on d.id = i.id
    where i.album_id = ${albumId} order by i.id limit ${MAX_ITEMS}`;
  return json({ albumId, ...videos, items: rows, canBatch: !rows.length && !album.named_batch_closed &&
    albumId === displayId() });
}

async function curate(req: NextRequest) {
  const albumId = req.nextUrl.searchParams.get("albumId") || "";
  if (!uuid.test(albumId)) return unavailable(404);
  try {
    const dedicated = req.cookies.get(DISPLAY)?.value;
    const limited = !!await verifyDisplay(dedicated);
    if ((limited || process.env.DISPLAY_OWNER_EMAILS !== undefined) && albumId !== displayId())
      return unavailable(404);
    const token = limited ? dedicated : req.cookies.get(COOKIE)?.value;
    if ((!limited && await verifyDisplay(token)) || !await mayCurate(token)) return unavailable(404);
    const db = sql();
    if (req.method === "GET") return await review(req, albumId, limited);
    if (req.headers.get("origin") !== req.nextUrl.origin) return unavailable(403);
    if (req.headers.get("content-type")?.split(";")[0].trim() !== "application/json") return unavailable(415);
    const raw = await req.text();
    if (raw.length > 2048) return unavailable(413);
    let body;
    try { body = JSON.parse(raw); } catch { return unavailable(400); }
    if (!body || typeof body !== "object" || Array.isArray(body)) return unavailable(400);
    const { action, hash, caption, date } = body;
    if (limited && action === undefined) return unavailable(403);
    if (action !== undefined) {
      if (req.method !== "POST" || !["countNamed", "approveNamed", "withdrawNamed",
          "countVideos", "approveVideos", "withdrawVideos"].includes(action))
        return unavailable(400);
      if (albumId !== displayId()) return unavailable(404);
    } else if (req.method === "DELETE") {
      if (typeof body.id !== "string" || !uuid.test(body.id)) return unavailable(400);
    } else if (typeof hash !== "string" || !photoKey.test(hash) ||
        !label(caption, 120) || !label(date, 32)) return unavailable(400);

    return await db.begin(async tx => {
      // One immutable view of the candidates from confirmation to insertion.
      // All manual additions, removals and bulk choices lock the same grant.
      await tx`set transaction isolation level repeatable read`;
      const [album] = await tx`select id, named_batch_at, named_batch_closed,
          to_jsonb(a)->>'video_batch_at' as video_at, to_jsonb(a)->>'video_batch_closed' as video_closed
        from display_albums a where id = ${albumId}
        and revoked_at is null and expires_at > now() for update`;
      if (!album) return unavailable(404);
      if (req.method === "DELETE") {
        const removed = await tx`delete from display_items where album_id = ${albumId} and id = ${body.id} returning id`;
        if (removed.length) await tx`update display_albums set named_batch_closed = true where id = ${albumId}`;
        return json({ ok: true });
      }
      if (action === "countVideos" || action === "approveVideos") {
        if (!album.named_batch_at || album.video_at || album.video_closed !== "false" ||
          (await tx`select 1 from display_video_items where album_id = ${albumId} limit 1`).length)
          return unavailable(409);
        const [selection] = await tx`select count(*)::int as count,
            encode(sha256(convert_to(${albumId}::text || ':videos:' || coalesce(
              string_agg(json_build_array(hash, drive_id, md5, mime)::text, ',' order by hash), ''), 'UTF8')), 'hex') as revision
          from display_named_video_candidates`;
        if (action === "countVideos") return json(selection);
        if (!selection.count || body.count !== selection.count || body.revision !== selection.revision)
          return unavailable(409);
        await tx`insert into display_video_items (album_id, video_hash, approved_drive_id, approved_md5, approved_mime)
          select ${albumId}, hash, drive_id, md5, mime from display_named_video_candidates`;
        await tx`update display_albums set video_batch_at = now() where id = ${albumId}`;
        return json({ ok: true, count: selection.count });
      }
      if (action === "withdrawVideos" || action === "withdrawNamed") {
        if (!album.named_batch_at || body.confirm !== true) return unavailable(409);
        if (album.video_at) {
          await tx`delete from display_video_items where album_id = ${albumId}`;
          await tx`update display_albums set video_batch_at = null, video_batch_closed = true where id = ${albumId}`;
        }
        if (action === "withdrawVideos") return album.video_at ? json({ ok: true }) : unavailable(409);
        await tx`delete from display_items where album_id = ${albumId}`;
        await tx`update display_albums set named_batch_at = null, named_batch_closed = true where id = ${albumId}`;
        return json({ ok: true });
      }
      if (album.named_batch_at) return unavailable(409);
      if (action === "countNamed" || action === "approveNamed") {
        if (album.named_batch_closed ||
          (await tx`select 1 from display_items where album_id = ${albumId} limit 1`).length) return unavailable(409);
        const [selection] = await tx`select count(*)::int as count,
            encode(sha256(convert_to(${albumId}::text || coalesce(
              string_agg(json_build_array(hash, drive_id, md5)::text, ',' order by hash), ''), 'UTF8')), 'hex') as revision
          from display_named_candidates`;
        if (action === "countNamed") return json(selection);
        if (!selection.count || body.count !== selection.count || body.revision !== selection.revision)
          return unavailable(409);
        await tx`insert into display_items (album_id, photo_hash, approved_drive_id, approved_md5)
          select ${albumId}, hash, drive_id, md5 from display_named_candidates`;
        await tx`update display_albums set named_batch_at = now() where id = ${albumId}`;
        return json({ ok: true, count: selection.count });
      }
      const [entry] = await tx`insert into display_items
        (album_id, photo_hash, approved_drive_id, approved_md5, caption, date_label)
        select ${albumId}, p.hash, p.drive_id, p.md5, ${caption?.trim() ?? null}, ${date?.trim() ?? null}
        from photos p where p.hash = ${hash} and p.visible and p.media = 'photo'
        and (select count(*) from display_items where album_id = ${albumId} and photo_hash <> p.hash) < ${MAX_ITEMS}
        on conflict (album_id, photo_hash) do update set
          approved_drive_id = excluded.approved_drive_id, approved_md5 = excluded.approved_md5,
          caption = excluded.caption, date_label = excluded.date_label, approved_at = now()
        returning id`;
      // An INSERT changes the item table only. Also version the locked
      // grant so a concurrent repeatable-read approval cannot use a stale
      // empty album or admit a 501st manual item after waiting on this lock.
      if (entry) await tx`update display_albums set named_batch_closed = true where id = ${albumId}`;
      return entry ? json({ id: entry.id }) : unavailable(404);
    });
  } catch {
    return unavailable(503);
  }
}

export const GET = curate;
export const POST = curate;
export const DELETE = curate;
