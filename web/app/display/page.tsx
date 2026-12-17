import { notFound } from "next/navigation";
import Bar from "@/components/Bar";
import { displayStatus } from "@/lib/display-access";
import { sql } from "@/lib/db";
import AlbumEditor from "./AlbumEditor";

export const dynamic = "force-dynamic";

export default async function Display({ searchParams }: { searchParams: Promise<{ photo?: string }> }) {
  const access = await displayStatus();
  if (typeof access === "string") {
    const message = {
      verify: "Use the owner email to edit for ten minutes. You can stay signed in to Archives.",
      setup: "Your email is verified. Check the display album ID in the server settings.",
      inactive: "Your email is verified. The chosen album is missing, expired or revoked. Check its access before continuing.",
      unavailable: "Your email is verified. Archives could not check the album just now.",
    }[access];
    return <main className="page middle gate">
      <section className="card stack">
        <h1>Display album</h1>
        <p role="status">{message}</p>
        {access === "verify"
          ? <a className="btn mint" href="/gate?display=1">Verify owner email</a>
          : <a className="btn mint" href="/display">Check again</a>}
        <a className="btn quiet" href="/">Back to Archives</a>
      </section>
    </main>;
  }
  const selected = (await searchParams).photo || null;
  if (selected) {
    if (access.limited || typeof selected !== "string" || !/^[\w:.-]{8,80}$/.test(selected)) notFound();
    const [row] = await sql()`select 1 from photos where hash = ${selected} and visible and media = 'photo'`;
    if (!row) notFound();
  }
  if (access.limited) return <main className="page middle display-owner">
    <AlbumEditor selected={null} {...access} />
  </main>;
  return <>
    <Bar title="Display album" back={selected
      ? { href: "/photo/" + encodeURIComponent(selected), label: "Back to photo" }
      : { href: "/find?type=photo", label: "Find photos" }} />
    <main className="page middle display-owner">
      <AlbumEditor key={selected} selected={selected} {...access} />
    </main>
  </>;
}
