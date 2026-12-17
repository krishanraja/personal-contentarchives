"use client";

import { useEffect, useState } from "react";

type Item = { id: string; hash: string | null; caption: string | null; date: string | null };
type Review = { items: Item[]; batch?: boolean; position: number; total: number; canBatch?: boolean;
  videoBatch?: boolean; videoCount?: number; canVideos?: boolean };
type Selection = { count: number; revision: string };
type Choice = "countNamed" | "approveNamed" | "withdrawNamed" | "countVideos" | "approveVideos" | "withdrawVideos";
type Props = { albumId: string; selected: string | null; expires: number; limited?: boolean };

export default function AlbumEditor({ albumId, selected, expires, limited = false }: Props) {
  const url = "/api/display-album?albumId=" + encodeURIComponent(albumId);
  const [list, setList] = useState<Item[] | null>(null);
  const [index, setIndex] = useState(0);
  const [adding, setAdding] = useState(!!selected);
  const [busy, setBusy] = useState(false);
  const [expired, setExpired] = useState(false);
  const [notice, setNotice] = useState("");
  const [failed, setFailed] = useState(false);
  const [outside, setOutside] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [batch, setBatch] = useState<Review | null>(null);
  const [canBatch, setCanBatch] = useState(false);
  const [preview, setPreview] = useState<Selection | null>(null);
  const [manage, setManage] = useState(false);
  const [withdraw, setWithdraw] = useState<"all" | "videos" | null>(null);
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
    if (limited) setManage(!!review.batch);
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
        if (selected && found < 0) setOutside(true);
      }
      show(review);
    }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; clearTimeout(timer); };
  }, [albumId, selected, expires]);

  if (expired) return <section className="card stack">
    <h1>Editing paused</h1>
    <p role="alert">Your ten-minute editing session ended or the album is unavailable. Verify again to check your saved changes.</p>
    <a className="btn mint" href="/gate?display=1">Verify owner email</a>
    <a className="btn quiet" href="/">Back to Archives</a>
  </section>;
  if (failed) return <div className="card stack"><p role="alert">We couldn’t check the album.</p>
    <button className="btn" onClick={() => location.reload()}>Try again</button></div>;
  // A focused lookup can fall back to the first eligible item. Never offer
  // another person's portrait ID as the result of that lookup.
  if (outside) return <section className="card stack">
    <h1>Photo outside this selection</h1>
    <p>This picture isn’t approved for this display.</p>
    <a className="btn mint" href="/find?type=photo">Find another photo</a>
    <a className="btn quiet" href="/display">Review album</a>
  </section>;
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
      if (r.status === 401 || r.status === 404) setExpired(true);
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

  async function selection(action: Choice) {
    if (busy) return;
    setBusy(true); setNotice("");
    const counting = action.startsWith("count");
    const approving = action.startsWith("approve");
    const videos = action.endsWith("Videos");
    try {
      const body = counting ? { action } : approving ? { action, ...preview } : { action, confirm: true };
      const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify(body), cache: "no-store" });
      if (r.status === 401 || r.status === 404) setExpired(true);
      if (!r.ok) throw new Error();
      const result = await r.json();
      if (counting) {
        if (result.count) setPreview({ count: result.count, revision: result.revision });
        else setNotice(videos ? "No eligible videos with a named person." : "No visible photos currently have a named person.");
        return;
      }
      const review = await read(videos ? batch?.position : 0);
      if (!result.ok) throw new Error();
      if (videos) {
        if (!review.batch || review.videoBatch !== approving ||
          review.videoCount !== (approving ? preview?.count : 0)) throw new Error();
        setNotice(approving ? "Videos approved." : "Videos withdrawn. Your photo selection is unchanged.");
      } else {
        if (approving ? !review.batch || review.total !== preview?.count :
          review.batch || review.videoBatch || review.items.length) throw new Error();
        setManage(approving);
        setNotice(approving ? "Selection approved." : "Selection withdrawn. The originals are safe.");
      }
      show(review); setIndex(0);
    } catch {
      setNotice("Couldn’t confirm the selection. Reload the album and check before trying again.");
    } finally {
      if (!counting) setPreview(null);
      setWithdraw(null); setBusy(false);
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
    setIndex(i); setAdding(false); setNotice(""); setConfirm(false);
  }
  return <section className="album-work" aria-label="Display album">
    {limited ? <p className="muted">Display settings only. Photos stay in the private archive.</p> : hash ? <img className="album-photo" key={hash} alt="Selected photograph"
      src={"/img/v/" + encodeURIComponent(hash)} onLoad={() => setLoaded(hash)}
      onError={() => { setLoaded(null); setNotice("This picture is unavailable."); }} />
      : <p className="muted">{entry ? "Picture unavailable" : "No approved pictures yet"}</p>}
    <div className="card stack">
      <h1>{adding ? "Approve this photo?" : "Display album"}</h1>
      {preview && manage ? <>
        <p>Approve all {preview.count.toLocaleString("en-GB")} eligible videos with a named person, including groups?</p>
        <p>Anyone nearby can see these videos. The display plays them muted. Files can contain sound. New videos won’t be added automatically.</p>
        <button className="btn mint" disabled={busy} onClick={() => selection("approveVideos")}>Approve videos</button>
        <button className="btn" disabled={busy} onClick={() => setPreview(null)}>Cancel</button>
      </> : preview ? <>
        <p>Approve all {preview.count.toLocaleString("en-GB")} visible photos with a named person, including groups?</p>
        <p>Anyone nearby can see them. New photos won’t be added automatically.</p>
        <button className="btn mint" disabled={busy} onClick={() => selection("approveNamed")}>Approve all</button>
        <button className="btn" disabled={busy} onClick={() => setPreview(null)}>Cancel</button>
      </> : withdraw ? <>
        <p>{withdraw === "videos" ? "Remove all videos and keep the photos?" :
          "Remove all selected photos and videos from the display?"} Originals stay in Archives. You can’t repeat this bulk approval.</p>
        <button className="btn tomato" disabled={busy}
          onClick={() => selection(withdraw === "videos" ? "withdrawVideos" : "withdrawNamed")}>
          {withdraw === "videos" ? "Yes, withdraw videos" : "Yes, withdraw selection"}
        </button>
        <button className="btn" disabled={busy} onClick={() => setWithdraw(null)}>Cancel</button>
      </> : manage && batch ? <>
        <p>{batch.total.toLocaleString("en-GB")} approved photos{batch.videoBatch ?
          " and " + batch.videoCount?.toLocaleString("en-GB") + " videos" : ""}.</p>
        {batch.canVideos && <button className="btn mint" disabled={busy} onClick={() => selection("countVideos")}>Count named videos</button>}
        {!limited && <button className="btn" disabled={busy} onClick={() => { setManage(false); setNotice(""); }}>Review photos</button>}
        {batch.videoBatch && <button className="btn quiet small" disabled={busy} onClick={() => setWithdraw("videos")}>Withdraw videos</button>}
        <button className="btn quiet small" disabled={busy} onClick={() => setWithdraw("all")}>Withdraw selection</button>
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
          {shown && <>
            {(entry.caption || entry.date) && <p className="album-caption">{[entry.caption, entry.date].filter(Boolean).join(" · ")}</p>}
            <label>Portrait ID<input className="field" value={entry.id} onFocus={e => e.target.select()} readOnly /></label>
            <button className="btn mint" disabled={busy} onClick={() => copy(entry.id)}>Copy portrait ID</button>
          </>}
          <button className="btn" onClick={() => { setConfirm(true); setNotice(""); }}>Remove from display</button>
        </>}
      </> : limited ? <p>{canBatch ? "Check how many photos qualify before choosing what to display." : "No new selection is available."}</p> : <p>Open a photograph and choose “About this photo”, then “Display album”.</p>}
      {!adding && !preview && !withdraw && !confirm && !manage && <>
        {canBatch && <button className="btn mint" disabled={busy} onClick={() => selection("countNamed")}>Count named photos</button>}
        {!limited && (batch ? <div className="row album-nav">
          <button className="btn quiet small" disabled={busy} onClick={() => { setManage(true); setNotice(""); }}>Photos &amp; videos</button>
          <a className="btn small quiet" href="/find?type=photo">Find photo</a>
        </div> : <a className="btn small quiet" href="/find?type=photo">Find another photo</a>)}
      </>}
      <p role="status">{busy ? "Checking the album…" : notice}</p>
    </div>
  </section>;
}
