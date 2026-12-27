import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as list } from "../app/api/slideshow/route";
import { GET as image } from "../app/api/slideshow/image/[id]/route";
import { POST } from "../app/api/display-album/route";
import { manifest, type DisplayRow } from "../lib/display";
import { mayCurate, verifiedEmailSession } from "../lib/display-auth";
import { displayAccess } from "../lib/display-access";
import { COOKIE, sign, signMe, verify } from "../lib/session";
import { middleware } from "../middleware";

const cookie = vi.hoisted(() => vi.fn());
vi.mock("next/headers", () => ({ cookies: async () => ({ get: cookie }) }));
const { db, photo } = vi.hoisted(() => ({ db: vi.fn(), photo: vi.fn() }));
vi.mock("../lib/db", () => ({ sql: () => db }));
vi.mock("../lib/media", () => ({ photoBytes: photo }));

const albumId = "e2a4334b-69bc-4615-a87f-3e3310b41234";
const id = "199b7558-a1d9-4d87-8662-5ce2f150ce38";
const row: DisplayRow = { id, caption: "A picnic", date_label: null, turn: 90, width: 400, height: 300,
  drive_id: "private-drive-reference", md5: "internal-file-version" };
const scope = { id: albumId, rate_count: 1 };
const auth = { authorization: "Bearer " + "x".repeat(43), "x-display-album": albumId };
const url = "https://example.test/api/slideshow";
const request = () => new Request(url, { headers: auth });
const read = () => image(request(), { params: Promise.resolve({ id }) });
beforeEach(() => {
  vi.stubEnv("SESSION_SECRET", "local-synthetic-session-key");
  vi.stubEnv("ACCESS_ADMIN_EMAIL", "owner@example.test");
  db.mockReset();
  photo.mockReset();
});
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });

