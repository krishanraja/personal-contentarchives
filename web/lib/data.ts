import type postgres from "postgres";
import { sql } from "./db";
import { embed, hasGemini } from "./gemini";
import { compose, describe, foldYears, parseQuery, type Media, type Parsed } from "./search";
import { spellAs } from "./spelling";
import { memo } from "./memo";
import { whenText } from "./when";
import { turnBox } from "./turn";

export type Card = {
  hash: string; media: string; year: number | null; approx_year: string | null;
  family_when: string | null;       // what the family said: it wins over the file's date (migration 0011)
  place: string | null; width: number | null; height: number | null;
  seconds: number | null;           // a video's length, once it has been judged (video_checks)
};

export async function players(): Promise<string[]> {
  const rows = await sql()`select name from players order by sort, name`;
  return rows.map((r) => r.name as string);
}

// Every known name and place. Reading the names means walking photo_people,
// a view over every photo and every face group's votes: measured at 1.9 s on
// 2026-10-10, and it ran on EVERY saved answer, so each tap waited for it. A
// per-save query must not scan the library: the list is kept for a minute per
// server instance, and a save checks the few answers given since (spellAs).
const VOCAB_TTL_MS = 60_000;
const vocabMemo = memo(loadVocab, VOCAB_TTL_MS);
export function vocab() { return vocabMemo.get(); }

async function loadVocab() {
  const db = sql();
  const [people, places, countries] = await Promise.all([
    db`select distinct name from photo_people_mv`,
    db`select coalesce(family_place, place) place, count(*)::int n from photos
       where coalesce(family_place, place) <> '' and visible
       group by 1 order by n desc limit 400`,
    db`select country from place_country union select country from photos where coalesce(country, '') <> ''`,
  ]);
  return { people: people.map((r) => r.name as string), places: places.map((r) => r.place as string),
    countries: countries.map((r) => r.country as string) };
}

// The words read into filters. Separate from the search, so a page can run
// the search and its facets at the same time.
export async function parse(q: string, type: Media | null = null): Promise<Parsed> {
  const { people, places, countries } = await vocab();
  const p = parseQuery(q, people, places, countries);
  if (type) p.media = type;               // the switch on the page wins over a word in the box
  return p;
}

export async function search(q: string, offset = 0, type: Media | null = null, parsed?: Parsed) {
  const p = parsed ?? await parse(q, type);
  let vec: number[] | null = null;
  let mode = "filters";
  if (p.rest && hasGemini()) {
    try { vec = await embed(p.rest); mode = "meaning"; } catch { mode = "words"; }
  } else if (p.rest) mode = "words";
  const db = sql();
  const rows = await db`
    select s.hash, s.score, s.total, ph.media, ph.year, ph.approx_year, ph.family_when,
           coalesce(ph.family_place, ph.place) place,
           ph.width, ph.height, v.seconds
    from search_photos(
      ${vec ? `[${vec.join(",")}]` : null}::extensions.vector,
      ${!vec && p.rest ? p.rest : null},
      ${p.people.length ? p.people : null}::text[],
      ${p.place}, ${p.yearFrom}, ${p.yearTo}, 60, ${offset}, ${p.media}, ${p.country}) s
    join photos ph on ph.hash = s.hash
    left join video_checks v on v.hash = s.hash and ph.media = 'video'`;
  const total = rows.length ? Number(rows[0].total) : 0;
  return {
    parsed: p, mode, total, q: compose(p),     // q: the search in the words the parser reads back
    sentence: describe(p, total, mode),
    cards: rows.map((r) => ({
      hash: r.hash, media: r.media, year: r.year, approx_year: r.approx_year, family_when: r.family_when,
      place: r.place, width: r.width, height: r.height, seconds: r.seconds ?? null,
    })) as Card[],
  };
}

// Narrowing from wherever a search starts (Krish, 2026-10-11): "if someone
// enters with a name, they should then be able to filter the time, content
// type, location or say what they are actually looking for", and the same from
// a place. Every fact not yet chosen is offered, each choice with how many it
// would give against the OTHER filters in force (search_facets, migration
// 0013): a chosen year still shows its neighbours, so a person can switch, not
// only narrow. Words rank and never narrow, so a meaning search can be
// narrowed too. One call; photo_people is read once in it (learning 80).
export type Facets = {
  media: { photo: number; video: number };
  people: { name: string; n: number; cover: string | null }[];
  places: { place: string; n: number }[];
  countries: { country: string; n: number }[];
  years: { label: string; n: number }[];
};

