import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "../app/api/access/route";
import { GET as review, POST as add, DELETE as remove } from "../app/api/display-album/route";
import { middleware } from "../middleware";
import { displayStatus } from "../lib/display-access";
import { displayOnlySession, isDisplayOwner, mayCurate, verifiedEmailSession } from "../lib/display-auth";
import { ASKING, COOKIE, DISPLAY, ME, sign, signAsking, signLink, verify } from "../lib/session";

const { db, cookie, checkCode, person, sendCode, checkDisplayCode, sendDisplayCode, join } = vi.hoisted(() => ({
  checkDisplayCode: vi.fn(), sendDisplayCode: vi.fn(), join: vi.fn(),
  db: vi.fn(), cookie: vi.fn(), checkCode: vi.fn(), person: vi.fn(), sendCode: vi.fn(),
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: cookie }) }));
vi.mock("../lib/db", () => ({ sql: () => db }));
vi.mock("../lib/media", () => ({ photoBytes: vi.fn() }));
vi.mock("../lib/access", async original => ({
  ...await original<typeof import("../lib/access")>(),
  lock: async () => "ok", checkCode, person, sendCode, checkDisplayCode, sendDisplayCode, join,
}));

const site = "https://example.test";
const address = "owner@example.test";
const editors = ["first@example.test", "second@example.test", "third@example.test"];
const albumId = "e2a4334b-69bc-4615-a87f-3e3310b41234";
async function post(data: Record<string, string>, email = address, query = "?display=1") {
  return POST(new NextRequest(site + "/api/access" + query, {
    method: "POST", body: new URLSearchParams(data),
    headers: { cookie: ASKING + "=" + await signAsking(email), origin: site },
  }));
}

beforeEach(() => {
  vi.resetAllMocks();
  person.mockImplementation(async (email: string) => ({ name: "Sam", email, status: "yes" }));
  vi.stubEnv("SESSION_SECRET", "synthetic-test-value");
  vi.stubEnv("ACCESS_ADMIN_EMAIL", "  OWNER@example.test ");
  vi.stubEnv("DISPLAY_OWNER_EMAILS", undefined);
  vi.stubEnv("DISPLAY_ALBUM_ID", "");
});
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });

