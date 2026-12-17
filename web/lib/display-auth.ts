import { createHmac } from "node:crypto";
import { need } from "./env";
import { sign, signCurator, signDisplay, verifyCurator, verifyDisplay } from "./session";
import { sql } from "./db";

// A configured list replaces the legacy address only for display editing.
// A broken or empty list must never silently restore an old grant.
function owners(): string[] {
  const configured = process.env.DISPLAY_OWNER_EMAILS ?? process.env.ACCESS_ADMIN_EMAIL ?? "";
  const addresses = configured.normalize("NFKC").split(",").map(v => v.trim().toLowerCase());
  if (process.env.DISPLAY_OWNER_EMAILS === undefined && addresses.length !== 1) return [];
  if (!addresses.every(v => v.length <= 254 && /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(v))) return [];
  return [...new Set(addresses)];
}
export const displayId = () => (process.env.DISPLAY_ALBUM_ID || "").trim().toLowerCase();
export const isDisplayOwner = (email: string) => owners().includes(email);
export const standaloneOwner = (email: string) => process.env.DISPLAY_OWNER_EMAILS !== undefined && isDisplayOwner(email);
const proof = (address: string, limited = false) =>
  createHmac("sha256", need("SESSION_SECRET"))
    .update((limited ? "display-only:" + displayId() + ":" : "display-owner:") + address).digest("hex");

// Only mint these after consuming a code for the corresponding verified identity.
export async function verifiedEmailSession(who: string, email: string) {
  return isDisplayOwner(email) ? signCurator(who, proof(email)) : sign(who, "email");
}
export async function displayOnlySession(email: string) {
  if (!standaloneOwner(email)) throw new Error("Owner unavailable");
  return signDisplay(proof(email, true));
}
export async function mayCurate(session?: string) {
  if (!session) return false;
  const limited = await verifyDisplay(session);
  for (const address of owners()) {
    if (limited) {
      if (!standaloneOwner(address) || limited.proof !== proof(address, true)) continue;
      // A viewer block always wins. If a viewer record appears, require a new sign-in.
      const [row] = await sql()`select 1 where not exists (select 1 from access_people where email = ${address})`;
      return !!row;
    }
    if (!await verifyCurator(session, proof(address))) continue;
    const [row] = await sql()`select 1 from access_people where email = ${address} and status = 'yes'`;
    return !!row;
  }
  return false;
}
