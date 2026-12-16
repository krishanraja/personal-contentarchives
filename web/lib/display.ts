import { createHash } from "node:crypto";
import { sql } from "./db";
import { photoBytes } from "./media";

export const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
export const MAX_ITEMS = 500;
export const BATCH_SIZE = 60;
export const BATCH_SECONDS = 20 * 60;
export const privateHeaders = { "cache-control": "private, no-store", "x-content-type-options": "nosniff" };
const peopleHeader = "x-display-people";
const namedHeaders = { ...privateHeaders, [peopleHeader]: "named" };
export const unavailable = (status: number) => new Response(null, { status, headers: privateHeaders });
export const json = (body: unknown) => Response.json(body, { headers: privateHeaders });
const digest = (s: string) => createHash("sha256").update(s).digest("hex");

export type DisplayRow = {
  id: string; caption: string | null; date_label: string | null;
  drive_id: string; md5: string | null; turn: number; width: number | null; height: number | null;
};

function item(p: DisplayRow) {
  const w = p.width || 0, h = p.height || 0;
  return { id: p.id, caption: p.caption, date: p.date_label,
    aspectRatio: w > 0 && h > 0 ? (p.turn % 180 ? h / w : w / h) : null };
}

// A cursor is tied to the whole approved, currently visible set. Removing or
// hiding a photo outside this page invalidates even the first page's revision.
export function manifest(albumId: string, rows: DisplayRow[], params: URLSearchParams, named = false) {
  if (rows.length > MAX_ITEMS) return unavailable(503);
  const raw = params.get("limit") ?? "20";
  if (!/^[1-9]\d?$/.test(raw) || Number(raw) > 40) return unavailable(400);
  const limit = Number(raw);
  const revision = digest(JSON.stringify(named ? [albumId, "named", rows] : [albumId, rows]));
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
  return Response.json({ albumId, revision, items: rows.slice(offset, next).map(item), nextCursor },
    { headers: named ? namedHeaders : privateHeaders });
}

export async function slideshow(req: Request, id?: string) {
  if (req.method !== "GET") return unavailable(405);
  const bearer = /^Bearer ([A-Za-z0-9_-]{32,128})$/.exec(req.headers.get("authorization") || "");
  if (!bearer) return unavailable(401);
  if (id !== undefined && !uuid.test(id)) return unavailable(404);
  const people = req.headers.get(peopleHeader);
  if (people !== null && people !== "named") return unavailable(400);
  const requestedNamed = people === "named";
  const key = digest(bearer[1]);
  const expected = req.headers.get("x-display-album");
  try {
    const db = sql();
    // One atomic rate counter for this reader across server instances. A read
    // can update only its own quota, never approvals or the media index.
    const [album] = await db`update display_albums
      set rate_count = case when rate_minute = date_trunc('minute', now()) then rate_count + 1 else 1 end,
          rate_minute = date_trunc('minute', now())
      where token_sha256 = ${key} and revoked_at is null and expires_at > now()
      returning id, rate_count,
        floor(extract(epoch from (now() - named_batch_at)) / ${BATCH_SECONDS})::integer as batch`;
    if (!album) return unavailable(401);
    if (album.rate_count > 120) return unavailable(429);
    if (expected !== null && album.id !== expected) return unavailable(404);

    const rotating = album.batch != null;
    const named = rotating || requestedNamed;
    if (rotating && id === undefined) {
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
        ), state as (
          select count(*) as total,
            encode(sha256(convert_to(string_agg(row_to_json(live)::text, ',' order by pos), 'UTF8')), 'hex') as stamp
          from live
        )
        select live.*, state.stamp, ${album.batch}::int as slot
        from live cross join state
        order by (pos + total - (${album.batch}::bigint * ${BATCH_SIZE} % total)) % total
        limit ${BATCH_SIZE}`;
      return manifest(album.id, rows, new URL(req.url).searchParams, true);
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
    const rows = await read();
    if (id === undefined) return manifest(album.id, rows, new URL(req.url).searchParams, named);
    const p = rows[0];
    if (!p) return unavailable(404);
    const bytes = await photoBytes(p.drive_id, "photo", "v", p.turn);
    if (!bytes) return unavailable(503);
    // Even a storage cache hit needs current approval. The file may have
    // lost its last name, been hidden, replaced, turned or removed in flight.
    const [still] = await read();
    if (!still || still.drive_id !== p.drive_id || still.md5 !== p.md5 || still.turn !== p.turn)
      return unavailable(404);
    return new Response(new Uint8Array(bytes), {
      headers: { ...(named ? namedHeaders : privateHeaders), "content-type": "image/jpeg" },
    });
  } catch {
    // Driver/provider messages may contain addresses, identifiers or URLs.
    return unavailable(503);
  }
}
