import { NextRequest, NextResponse } from "next/server";
import { admit, checkDisplayCode, sendDisplayCode, checkCode, cleanCode, join, lock, normEmail, normName, person, sendCode, start, type Checked } from "@/lib/access";
import { clientIp, ipHash } from "@/lib/gate";
import { need } from "@/lib/env";
import { displayOnlySession, isDisplayOwner, standaloneOwner, verifiedEmailSession } from "@/lib/display-auth";
import { ASKING, ASKING_AGE, COOKIE, DISPLAY, ME, cookieOptions, signAsking, signMe, verifyAsking, verifyLink } from "@/lib/session";

// Every step of signing in is a plain form posted here, answered with the next
// page: it works on a slow phone before the page's script has arrived, and a
// person who comes back later carries on where they left off, because the
// email they typed is kept in a signed cookie.
const SAY: Record<string, string> = { wait: "wait", many: "many", mail: "mail", sent: "sent" };

export async function POST(req: NextRequest) {
  const form = await req.formData().catch(() => null);
  const get = (k: string) => String(form?.get(k) || "");
  // Fixed destinations only. The flag carries navigation, never authority.
  const display = req.nextUrl.searchParams.get("display") === "1";
  const go = (to: string) => {
    const url = new URL(to, req.url);
    if (display && url.pathname === "/gate") url.searchParams.set("display", "1");
    return NextResponse.redirect(url, 303);
  };
  const retryOwner = (verified = false) => {
    const res = go(verified ? "/gate?e=viewer" : "/gate?e=owner");
    res.cookies.delete(ASKING);
    return res;
  };
  const back = (said?: string) => go(said && SAY[said] ? `/gate?e=${SAY[said]}` : "/gate");
  const op = get("op");
  const ih = ipHash(clientIp(req.headers.get("x-forwarded-for")), need("SESSION_SECRET"));
  const site = req.nextUrl.origin;

  if (op === "reset") {
    const res = go("/gate");
    res.cookies.delete(ASKING);
    return res;
  }

  if ((await lock(ih)) !== "ok") return go("/gate?e=locked");

  if (op === "start") {
    const email = normEmail(get("email"));
    if (!email) return go("/gate?e=email");
    // Don't enrol anyone here or reveal which active address owns the album.
    const active = display ? await person(email) : null;
    const limited = display && active === null && standaloneOwner(email);
    if (display && !limited && active?.status !== "yes") return retryOwner();
    const res = back(limited ? await sendDisplayCode(email, ih, site) :
      active ? await sendCode(active, ih, site, true) : await start(email, ih, site));
    res.cookies.set(ASKING, await signAsking(email), cookieOptions(ASKING_AGE));
    return res;
  }

  // the button on the page a sign-in email's link opened: its code, as if typed
  if (op === "link") {
    const l = await verifyLink(get("t"));
    if (!l) return go("/gate?e=old");
    if (l.limited && (!display || !standaloneOwner(l.email) || await person(l.email))) return retryOwner();
    const out = l.limited ? await checkDisplayCode(l.email, l.code, ih) : await checkCode(l.email, l.code, ih);
    // a link that no longer works carries on at the code step, with "Send again"
    const res = await signedIn(out.ok || out.why !== "wrong" ? out : { ok: false, why: "old" }, l.email, l.limited);
    if (!out.ok) res.cookies.set(ASKING, await signAsking(l.email), cookieOptions(ASKING_AGE));
    return res;
  }

  const email = await verifyAsking(req.cookies.get(ASKING)?.value);
  if (!email) return go("/gate");

  if (op === "join") {
    if (display) return retryOwner();
    const name = normName(get("name"));
    if (!name) return go("/gate?e=name");
    return back(await join(email, name, ih, site));
  }
  if (op === "resend") {
    const p = await person(email);
    if (display && p === null && standaloneOwner(email)) return back(await sendDisplayCode(email, ih, site));
    if (display && p?.status !== "yes") return retryOwner();
    return back(p && p.status !== "no" ? await sendCode(await admit(p), ih, site, display) : undefined);
  }
  if (op === "code") {
    const code = cleanCode(get("code"));
    if (display && standaloneOwner(email) && await person(email) === null)
      return signedIn(await checkDisplayCode(email, code, ih), email, true);
    return signedIn(await checkCode(email, code, ih), email);
  }
  return go("/gate");

  async function signedIn(out: Checked, verifiedAddress: string, limited = false) {
    if (!out.ok) {
      if ((await lock(ih)) === "global" && process.env.ALERT_WEBHOOK_URL) {
        await fetch(process.env.ALERT_WEBHOOK_URL, {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ text: "archives.krishraja.com: sign-in locked after too many wrong codes" }),
        }).catch(() => undefined);
      }
      return go(`/gate?e=${out.why}`);
    }
    if (display && !isDisplayOwner(verifiedAddress)) return retryOwner(true);
    if (limited) {
      if (!display || !standaloneOwner(verifiedAddress)) return retryOwner();
      const res = go("/display");
      res.cookies.set(DISPLAY, await displayOnlySession(verifiedAddress), cookieOptions(600));
      res.cookies.delete(ASKING);
      return res;
    }
    const who = out.name.toLowerCase();
    const res = go(display ? "/display" : "/");
    if (req.cookies.has(DISPLAY)) res.cookies.delete(DISPLAY);
    res.cookies.set(COOKIE, await verifiedEmailSession(who, verifiedAddress), cookieOptions());
    res.cookies.set(ME, await signMe(who), cookieOptions());
    res.cookies.delete(ASKING);
    return res;
  }
}