export async function facets(p: Parsed): Promise<Facets> {
  const rows = await sql()`select dim, label, n, cover from search_facets(
      ${p.people.length ? p.people : null}::text[], ${p.place}, ${p.yearFrom}, ${p.yearTo}, ${p.media}, ${p.country})`;
  const out: Facets = { media: { photo: 0, video: 0 }, people: [], places: [], countries: [], years: [] };
  const years: { y: number; n: number }[] = [];
  for (const r of rows) {
    const n = Number(r.n);
    if (r.dim === "media" && (r.label === "photo" || r.label === "video")) out.media[r.label as Media] = n;
    else if (r.dim === "person") out.people.push({ name: r.label, n, cover: r.cover ?? null });
    else if (r.dim === "place") out.places.push({ place: r.label, n });
    else if (r.dim === "country") out.countries.push({ country: r.label, n });
    else if (r.dim === "year") years.push({ y: Number(r.label), n });
  }
  out.years = foldYears(years, p.yearFrom);
  out.countries.sort((a, b) => b.n - a.n || a.country.localeCompare(b.country));
  return out;
}

// The Find page's lists before anything is typed. They are the same for every
// visitor and change only when the index does, so they are kept a minute per
// type: reading them walks photo_people (learning 80).
const BROWSE_TTL_MS = 60_000;
const browseMemo = { all: memo(() => loadBrowse(null), BROWSE_TTL_MS),
  photo: memo(() => loadBrowse("photo"), BROWSE_TTL_MS), video: memo(() => loadBrowse("video"), BROWSE_TTL_MS) };
export function browse(type: Media | null = null) { return browseMemo[type ?? "all"].get(); }

async function loadBrowse(type: Media | null) {
  const db = sql();
  const [people, places, years, media] = await Promise.all([
    db`select pp.name, count(distinct pp.hash)::int n,
              (select pe.cover_face from people pe where pe.name = pp.name) cover
       from photo_people_mv pp join photos p on p.hash = pp.hash and p.visible
       where ${type}::text is null or p.media = ${type}
       group by pp.name order by n desc limit 200`,
    db`select coalesce(family_place, place) place, count(*)::int n from photos
       where coalesce(family_place, place) <> '' and visible and (${type}::text is null or media = ${type})
       group by 1 order by n desc limit 120`,
    db`select (when_year / 10 * 10) decade, count(*)::int n
       from photos where visible and when_year is not null and (${type}::text is null or media = ${type})
       group by 1 order by 1`,
    db`select media, count(*)::int n from photos where visible group by 1`,
  ]);
  const count = (m: Media) => Number(media.find((r) => r.media === m)?.n || 0);
  return {
    people: people.map((r) => ({ name: r.name as string, n: r.n as number, cover: r.cover as string | null })),
    places: places.map((r) => ({ place: r.place as string, n: r.n as number })),
    decades: years.map((r) => ({ decade: r.decade as number, n: r.n as number })),
    media: { photo: count("photo"), video: count("video") },
  };
}

export type PhotoRow = {
  hash: string; drive_id: string | null; media: string; taken_at: Date | null;
  year: number | null; approx_year: string | null; place: string | null;
  region: string | null; country: string | null; description: string | null;
  occasion: string | null; width: number | null; height: number | null; hidden: boolean; visible: boolean;
  family_when: string | null; family_place: string | null; day_key: string | null; turn?: number;
};

// play: a video judged whole and clear plays ('ok'); one in a format no phone
// plays keeps its still ('unplayable'); any other is not judged yet (null).
// Migration 0009.
export type Play = "ok" | "unplayable" | null;

