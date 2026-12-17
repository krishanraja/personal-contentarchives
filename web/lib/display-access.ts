import { cookies } from "next/headers";
import { COOKIE, verify } from "./session";
import { displayId, mayCurate } from "./display-auth";
import { uuid } from "./display";
import { sql } from "./db";

type Status = "verify" | "setup" | "inactive" | "unavailable" | { albumId: string; expires: number };

// A viewer must never learn which album is configured, even when it is missing.
export async function displayStatus(): Promise<Status> {
  const token = (await cookies()).get(COOKIE)?.value;
  const s = await verify(token);
  if (!s) return "verify";
  try {
    if (!await mayCurate(token)) return "verify";
  } catch {
    return "verify";
  }
  const albumId = displayId();
  if (!uuid.test(albumId)) return "setup";
  try {
    const [a] = await sql()`select id from display_albums where id = ${albumId}
      and revoked_at is null and expires_at > now()`;
    return a ? { albumId, expires: (s.iat + 600) * 1000 } : "inactive";
  } catch {
    return "unavailable";
  }
}

// Unavailable curation must not break the ordinary photo viewer.
export async function displayAccess() {
  if (!uuid.test(displayId())) return null;
  const status = await displayStatus();
  return typeof status === "string" ? null : status;
}