describe("a read-only album", () => {
  it("limits middleware delegation to scoped read routes", async () => {
    for (const path of ["", "/image/" + id])
      expect((await middleware(new NextRequest(url + path))).status).toBe(200);
    for (const path of ["/edit", "/image/" + id + "/more", "/image/drive-id"])
      expect((await middleware(new NextRequest(url + path))).status).toBe(401);
    expect((await middleware(new NextRequest(url, { method: "POST" }))).status).toBe(401);
  });

  it("accepts no normal session or missing, revoked, mismatched or rate-limited reader", async () => {
    const cookie = COOKIE + "=" + await sign("family", "email");
    expect((await list(new Request(url, { headers: { cookie } }))).status).toBe(401);
    expect(db).not.toHaveBeenCalled();
    db.mockResolvedValueOnce([]).mockResolvedValueOnce([{ ...scope, id }]).mockResolvedValueOnce([{ ...scope, rate_count: 121 }]);
    expect((await list(request())).status).toBe(401);
    expect((await read()).status).toBe(404);
    expect((await read()).status).toBe(429);
    expect(photo).not.toHaveBeenCalled();
  });

  it("returns only approved public fields and rotates the aspect ratio", async () => {
    db.mockResolvedValueOnce([scope]).mockResolvedValueOnce([row]);
    const response = await list(request());
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.has("x-display-people")).toBe(false);
    expect(await response.json()).toEqual({ albumId, nextCursor: null, revision: expect.stringMatching(/^[0-9a-f]{64}$/),
      items: [{ id, caption: "A picnic", date: null, aspectRatio: 0.75 }] });
  });

  it("rejects unknown people filters without serving the unfiltered album", async () => {
    for (const mode of ["", "all", "named, named"]) {
      const req = new Request(url, { headers: { ...auth, "X-Display-People": mode } });
      expect((await list(req)).status).toBe(400);
      expect((await image(req, { params: Promise.resolve({ id }) })).status).toBe(400);
    }
    expect(db).not.toHaveBeenCalled();
    expect(photo).not.toHaveBeenCalled();
  });

  it("acknowledges only successful filtered reads and checks eligibility again after loading", async () => {
    const req = new Request(url, { headers: { ...auth, "X-Display-People": "named" } });
    const pixels = () => image(req, { params: Promise.resolve({ id }) });
    db.mockResolvedValueOnce([scope]).mockResolvedValueOnce([]);
    const empty = await list(req);
    expect(empty.headers.get("x-display-people")).toBe("named");
    expect((await empty.json()).items).toEqual([]);
    photo.mockResolvedValue(Buffer.from("test bytes"));
    db.mockResolvedValueOnce([scope]).mockResolvedValueOnce([row]).mockResolvedValueOnce([]);
    const lost = await pixels();
    expect(lost.status).toBe(404);
    expect(lost.headers.has("x-display-people")).toBe(false);
    expect(await lost.text()).toBe("");
    db.mockResolvedValueOnce([scope]).mockResolvedValueOnce([row]).mockResolvedValueOnce([row]);
    const kept = await pixels();
    expect(kept.headers.get("x-display-people")).toBe("named");
    expect(kept.headers.get("content-type")).toBe("image/jpeg");
    expect(await kept.text()).toBe("test bytes");
  });

  it("restarts pagination on any visibility or metadata change, even on another page", async () => {
    const rows = [row, { ...row, id: albumId }];
    const page = (r: DisplayRow[], q: string) => manifest(albumId, r, new URLSearchParams(q));
    const { nextCursor } = await page(rows, "limit=1").json();
    const q = "cursor=" + nextCursor;
    expect((await page(rows, q).json()).items[0].id).toBe(albumId);
    expect(page([row], q).status).toBe(409);
    expect(manifest(albumId, rows, new URLSearchParams(q), true).status).toBe(409);
    expect(page([{ ...row, turn: 0 }, rows[1]], q).status).toBe(409);
    expect(page(rows, "limit=41").status).toBe(400);
    expect(page(rows, "cursor=***").status).toBe(400);
    expect((await page([], "").json()).items).toEqual([]);
  });

  it("never returns pixels after a hide, removal, replacement or revocation during a fetch", async () => {
    db.mockResolvedValueOnce([scope]).mockResolvedValueOnce([]);
    expect((await read()).status).toBe(404);
    expect(photo).not.toHaveBeenCalled();
    photo.mockResolvedValue(Buffer.from("test bytes"));
    for (const final of [[], [{ ...row, md5: "changed" }], [{ ...row, turn: 0 }]]) {
      db.mockResolvedValueOnce([scope]).mockResolvedValueOnce([row]).mockResolvedValueOnce(final);
      expect((await read()).status).toBe(404);
    }
    db.mockResolvedValueOnce([scope]).mockResolvedValueOnce([row]).mockResolvedValueOnce([row]);
    const result = await read();
    expect(await result.text()).toBe("test bytes");
    expect(photo).toHaveBeenCalledWith(row.drive_id, "photo", "v", 90);
    expect(result.headers.get("etag")).toBeNull();
    expect(result.headers.has("x-display-people")).toBe(false);
    expect(result.headers.get("cache-control")).toContain("no-store");
    db.mockRejectedValueOnce(new Error("private error"));
    expect(await (await read()).text()).toBe("");
  });
});

describe("one permission check per picture", () => {
  it("releases nothing the people rules refuse, even with the file already in hand", async () => {
    photo.mockResolvedValue(Buffer.from("test bytes"));
    db.mockResolvedValueOnce([scope]).mockResolvedValueOnce([row]).mockResolvedValueOnce([]);
    const refused = await read();
    expect(refused.status).toBe(404);
    expect(await refused.text()).toBe("");
  });

  it("finds the pinned file cheaply, then asks the full rules once, after the fetch", async () => {
    const order: string[] = [];
    db.mockImplementation(async (parts: TemplateStringsArray) => {
      const q = parts.join("?");
      if (q.includes("update display_albums")) return [scope];
      order.push(q.includes("display_eligible") ? "rules" : "pin");
      if (!q.includes("display_eligible")) {
        expect(q).toContain("p.visible");
        expect(q).toContain("i.album_id =");
        expect(q).toContain("approved_drive_id");
        expect(q).toContain("approved_md5");
      }
      return [row];
    });
    photo.mockImplementation(async () => { order.push("fetch"); return Buffer.from("test bytes"); });
    expect((await read()).status).toBe(200);
    expect(order).toEqual(["pin", "fetch", "rules"]);
  });
});

