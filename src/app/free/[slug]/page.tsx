import Link from "next/link";
import { notFound } from "next/navigation";
import { cookies } from "next/headers";
import type { Metadata } from "next";
import QRCode from "qrcode";
import { AutoRefresh } from "@/components/portal/AutoRefresh";
import { Flash } from "@/components/portal/Portal";
import { publicName } from "@/lib/openplay/queue";
import { FC, closedReason, deviceHash, freeState, sweep, todayFreeSession, venueForFree } from "@/lib/server/freecourt";
import { cupOf, CUP } from "@/lib/server/freecup";
import { BracketView } from "@/components/tournament/BracketView";
import { doneFree, endCupFree, joinFree, leaveFree, passHostFree, removeFree, scoreCupFree, startCupFree } from "../actions";

export const metadata: Metadata = { title: "Free court — Playbook", robots: { index: false } };
export const dynamic = "force-dynamic";

const LEVEL: Record<string, string> = { beginner: "Beginner", intermediate: "Intermediate", advanced: "Advanced" };
const STAY: Record<number, string> = { 30: "30 minutes", 60: "1 hour", 120: "2 hours", 0: "Until closing" };

export default async function FreeCourt({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const v = await venueForFree(slug);
  if (!v || v.status !== "active") notFound();
  const why = await closedReason(v);
  const token = (await cookies()).get("pb_fc")?.value ?? "";
  const dev = /^[A-Za-z0-9_-]{24,64}$/.test(token) ? deviceHash(token) : null;
  let s = why ? null : await todayFreeSession(v.id);
  if (s) s = await sweep(s);
  const st = s ? await freeState(s) : { players: [], games: [], courts: [] };
  const mine = dev ? st.players.filter((p) => p.device_key === dev) : [];
  const byId = new Map(st.players.map((p) => [p.id, p]));
  const host = s?.host_player_id ? byId.get(s.host_player_id) : undefined;
  const iHost = !!host && mine.some((p) => p.id === host.id);
  const waiting = st.players.filter((p) => p.status === "waiting");
  const pos = (id: string) => waiting.findIndex((p) => p.id === id) + 1;
  const base = process.env.BETTER_AUTH_URL || "https://playbook.databridgesol.space";
  const link = `${base}/free/${v.slug}`;
  const qr = iHost ? await QRCode.toString(link, { type: "svg", margin: 1, color: { dark: "#101713", light: "#ffffff" } }) : "";
  const nm = (id: string) => { const p = byId.get(id); return p ? (mine.some((m) => m.id === id) ? `${p.name} (you)` : publicName(p.name)) : "—"; };
  const hidden = <input type="hidden" name="slug" value={v.slug} />;
  const started = st.players.length > 0;
  const cup = s ? await cupOf(s.id) : null;
  const cupLive = !!cup?.live;
  const cupCourts = cupLive ? cup!.t.cup_court_ids ?? [] : [];
  const cupPlayers = new Set(cupLive ? cup!.entries.flatMap((e) => e.player_ids ?? []) : []);
  const myIds = new Set(mine.map((m) => m.id));

  return (
    <main id="main" className="t-public fc on-light">
      {mine.length > 0 && <AutoRefresh seconds={10} />}
      <header>
        <p className="eyebrow"><Link href={`/venues/${v.slug}`}>{v.name}</Link> · free court</p>
        <h1>Free court</h1>
        <p className="hint">No booking, no sign-up. Join the line, play, tap <strong>Done</strong> when your game ends. The list clears at midnight.</p>
      </header>
      <Flash ok={sp.ok} error={sp.error} />

      {why ? <section className="app-card"><p>{why}</p></section> : (
        <>
          {mine.length > 0 && (
            <section className="app-card fc-me" aria-live="polite">
              {mine.map((p) => {
                const g = st.games.find((x) => x.team_a.includes(p.id) || x.team_b.includes(p.id));
                const court = g ? st.courts.find((c) => c.id === g.resource_id)?.name : null;
                return <p key={p.id} className="fc-status"><strong>{p.name}</strong>{p.id === host?.id ? " · host" : ""}: {g ? <>on <strong>{court}</strong> now</> : p.status === "waiting" ? <>#{pos(p.id)} in line</> : cupPlayers.has(p.id) ? <>in the cup</> : p.status}</p>;
              })}
              {iHost && (
                <div className="fc-host">
                  <div className="board-qr fc-qr" dangerouslySetInnerHTML={{ __html: qr }} />
                  <div>
                    <p style={{ margin: 0 }}><strong>You&apos;re the host.</strong> Show this QR to players at the court so they can join.</p>
                    <p className="hint" style={{ margin: "6px 0 0" }}>Or share: {link.replace(/^https?:\/\//, "")}</p>
                  </div>
                </div>
              )}
              <form action={leaveFree} className="chip-row" style={{ alignItems: "end" }}>
                {hidden}
                {iHost && st.players.some((p) => !mine.some((m) => m.id === p.id)) && (
                  <div className="field">
                    <label htmlFor="fc-next">Who hosts after you</label>
                    <select id="fc-next" name="next_host" className="select" defaultValue="">
                      <option value="">Longest here (automatic)</option>
                      {st.players.filter((p) => !mine.some((m) => m.id === p.id)).map((p) => <option key={p.id} value={p.id}>{publicName(p.name)}</option>)}
                    </select>
                  </div>
                )}
                <button className="btn btn-outline" type="submit">I&apos;m done for today (leave)</button>
              </form>
            </section>
          )}

          <section className="app-card" aria-labelledby="fc-courts">
            <h2 id="fc-courts">Courts</h2>
            <div className="fc-courts">
              {st.courts.length === 0 && <p className="hint">{started ? "" : "Nobody's here yet."}</p>}
              {(s ? st.courts : []).map((c) => {
                const g = st.games.find((x) => x.resource_id === c.id);
                const inGame = g && mine.some((m) => g.team_a.includes(m.id) || g.team_b.includes(m.id));
                const stuck = g && Date.now() - new Date(g.started_at).getTime() > FC.stuckMinutes * 60_000;
                return (
                  <div key={c.id} className={`board-court fc-court ${g ? "on" : ""}`}>
                    <h3>{c.name}{cupCourts.includes(c.id) && <span className="fc-cup-tag">Cup</span>}</h3>
                    {g ? (
                      <>
                        <p className="fc-team">{g.team_a.map(nm).join(" & ")}</p>
                        <p className="hint">vs</p>
                        <p className="fc-team">{g.team_b.map(nm).join(" & ")}</p>
                        {(inGame || iHost || (stuck && mine.length > 0)) && (
                          <form action={doneFree} className="fc-done">
                            {hidden}
                            <input type="hidden" name="game_id" value={g.id} />
                            <fieldset className="fc-score">
                              <legend className="hint">Score (optional)</legend>
                              <label className="sr-only" htmlFor={`fa-${g.id}`}>Score for {g.team_a.map(nm).join(" & ")}</label>
                              <input id={`fa-${g.id}`} name="score_a" className="input" inputMode="numeric" pattern="[0-9]{1,2}" />
                              <span aria-hidden="true">–</span>
                              <label className="sr-only" htmlFor={`fb-${g.id}`}>Score for {g.team_b.map(nm).join(" & ")}</label>
                              <input id={`fb-${g.id}`} name="score_b" className="input" inputMode="numeric" pattern="[0-9]{1,2}" />
                            </fieldset>
                            <button className="btn" type="submit">Done playing</button>
                          </form>
                        )}
                      </>
                    ) : cupCourts.includes(c.id) ? <p className="hint">Cup matches play here</p> : <p className="hint">{waiting.length ? "Waiting for 4 players" : "Free — join the line"}</p>}
                  </div>
                );
              })}
            </div>
          </section>

          <section className="app-card" aria-labelledby="fc-line">
            <h2 id="fc-line">In line ({waiting.length})</h2>
            {waiting.length === 0 ? <p className="hint">Nobody waiting.</p> : (
              <ol className="fc-list">
                {waiting.map((p) => (
                  <li key={p.id}>
                    <span>{nm(p.id)} <span className="hint">· {LEVEL[p.skill]}{p.id === host?.id ? " · host" : ""}</span></span>
                    {iHost && !mine.some((m) => m.id === p.id) && (
                      <span className="chip-row">
                        <form action={passHostFree}>{hidden}<input type="hidden" name="player_id" value={p.id} /><button className="btn btn-xs btn-ghost" type="submit">Make host</button></form>
                        <form action={removeFree}>{hidden}<input type="hidden" name="player_id" value={p.id} /><button className="btn btn-xs btn-ghost" type="submit" aria-label={`Remove ${publicName(p.name)}`}>Remove</button></form>
                      </span>
                    )}
                  </li>
                ))}
              </ol>
            )}
          </section>

          {cup && (
            <section className="app-card fc-cup" aria-labelledby="fc-cup">
              <h2 id="fc-cup">{cupLive ? "Quick cup" : "Last cup"} <span className="hint">· {cup.bracket.format === "single_elim" ? "Knockout" : "Round robin"}, {cup.t.team_size === 2 ? "doubles" : "singles"}</span></h2>
              {cupLive && <p className="hint">Playing on {st.courts.filter((c) => cupCourts.includes(c.id)).map((c) => c.name).join(", ")}. Players in a match enter its score; the winner moves on by itself.</p>}
              <BracketView
                bracket={cup.bracket}
                entries={cup.entries}
                matches={cup.matches}
                publicView
                scoreForm={cupLive ? (m, nameA, nameB) => {
                  const can = iHost || cup.entries.some((e) => (e.id === m.entry_a || e.id === m.entry_b) && (e.player_ids ?? []).some((id) => myIds.has(id)));
                  if (!can) return null;
                  return (
                    <form action={scoreCupFree} className="bk-form">
                      {hidden}
                      <input type="hidden" name="match_id" value={m.id} />
                      <label className="sr-only" htmlFor={`ca-${m.id}`}>Score for {nameA}</label>
                      <input id={`ca-${m.id}`} name="score_a" className="input" inputMode="numeric" pattern="[0-9]{1,2}" defaultValue={m.score_a ?? ""} required />
                      <span aria-hidden="true">–</span>
                      <label className="sr-only" htmlFor={`cb-${m.id}`}>Score for {nameB}</label>
                      <input id={`cb-${m.id}`} name="score_b" className="input" inputMode="numeric" pattern="[0-9]{1,2}" defaultValue={m.score_b ?? ""} required />
                      <button className="btn btn-xs" type="submit">Save</button>
                      {m.score_a != null && <button className="btn btn-xs btn-ghost" type="submit" name="clear" value="1" formNoValidate>Clear</button>}
                    </form>
                  );
                } : undefined}
              />
              <p className="hint">Share the bracket: <Link href={`/t/${cup.t.code}`}>{base.replace(/^https?:\/\//, "")}/t/{cup.t.code}</Link></p>
              {cupLive && iHost && (
                <form action={endCupFree}>
                  {hidden}
                  <button className="btn btn-outline" type="submit">End the cup (everyone back in line)</button>
                </form>
              )}
            </section>
          )}

          {iHost && !cupLive && waiting.length >= 2 && (
            <details className="app-card fc-cup-start">
              <summary><strong>Start a quick cup</strong> <span className="hint">· a mini tournament with players from the line</span></summary>
              <form action={startCupFree} className="form-grid" style={{ marginTop: 12 }}>
                {hidden}
                <fieldset className="fc-pick">
                  <legend>Who&apos;s playing (players in a game now can&apos;t be picked)</legend>
                  {waiting.map((p) => (
                    <label key={p.id} className="fc-check"><input type="checkbox" name="cup_player" value={p.id} defaultChecked /> {nm(p.id)} <span className="hint">· {LEVEL[p.skill]}</span></label>
                  ))}
                </fieldset>
                <div className="field-row">
                  <div className="field"><label htmlFor="cup-size">Play</label>
                    <select id="cup-size" name="team_size" className="select" defaultValue="2"><option value="2">Doubles</option><option value="1">Singles</option></select>
                  </div>
                  <div className="field"><label htmlFor="cup-pair">Doubles partners</label>
                    <select id="cup-pair" name="pairing" className="select" defaultValue="balanced"><option value="balanced">Balanced (strong + newer player)</option><option value="random">Random</option></select>
                  </div>
                  <div className="field"><label htmlFor="cup-format">Format</label>
                    <select id="cup-format" name="format" className="select" defaultValue="single_elim">
                      <option value="single_elim">Knockout (up to {CUP.maxEntries.single_elim})</option>
                      <option value="round_robin">Round robin (up to {CUP.maxEntries.round_robin})</option>
                    </select>
                  </div>
                  <div className="field"><label htmlFor="cup-courts">Courts for the cup</label>
                    <select id="cup-courts" name="courts" className="select" defaultValue={String(Math.max(1, st.courts.length - 1))}>
                      {st.courts.map((_, i) => <option key={i} value={i + 1}>{i + 1}{i + 1 === st.courts.length && st.courts.length > 1 ? " (all)" : ""}</option>)}
                    </select>
                  </div>
                </div>
                <p className="hint">The draw is random. Players not in the cup keep rotating on the other courts; if 4 or more of them are waiting, the cup always leaves them a court. If someone in the cup leaves, their opponent goes through (walkover). When you end the cup, its players go back to the end of the line.</p>
                <button className="btn" type="submit">Start the cup</button>
              </form>
            </details>
          )}

          {mine.length === 0 && (
            <form action={joinFree} className="app-card form-grid">
              <h2>{started ? "Join the line" : "Start the free court"}</h2>
              {!started && <p className="hint">You&apos;re first! You&apos;ll be the host: your phone shows the QR for others to join. When you leave, you can pass it on (or it goes to whoever has been here longest).</p>}
              {hidden}
              <div className="field-row">
                <div className="field"><label htmlFor="fc-name">Your name</label><input id="fc-name" name="name" className="input" maxLength={40} autoComplete="given-name" required /></div>
                <div className="field"><label htmlFor="fc-skill">Level</label>
                  <select id="fc-skill" name="skill" className="select" defaultValue="intermediate">{Object.entries(LEVEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
                </div>
                <div className="field"><label htmlFor="fc-stay">How long you&apos;ll play</label>
                  <select id="fc-stay" name="stay" className="select" defaultValue="60">{FC.stays.map((m) => <option key={m} value={m}>{STAY[m]}</option>)}</select>
                </div>
              </div>
              <details>
                <summary>Add friends without a phone (up to {FC.groupMax - 1})</summary>
                {Array.from({ length: FC.groupMax - 1 }, (_, i) => (
                  <div key={i} className="field-row" style={{ marginTop: 8 }}>
                    <div className="field"><label htmlFor={`fc-f${i}`}>Friend {i + 1}</label><input id={`fc-f${i}`} name={`friend_name_${i}`} className="input" maxLength={40} /></div>
                    <div className="field"><label htmlFor={`fc-fs${i}`}>Level</label>
                      <select id={`fc-fs${i}`} name={`friend_skill_${i}`} className="select" defaultValue="intermediate">{Object.entries(LEVEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
                    </div>
                  </div>
                ))}
              </details>
              <button className="btn" type="submit">{started ? "Join the line" : "Start the free court"}</button>
              <p className="hint">Only your first name and last initial show to others. Everything is deleted at midnight.</p>
            </form>
          )}
        </>
      )}
    </main>
  );
}
