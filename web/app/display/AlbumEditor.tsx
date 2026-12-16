"use client";

import { useEffect, useState } from "react";

type Item = { id: string; hash: string | null; caption: string | null; date: string | null };
type Review = { items: Item[]; batch?: boolean; position: number; total: number; canBatch?: boolean };
type Selection = { count: number; revision: string };
type Props = { albumId: string; selected: string | null; expires: number };

export default function AlbumEditor({ albumId, selected, expires }: Props) {
  const url = "/api/display-album?albumId=" + encodeURIComponent(albumId);
  const [list, setList] = useState<Item[] | null>(null);
  const [index, setIndex] = useState(0);
  const [adding, setAdding] = useState(!!selected);
  const [busy, setBusy] = useState(false);
  const [expired, setExpired] = useState(false);
  const [notice, setNotice] = useState("");
  const [failed, setFailed] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [batch, setBatch] = useState<Review | null>(null);
  const [canBatch, setCanBatch] = useState(false);
  const [preview, setPreview] = useState<Selection | null>(null);
  const [withdraw, setWithdraw] = useState(false);
  const [loaded, setLoaded] = useState<string | null>(null);

  async function read(position = 0, focus?: string | null): Promise<Review> {
    const r = await fetch(url + (position ? "&position=" + position : ""), {
      cache: "no-store", headers: focus ? { "X-Display-Photo": focus } : {},
    });
    if (r.status === 401 || r.status === 404) setExpired(true);
    if (!r.ok) throw new Error();
    const body = await r.json();
    if (body.albumId !== albumId || !Array.isArray(body.items)) throw new Error();
    return body;
  }

  function show(review: Review) {
    setBatch(review.batch ? review : null);
    setCanBatch(!!review.canBatch);
    setList(review.items);
  }

  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => setExpired(true), Math.max(0, expires - Date.now()));
    read(0, selected).then(review => {
      if (!live) return;
      const rows = review.items;
      const found = rows.findIndex(row => selected && row.hash === selected);
      if (found >= 0) { setAdding(false); setIndex(found); }
      if (review.batch) {
        setAdding(false);
        if (selected && found < 0) setNotice("That picture is outside the selection. Showing the album.");
      }
      show(review);
    }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; clearTimeout(timer); };
  }, [albumId, selected, expires]);

  if (expired) return <p role="alert" className="notice">Please sign out and sign back in to manage the album.</p>;
  if (failed) return <div className="card stack"><p role="alert">We couldn’t check the album.</p>
    <button className="btn" onClick={() => location.reload()}>Try again</button></div>;
  if (!list) return <p role="status">Checking the album…</p>;
  const entry = adding ? undefined : list[index];
  const hash = adding ? selected : entry?.hash;
  const approved = !!entry;
  const shown = hash && loaded === hash;

  async function save(form?: FormData) {
    if (busy || (adding && !shown)) return;
    setBusy(true); setNotice("");
    try {
      const body = form ? { hash, caption: form.get("caption") || null, date: form.get("date") || null } : { id: entry?.id };
      const r = await fetch(url, { method: form ? "POST" : "DELETE",
        headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      if (!r.ok) throw new Error();
      const result = await r.json();
      const review = await read(batch?.position);
      const rows = review.items;
      const target = rows.findIndex(item => item.id === (form ? result.id : entry?.id));
      if (form ? target < 0 || rows[target].hash !== hash : target >= 0) throw new Error();
      setAdding(false);
      setConfirm(false);
      show(review);
      setIndex(form ? target : Math.max(0, Math.min(index, rows.length - 1)));
      setNotice(form ? "Approved for display." : "Removed from display. The original is safe.");
    } catch {
      setNotice("We couldn’t confirm that change. Check the album before trying again.");
    } finally { setBusy(false); }
  }

  async function selection(action: "countNamed" | "approveNamed" | "withdrawNamed") {
    if (busy) return;
    setBusy(true); setNotice("");
    try {
      const body = action === "approveNamed" ? { action, ...preview } :
        action === "withdrawNamed" ? { action, confirm: true } : { action };
      const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify(body), cache: "no-store" });
      if (r.status === 404) setExpired(true);
      if (!r.ok) throw new Error();
      const result = await r.json();
      if (action === "countNamed") {
        if (result.count) setPreview({ count: result.count, revision: result.revision });
        else setNotice("No visible photos currently have a named person.");
        return;
      }
      const review = await read();
      const approving = action === "approveNamed";
      if (!result.ok || (approving ? !review.batch || review.total !== preview?.count :
        review.batch || review.items.length)) throw new Error();
      show(review); setIndex(0); setLoaded(null);
      setNotice(approving ? "Selection approved." : "Selection withdrawn. The originals are safe.");
    } catch {
      setNotice("Couldn’t confirm the selection. Reload the album and check before trying again.");
    } finally {
      if (action !== "countNamed") setPreview(null);
      setWithdraw(false); setBusy(false);
    }
  }

  async function move(position: number) {
    if (!batch) { go(position); return; }
    setBusy(true);
    try { show(await read(position)); go(0); }
    catch { setNotice("Couldn’t load that photo. Please try again."); }
    finally { setBusy(false); }
  }

  async function copy(id: string) {
    try { await navigator.clipboard.writeText(id); setNotice("Portrait ID copied."); }
    catch { setNotice("Select the portrait ID and copy it manually."); }
  }

  function go(i: number) {
    setIndex(i); setAdding(false); setNotice(""); setConfirm(false); setLoaded(null);
  }
  return <section className="album-work" aria-label="Display album">
    {hash ? <img className="album-photo" key={hash} alt="Selected photograph"
      src={"/img/v/" + encodeURIComponent(hash)} onLoad={() => setLoaded(hash)}
      onError={() => { setLoaded(null); setNotice("This picture is unavailable."); }} />
      : <p className="muted">{entry ? "Picture unavailable" : "No approved pictures yet"}</p>}
    <div className="card stack">
      <h1>{adding ? "Approve this photo?" : "Display album"}</h1>
      {preview ? <>
        <p>Approve all {preview.count.toLocaleString("en-GB")} visible photos with a named person, including groups?</p>
        <p>Anyone nearby can see them. New photos won’t be added automatically.</p>
        <button className="btn mint" disabled={busy} onClick={() => selection("approveNamed")}>Approve all</button>
        <button className="btn" disabled={busy} onClick={() => setPreview(null)}>Cancel</button>
      </> : withdraw ? <>
        <p>Remove the entire selection from the display? Originals stay in Archives. You can still add photos individually.</p>
        <button className="btn tomato" disabled={busy} onClick={() => selection("withdrawNamed")}>Yes, withdraw selection</button>
        <button className="btn" disabled={busy} onClick={() => setWithdraw(false)}>Cancel</button>
      </> : adding ? <form className="stack" onSubmit={e => { e.preventDefault(); void save(new FormData(e.currentTarget)); }}>
        <p>Anyone near the display can see this photo. Only add details you know are right.</p>
        <label>Caption (optional)<input className="field" name="caption" maxLength={120} autoComplete="off" /></label>
        <label>Date (optional)<input className="field" name="date" maxLength={32} autoComplete="off" /></label>
        <button className="btn mint" disabled={!shown || busy}>Approve for display</button>
        <button className="btn quiet small" type="button" onClick={() => go(0)} disabled={busy}>Review album</button>
      </form> : approved ? <>
        <div className="row album-nav">
          <button className="btn small" onClick={() => move((batch?.position ?? index) - 1)} disabled={busy || !(batch?.position ?? index)}>Previous</button>
          <span>{(batch?.position ?? index) + 1} of {batch?.total ?? list.length}</span>
          <button className="btn small" onClick={() => move((batch?.position ?? index) + 1)} disabled={busy || (batch?.position ?? index) + 1 >= (batch?.total ?? list.length)}>Next</button>
        </div>
        {confirm ? <>
          <p>Remove this picture from the display? The original stays in the archive.</p>
          <button className="btn tomato" onClick={() => save()} disabled={busy}>Yes, remove it</button>
          <button className="btn" onClick={() => setConfirm(false)} disabled={busy}>Cancel</button>
        </> : <>
          {shown && !batch && <>
            {(entry.caption || entry.date) && <p className="album-caption">{[entry.caption, entry.date].filter(Boolean).join(" · ")}</p>}
            <label>Portrait ID<input className="field" value={entry.id} onFocus={e => e.target.select()} readOnly /></label>
            <button className="btn mint" onClick={() => copy(entry.id)}>Copy portrait ID</button>
          </>}
          <button className="btn" onClick={() => { setConfirm(true); setNotice(""); }}>Remove from display</button>
        </>}
      </> : <p>Open a photograph and choose “About this photo”, then “Display album”.</p>}
      {!adding && !preview && !withdraw && !confirm && <>
        {canBatch && <button className="btn mint" disabled={busy} onClick={() => selection("countNamed")}>Count named photos</button>}
        {batch && <button className="btn quiet small" disabled={busy} onClick={() => setWithdraw(true)}>Withdraw selection</button>}
        <a className="btn small quiet" href="/find?type=photo">{batch ? "Find a photo to review" : "Find another photo"}</a>
      </>}
      <p role="status">{busy ? "Checking the album…" : notice}</p>
    </div>
  </section>;
}
