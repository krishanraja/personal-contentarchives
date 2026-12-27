import { createHash } from "node:crypto";
import { sql } from "./db";
import { displayId } from "./display-auth";
import { chooseWindow, focusedRows, type Focus } from "./display-focus";
import { mediaRange } from "./drive";
import { photoBytes } from "./media";

export const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
export const MAX_ITEMS = 500;
export const BATCH_SIZE = 60;
export const BATCH_SECONDS = 20 * 60;
export const privateHeaders = { "cache-control": "private, no-store", "x-content-type-options": "nosniff" };
const peopleHeader = "x-display-people";
const videoHeader = "x-display-video";
const VIDEO_BATCH = 6;
const VIDEO_CHUNK = 3.5 * 1024 * 1024;
const namedHeaders = { ...privateHeaders, [peopleHeader]: "named" };
const videoHeaders = { ...namedHeaders, [videoHeader]: "muted" };
export const unavailable = (status: number) => new Response(null, { status, headers: privateHeaders });
export const json = (body: unknown) => Response.json(body, { headers: privateHeaders });
const digest = (s: string) => createHash("sha256").update(s).digest("hex");

export type DisplayRow = {
  kind?: "video"; id: string; caption: string | null; date_label: string | null;
  drive_id?: string; md5?: string | null; turn: number; width: number | null; height: number | null;
};

function item(p: DisplayRow) {
  const w = p.width || 0, h = p.height || 0;
  return { ...(p.kind === "video" ? { kind: "video" } : {}), id: p.id, caption: p.caption, date: p.date_label,
    aspectRatio: w > 0 && h > 0 ? (p.turn % 180 ? h / w : w / h) : null };
}

// A cursor is tied to the whole approved, currently visible set. Removing or
// hiding a photo outside this page invalidates even the first page's revision.
export function manifest(albumId: string, rows: DisplayRow[], params: URLSearchParams, named = false, videos = false, choice?: Focus) {
  if (rows.length > MAX_ITEMS) return unavailable(503);
  // An opted-in tablet can take a complete bounded rotation in one request.
  // Existing requests still default to 20 with their historical cap.
  const full = BATCH_SIZE + VIDEO_BATCH;
  const raw = params.get("limit") ?? (choice ? String(full) : "20");
  if (!/^[1-9]\d?$/.test(raw) || Number(raw) > (choice ? full : 40)) return unavailable(400);
  const limit = Number(raw);
  const revision = digest(JSON.stringify(choice ? [albumId, videos, choice, rows] : videos ? [albumId, "named", "muted", rows] : named ? [albumId, "named", rows] : [albumId, rows]));
  let offset = 0;
  const cursor = params.get("cursor");
  if (cursor !== null) {
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(cursor)) return unavailable(400);
    const [rev, pos, extra] = Buffer.from(cursor, "base64url").toString().split(":");
    if (extra !== undefined || !/^[1-9]\d{0,2}$/.test(pos || "")) return unavailable(400);
    offset = Number(pos);
    if (rev !== revision || offset >= rows.length) return unavailable(409);
  }
  const next = offset + limit;
  const nextCursor = next < rows.length ? Buffer.from(revision + ":" + next).toString("base64url") : null;
  const headers = videos ? videoHeaders : named ? namedHeaders : privateHeaders;
  return Response.json({ albumId, revision, items: rows.slice(offset, next).map(item), nextCursor,
    ...(choice ? { people: choice.people, focus: choice.focus } : {}) },
    { headers: choice ? { ...headers, "x-display-focus": "list" } : headers });
}

// Video approvals are separate from photos. Never turn an image read into a
// movie, even for clients that opt into the mixed manifest.
async function includeVideos(rows: DisplayRow[], album: string, key: string, slot: number) {
  // Avoid re-running eligibility beneath a rank/window plan on each clip.
  // A single live ordered read also lets the cursor cover out-of-window clips.
  const approved = await sql()<DisplayRow[]>`
    select d.id, 'video' as kind, null as caption, null as date_label, d.drive_id,
      d.md5, d.mime, 0 as turn, d.width, d.height
    from display_video_eligible d join display_albums a on a.id = d.album_id
    where a.id = ${album} and a.token_sha256 = ${key} order by d.id`;
  const stamp = digest(JSON.stringify(approved));
  const clips = Array.from({length: Math.min(VIDEO_BATCH, approved.length)}, (_, i) => ({
    ...approved[(slot * VIDEO_BATCH + i) % approved.length], stamp, slot
  }));
  const mixed = [...rows];
  clips.forEach((clip, i) => {
    const position = Math.floor((i + 0.5) * rows.length / clips.length);
    mixed.splice(position + i, 0, clip);
  });
  return mixed;
}