describe("display owner return", () => {
  it("allows fresh verification without signing out or granting ordinary sessions access", async () => {
    const headers = { cookie: COOKIE + "=" + await sign("sam", "email") };
    const get = (path: string) => middleware(new NextRequest(site + path, { headers }));
    expect((await get("/gate")).headers.get("location")).toBe(site + "/");
    expect((await get("/gate?display=1")).status).toBe(200);
    expect((await middleware(new NextRequest(site + "/display"))).headers.get("location"))
      .toBe(site + "/gate?display=1");
    expect((await middleware(new NextRequest(site + "/api/display-album?display=1"))).status).toBe(401);
    expect(db).not.toHaveBeenCalled();
  });

  it("keeps the existing code sender and does not register new accounts on this screen", async () => {
    const active = { name: "Sam", email: address, status: "yes" };
    person.mockResolvedValueOnce(null).mockResolvedValue(active);
    sendCode.mockResolvedValue("sent");
    expect((await post({ op: "start", email: address })).headers.get("location")).toBe(site + "/gate?e=owner&display=1");
    expect((await post({ op: "join", name: "Sam" })).headers.get("location")).toBe(site + "/gate?e=owner&display=1");
    expect(sendCode).not.toHaveBeenCalled();
    expect((await post({ op: "start", email: address })).headers.get("location")).toBe(site + "/gate?e=sent&display=1");
    expect(sendCode).toHaveBeenCalledWith(active, expect.any(String), site, true);
  });

  it("returns only a verified owner to the fixed album destination via a code or email link", async () => {
    checkCode.mockResolvedValue({ ok: true, name: "Sam" });
    db.mockResolvedValue([{}]);
    for (const response of [
      await post({ op: "code", code: "123456" }, address, "?display=1&next=https://other.test"),
      await post({ op: "link", t: await signLink(address, "123456", 60) }),
    ]) {
      expect(response.headers.get("location")).toBe(site + "/display");
      expect(await mayCurate(response.cookies.get(COOKIE)?.value)).toBe(true);
    }
    const regular = await post({ op: "code", code: "123456" }, address, "");
    expect(regular.headers.get("location")).toBe(site + "/");
    const wrong = await post({ op: "code", code: "123456" }, "other@example.test");
    expect(wrong.headers.get("location")).toBe(site + "/gate?e=viewer&display=1");
    expect(wrong.cookies.get(COOKIE)).toBeUndefined();
    checkCode.mockResolvedValue({ ok: false, why: "wrong" });
    const retry = await post({ op: "code", code: "000000" });
    expect(retry.headers.get("location")).toBe(site + "/gate?e=wrong&display=1");
    expect(retry.cookies.get(COOKIE)).toBeUndefined();
  });

  it("uses the admin only when the display list is absent and fails closed on a broken list", async () => {
    expect(isDisplayOwner(address)).toBe(true);
    const adminToken = await verifiedEmailSession("sam", address);
    vi.stubEnv("ACCESS_ADMIN_EMAIL", [address, editors[0]].join(","));
    expect(isDisplayOwner(editors[0])).toBe(false);
    expect(isDisplayOwner(address)).toBe(false);
    vi.stubEnv("ACCESS_ADMIN_EMAIL", address);
    for (const format of ["", "  ", editors[0] + ",", "," + editors[0], editors.join(",,"),
      editors[0] + ",invalid", editors.join(";"), editors[0] + ",bad@@example.test"]) {
      vi.stubEnv("DISPLAY_OWNER_EMAILS", format);
      expect(isDisplayOwner(address)).toBe(false);
      expect(isDisplayOwner(editors[0])).toBe(false);
      expect(await mayCurate(adminToken)).toBe(false);
    }
    expect(db).not.toHaveBeenCalled();
  });

  it("does not reveal editor status at the email step and never enrols a display visitor", async () => {
    vi.stubEnv("DISPLAY_OWNER_EMAILS", " FIRST@example.test , second@example.test, third@example.test ");
    sendCode.mockResolvedValue("sent");
    for (const email of editors) {
      const sent = await post({ op: "start", email: "  " + email.toUpperCase() + " " });
      expect(sent.headers.get("location")).toBe(site + "/gate?e=sent&display=1");
      expect(sendCode).toHaveBeenLastCalledWith({ name: "Sam", email, status: "yes" }, expect.any(String), site, true);
    }
    expect(sendCode).toHaveBeenCalledTimes(3);
    sendCode.mockClear();
    for (const email of [address, "viewer@example.test", "first+tag@example.test", "first@example.test.invalid"]) {
      expect(isDisplayOwner(email)).toBe(false);
      for (const op of ["start", "resend"]) {
        const response = await post({ op, email }, email);
        expect(response.headers.get("location")).toBe(site + "/gate?e=sent&display=1");
        expect(sendCode).toHaveBeenLastCalledWith({ name: "Sam", email, status: "yes" }, expect.any(String), site, true);
        expect(response.cookies.get(COOKIE)).toBeUndefined();
      }
    }
    expect(sendCode).toHaveBeenCalledTimes(8);
    sendCode.mockClear();
    const denied = site + "/gate?e=owner&display=1";
    for (const status of ["no", "asked"]) {
      person.mockResolvedValue(status && { name: "Sam", email: editors[0], status });
      for (const op of ["start", "resend", "join"]) {
        const response = await post({ op, email: editors[0], name: "Sam" }, editors[0]);
        expect(response.headers.get("location")).toBe(denied);
      }
    }
    expect(sendCode).not.toHaveBeenCalled();
    expect(sendDisplayCode).not.toHaveBeenCalled();
    expect(join).not.toHaveBeenCalled();
    expect(db).not.toHaveBeenCalled();
  });

  it("sends display-only challenges to explicit editors without a viewer row, never via fallback", async () => {
    person.mockResolvedValue(null);
    sendDisplayCode.mockResolvedValue("sent");
    const denied = site + "/gate?e=owner&display=1";
    for (const op of ["start", "resend"]) {
      expect((await post({ op, email: address })).headers.get("location")).toBe(denied);
    }
    vi.stubEnv("DISPLAY_OWNER_EMAILS", editors.join(","));
    for (const op of ["start", "resend"]) {
      for (const email of [address, "unknown@example.test", "first+tag@example.test"]) {
        expect((await post({ op, email }, email)).headers.get("location")).toBe(denied);
      }
    }
    expect(sendDisplayCode).not.toHaveBeenCalled();
    for (const email of editors) {
      for (const op of ["start", "resend"]) {
        const sent = await post({ op, email }, email);
        expect(sent.headers.get("location")).toBe(site + "/gate?e=sent&display=1");
        expect(sendDisplayCode).toHaveBeenLastCalledWith(email, expect.any(String), site);
        for (const key of [COOKIE, ME, DISPLAY]) expect(sent.cookies.get(key)).toBeUndefined();
      }
      expect((await post({ op: "join", name: "Sam" }, email)).headers.get("location")).toBe(denied);
    }
    expect(sendDisplayCode).toHaveBeenCalledTimes(6);
    expect(sendCode).not.toHaveBeenCalled();
    expect(join).not.toHaveBeenCalled();
    expect(db).not.toHaveBeenCalled();
  });

  it("limits a verified display-only code or link to the editor and never opens the archive", async () => {
    vi.useFakeTimers();
    vi.stubEnv("DISPLAY_OWNER_EMAILS", editors.join(","));
    vi.stubEnv("DISPLAY_ALBUM_ID", albumId);
    person.mockResolvedValue(null);
    checkDisplayCode.mockResolvedValue({ ok: true, name: "Display" });
    db.mockResolvedValue([{}]);
    const email = editors[1];
    for (const response of [
      await post({ op: "code", code: "123456" }, email),
      await post({ op: "link", t: await signLink(email, "123456", 60, true) }, address),
    ]) {
      expect(response.headers.get("location")).toBe(site + "/display");
      expect(response.cookies.get(COOKIE)).toBeUndefined();
      expect(response.cookies.get(ME)).toBeUndefined();
      const token = response.cookies.get(DISPLAY)?.value;
      expect(token).toBeTruthy();
      expect(await verify(token)).toBeNull();
      expect(await mayCurate(token)).toBe(true);
      cookie.mockImplementation(key => key === DISPLAY ? { value: token } : undefined);
      expect(await displayStatus()).toMatchObject({ albumId, limited: true });
      const headers = { cookie: DISPLAY + "=" + token };
      const get = (path: string) => middleware(new NextRequest(site + path, { headers }));
      expect((await get("/display")).status).toBe(200);
      expect((await get("/api/display-album?albumId=" + albumId)).status).toBe(200);
      for (const path of ["/", "/find", "/photo/synthetic", "/spelling"]) {
        expect((await get(path)).headers.get("location")).toBe(site + "/gate");
      }
      for (const path of ["/img/v/synthetic", "/face/synthetic", "/video/synthetic", "/api/search", "/api/spelling"]) {
        expect((await get(path)).status).toBe(401);
      }
    }
    expect(checkDisplayCode).toHaveBeenCalledTimes(2);
    expect(checkDisplayCode).toHaveBeenCalledWith(email, "123456", expect.any(String));
    expect(checkCode).not.toHaveBeenCalled();
    expect(join).not.toHaveBeenCalled();
    vi.stubEnv("DISPLAY_OWNER_EMAILS", editors[0]);
    expect(await displayStatus()).toBe("verify");
    vi.stubEnv("DISPLAY_OWNER_EMAILS", editors.join(","));
    vi.advanceTimersByTime(600_000);
    expect(await displayStatus()).toBe("verify");
  });

  it("returns only counts for the scoped album and refuses individual changes or another album", async () => {
    vi.stubEnv("DISPLAY_OWNER_EMAILS", editors.join(","));
    vi.stubEnv("DISPLAY_ALBUM_ID", albumId);
    const token = await displayOnlySession(editors[0]);
    const otherId = "fc624d0a-6e43-4bfb-9205-fd6cb301894e";
    const req = (method: string, id: string, body?: object) =>
      new NextRequest(site + "/api/display-album?albumId=" + id + "&position=7", {
        method, headers: { cookie: DISPLAY + "=" + token, origin: site,
          "content-type": "application/json", "x-display-photo": "synthetic-photo" },
        body: body && JSON.stringify(body),
      });
    db.mockResolvedValue([{}]);
    for (const batch of [false, true]) {
      db.mockResolvedValueOnce([{}])
        .mockResolvedValueOnce([{ batch, named_batch_closed: false, video_at: batch ? "now" : null }]);
      if (batch) db.mockResolvedValueOnce([{ count: 2 }]);
      db.mockResolvedValueOnce([{ total: 9, id: otherId, hash: "synthetic-photo", caption: "A private caption" }]);
      const response = await review(req("GET", albumId));
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(await response.json()).toEqual({
        albumId, batch, items: [], total: 9, position: 0, videoBatch: batch, videoCount: batch ? 2 : 0,
        canBatch: false, canVideos: false,
      });
    }
    expect((await add(req("POST", albumId, { hash: "synthetic-photo" }))).status).toBe(403);
    expect((await remove(req("DELETE", albumId, { id: otherId }))).status).toBe(403);
    expect((await review(req("GET", otherId))).status).toBe(404);
    expect((await add(req("POST", otherId, { action: "countNamed" }))).status).toBe(404);
    db.mockResolvedValueOnce([]);
    expect((await review(req("GET", albumId))).status).toBe(404);
    vi.stubEnv("DISPLAY_ALBUM_ID", otherId);
    expect((await review(req("GET", otherId))).status).toBe(404);
  });

  it("checks cookie scope and the configured album inside the API even without middleware", async () => {
    vi.stubEnv("DISPLAY_OWNER_EMAILS", editors.join(","));
    vi.stubEnv("DISPLAY_ALBUM_ID", albumId);
    const otherId = "fc624d0a-6e43-4bfb-9205-fd6cb301894e";
    const limited = await displayOnlySession(editors[0]);
    const regular = await verifiedEmailSession("sam", editors[1]);
    const request = (id: string, token: string, method = "GET", body?: object) =>
      new NextRequest(site + "/api/display-album?albumId=" + id, {
        method, headers: { cookie: COOKIE + "=" + token, origin: site, "content-type": "application/json" },
        body: body && JSON.stringify(body),
      });
    db.mockResolvedValue([{}]);
    for (const [id, token] of [[albumId, limited], [otherId, regular]]) {
      expect((await review(request(id, token))).status).toBe(404);
      expect((await add(request(id, token, "POST", { hash: "synthetic-photo" }))).status).toBe(404);
      expect((await remove(request(id, token, "DELETE", { id: otherId }))).status).toBe(404);
    }
    expect((await review(request(albumId, regular))).status).toBe(200);
    vi.stubEnv("DISPLAY_OWNER_EMAILS", undefined);
    const legacy = await verifiedEmailSession("sam", address);
    expect((await review(request(otherId, legacy))).status).toBe(200);
  });

  it("binds code and link proof to the verified editor row even with identical display names", async () => {
    vi.stubEnv("DISPLAY_OWNER_EMAILS", editors.join(","));
    checkCode.mockResolvedValue({ ok: true, name: "Sam" });
    for (const email of editors) {
      // A link may open in a browser waiting for a code for a different person.
      for (const response of [
        await post({ op: "code", code: "123456" }, email),
        await post({ op: "link", t: await signLink(email, "123456", 60) }, address),
      ]) {
        expect(response.headers.get("location")).toBe(site + "/display");
        const token = response.cookies.get(COOKIE)?.value;
        db.mockImplementation(async (_sql, rowEmail) => rowEmail === email ? [{}] : []);
        expect(await mayCurate(token)).toBe(true);
        db.mockImplementation(async (_sql, rowEmail) => rowEmail === email ? [] : [{}]);
        expect(await mayCurate(token)).toBe(false);
      }
    }
  });

  it("revokes only the removed editor, including outstanding links and codes", async () => {
    vi.stubEnv("DISPLAY_OWNER_EMAILS", editors.join(","));
    db.mockResolvedValue([{}]);
    checkCode.mockResolvedValue({ ok: true, name: "Sam" });
    const sessions = await Promise.all(editors.map(email => verifiedEmailSession("sam", email)));
    const link = await signLink(editors[1], "123456", 60);
    vi.stubEnv("DISPLAY_OWNER_EMAILS", [editors[2], editors[0]].join(","));
    expect(await Promise.all(sessions.map(token => mayCurate(token)))).toEqual([true, false, true]);
    expect(await verify(sessions[1])).toBeTruthy();
    expect(await mayCurate(await verifiedEmailSession("sam", address))).toBe(false);
    for (const response of [
      await post({ op: "code", code: "123456" }, editors[1]),
      await post({ op: "link", t: link }, editors[0]),
    ]) {
      expect(response.headers.get("location")).toBe(site + "/gate?e=viewer&display=1");
      expect(response.cookies.get(COOKIE)).toBeUndefined();
    }
  });

  it("reports missing or inactive albums only after fresh proof, which still lasts ten minutes", async () => {
    vi.useFakeTimers();
    cookie.mockReturnValue({ value: await sign("sam", "email") });
    expect(await displayStatus()).toBe("verify");
    expect(db).not.toHaveBeenCalled();
    const token = await verifiedEmailSession("sam", address);
    cookie.mockReturnValue({ value: token });
    db.mockResolvedValueOnce([]).mockResolvedValue([{}]);
    expect(await displayStatus()).toBe("verify");
    expect(await displayStatus()).toBe("setup");
    vi.stubEnv("DISPLAY_ALBUM_ID", " " + albumId.toUpperCase() + " ");
    db.mockResolvedValueOnce([{}]).mockResolvedValueOnce([]);
    expect(await displayStatus()).toBe("inactive");
    db.mockResolvedValueOnce([{}]).mockRejectedValueOnce(new Error("private"));
    expect(await displayStatus()).toBe("unavailable");
    expect(await displayStatus()).toMatchObject({ albumId });
    vi.advanceTimersByTime(600_000);
    expect(await displayStatus()).toBe("verify");
    expect(await verify(token)).toBeTruthy();
  });
});
