import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { AutoRefresh } from "@/components/portal/AutoRefresh";
import { BracketTitle, BracketView } from "@/components/tournament/BracketView";
import { formatDate } from "@/lib/booking/time";
import { q1 } from "@/lib/server/db";
import { bracketsOf, entriesOf, matchesOf, publicTournament } from "@/lib/server/tournament";
import { SPORTS } from "@/content/sports";

export const dynamic = "force-dynamic";

// Brackets carry people's names, so the page is not indexed; names are shortened to first name + last initial.
export async function generateMetadata({ params }: { params: Promise<{ code: string }> }): Promise<Metadata> {
  const { code } = await params;
  const t = await publicTournament(code);
  return { title: t ? `${t.name} — brackets` : "Tournament — Playbook", robots: { index: false } };
}

export default async function PublicTournament({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const t = await publicTournament(code);
  if (!t) notFound();
  const [venue, brackets] = await Promise.all([
    q1<{ name: string; slug: string; status: string }>("SELECT name, slug, status FROM venue WHERE id=$1", [t.venue_id]),
    bracketsOf(t.id),
  ]);
  if (!venue || venue.status !== "active") notFound();
  const bIds = brackets.map((b) => b.id);
  const [entries, matches] = await Promise.all([entriesOf(bIds), matchesOf(bIds)]);
  const sport = SPORTS.find((s) => s.id === t.sport)?.name ?? t.sport;
  return (
    <main id="main" className="t-public on-light">
      {t.status === "published" && <AutoRefresh seconds={20} />}
      <header>
        <p className="eyebrow">{sport} tournament · {formatDate(t.date)} · <Link href={`/venues/${venue.slug}`}>{venue.name}</Link></p>
        <h1>{t.name}</h1>
        {t.status === "done" ? <p className="hint">Finished. Final results below.</p> : <p className="hint">Scores update on their own every few seconds.</p>}
        {t.notes && <p style={{ whiteSpace: "pre-line" }}>{t.notes}</p>}
      </header>
      {brackets.length > 1 && (
        <nav className="bk-tabs no-print" aria-label="Brackets">
          {brackets.map((b) => <a key={b.id} className="btn btn-xs btn-outline" href={`#b-${b.id}`}>{b.name}</a>)}
        </nav>
      )}
      {brackets.length === 0 && <p className="hint">The brackets haven&apos;t been posted yet.</p>}
      {brackets.map((b) => (
        <section key={b.id} id={`b-${b.id}`} className="app-card" aria-labelledby={`bh-${b.id}`}>
          <h2 id={`bh-${b.id}`}><BracketTitle name={b.name} level={b.level} format={b.format} /></h2>
          <BracketView bracket={b} entries={entries.filter((e) => e.bracket_id === b.id)} matches={matches.filter((m) => m.bracket_id === b.id)} publicView />
        </section>
      ))}
    </main>
  );
}
