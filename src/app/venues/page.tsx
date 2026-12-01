import Link from "next/link";
import type { Metadata } from "next";
import { PortalHeader, peso } from "@/components/portal/Portal";
import { SPORTS } from "@/content/sports";
import { publicVenues, venuePlaces } from "@/lib/server/bookings";

export const metadata: Metadata = { title: "Venues — Playbook", description: "Book courts, tables and pitches at venues across the Philippines." };
export const dynamic = "force-dynamic";

export default async function VenuesPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const sport = SPORTS.some((s) => s.id === sp.sport) ? sp.sport : undefined;
  const where = (sp.where ?? "").trim().slice(0, 60) || undefined;
  const [venues, places] = await Promise.all([publicVenues(sport, where), venuePlaces()]);
  const name = (id: string) => SPORTS.find((s) => s.id === id)?.name ?? id;
  const href = (s?: string, w?: string) => {
    const p = new URLSearchParams();
    if (s) p.set("sport", s);
    if (w) p.set("where", w);
    return p.size ? `/venues?${p}` : "/venues";
  };
  const empty = `No venues${where ? ` in ${where}` : " yet"}${sport ? ` for ${name(sport)}` : ""}`;
  const suggestions = [...new Set(places.flatMap((p) => [p.province, p.area]).filter((x): x is string => !!x))];
  return (
    <main id="main" className="app-shell">
      <PortalHeader eyebrow="Book a slot" title={`${sport ? `${name(sport)} venues` : "Venues"}${where ? ` in ${where}` : ""}`} />
      <div className="app-body">
        <div className="container app-stack">
          <form action="/venues" className="where-form" role="search" aria-label="Search by place">
            {sport && <input type="hidden" name="sport" value={sport} />}
            <label htmlFor="where" className="sr-only">Where</label>
            <input id="where" name="where" className="input" list="where-list" defaultValue={where} maxLength={60} autoComplete="off" placeholder="City or province, for example Cebu" />
            <datalist id="where-list">{suggestions.map((x) => <option key={x} value={x} />)}</datalist>
            <button type="submit" className="btn btn-sm">Search</button>
            {where && <Link href={href(sport)} className="btn btn-sm btn-outline">Clear</Link>}
          </form>
          <nav className="chip-row" aria-label="Filter by sport">
            <Link href={href(undefined, where)} className={`btn btn-xs ${!sport ? "" : "btn-outline"}`}>All sports</Link>
            {SPORTS.map((s) => (
              <Link key={s.id} href={href(s.id, where)} className={`btn btn-xs ${sport === s.id ? "" : "btn-outline"}`}>{s.name}</Link>
            ))}
          </nav>
          {venues.length === 0 ? (
            <section className="app-card">
              <h2>{empty}</h2>
              <p>
                {where ? <>Try a nearby city or province, or <Link href={href(sport)}>see every venue</Link>. </> : "Venues are joining Playbook. "}
                Run a venue? <Link href="/venue/new">List it here</Link>.
              </p>
            </section>
          ) : (
            <div className="venue-grid">
              {venues.map((v) => (
                <Link key={v.id} href={`/venues/${v.slug}${sport ? `?sport=${sport}` : ""}`} className="venue-card">
                  <h2>{v.name}</h2>
                  <p className="hint">{v.place} · {v.courts} {v.courts === 1 ? "court" : "courts"} · open {v.open_time}–{v.close_time}</p>
                  <p className="venue-sports">{(v.sports ?? []).map(name).join(" · ")}</p>
                  <p><strong>From {peso(v.from_cents)}</strong>/hour</p>
                  <span className="btn btn-sm">See times</span>
                </Link>
              ))}
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