async function videoRange(req: Request, id: string, album: string, key: string) {
  const match = /^bytes=(\d+)-(\d*)$/.exec(req.headers.get("range") ?? "bytes=0-");
  if (!match) return unavailable(416);
  const from = Number(match[1]), last = match[2] ? Number(match[2]) : Number.MAX_SAFE_INTEGER;
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(last) || last < from) return unavailable(416);
  const to = Math.min(last, from + VIDEO_CHUNK - 1);
  const read = async () => (await sql()`
    select d.drive_id, d.md5, d.mime
    from display_video_eligible d join display_albums a on a.id = d.album_id
    where a.id = ${album} and a.token_sha256 = ${key} and d.id = ${id}`)[0];
  const source = await read();
  if (!source || !["video/mp4", "video/webm"].includes(source.mime)) return unavailable(404);
  const r = await mediaRange(source.drive_id, from, to);
  const range = r.headers.get("content-range") || "";
  if (r.status === 416) {
    await r.body?.cancel();
    return /^bytes \*\/\d+$/.test(range) ? new Response(null, {
      status: 416, headers: { ...privateHeaders, "content-range": range }
    }) : unavailable(416);
  }
  // Do not relay an ignored range, unbounded body, or any provider headers.
  const span = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range);
  const end = Number(span?.[2]), size = Number(span?.[3]), length = end - from + 1;
  if (r.status !== 206 || !r.body || !span || Number(span[1]) !== from ||
      !Number.isSafeInteger(size) || end < from || end > to || end >= size ||
      (r.headers.has("content-length") && Number(r.headers.get("content-length")) !== length)) {
    await r.body?.cancel();
    return unavailable(502);
  }
  // Hold just one bounded chunk for a second permission check. A source can
  // be replaced, hidden, withdrawn or lose its last name during the fetch.
  const bytes = new Uint8Array(length), reader = r.body.getReader();
  let offset = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value.length > length - offset) {
      await reader.cancel();
      return unavailable(502);
    }
    bytes.set(value, offset);
    offset += value.length;
  }
  if (offset !== length) return unavailable(502);
  const still = await read();
  if (!still || still.drive_id !== source.drive_id || still.md5 !== source.md5 || still.mime !== source.mime)
    return unavailable(404);
  return new Response(bytes, { status: 206, headers: { ...videoHeaders, "content-type": source.mime,
    "accept-ranges": "bytes", "content-range": range, "content-length": String(length) } });
}

