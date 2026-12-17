import { cookies } from "next/headers";
import { COOKIE, DISPLAY, verify, verifyDisplay } from "./session";
import { displayId, mayCurate } from "./display-auth";
import { uuid } from "./display";
import { sql } from "./db";

type Status = "verify" | "setup" | "inactive" | "unavailable" | { albumId: string; expires: number; limited?: boolean };

// A viewer must never learn which album is configured, even when it is missing.
export async function displayStatus(): Promise<Status> {
  const jar = await cookies();
  const dedicated = jar.get(DISPLAY)?.value;
  const scope = await verifyDisplay(dedicated);
  const token = scope ? dedicated : jar.get(COOKIE)?.value;
  const s = scope || await verify(token);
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
    return a ? { albumId, expires: (s.iat + 600) * 1000, ...(scope ? { limited: true } : {}) } : "inactive";
  } catch {
    return "unavailable";
  }
}

// Unavailable curation must not break the ordinary photo viewer.
export async function displayAccess() {
  if (!uuid.test(displayId())) return null;
  const status = await displayStatus();
  return typeof status === "string" || status.limited ? null : status;
}