// sameDay: the other photographs the file says were taken the same day. When
// that date is the day a batch was scanned or copied, they are usually wrong
// together, and one answer can put them all right (Krish, 2026-10-06).
export async function photo(hash: string): Promise<(PhotoRow & { people: string[]; play: Play; seconds: number | null; sameDay: string[]; sameDayPlace: string[] }) | null> {
  const db = sql();
  const [p] = await db<(PhotoRow & { play: string | null; seconds: number | null })[]>`select p.hash, p.drive_id, p.media, p.taken_at, p.year,
      p.approx_year, p.place, p.region, p.country, p.description, p.occasion, p.width, p.height, p.hidden, p.visible,
      p.family_when, p.family_place, p.day_key, p.turn, v.status as play, v.seconds
    from photos p left join video_checks v on v.hash = p.hash and p.media = 'video'
    where p.hash = ${hash}`;
  if (!p || !p.visible) return null;
  const [who, same] = await Promise.all([
    db`select distinct name from photo_people where hash = ${hash} order by name`,
    p.day_key ? db`select hash, family_when is null as no_when, family_place is null as no_place from photos
      where day_key = ${p.day_key} and hash <> ${hash} and visible
      order by taken_at nulls last, hash limit 199` : Promise.resolve([]),
  ]);
  const play: Play = p.play === "ok" || p.play === "unplayable" ? p.play : null;
  return { ...p, play, people: who.map((r) => r.name as string),
    // the family has not answered for these yet: one answer can cover them too
    sameDay: p.family_when ? [] : same.filter((r) => r.no_when).map((r) => r.hash as string),
    sameDayPlace: p.family_place ? [] : same.filter((r) => r.no_place).map((r) => r.hash as string) };
}

// The one video the /video route may stream: shown, a video, judged whole and clear.
export async function playable(hash: string): Promise<{ drive_id: string; mime: string } | null> {
  const [r] = await sql()`select p.drive_id, v.mime from photos p
    join video_checks v on v.hash = p.hash and v.status = 'ok'
    where p.hash = ${hash} and p.visible and p.media = 'video'`;
  return r ? { drive_id: r.drive_id as string, mime: r.mime as string } : null;
}

export async function counts() {
  const db = sql();
  const [r] = await db`select
      (select count(*)::int from queue q join group_names g on g.group_id = q.group_id
         where not g.answered) faces,
      (select count(*)::int from photos where visible and media = 'photo'
         and ((place is null and family_place is null) or (year is null and approx_year is null and family_when is null))) story,
      (select count(*)::int from photos where visible and media = 'photo') photos,
      (select count(*)::int from photos where visible and media = 'video') videos`;
  return r as { faces: number; story: number; photos: number; videos: number };
}

// the naming game

// Which face to ask THIS person next (Krish, 2026-10-05: a skipped face must
// come back around, and nobody's answer overrides anybody else's):
//  - a face they have already answered is someone else's to answer now: their
//    one vote is in (migration 0007 counts it; nobody's replaces another's)
//  - "I don't know" moves a face to the back of THEIR queue for 30 days - it
//    comes back once they have seen the rest - and never out of anyone else's
//  - a face two or more people did not know goes behind the rest (it may be a
//    friend nobody in the family knows), still asked, never dropped
//  - otherwise the queue's own order: flagged and contested faces first
// `first`: a face to ask before the rest while it still needs this person
// (the one Home showed). `shuffle`: any face this person could answer, not the
// queue's first - Home shows a different one on every visit (Krish, 2026-10-23).
export async function nextFace(who: string, after: string[] = [], opts: { first?: string | null; shuffle?: boolean } = {}) {
  const db = sql();
  const [q] = await db`
    with mine as (
      select distinct c.group_id from answers a join clusters c on c.cluster_id = a.target
      where a.who = ${who} and a.scope = 'cluster' and a.status in ('new', 'ingested')
        and a.field in ('person', 'unidentifiable')),
    shrugs as (
      select group_id, count(*) as n from skips where at > now() - interval '30 days' group by group_id)
    select q.*, f.cluster_id as hero_cluster, g.contested from queue q
    join faces f on f.key = q.hero_face
    join photos p on p.hash = f.hash and p.visible
    join group_names g on g.group_id = q.group_id
    left join skips s on s.who = ${who} and s.group_id = q.group_id and s.at > now() - interval '30 days'
    left join shrugs sh on sh.group_id = q.group_id
    where not g.answered
      and q.group_id not in (select group_id from mine)
      and q.group_id <> all(${after}::text[])
    order by q.group_id = ${opts.first ?? ""} desc, (s.at is not null), s.at nulls first, coalesce(sh.n, 0) >= 2,
      ${opts.shuffle ? db`random()` : db`q.rank`}, q.rank
    limit 1`;
  if (!q) return null;
  // a tie: the answers in the running are offered to the next person
  const contest = q.contested
    ? (await db`select name from group_contest where group_id = ${q.group_id} order by n desc, name`).map((r) => r.name as string)
    : [];
  const keys = [q.hero_face, ...(q.sample_faces as string[])];
  const faces = await db`select f.key, f.hash, f.bbox, f.frame, f.only_face, p.media, f.turn as fturn, p.turn,
       p.width, p.height, p.place, p.year, p.approx_year,
       p.taken_at, p.family_when, p.family_place, p.day_key
     from faces f join photos p on p.hash = f.hash
     where f.key = any(${keys}::text[]) and p.visible`;
  // the ring is drawn on the photo as shown, the right way up (migration 0021)
  for (const f of faces) if (!f.frame && f.bbox) f.bbox = turnBox(f.bbox as number[], Number(f.fturn) || 0, Number(f.turn) || 0);
  const byKey = new Map(faces.map((f) => [f.key as string, f]));
  const hero = byKey.get(q.hero_face);
  if (!hero) return null;
  // the rest of that moment: who is holding the baby is often in the next
  // photo along (Krish, 2026-10-16). Only photos the app may show.
  const day = hero.day_key ? (await db`select hash from photos
      where day_key = ${hero.day_key} and visible and hash <> ${hero.hash}
      order by taken_at nulls last, hash limit 8`).map((r) => r.hash as string) : [];
  // jsonb arrives parsed; a double-encoded string is tolerated, never trusted to be an array
  let raw: unknown = q.suggestions;
  if (typeof raw === "string") { try { raw = JSON.parse(raw); } catch { raw = []; } }
  const suggestions = (Array.isArray(raw) ? raw : []) as { name: string; face: string; score: number }[];
  return {
    group: q.group_id as string,
    cluster: (q.hero_cluster as string | null) || (q.group_id as string),
    photos: q.photo_count as number,
    hero,
    // a clue to when and where, by the same rule as the photo page
    clue: { when: whenText({ family_when: hero.family_when, year: hero.year, approx_year: hero.approx_year, taken_at: hero.taken_at }),
      where: (hero.family_place || hero.place || null) as string | null },
    day,
    samples: (q.sample_faces as string[]).map((k) => byKey.get(k)).filter(Boolean),
    suggestions,
    contest,
    // one strong suggestion becomes a yes/no question: "Is this Asha?" - but not
    // on a contested face, where the choice between the answers given is the question
    ask: !contest.length && suggestions[0] && suggestions[0].score >= 0.65 ? suggestions[0] : null,
  };
}

