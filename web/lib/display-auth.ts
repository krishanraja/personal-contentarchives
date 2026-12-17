import { createHmac } from "node:crypto";
import { need } from "./env";
import { sign, signCurator, verifyCurator } from "./session";
import { sql } from "./db";

const owner = () => (process.env.ACCESS_ADMIN_EMAIL || "").trim().toLowerCase();
export const displayId = () => (process.env.DISPLAY_ALBUM_ID || "").trim().toLowerCase();
export const isDisplayOwner = (email: string) => !!email && email === owner();
const proof = (address: string) =>
  createHmac("sha256", need("SESSION_SECRET")).update("display-owner:" + address).digest("hex");

// Call only after the code for this exact address has been consumed.
// A name change, a remembered name and rolling refresh cannot mint this claim.
export async function verifiedEmailSession(who: string, email: string) {
  return isDisplayOwner(email) ? signCurator(who, proof(email)) : sign(who, "email");
}

export async function mayCurate(session?: string) {
  const address = owner();
  if (!address || !await verifyCurator(session, proof(address))) return false;
  const [row] = await sql()`select 1 from access_people where email = ${address} and status = 'yes'`;
  return !!row;
}