describe("album curation", () => {
  it("keeps the 500-item manual bound", () => {
    const manual = Array.from({ length: 500 }, () => row);
    expect(manifest(albumId, manual, new URLSearchParams()).status).toBe(200);
    expect(manifest(albumId, [...manual, row], new URLSearchParams()).status).toBe(503);
  });

  it("binds named operations to a verified owner on the designated album and same origin", async () => {
    const owner = await verifiedEmailSession("sam", "owner@example.test");
    vi.stubEnv("DISPLAY_ALBUM_ID", albumId);
    db.mockResolvedValue([{ ok: true }]);
    const post = (action: string, token: string, album: string, origin: string) => POST(new NextRequest(
      "https://example.test/api/display-album?albumId=" + album, { method: "POST",
        headers: { ...auth, cookie: COOKIE + "=" + token, origin, "content-type": "application/json" },
        body: JSON.stringify({ action, confirm: true }) }));
    for (const action of ["countNamed", "approveNamed", "withdrawNamed"]) {
      expect((await post(action, "", albumId, "https://example.test")).status).toBe(404);
      expect((await post(action, owner, id, "https://example.test")).status).toBe(404);
      expect((await post(action, owner, albumId, "https://other.test")).status).toBe(403);
    }
  });

  it("shows the editor only for an explicitly configured, live album and a fresh owner", async () => {
    vi.stubEnv("DISPLAY_ALBUM_ID", "");
    expect(await displayAccess()).toBeNull();
    vi.stubEnv("DISPLAY_ALBUM_ID", albumId);
    cookie.mockReturnValue({ value: await sign("sam", "email") });
    expect(await displayAccess()).toBeNull();
    expect(db).not.toHaveBeenCalled();
    cookie.mockReturnValue({ value: await verifiedEmailSession("sam", "owner@example.test") });
    db.mockResolvedValueOnce([{}]).mockResolvedValueOnce([]);
    expect(await displayAccess()).toBeNull();
    db.mockResolvedValueOnce([{}]).mockResolvedValueOnce([scope]);
    expect(await displayAccess()).toMatchObject({ albumId, expires: expect.any(Number) });
    db.mockRejectedValueOnce(new Error("private"));
    expect(await displayAccess()).toBeNull();
  });
  it("requires the owner account to be currently enabled and freshly verified", async () => {
    vi.useFakeTimers();
    const token = await verifiedEmailSession("sam", "owner@example.test");
    expect((await verify(token))?.who).toBe("sam");
    expect(await mayCurate(await verifiedEmailSession("sam", "other@example.test"))).toBe(false);
    expect(await mayCurate(await sign("sam", "email"))).toBe(false);
    expect(await mayCurate(await signMe("sam"))).toBe(false);
    expect(db).not.toHaveBeenCalled();
    db.mockResolvedValueOnce([]).mockResolvedValue([{ ok: true }]);
    expect(await mayCurate(token)).toBe(false);
    expect(await mayCurate(token)).toBe(true);
    vi.stubEnv("ACCESS_ADMIN_EMAIL", "changed@example.test");
    expect(await mayCurate(token)).toBe(false);
    vi.stubEnv("ACCESS_ADMIN_EMAIL", "owner@example.test");
    vi.advanceTimersByTime(600_000);
    expect(await mayCurate(token)).toBe(false);
    expect(await verify(token)).toBeTruthy();
  });

  it("denies a service token, a cross-site post and invalid captions", async () => {
    const token = await verifiedEmailSession("sam", "owner@example.test");
    db.mockResolvedValue([{ ok: true }]);
    const post = (origin: string, cookie: string) => POST(new NextRequest(
      "https://example.test/api/display-album?albumId=" + albumId, { method: "POST",
        headers: { ...auth, cookie, origin, "content-type": "application/json" },
        body: JSON.stringify({ hash: "synthetic", caption: "x".repeat(121) }) }));
    expect((await post("https://example.test", "")).status).toBe(404);
    expect((await post("https://other.test", COOKIE + "=" + token)).status).toBe(403);
    expect((await post("https://example.test", COOKIE + "=" + token)).status).toBe(400);
  });
});