export async function slideshow(req: Request, id?: string, video = false) {
  if (req.method !== "GET") return unavailable(405);
  const bearer = /^Bearer ([A-Za-z0-9_-]{32,128})$/.exec(req.headers.get("authorization") || "");
  if (!bearer) return unavailable(401);
  if (id !== undefined && !uuid.test(id)) return unavailable(404);
  const people = req.headers.get(peopleHeader);
  if (people !== null && people !== "named") return unavailable(400);
  const requestedNamed = people === "named";
  const key = digest(bearer[1]);
  const expected = req.headers.get("x-display-album");
  const mode = req.headers.get(videoHeader);
  if (mode !== null && (mode !== "muted" || !requestedNamed)) return unavailable(400);
  const videos = mode === "muted";
  const focus = req.headers.get("x-display-focus");
  if (focus !== null && (id !== undefined || !requestedNamed || !expected ||
      (focus !== "list" && !/^[a-f0-9]{32}$/.test(focus)))) return unavailable(400);
  if (videos && !expected) return unavailable(400);
  if (video && (!id || !videos)) return unavailable(404);
  try {
    const db = sql();
    // One atomic rate counter for this reader across server instances. A read
    // can update only its own quota, never approvals or the media index.
    const [album] = await db`update display_albums a
      set rate_count = case when rate_minute = date_trunc('minute', now()) then rate_count + 1 else 1 end,
          rate_minute = date_trunc('minute', now())
      where token_sha256 = ${key} and revoked_at is null and expires_at > now()
      returning id, rate_count, (to_jsonb(a)->>'video_batch_at') is not null as video_batch,
        floor(extract(epoch from (now() - named_batch_at)) / ${BATCH_SECONDS})::integer as batch`;
    if (!album) return unavailable(401);
    if (album.rate_count > 120) return unavailable(429);
    if (expected !== null && album.id !== expected) return unavailable(404);

    const rotating = album.batch != null;
    const named = rotating || requestedNamed;
    if (video && id) return rotating && album.video_batch
      ? await videoRange(req, id, album.id, key) : unavailable(404);
    if (rotating && id === undefined) {
      if (focus && album.id === displayId() && process.env.DISPLAY_PRIORITY_NAMES?.trim()) {
        const tagged = await focusedRows(album.id, key, videos && !!album.video_batch);
        const { items, meta } = chooseWindow(tagged, key, album.id, album.batch, focus,
          process.env.DISPLAY_PRIORITY_NAMES, BATCH_SIZE, VIDEO_BATCH);
        return manifest(album.id, items, new URL(req.url).searchParams, true, videos, meta);
      }
      // Materialize state as well as live. A nested-loop plan can otherwise
      // recompute the full revision digest for every single approved UUID.
      // Batch membership is enforced by display_eligible itself. Hash the
      // whole live set for cursor invalidation but transfer only one window.
      // UUID order is stable and varied. Wrap at the end without duplicates.
      const rows = await db<DisplayRow[]>`
        with live as materialized (
          select d.id, d.caption, d.date_label, d.drive_id, d.md5, d.turn, d.width, d.height,
            row_number() over (order by d.id) - 1 as pos
          from display_eligible d join display_albums a on a.id = d.album_id
          where a.id = ${album.id} and a.token_sha256 = ${key}
            and a.revoked_at is null and a.expires_at > now() and a.named_batch_at is not null
        ), state as materialized (
          select count(*) as total,
            encode(sha256(convert_to(string_agg(row_to_json(live)::text, ',' order by pos), 'UTF8')), 'hex') as stamp
          from live
        )
        select live.*, state.stamp, ${album.batch}::int as slot
        from live cross join state
        order by (pos + total - (${album.batch}::bigint * ${BATCH_SIZE} % total)) % total
        limit ${BATCH_SIZE}`;
      const mixed = videos && album.video_batch ? await includeVideos(rows, album.id, key, album.batch) : rows;
      return manifest(album.id, mixed, new URL(req.url).searchParams, true, videos);
    }

    // Use current family tags, never the search snapshot. Evaluate the live
    // view once per read, even for a multi-page album, and never export names.
    const read = () => db<DisplayRow[]>`
      with named_photos as materialized (
        select distinct pp.hash from photo_people pp
        where ${named && !rotating}::boolean and name_key(pp.name) not in ('', 'unknown', 'unidentified', 'unidentifiable')
      )
      select d.id, d.caption, d.date_label, d.drive_id, d.md5, d.turn, d.width, d.height
      from display_eligible d join display_albums a on a.id = d.album_id
      where a.id = ${album.id} and a.token_sha256 = ${key}
        and a.revoked_at is null and a.expires_at > now()
        and (${id ?? null}::uuid is null or d.id = ${id ?? null}::uuid)
        and (a.named_batch_at is not null) = ${rotating}::boolean
        and (not ${named && !rotating}::boolean or exists (select 1 from named_photos n where n.hash = d.photo_hash))
      order by d.id limit ${MAX_ITEMS + 1}`;
    if (id === undefined) return manifest(album.id, await read(), new URL(req.url).searchParams, named, videos);
    // The full people rules cost over a second on the live library, so they
    // run once, after the bytes arrive and before any leave. This lookup only
    // finds the pinned file. On its own it never authorises a response.
    const [p] = await db<DisplayRow[]>`
      select p.drive_id, p.md5, p.turn
      from display_items i join photos p on p.hash = i.photo_hash
      where i.id = ${id} and i.album_id = ${album.id} and p.visible and p.media = 'photo'
        and p.drive_id = i.approved_drive_id and p.md5 is not distinct from i.approved_md5`;
    if (!p?.drive_id) return unavailable(404);
    const bytes = await photoBytes(p.drive_id, "photo", "v", p.turn);
    if (!bytes) return unavailable(503);
    // The one permission check, storage cache hit or not. The photo may never
    // have met the people rules, or may have lost its last name, been hidden,
    // replaced, turned or removed in flight.
    const [still] = await read();
    if (!still || still.drive_id !== p.drive_id || still.md5 !== p.md5 || still.turn !== p.turn)
      return unavailable(404);
    return new Response(new Uint8Array(bytes), {
      headers: { ...(videos ? videoHeaders : named ? namedHeaders : privateHeaders), "content-type": "image/jpeg" },
    });
  } catch {
    // Driver/provider messages may contain addresses, identifiers or URLs.
    return unavailable(503);
  }
}
