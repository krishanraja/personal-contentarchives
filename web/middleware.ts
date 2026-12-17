import { NextRequest, NextResponse } from "next/server";
import { COOKIE, DISPLAY, verifyDisplay, ME, cookieOptions, sign, signMe, signedOut, stale, verify, verifyMe } from "@/lib/session";

// Every page, API and image is behind signing in. Only the sign-in screen and
// its form, the page a sign-in email's link opens, robots.txt, the app's icons (a phone
// fetches them without the cookie) and the build's own assets are not. The
// cron route checks its own secret instead.
const OPEN = [/^\/gate$/, /^\/api\/access$/, /^\/api\/signout$/, /^\/in$/, /^\/robots\.txt$/, /^\/_next\//,
  /^\/favicon/, /^\/icon/, /^\/apple-icon/, /^\/api\/cron\//, /^\/manifest/];

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  // Chrome offers /gate and /who back from history, since a first visit passes
  // through both: reopened by a phone that is already in, either one would ask
  // again for what it already knows. Home instead; only "Not you?" (/who?change)
  // opens the name screen for someone who has one.
  // The display editor can ask for fresh email verification without signing out.
  const ownerGate = pathname === "/gate" && req.nextUrl.searchParams.get("display") === "1";
  if ((pathname === "/gate" && !ownerGate) || pathname === "/who") {
    const s = await verify(req.cookies.get(COOKIE)?.value);
    const named = s && (s.who || await verifyMe(req.cookies.get(ME)?.value));
    if (s && (pathname === "/gate" || (named && !req.nextUrl.searchParams.has("change")))) {
      return NextResponse.redirect(new URL("/", req.url));
    }
  }
  // Only these read paths authenticate with a scoped bearer instead.
  // They reject browser sessions and verify the token against the database.
  if (req.method === "GET" && (pathname === "/api/slideshow" ||
      /^\/api\/slideshow\/(?:image|video)\/[0-9a-f-]{36}$/.test(pathname))) return NextResponse.next();
  if (OPEN.some((re) => re.test(pathname))) return NextResponse.next();
  // No other page, image or API accepts this proof. The editor rechecks the
  // exact configured address, role, album and expiry on every request.
  if ((pathname === "/display" || pathname === "/api/display-album") &&
      await verifyDisplay(req.cookies.get(DISPLAY)?.value)) return NextResponse.next();
  const s = await verify(req.cookies.get(COOKIE)?.value);
  const api = pathname.startsWith("/api/") || pathname.startsWith("/img/") || pathname.startsWith("/face/")
    || pathname.startsWith("/video/");
  if (!s) {
    if (api) return new NextResponse("sign in first", { status: 401 });
    return NextResponse.redirect(new URL(pathname === "/display" ? "/gate?display=1" : "/gate", req.url));
  }
  if (!s.who && pathname !== "/who") {
    // signed in but the session has no name: if this phone said who it is
    // before, carry on as them rather than asking again
    const who = await verifyMe(req.cookies.get(ME)?.value);
    // a nameless session on a phone that remembers a signed-out name is
    // signed out too, rather than renamed into a fresh session
    if (who && signedOut(who, s.iat)) {
      if (api) return new NextResponse("sign in first", { status: 401 });
      return NextResponse.redirect(new URL("/gate", req.url));
    }
    if (who) {
      const token = await sign(who, s.via);
      req.cookies.set(COOKIE, token);                 // this request already sees the name
      const res = NextResponse.next({ request: { headers: req.headers } });
      res.cookies.set(COOKIE, token, cookieOptions());
      return res;
    }
    if (!api) return NextResponse.redirect(new URL("/who", req.url));
  }
  const res = NextResponse.next();
  // A year from the LAST visit (Krish, 2026-10-15): an emailed-code session
  // over a day old is signed again, so only a phone left unused for a whole
  // year signs out.
  if (stale(s)) {
    res.cookies.set(COOKIE, await sign(s.who, s.via), cookieOptions());
    const me = await verifyMe(req.cookies.get(ME)?.value);
    if (me) res.cookies.set(ME, await signMe(me), cookieOptions());
  }
  // a phone that named itself before arch_me existed: remember it now, so the
  // next time it signs in it is not asked its name again
  if (s.who && !req.cookies.get(ME)) res.cookies.set(ME, await signMe(s.who), cookieOptions());
  return res;
}

export const config = { matcher: "/:path*" };
