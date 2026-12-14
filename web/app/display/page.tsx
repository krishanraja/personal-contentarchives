import { notFound } from "next/navigation";
import Bar from "@/components/Bar";
import { displayAccess } from "@/lib/display-access";
import { sql } from "@/lib/db";
import AlbumEditor from "./AlbumEditor";

export const dynamic = "force-dynamic";

export default async function Display({ searchParams }: { searchParams: Promise<{ photo?: string }> }) {
  const access = await displayAccess();
  if (!access) notFound();
  const selected = (await searchParams).photo || null;
  if (selected) {
    if (typeof selected !== "string" || !/^[\w:.-]{8,80}$/.test(selected)) notFound();
    const [row] = await sql()`select 1 from photos where hash = ${selected} and visible and media = 'photo'`;
    if (!row) notFound();
  }
  return <>
    <Bar title="Display album" back={selected
      ? { href: "/photo/" + encodeURIComponent(selected), label: "Back to photo" }
      : { href: "/find?type=photo", label: "Find photos" }} />
    <main className="page middle display-owner">
      <AlbumEditor key={selected} selected={selected} {...access} />
    </main>
  </>;
}