// where and when

export async function nextStory(who: string, after: string[] = [], only: string | null = null) {
  const db = sql();
  // biggest day first: one answer about a 40-photo afternoon labels 40 photos
  // A photo comes to this person while it still needs something THEY have not
  // answered; "I don't know" sends it to the back of their queue for 30 days.
  const [p] = only ? await db`
    select p.hash, coalesce(p.family_place, p.place) place, p.year, p.approx_year, p.family_when, p.day_key, p.width, p.height
    from photos p where p.hash = ${only} and p.visible and p.media = 'photo'` : await db`
    with days as (select day_key, count(*) as n from photos where day_key is not null group by day_key)
    select p.hash, coalesce(p.family_place, p.place) place, p.year, p.approx_year, p.family_when, p.day_key, p.width, p.height
    from photos p
    left join days d on d.day_key = p.day_key
    left join skips s on s.who = ${who} and s.group_id = 'story:' || p.hash and s.at > now() - interval '30 days'
    where p.visible and p.media = 'photo'
      and ((p.place is null and p.family_place is null and not exists (select 1 from answers a where a.who = ${who} and a.scope = 'file'
              and a.field = 'place' and a.status in ('new', 'ingested') and a.hashes @> array[p.hash]))
        or (p.year is null and p.approx_year is null and p.family_when is null and not exists (select 1 from answers a where a.who = ${who}
              and a.scope = 'file' and a.field = 'approx_year' and a.status in ('new', 'ingested') and a.hashes @> array[p.hash])))
      and p.hash <> all(${after}::text[])
    order by (s.at is not null), s.at nulls first, d.n desc nulls last, p.hash
    limit 1`;
  if (!p) return null;
  const day = p.day_key ? await db`select hash from photos
      where day_key = ${p.day_key} and hash <> ${p.hash} and visible and place is null and family_place is null
      order by taken_at nulls last limit 40` : [];
  const places = await db`select coalesce(family_place, place) place, count(*)::int n from photos
      where coalesce(family_place, place) <> '' and visible group by 1 order by n desc limit 8`;
  return {
    hash: p.hash as string, width: p.width, height: p.height,
    needPlace: !p.place, needYear: !p.year && !p.approx_year && !p.family_when,
    day: day.map((r) => r.hash as string),
    places: places.map((r) => r.place as string),
  };
}

// answers: durable, idempotent, undoable

