import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { AutoRefresh } from "@/components/portal/AutoRefresh";
import { Flash, PortalHeader, peso } from "@/components/portal/Portal";
import { formatDate, formatRange } from "@/lib/booking/time";
import { q } from "@/lib/server/db";
import { gamesPlayed, liveGames, playerDue, sessionById, sessionPlayers, type Player } from "@/lib/server/openplay";
import { requireVenueRole } from "@/lib/server/session";
import { PaymentBell } from "@/components/portal/PaymentBell";
import { RentalFields } from "@/components/portal/RentalFields";
import { venueRentals } from "@/lib/server/rentals";
import { fill, findPass, gameOver, sessionStatus, staffCheckIn, staffPlayerStatus, staffVoid, staffWalkIn } from "../../../../openplay/actions";
import { pendingReceipts } from "@/lib/server/receipts";

export const metadata: Metadata = { title: "Open play — Playbook", robots: { index: false } };
export const dynamic = "force-dynamic";

const SKILL: Record<string, string> = { beginner: "Beginner", intermediate: "Intermediate", advanced: "Expert" };

export default async function OpenPlayControl({ params, searchParams }: { params: Promise<{ id: string; sid: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id, sid } = await params;
  const sp = await searchParams;
  await requireVenueRole(id, "staff");
  const s = await sessionById(sid);
  if (!s || s.venue_id !== id) notFound();
  const [players, games, courts, played, rentals, receipts] = await Promise.all([
    sessionPlayers(sid),
    liveGames(sid),
    q<{ id: string; name: string }>("SELECT id, name FROM resource WHERE id = ANY($1) ORDER BY sort, created_at", [s.court_ids]),
    gamesPlayed(sid),
    venueRentals(id),
    pendingReceipts(id),
  ]);
  const playReceipts = receipts.filter((r) => r.open_play_player_id && players.some((p) => p.id === r.open_play_player_id));
  const byId = new Map(players.map((p) => [p.id, p]));
  const waiting = players.filter((p) => p.status === "waiting");
  const registered = players.filter((p) => p.status === "registered");
  const resting = players.filter((p) => p.status === "resting");
  const playing = players.filter((p) => p.status === "playing");
  const collected = players.reduce((sum, p) => sum + p.paid_cents, 0);
  const hidden = (more: Record<string, string> = {}) => (
    <>
      <input type="hidden" name="venue_id" value={id} />
      <input type="hidden" name="session_id" value={sid} />
      {Object.entries(more).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
    </>
  );
  const groupTag = (p: Player) => {
    if (p.leader_id) return ` · with ${byId.get(p.leader_id)?.name ?? "group"}`;
    const n = players.filter((x) => x.leader_id === p.id && x.status !== "left").length;
    return n ? ` · group of ${n + 1}` : "";
  };
  const freeUsed = players.filter((p) => p.fee_cents === 0 && !p.voided_at && (p.status !== "left" || p.checked_in_at)).length;
  const names = (ids: string[]) => ids.map((i) => byId.get(i)?.name ?? "?").join(" & ");
  const live = s.status === "live";

  return (
    <main id="main" className="app-shell">
      {live && <AutoRefresh seconds={15} />}
      <PortalHeader
        eyebrow={`Open play · code ${s.code}`}
        title={s.title}
        actions={
          <>
            <span className={`badge ${live ? "badge-ok" : "badge-warn"}`}>{s.status}</span>
            <Link href={`/board/${s.code}`} className="btn btn-xs" target="_blank">TV board</Link>
            <Link href={`/venue/${id}?tab=openplay`} className="btn btn-xs btn-ghost">All sessions</Link>
          </>
        }
      />
      <div className="app-body">
        <div className="container app-stack">
          <Flash ok={sp.ok} error={sp.error} />
          <PaymentBell venueId={id} />
          <div className="stat-row">
            <div className="stat"><b>{formatRange(s.start_min, s.end_min)}</b><span>{formatDate(s.date)}</span></div>
            <div className="stat"><b>{waiting.length}</b><span>Waiting</span></div>
            <div className="stat"><b>{playing.length}</b><span>On court</span></div>
            <div className="stat"><b>{played?.n ?? 0}</b><span>Games played</span></div>
            <div className="stat"><b>{peso(collected)}</b><span>Collected ({s.fee_cents ? `${peso(s.fee_cents)} each` : "free session"}{s.free_slots && s.fee_cents ? `, ${Math.min(freeUsed, s.free_slots)}/${s.free_slots} free spots used` : ""}, plus rentals)</span></div>
          </div>

          <section className="app-card">
            <div className="inline-form">
              <h2 style={{ marginRight: "auto" }}>Courts</h2>
              {s.status === "scheduled" && (
                <form action={sessionStatus}>{hidden({ status: "live" })}<button className="btn btn-sm" type="submit">Start session</button></form>
              )}
              {live && <form action={fill}>{hidden()}<button className="btn btn-sm" type="submit">Fill free courts</button></form>}
              {live && <form action={sessionStatus}>{hidden({ status: "ended" })}<button className="btn btn-sm btn-outline" type="submit">End session</button></form>}
              {s.status === "scheduled" && <form action={sessionStatus}>{hidden({ status: "cancelled" })}<button className="btn btn-sm btn-outline" type="submit">Cancel</button></form>}
            </div>
            <div className="op-courts">
              {courts.map((c) => {
                const g = games.find((x) => x.resource_id === c.id);
                return (
                  <div key={c.id} className={`op-court ${g ? "is-playing" : ""}`}>
                    <h3>{c.name}</h3>
                    {g ? (
                      <>
                        <p className="op-team"><span className="badge badge-lime">A</span> {names(g.team_a)}</p>
                        <p className="op-vs">vs</p>
                        <p className="op-team"><span className="badge on-dark">B</span> {names(g.team_b)}</p>
                        <form action={gameOver} className="score-form">
                          {hidden({ game_id: g.id })}
                          <label className="hint" htmlFor={`sa-${g.id}`}>Final score A</label>
                          <input id={`sa-${g.id}`} className="input" name="score_a" type="number" min={0} max={99} inputMode="numeric" required />
                          <label className="hint" htmlFor={`sb-${g.id}`}>B</label>
                          <input id={`sb-${g.id}`} className="input" name="score_b" type="number" min={0} max={99} inputMode="numeric" required />
                          <button className="btn btn-xs" type="submit">Save score</button>
                        </form>
                        <form action={gameOver}>{hidden({ game_id: g.id, no_result: "1" })}<button className="btn btn-xs btn-outline" type="submit">End without a result</button></form>
                      </>
                    ) : (
                      <p className="hint">{live ? (waiting.length >= 4 ? "Free — press Fill free courts" : "Free — waiting for 4 players") : "Not started"}</p>
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          <div className="app-grid">
            <section className="app-card">
              <h2>Queue ({waiting.length})</h2>
              {waiting.length === 0 ? <p className="hint">Nobody waiting.</p> : (
                <ol className="op-queue">
                  {waiting.map((p, i) => (
                    <li key={p.id}>
                      <span className="op-pos">{i + 1}</span>
                      <span className="op-name">{p.name}<span className="hint"> · {SKILL[p.skill]} · {p.games_played} games{groupTag(p)}</span></span>
                      <PlayerAction p={p} status="resting" label="Rest" hidden={hidden} />
                      <PlayerAction p={p} status="left" label="Left" hidden={hidden} />
                      {p.games_played === 0 && (
                        <form action={staffVoid} className="inline-form">
                          {hidden({ player_id: p.id })}
                          <input className="input" name="reason" placeholder="Void reason" aria-label={`Reason to void ${p.name}`} required minLength={4} style={{ maxWidth: 130 }} />
                          <button className="btn btn-xs btn-danger" type="submit">Void</button>
                        </form>
                      )}
                    </li>
                  ))}
                </ol>
              )}
              {resting.length > 0 && (
                <>
                  <h3>Resting</h3>
                  <ul className="op-queue">
                    {resting.map((p) => (
                      <li key={p.id}><span className="op-name">{p.name}</span><PlayerAction p={p} status="waiting" label="Back in queue" hidden={hidden} /><PlayerAction p={p} status="left" label="Left" hidden={hidden} /></li>
                    ))}
                  </ul>
                </>
              )}
            </section>
            <aside className="app-stack">
              <section className="app-card">
                <h3>Check in ({registered.length})</h3>
                <p className="hint">Scan the player&apos;s pass with your phone camera to check in their whole group, or type the code from their screen. No payment, no play.</p>
                <form action={findPass} className="inline-form">
                  {hidden()}
                  <label className="hint" htmlFor="pass_code">Pass code</label>
                  <input id="pass_code" name="pass_code" className="input" maxLength={8} autoComplete="off" autoCapitalize="characters" placeholder="e.g. K7M2QX" style={{ maxWidth: 120, textTransform: "uppercase" }} required />
                  <button className="btn btn-xs" type="submit">Open pass</button>
                </form>
                {playReceipts.length > 0 && (
                  <div className="alert alert-info">{playReceipts.length} QR payment receipt{playReceipts.length > 1 ? "s" : ""} to check: <Link href={`/venue/${id}?tab=payments`}>review under Payments</Link>.</div>
                )}
                {registered.length === 0 ? <p className="hint">Players who join with the QR code appear here.</p> : (
                  <ul className="op-queue">
                    {registered.map((p) => {
                      const due = playerDue(p, s);
                      return (
                        <li key={p.id}>
                          <span className="op-name">{p.name}<span className="hint"> · {SKILL[p.skill]}{p.rental_cents > 0 ? ` · rentals ${peso(p.rental_cents)}` : ""}{p.fee_cents === 0 && s.fee_cents > 0 ? " · free spot" : ""}{groupTag(p)}</span>{p.paid_online && <> <span className="badge badge-ok">paid online</span></>}{p.pay_method === "qr" && <> <span className="badge badge-ok">paid by QR</span></>}</span>
                          <form action={staffCheckIn} className="inline-form">
                            {hidden({ player_id: p.id })}
                            {due > 0 ? (
                              <>
                                <label className="hint" htmlFor={`cash-${p.id}`}>Cash received ₱</label>
                                <input id={`cash-${p.id}`} className="input" name="paid" inputMode="decimal" placeholder={String(due / 100)} required style={{ maxWidth: 90 }} />
                              </>
                            ) : <input type="hidden" name="paid" value="0" />}
                            <button className="btn btn-xs" type="submit">Check in</button>
                          </form>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
              <form action={staffWalkIn} className="app-card form-grid">
                <h3>Add a walk-in</h3>
                {hidden()}
                <div className="field"><label htmlFor="wk-name">Name</label><input id="wk-name" name="name" className="input" required /></div>
                <div className="field-row">
                  <div className="field"><label htmlFor="wk-skill">Level</label>
                    <select id="wk-skill" name="skill" className="select" defaultValue="intermediate"><option value="beginner">Beginner</option><option value="intermediate">Intermediate</option><option value="advanced">Expert</option></select>
                  </div>
                  <div className="field"><label htmlFor="wk-paid">Cash received (₱)</label><input id="wk-paid" name="paid" inputMode="decimal" className="input" placeholder={String(freeUsed < s.free_slots ? 0 : s.fee_cents / 100)} required={s.fee_cents > 0 && freeUsed >= s.free_slots} /></div>
                </div>
                <RentalFields items={rentals} />
                <button className="btn btn-sm" type="submit">Add to queue</button>
              </form>
              <section className="app-card">
                <h3>Players join here</h3>
                <p>Show the TV board, or share <strong>/play/{s.code}</strong>.</p>
              </section>
            </aside>
          </div>
        </div>
      </div>
    </main>
  );
}

function PlayerAction({ p, status, label, hidden }: { p: Player; status: string; label: string; hidden: (m?: Record<string, string>) => React.ReactNode }) {
  return (
    <form action={staffPlayerStatus}>
      {hidden({ player_id: p.id, status })}
      <button className="btn btn-xs btn-outline" type="submit">{label}</button>
    </form>
  );
}
