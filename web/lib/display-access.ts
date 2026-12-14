import { cookies } from "next/headers";
import { COOKIE, verify } from "./session";
import { mayCurate } from "./display-auth";
import { uuid } from "./display";
import { sql } from "./db";

// A deliberate, server-side choice of exactly one display. Never guess which
// destination the owner intended or accept a destination from a viewer link.
export async function displayAccess() {
  const albumId = process.env.DISPLAY_ALBUM_ID;
  if (!albumId || !uuid.test(albumId)) return null;
  const token = (await cookies()).get(COOKIE)?.value;
  try {
    const s = await verify(token);
    if (!s || !await mayCurate(token)) return null;
    const [a] = await sql()`select id from display_albums where id = ${albumId}
      and revoked_at is null and expires_at > now()`;
    return a ? { albumId, expires: (s.iat + 600) * 1000 } : null;
  } catch {
    // Deployment ordering or unavailable curation must not break the viewer.
    return null;
  }
}
