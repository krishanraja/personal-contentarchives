import { createHash, createHmac } from "node:crypto";
import { sql } from "./db";
import type { DisplayRow } from "./display";

export type Choice = { id: string; name: string };
export type Focus = { people: Choice[]; focus: string; stamp: string };
export type Tagged = Pick<DisplayRow,"id"|"width"|"height"|"turn"|"caption"|"date_label"> & {
  kind: "photo" | "video"; version: string; names: string[];
};
const firstName = /^\p{L}[\p{L}\p{M}]*(?:['’-]\p{L}[\p{L}\p{M}]*)*$/u;
function first(value: string) {
  const name = value.normalize("NFKC").trim().split(/\s+/)[0];
  if (name.length > 24 || !firstName.test(name) ||
      /^(unknown|unidentified|unidentifiable|unnamed|someone|person|nobody|none|anonymous|null|private|test|baby|group|family)$/i.test(name)) return "";
  return name;
}

// Use stable UUID order, wrap each pool separately and fill unused places
// from the other pool. No item can appear twice in the same window.
function take<T>(list: T[], n: number, slot: number) {
  const count = Math.min(n, list.length);
  return Array.from({ length: count }, (_, i) => list[(slot * count + i) % list.length]);
}
function mix<T>(a: T[], b: T[]) {
  if (!b.length) return a;
  if (!a.length) return b;
  const out: T[] = [];
  let ai = 0, bi = 0;
  while (ai < a.length || bi < b.length) {
    if (bi === b.length || (ai < a.length && ai * b.length <= bi * a.length)) out.push(a[ai++]);
    else out.push(b[bi++]);
  }
  return out;
}

export function chooseWindow(input: Tagged[], key: string, album: string, slot: number, request: string,
  preferred: string, photoLimit: number, clipLimit: number) {
  const counts = new Map<string, { name: string; n: number }>();
  const stamp = createHash("sha256").update(String(slot));
  const rows = input.map(row => {
    stamp.update(JSON.stringify(row));
    const names = new Set<string>();
    for (const raw of row.names) {
      const label = first(raw), canonical = label.toLowerCase();
      if (!label || names.has(canonical)) continue;
      names.add(canonical);
      const entry = counts.get(canonical) ?? { name: label, n: 0 };
      entry.n++;
      counts.set(canonical, entry);
    }
    return { row, names };
  });
  const priority = new Map<string, number>();
  for (const value of preferred.split(",")) {
    const name = first(value).toLowerCase();
    if (name && !priority.has(name)) priority.set(name, priority.size);
  }
  const popular = [...counts].filter(([name, entry]) => priority.has(name) || entry.n >= 2)
    .sort(([x, a],[y, b]) => (priority.get(x) ?? Infinity) - (priority.get(y) ?? Infinity) ||
      b.n - a.n || x.localeCompare(y, "en")).slice(0, 18);
  const people = popular.map(([name, entry]) => ({
    id: createHmac("sha256", key).update("display-person:" + album + ":" + name).digest("hex").slice(0,32),
    name: entry.name
  }));
  const selected = popular[people.findIndex(p => p.id === request)]?.[0];
  const focus = selected ? request : "";
  function windowFor(kind: Tagged["kind"], limit: number) {
    const pool = rows.filter(r => r.row.kind === kind);
    const target = selected ? pool.filter(r => r.names.has(selected)) : [];
    const rest = selected ? pool.filter(r => !r.names.has(selected)) : pool;
    const n = Math.min(target.length, Math.max(limit - rest.length, Math.round(limit * 2 / 3)));
    return mix(take(target, n, slot), take(rest, limit - n, slot));
  }
  const photos = windowFor("photo", photoLimit), clips = windowFor("video", clipLimit);
  const items: DisplayRow[] = mix(photos, clips).map(({row}) => ({
    id: row.id, caption: row.caption, date_label: row.date_label, turn: row.turn,
    width: row.width, height: row.height, ...(row.kind === "video" ? {kind: "video" as const} : {})
  }));
  // Prefer a matching first frame even when this person occurs only on film.
  if (selected && !photos[0]?.names.has(selected) && clips[0]?.names.has(selected) && photos.length)
    items.unshift(...items.splice(1, 1));
  return { items, meta: { focus, people, stamp: stamp.digest("hex") } };
}

// Only the pinned, owner-approved selection may contribute names. Keep the
// live media checks in the canonical views, including video clearance.
// Return first tokens to the server, never file hashes, paths or source IDs.
export async function focusedRows(album: string, key: string, videos: boolean) {
  return sql()<Tagged[]>`
    with grant_row as materialized (
      select id from display_albums where id = ${album} and token_sha256 = ${key}
        and revoked_at is null and expires_at > now() and named_batch_at is not null
    )
    select d.id, d.kind, d.caption, d.date_label, d.turn, d.width, d.height, d.version, d.names
    from display_focus_rows d join grant_row a on a.id = d.album_id
    where ${videos}::boolean or d.kind = 'photo' order by d.id`;
}
