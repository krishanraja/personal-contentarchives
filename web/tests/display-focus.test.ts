import { describe, expect, it } from "vitest";
import { chooseWindow, type Tagged } from "../lib/display-focus";

const photo = (id: number, names: string[], video = false): Tagged => ({
  id: String(id), names, kind: video ? "video" : "photo", version:"1",
  width:600, height:800, turn:0, caption:null, date_label:null
});
const group = Array.from({length:120}, (_, i) => photo(i, ["River Sample", "Sky Example"]));
const others = Array.from({length:160}, (_, i) => photo(i+120, ["Vale Demo"]));
const movies = Array.from({length:18}, (_, i) => photo(300+i, [i<10 ? "Sky" : "Vale"], true));
const all = [...group, ...others, ...movies];
const pick = (rows: Tagged[], requested = "list", slot = 0, album = "alpha") =>
  chooseWindow(rows, "test-only", album, slot, requested, "Sky,Missing", 60, 6);

describe("people in approved memories", () => {
  it("ranks real first names ahead of popular names and omits unavailable or unsafe labels", () => {
    const { meta } = pick([...all, photo(900, ["x@example.com","Unidentified","New","<tag>","North-East"]),
      photo(901,["x@example.com","Unidentified","<tag>","North-East"])]);
    expect(meta.people.map(p => p.name)).toEqual(["Sky","Vale","River","North-East"]);
    expect(meta.focus).toBe("");
    expect(JSON.stringify(meta)).not.toContain("Example");
    const crowd = Array.from({length:36},(_,i)=>"Test"+String.fromCharCode(0x41+i%26));
    expect(pick([photo(1,crowd),photo(2,crowd)]).meta.people).toHaveLength(18);
  });
  it("keeps groups and variety, moves both windows and binds choices to this album", () => {
    const token = pick(all).meta.people[0].id;
    const a = pick(all,token), b = pick(all,token,1);
    expect(a.meta.focus).toBe(token);
    expect(a.items[0].id).toBe("0");
    expect(a.items.filter(i=>Number(i.id)<120)).toHaveLength(40);
    expect(a.items.filter(i=>i.kind==="video" && Number(i.id)<310)).toHaveLength(4);
    expect(new Set([...a.items,...b.items].map(i=>i.id)).size).toBe(132);
    expect(pick(all,token,0,"other").meta.focus).toBe("");
    expect(pick(others,token).meta.focus).toBe("");
    expect(JSON.stringify(a.items)).not.toMatch(/Sky|Example|names|version/);
    expect(pick(all.slice(0,-1),token).meta.stamp).not.toBe(a.meta.stamp);
  });
  it("starts with a lone matching film and never pads by duplicating a scarce item", () => {
    const few = [...others, photo(999,["Sky"],true)];
    const { items } = pick(few,pick(few).meta.people[0].id);
    expect(items[0]).toMatchObject({kind:"video",id:"999"});
    expect(new Set(items.map(i=>i.id)).size).toBe(61);
    expect(pick([]).items).toEqual([]);
  });
});