export type AnswerIn = {
  id: string; kind: "person" | "mixed" | "place" | "year" | "in" | "out";   // in/out: a name on ONE photograph
  group?: string; cluster?: string; hashes?: string[]; value: string; client_at?: string;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const YEAR = /^(18[5-9]\d|19\d\d|20\d\d)s?$/;

export function validate(a: AnswerIn): string | null {
  if (!a || !UUID.test(a.id || "")) return "bad id";
  const v = (a.value || "").trim();
  if (!v || v.length > 60) return "a name or place is 1-60 letters";
  if (/^(\?+|for\s.+|-+)$/i.test(v)) return "that is a question, not an answer";
  if (a.kind === "person" || a.kind === "mixed") {
    if (!a.group) return "no face group";
  } else if (a.kind === "place" || a.kind === "year" || a.kind === "in" || a.kind === "out") {
    if (!a.hashes || !a.hashes.length || a.hashes.length > 200) return "no photos";
    if (a.kind === "year" && !YEAR.test(v)) return "a year is 1987 or a decade is 1980s";
  } else return "unknown answer";
  return null;
}

// Saves one answer. The id comes from the phone, so a retry after a dropped
// connection is the SAME row: never lost, never doubled. Returns how many
// photographs the answer now labels - the reward the screen shows.
export async function saveAnswer(who: string, a: AnswerIn): Promise<{ labelled: number }> {
  const db = sql();
  let value = a.value.trim().replace(/\s+/g, " ");
  // a name or place that differs from a known one only in case, spacing or
  // punctuation IS that one, spelled the way the family already spells it
  let known = true;
  if (a.kind === "person" || a.kind === "place" || a.kind === "in" || a.kind === "out") {
    const v = await vocab();
    const list = a.kind === "place" ? v.places : v.people;
    // the list is at most a minute old: the answers since cover the gap, by
    // the database's own clock, with room to spare
    const fields = a.kind === "place" ? ["place"] : ["person", "in_photo", "not_in_photo"];
    value = await spellAs(value, list, async () => (await db`select distinct value from answers
      where at > now() - interval '3 minutes' and field = any(${fields}::text[])
        and status in ('new', 'ingested')`).map((r) => r.value as string));
    known = list.includes(value);
  }
  const out = await db.begin(async (tx) => {
    if (a.kind === "person" || a.kind === "mixed") {
      // The answer names the CLUSTER the person was shown - frozen, never
      // renumbered - so a later merge of groups cannot detach it.
      const [c] = a.cluster
        ? await tx`select cluster_id from clusters where cluster_id = ${a.cluster} and group_id = ${a.group!}`
        : await tx`select cluster_id from clusters where group_id = ${a.group!} order by n desc, cluster_id limit 1`;
      if (!c) throw new Error("no such face group");
      await tx`insert into answers (id, client_at, who, scope, target, field, value)
        values (${a.id}, ${a.client_at || null}, ${who}, 'cluster', ${c.cluster_id},
                ${a.kind === "person" ? "person" : "unidentifiable"},
                ${a.kind === "person" ? value : "mixed"})
        on conflict (id) do nothing`;
      const [n] = await tx`select count(distinct hash)::int n from cluster_hashes where group_id = ${a.group!}`;
      return { labelled: a.kind === "person" ? n.n : 0 };
    }
    // place / year: only photos the app is allowed to show
    const ok = await tx`select hash from photos where hash = any(${a.hashes!}::text[]) and visible`;
    const hashes = ok.map((r) => r.hash as string);
    if (!hashes.length) throw new Error("no such photographs");
    const field = a.kind === "place" ? "place" : a.kind === "year" ? "approx_year"
      : a.kind === "in" ? "in_photo" : "not_in_photo";
    const ins = await tx`insert into answers (id, client_at, who, scope, target, field, value, hashes)
      values (${a.id}, ${a.client_at || null}, ${who}, 'file', ${hashes[0]}, ${field}, ${value}, ${hashes}::text[])
      on conflict (id) do nothing returning id`;
    // who is in it is counted where it is read (photo_people, migration 0012)
    if (ins.length && (field === "place" || field === "approx_year")) await settle(tx, field, hashes);
    return { labelled: hashes.length };
  });
  // a name or place new to the list: the next reader on this instance sees it
  if (!known) vocabMemo.clear();
  return out;
}

// What a photo shows for a place or a year the FAMILY gave: each person's latest
// answer is one vote, the answer most people gave wins (a tie goes to the first
// given), spellings folded as in name_key. A second person's different answer
// is counted, never written over the first. The family's answer is kept apart
// from what the library or the file said (family_when, family_place) and wins
// on every screen (Krish, 2026-10-06: a file's date is often the day it was
// scanned, and a library's place a guess); undo every answer and the
// library's value shows again, untouched.
type Tx = postgres.TransactionSql;
async function settle(tx: Tx, field: "place" | "approx_year", hashes: string[]) {
  // the family's year and place live in their own columns and win over the
  // file's date and the library's guess (migrations 0011, 0012)
  const col = field === "approx_year" ? "family_when" : "family_place";
  await tx`
    with v as (
      select distinct on (h, a.who) h, a.who, a.value, a.at
      from answers a cross join lateral unnest(a.hashes) h
      where a.scope = 'file' and a.field = ${field} and a.status in ('new', 'ingested')
        and a.hashes && ${hashes}::text[] and h = any(${hashes}::text[])
      order by h, a.who, a.at desc),
    s as (select h, name_key(value) as k, value, count(*) as c, min(at) as f from v group by h, name_key(value), value),
    t as (select h, k, sum(c) as n, min(f) as f from s group by h, k),
    w as (select distinct on (h) h, k from t order by h, n desc, f),
    sp as (select distinct on (h, k) h, k, value from s order by h, k, c desc, f)
    update photos p set ${tx(col)} = sp.value, updated_at = now()
    from w join sp on sp.h = w.h and sp.k = w.k
    where p.hash = w.h and p.${tx(col)} is distinct from sp.value`;
  // no live family answer left (all undone): the library's value shows again
  await tx`
    update photos p set ${tx(col)} = null, updated_at = now()
    where p.hash = any(${hashes}::text[]) and p.${tx(col)} is not null
      and not exists (select 1 from answers o where o.scope = 'file' and o.field = ${field}
                  and o.status in ('new', 'ingested') and o.hashes @> array[p.hash])`;
}

export const UNDO_MINUTES = 10;

// Undo within ten minutes. The pull never takes an answer younger than that,
// so an undone answer never reaches the journal.
export async function undoAnswer(who: string, id: string): Promise<boolean> {
  const db = sql();
  return db.begin(async (tx) => {
    const [a] = await tx`update answers set status = 'undone'
      where id = ${id} and who = ${who} and status = 'new'
        and at > now() - make_interval(mins => ${UNDO_MINUTES})
      returning scope, field, value, hashes`;
    if (!a) return false;
    // the photo shows what everyone else's answers now add up to
    if (a.scope === "file" && (a.field === "place" || a.field === "approx_year")) await settle(tx, a.field, a.hashes as string[]);
    return true;
  });
}

// Who is in each photograph, as Find reads it, is a kept copy
// (photo_people_mv, migration 0014): after any answer about who someone is,
// it is brought up to date. Never awaited by the person who answered.
export const NAMES_KINDS = new Set(["person", "mixed", "in", "out"]);
export async function refreshPeople() {
  await sql()`select refresh_photo_people()`;
  forgetLists();
}
// a name added, taken off or respelled: the known names AND the people Find
// and Home list both go, or a corrected name lingers for a minute (2026-10-23)
export function forgetLists() {
  vocabMemo.clear();
  for (const m of Object.values(browseMemo)) m.clear();
}

export async function skip(who: string, key: string) {
  // a second "I don't know" sends it to the back of their queue again
  await sql()`insert into skips (who, group_id) values (${who}, ${key})
    on conflict (who, group_id) do update set at = now()`;
}

export async function hidePhoto(who: string, hash: string) {
  await sql()`update photos set hidden = true, hidden_by = ${who}, hidden_at = now() where hash = ${hash}`;
}

// Anyone can turn a photo the right way up, for everyone, at once (Krish,
// 2026-10-24; migration 0021): a quarter at a time, clockwise or back. The
// family's turn is never overruled by the model, and each one is logged.
// -> the photo's new turn, or null for a photo that cannot be turned.
export async function turnPhoto(who: string, hash: string, by: 90 | -90): Promise<number | null> {
  return sql().begin(async (tx) => {
    const [p] = await tx`update photos set turn = ((turn + ${by} + 360) % 360), turn_source = 'family', turn_checked_at = now()
      where hash = ${hash} and visible and media = 'photo' returning turn`;
    if (!p) return null;
    await tx`insert into turns (who, hash, turn) values (${who}, ${hash}, ${p.turn})`;
    return p.turn as number;
  });
}
