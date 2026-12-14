import { NextRequest } from "next/server";
import { sql } from "@/lib/db";
import { mayCurate } from "@/lib/display-auth";
import { json, MAX_ITEMS, unavailable, uuid } from "@/lib/display";
import { COOKIE } from "@/lib/session";

const label = (v: unknown, size: number) => v == null ||
  (typeof v === "string" && !!v.trim() && v.length <= size && !/[\u0000-\u001f\u007f]/.test(v));

async function curate(req: NextRequest) {
  const albumId = req.nextUrl.searchParams.get("albumId") || "";
  if (!uuid.test(albumId)) return unavailable(404);
  try {
    if (!await mayCurate(req.cookies.get(COOKIE)?.value)) return unavailable(404);
    const db = sql();
    if (req.method === "GET") {
      // A hidden approval can be removed by id but exposes no photo details.
      const rows = await db`select i.id, d.photo_hash as hash, d.caption, d.date_label as date
        from display_items i left join display_eligible d on d.id = i.id
        where i.album_id = ${albumId} order by i.id limit ${MAX_ITEMS}`;
      return json({ albumId, items: rows });
    }
    if (req.headers.get("origin") !== req.nextUrl.origin) return unavailable(403);
    if (req.headers.get("content-type")?.split(";")[0].trim() !== "application/json") return unavailable(415);
    const raw = await req.text();
    if (raw.length > 2048) return unavailable(413);
    let body;
    try { body = JSON.parse(raw); } catch { return unavailable(400); }
    if (!body || typeof body !== "object" || Array.isArray(body)) return unavailable(400);
    if (req.method === "DELETE") {
      if (typeof body.id !== "string" || !uuid.test(body.id)) return unavailable(400);
      await db`delete from display_items where album_id = ${albumId} and id = ${body.id}`;
      return json({ ok: true });
    }

    const { hash, caption, date } = body;
    if (typeof hash !== "string" || !/^[\w:.-]{8,80}$/.test(hash) ||
        !label(caption, 120) || !label(date, 32)) return unavailable(400);
    return await db.begin(async tx => {
      // Serialise additions against the same album, including double taps.
      const [album] = await tx`select id from display_albums where id = ${albumId}
        and revoked_at is null and expires_at > now() for update`;
      if (!album) return unavailable(404);
      const [entry] = await tx`insert into display_items
        (album_id, photo_hash, approved_drive_id, approved_md5, caption, date_label)
        select ${albumId}, p.hash, p.drive_id, p.md5, ${caption?.trim() ?? null}, ${date?.trim() ?? null}
        from photos p where p.hash = ${hash} and p.visible and p.media = 'photo'
        and (select count(*) from display_items where album_id = ${albumId} and photo_hash <> p.hash) < ${MAX_ITEMS}
        on conflict (album_id, photo_hash) do update set
          approved_drive_id = excluded.approved_drive_id, approved_md5 = excluded.approved_md5,
          caption = excluded.caption, date_label = excluded.date_label, approved_at = now()
        returning id`;
      return entry ? json({ id: entry.id }) : unavailable(404);
    });
  } catch {
    return unavailable(503);
  }
}

export const GET = curate;
export const POST = curate;
export const DELETE = curate;
