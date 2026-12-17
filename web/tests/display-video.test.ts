import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET as video } from "../app/api/slideshow/video/[id]/route";
import { GET as list } from "../app/api/slideshow/route";
import { middleware } from "../middleware";

const { db, range } = vi.hoisted(() => ({ db: vi.fn(), range: vi.fn() }));
vi.mock("../lib/db", () => ({ sql: () => db }));
vi.mock("../lib/drive", () => ({ mediaRange: range }));
vi.mock("../lib/media", () => ({ photoBytes: vi.fn() }));

const album = "c2019cb3-5eaa-48cb-9622-1ae381234567";
const id = "199b7558-a1d9-4d87-8662-5ce2f150ce38";
const url = "https://example.test/api/slideshow/video/" + id;
const headers = { authorization: "Bearer " + "x".repeat(43), "x-display-album": album,
  "x-display-people": "named", "x-display-video": "muted" };
const scope = { id: album, rate_count: 1, batch: 0, video_batch: true };
const source = { drive_id: "fixture-reference", md5: "fixture-version", mime: "video/mp4" };
const get = (h: HeadersInit = headers) => video(new Request(url, { headers: h }), { params: Promise.resolve({ id }) });
const partial = (span: string, body = "abc") => new Response(body, { status: 206,
  headers: { "content-range": span, "x-upstream": "private" } });

beforeEach(() => { db.mockReset(); range.mockReset(); });

describe("separately approved display clips", () => {
  it("delegates only the opaque GET route and enforces the negotiated scope", async () => {
    expect((await middleware(new NextRequest(url))).status).toBe(200);
    expect((await middleware(new NextRequest(url + "/edit"))).status).toBe(401);
    expect((await middleware(new NextRequest(url, { method: "POST" }))).status).toBe(401);
    for (const key of Object.keys(headers)) {
      const missing = new Headers(headers);
      missing.delete(key);
      expect((await get(missing)).status).toBeGreaterThanOrEqual(400);
    }
    expect((await get({ ...headers, "x-display-video": "all" })).status).toBe(400);
    expect(db).not.toHaveBeenCalled();
    db.mockResolvedValueOnce([{ ...scope, video_batch: false }]).mockResolvedValueOnce([{ ...scope, batch: null }]);
    expect((await get()).status).toBe(404);
    expect((await get()).status).toBe(404);
    expect(range).not.toHaveBeenCalled();
  });

  it("accepts only a single safe forward range, bounded to one chunk", async () => {
    db.mockResolvedValue([scope]);
    for (const input of ["bytes=2-1", "bytes=-1", "bytes=0-1,3-4", "bytes=9007199254740992-", "items=1-"]) {
      expect((await get({ ...headers, range: input })).status).toBe(416);
    }
    expect(range).not.toHaveBeenCalled();
    db.mockResolvedValueOnce([scope]).mockResolvedValue([source]);
    range.mockResolvedValueOnce(partial("bytes 1-3/4"));
    const answer = await get({ ...headers, range: "bytes=1-" });
    expect(range).toHaveBeenCalledWith(source.drive_id, 1, 3.5 * 1024 * 1024);
    expect(answer.status).toBe(206);
    expect(answer.headers.get("content-length")).toBe("3");
    expect(answer.headers.get("content-type")).toBe("video/mp4");
    expect(answer.headers.get("accept-ranges")).toBe("bytes");
    expect(answer.headers.get("x-display-video")).toBe("muted");
    expect(answer.headers.get("x-display-people")).toBe("named");
    expect(answer.headers.get("cache-control")).toContain("no-store");
    expect(answer.headers.has("x-upstream")).toBe(false);
    expect(await answer.text()).toBe("abc");
  });

  it("drops malformed provider ranges, unbounded bodies and revoked chunks", async () => {
    for (const r of [new Response("whole"), partial("bytes 0-2/2"), partial("bytes 1-3/5"),
        partial("bytes 0-2/4", "ab"), partial("bytes 0-2/4", "abcd")]) {
      db.mockResolvedValueOnce([scope]).mockResolvedValueOnce([source]);
      range.mockResolvedValueOnce(r);
      expect((await get()).status).toBe(502);
    }
    db.mockResolvedValueOnce([scope]).mockResolvedValueOnce([source]).mockResolvedValueOnce([]);
    range.mockResolvedValueOnce(partial("bytes 0-2/4"));
    const lost = await get();
    expect(lost.status).toBe(404);
    expect(await lost.text()).toBe("");
  });

  it("includes no video fields for old clients and no source or name fields in the mixed manifest", async () => {
    const req = (h: HeadersInit) => list(new Request("https://example.test/api/slideshow", { headers: h }));
    const legacy = new Headers(headers);
    legacy.delete("x-display-video");
    db.mockResolvedValueOnce([scope]).mockResolvedValueOnce([]);
    expect((await (await req(legacy)).json()).items).toEqual([]);
    db.mockResolvedValueOnce([scope]).mockResolvedValueOnce([]).mockResolvedValueOnce([
      { ...source, kind: "video", id, caption: null, date_label: null, width: 900, height: 600, turn: 0 }
    ]);
    const answer = await req(headers);
    expect(answer.headers.get("x-display-video")).toBe("muted");
    expect((await answer.json()).items).toEqual([{ id, kind: "video", caption: null, date: null, aspectRatio: 1.5 }]);
  });
});
