import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "../app/api/access/route";
import { middleware } from "../middleware";
import { displayStatus } from "../lib/display-access";
import { mayCurate, verifiedEmailSession } from "../lib/display-auth";
import { ASKING, COOKIE, sign, signAsking, signLink, verify } from "../lib/session";

const { db, cookie, checkCode, person, sendCode } = vi.hoisted(() => ({
  db: vi.fn(), cookie: vi.fn(), checkCode: vi.fn(), person: vi.fn(), sendCode: vi.fn(),
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: cookie }) }));
vi.mock("../lib/db", () => ({ sql: () => db }));
vi.mock("../lib/media", () => ({ photoBytes: vi.fn() }));
vi.mock("../lib/access", async original => ({
  ...await original<typeof import("../lib/access")>(),
  lock: async () => "ok", checkCode, person, sendCode,
}));

const site = "https://example.test";
const address = "owner@example.test";
const albumId = "e2a4334b-69bc-4615-a87f-3e3310b41234";
async function post(data: Record<string, string>, email = address, query = "?display=1") {
  return POST(new NextRequest(site + "/api/access" + query, {
    method: "POST", body: new URLSearchParams(data),
    headers: { cookie: ASKING + "=" + await signAsking(email), origin: site },
  }));
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("SESSION_SECRET", "synthetic-test-value");
  vi.stubEnv("ACCESS_ADMIN_EMAIL", "  OWNER@example.test ");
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
    expect(wrong.headers.get("location")).toBe(site + "/gate?e=owner&display=1");
    expect(wrong.cookies.get(COOKIE)).toBeUndefined();
    checkCode.mockResolvedValue({ ok: false, why: "wrong" });
    const retry = await post({ op: "code", code: "000000" });
    expect(retry.headers.get("location")).toBe(site + "/gate?e=wrong&display=1");
    expect(retry.cookies.get(COOKIE)).toBeUndefined();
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
