import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import QRCode from "qrcode";
import { Flash, PortalHeader } from "@/components/portal/Portal";
import { BracketTitle, BracketView } from "@/components/tournament/BracketView";
import { formatDate } from "@/lib/booking/time";
import { FORMAT_NAME, LEVELS, LEVEL_NAME, MAX_BRACKETS, MAX_ENTRIES } from "@/lib/tournament/bracket";
import { bracketsOf, entriesOf, matchesOf, tournamentById } from "@/lib/server/tournament";
import { requireVenueRole } from "@/lib/server/session";
import { SPORTS } from "@/content/sports";
import {
  changeTournamentStatus, editBracket, editTournament, makeMatches, newBracket, removeBracket, removeTournament, resetMatches, saveEntries, saveScore,
} from "../../../../tournament/actions";

export const metadata: Metadata = { title: "Tournament — Playbook", robots: { index: false } };
export const dynamic = "force-dynamic";

const STATUS: Record<string, [string, string]> = { draft: ["Draft (only staff can see it)", "badge-warn"], published: ["Published", "badge-ok"], done: ["Finished", "badge-muted"] };
const LETTERS = "ABCDEFGHIJKL";

export default async function TournamentControl({ params, searchParams }: { params: Promise<{ id: string; tid: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id, tid } = await params;
  const sp = await searchParams;
  const { role } = await requireVenueRole(id, "staff");
  const canManage = role !== "staff";
  const t = await tournamentById(tid);
  if (!t || t.venue_id !== id) notFound();
  const brackets = await bracketsOf(t.id);
  const bIds = brackets.map((b) => b.id);
  const [entries, matches] = await Promise.all([entriesOf(bIds), matchesOf(bIds)]);
  const base = process.env.BETTER_AUTH_URL || "https://playbook.databridgesol.space";
  const publicUrl = `${base}/t/${t.code}`;
  const qr = t.status !== "draft" ? await QRCode.toString(publicUrl, { type: "svg", margin: 1, color: { dark: "#101713", light: "#ffffff" } }) : "";
  const sport = SPORTS.find((s) => s.id === t.sport)?.name ?? t.sport;
  const hidden = (more: Record<string, string> = {}) => (
    <>
      <input type="hidden" name="venue_id" value={id} />
      <input type="hidden" name="tournament_id" value={t.id} />
      {Object.entries(more).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
    </>
  );
  const nextLetter = LETTERS[brackets.length] ?? String(brackets.length + 1);

  return (
    <main id="main" className="app-shell">
      <PortalHeader
        eyebrow={`Tournament · ${sport} · ${formatDate(t.date)}`}
        title={t.name}
        actions={
          <>
            <span className={`badge ${STATUS[t.status][1]}`}>{STATUS[t.status][0]}</span>
            {t.status !== "draft" && <Link href={`/t/${t.code}`} className="btn btn-xs" target="_blank">Public page</Link>}
            <Link href={`/venue/${id}?tab=tournaments`} className="btn btn-xs btn-ghost">All tournaments</Link>
          </>
        }
      />
      <div className="app-body">
        <div className="container app-stack">
          <Flash ok={sp.ok} error={sp.error} />

          {canManage && (
            <section className="app-card">
              <h2>Share</h2>
              {t.status === "draft" ? (
                <>
                  <p className="hint">Only your staff can see this tournament. Publish it when the brackets are ready; players and spectators then follow the scores live at a link and QR code.</p>
                  <form action={changeTournamentStatus}>{hidden({ status: "published" })}<button className="btn" type="submit">Publish</button></form>
                </>
              ) : (
                <div className="field-row" style={{ alignItems: "center" }}>
                  <div className="board-qr" style={{ width: 120 }} dangerouslySetInnerHTML={{ __html: qr }} />
                  <div className="app-stack" style={{ gap: 8 }}>
                    <p style={{ margin: 0 }}>Public link: <a href={`/t/${t.code}`} target="_blank" rel="noreferrer">{publicUrl.replace(/^https?:\/\//, "")}</a></p>
                    <p className="hint" style={{ margin: 0 }}>Print the QR for the venue. Names show as first name and last initial.</p>
                    <div className="chip-row">
                      {t.status === "published" && <form action={changeTournamentStatus}>{hidden({ status: "done" })}<button className="btn btn-xs" type="submit">Mark as finished</button></form>}
                      {t.status === "done" && <form action={changeTournamentStatus}>{hidden({ status: "published" })}<button className="btn btn-xs btn-outline" type="submit">Reopen</button></form>}
                      <form action={changeTournamentStatus}>{hidden({ status: "draft" })}<button className="btn btn-xs btn-ghost" type="submit">Hide from public</button></form>
                    </div>
                  </div>
                </div>
              )}
            </section>
          )}

          {brackets.length > 1 && (
            <nav className="bk-tabs" aria-label="Brackets">
              {brackets.map((b) => <a key={b.id} className="btn btn-xs btn-outline" href={`#b-${b.id}`}>{b.name}</a>)}
            </nav>
          )}

          {brackets.length === 0 && <section className="app-card"><p className="hint">No brackets yet. {canManage ? "Add one below for each level or category — for example “Bracket A” for Intermediate and “Bracket B” for Beginners." : "A manager needs to add the brackets."}</p></section>}

          {brackets.map((b) => {
            const be = entries.filter((e) => e.bracket_id === b.id);
            const bm = matches.filter((m) => m.bracket_id === b.id);
            const scored = bm.filter((m) => !m.bye && m.score_a != null).length;
            return (
              <section key={b.id} id={`b-${b.id}`} className="app-card" aria-labelledby={`bh-${b.id}`}>
                <h2 id={`bh-${b.id}`}><BracketTitle name={b.name} level={b.level} format={b.format} /></h2>
                {!b.generated_at && canManage && (
                  <form action={saveEntries} className="form-grid">
                    {hidden({ bracket_id: b.id })}
                    <div className="field">
                      <label htmlFor={`en-${b.id}`}>Entries, one per line, best first {t.team_size === 2 ? "(e.g. “Ana Cruz & Ben Reyes”)" : ""}</label>
                      <textarea id={`en-${b.id}`} name="entries" className="input" rows={Math.min(16, Math.max(5, be.length + 2))} defaultValue={be.map((e) => e.name).join("\n")} />
                      <p className="hint">The order is the seeding: line 1 is the top seed, and seeds 1 and 2 can only meet in the final. Up to {MAX_ENTRIES[b.format]} entries.</p>
                    </div>
                    <button className="btn btn-outline" type="submit">Save entries</button>
                  </form>
                )}
                {!b.generated_at && canManage && be.length >= 2 && (
                  <form action={makeMatches} className="chip-row" style={{ alignItems: "center" }}>
                    {hidden({ bracket_id: b.id })}
                    <label className="check"><input type="checkbox" name="draw" value="1" /> Random draw instead of my order</label>
                    <button className="btn" type="submit">Make the {b.format === "single_elim" ? "bracket" : "schedule"} ({be.length} entries)</button>
                  </form>
                )}
                <BracketView
                  bracket={b}
                  entries={be}
                  matches={bm}
                  scoreForm={(m, nameA, nameB) => (
                    <form action={saveScore} className="bk-form">
                      {hidden({ bracket_id: b.id, match_id: m.id })}
                      <label className="sr-only" htmlFor={`sa-${m.id}`}>Score for {nameA}</label>
                      <input id={`sa-${m.id}`} name="score_a" className="input" inputMode="numeric" pattern="[0-9]{1,2}" defaultValue={m.score_a ?? ""} />
                      <span aria-hidden="true">–</span>
                      <label className="sr-only" htmlFor={`sb-${m.id}`}>Score for {nameB}</label>
                      <input id={`sb-${m.id}`} name="score_b" className="input" inputMode="numeric" pattern="[0-9]{1,2}" defaultValue={m.score_b ?? ""} />
                      <label className="sr-only" htmlFor={`sc-${m.id}`}>Court (optional)</label>
                      <input id={`sc-${m.id}`} name="court" className="input bk-court-in" placeholder="Court" defaultValue={m.court ?? ""} />
                      <button className="btn btn-xs" type="submit">Save</button>
                      {m.score_a != null && <button className="btn btn-xs btn-ghost" type="submit" name="clear" value="1">Clear</button>}
                    </form>
                  )}
                />
                {b.generated_at && <p className="hint">{scored} of {bm.filter((m) => !m.bye).length} matches scored. To correct a score, type the new one and save; in a knockout the new winner moves on (if the next match has no score yet).</p>}
                {canManage && (
                  <details>
                    <summary>Bracket settings</summary>
                    <form action={editBracket} className="form-grid" style={{ marginTop: 10 }}>
                      {hidden({ bracket_id: b.id })}
                      <div className="field-row">
                        <div className="field"><label htmlFor={`bn-${b.id}`}>Name</label><input id={`bn-${b.id}`} name="name" className="input" maxLength={40} defaultValue={b.name} required /></div>
                        <div className="field"><label htmlFor={`bl-${b.id}`}>Level</label>
                          <select id={`bl-${b.id}`} name="level" className="select" defaultValue={b.level}>{LEVELS.map((l) => <option key={l} value={l}>{LEVEL_NAME[l]}</option>)}</select>
                        </div>
                        <div className="field"><label htmlFor={`bf-${b.id}`}>Format</label>
                          <select id={`bf-${b.id}`} name="format" className="select" defaultValue={b.format} disabled={!!b.generated_at}>
                            {Object.entries(FORMAT_NAME).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                          </select>
                          {b.generated_at && <input type="hidden" name="format" value={b.format} />}
                        </div>
                      </div>
                      <button className="btn btn-xs btn-outline" type="submit">Save bracket</button>
                    </form>
                    {b.generated_at && (
                      <form action={resetMatches} className="chip-row" style={{ marginTop: 12, alignItems: "center" }}>
                        {hidden({ bracket_id: b.id })}
                        <label className="check"><input type="checkbox" name="confirm" value="1" /> Delete every match and score in this bracket</label>
                        <button className="btn btn-xs btn-outline" type="submit">Reset bracket</button>
                      </form>
                    )}
                    <form action={removeBracket} className="chip-row" style={{ marginTop: 12, alignItems: "center" }}>
                      {hidden({ bracket_id: b.id })}
                      <label className="check"><input type="checkbox" name="confirm" value="1" /> Delete this bracket and its entries</label>
                      <button className="btn btn-xs btn-ghost" type="submit">Delete bracket</button>
                    </form>
                  </details>
                )}
              </section>
            );
          })}

          {canManage && brackets.length < MAX_BRACKETS && (
            <form action={newBracket} className="app-card form-grid" style={{ maxWidth: 760 }}>
              <h3>Add a bracket</h3>
              {hidden()}
              <div className="field-row">
                <div className="field"><label htmlFor="nb-name">Name</label><input id="nb-name" name="name" className="input" maxLength={40} defaultValue={`Bracket ${nextLetter}`} required /></div>
                <div className="field"><label htmlFor="nb-level">Level</label>
                  <select id="nb-level" name="level" className="select" defaultValue={brackets.length === 0 ? "intermediate" : brackets.length === 1 ? "beginner" : "open"}>
                    {LEVELS.map((l) => <option key={l} value={l}>{LEVEL_NAME[l]}</option>)}
                  </select>
                </div>
              </div>
              <div className="field"><label htmlFor="nb-format">Format</label>
                <select id="nb-format" name="format" className="select" defaultValue="single_elim">
                  {Object.entries(FORMAT_NAME).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </div>
              <button className="btn" type="submit">Add bracket</button>
            </form>
          )}

          {canManage && (
            <details className="app-card">
              <summary>Tournament settings</summary>
              <form action={editTournament} className="form-grid" style={{ marginTop: 10 }}>
                {hidden()}
                <div className="field-row">
                  <div className="field"><label htmlFor="t-name">Name</label><input id="t-name" name="name" className="input" maxLength={80} defaultValue={t.name} required /></div>
                  <div className="field"><label htmlFor="t-date">Date</label><input id="t-date" name="date" type="date" className="input" defaultValue={t.date} required /></div>
                </div>
                <div className="field"><label htmlFor="t-size">Entries are</label>
                  <select id="t-size" name="team_size" className="select" defaultValue={String(t.team_size)}><option value="2">Doubles teams</option><option value="1">Single players</option></select>
                </div>
                <div className="field"><label htmlFor="t-notes">Notes for players (shown on the public page)</label><textarea id="t-notes" name="notes" className="input" rows={3} maxLength={1000} defaultValue={t.notes ?? ""} /></div>
                <button className="btn btn-outline" type="submit">Save</button>
              </form>
              <form action={removeTournament} className="chip-row" style={{ marginTop: 16, alignItems: "center" }}>
                {hidden()}
                <label className="check"><input type="checkbox" name="confirm" value="1" /> Delete the whole tournament, all brackets and scores</label>
                <button className="btn btn-xs btn-ghost" type="submit">Delete tournament</button>
              </form>
            </details>
          )}
        </div>
      </div>
    </main>
  );
}
