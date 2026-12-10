import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import QRCode from "qrcode";
import { AutoRefresh } from "@/components/portal/AutoRefresh";
import { Flash, PortalHeader, peso, when } from "@/components/portal/Portal";
import { formatDate, formatRange } from "@/lib/booking/time";
import { publicName } from "@/lib/openplay/queue";
import { q1 } from "@/lib/server/db";
import { MAX_GROUP, liveGames, playerDue, sessionByCode, sessionPlayers, type Player } from "@/lib/server/openplay";
import { getSession } from "@/lib/server/session";
import { addGroupFriends, joinOpenPlay, payOpenPlayFee, playerSelfStatus, uploadPlayReceipt } from "../../openplay/actions";
import { decrypt } from "@/lib/server/crypto";
import { checkoutPayments } from "@/lib/server/paymongo";
import { markOpenPlayPaid } from "@/lib/server/openplay";
import { RentalFields } from "@/components/portal/RentalFields";
import { venueRentals } from "@/lib/server/rentals";
import { skillFor } from "@/lib/server/skills";
import { LEVEL_LABEL } from "@/lib/openplay/rating";
import { qrReady, receiptsForPlayer, venueQr } from "@/lib/server/receipts";
import { ImageInput } from "@/components/portal/ImageInput";

export const metadata: Metadata = { title: "Join open play — Playbook", robots: { index: false } };
export const dynamic = "force-dynamic";

const STATUS_LABEL: Record<string, string> = { registered: "Not checked in", waiting: "In the queue", playing: "On court", resting: "Resting", left: "Left" };

function FriendRows({ count, start = 0 }: { count: number; start?: number }) {
  return (
    <>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="field-row friend-row">
          <div className="field"><label htmlFor={`fn-${i}`}>Friend {start + i + 1} name</label><input id={`fn-${i}`} name={`friend_name_${i}`} className="input" maxLength={60} autoComplete="off" placeholder="First name and last initial" /></div>
          <div className="field"><label htmlFor={`fs-${i}`}>Level</label>
            <select id={`fs-${i}`} name={`friend_skill_${i}`} className="select" defaultValue="intermediate">
              <option value="beginner">Beginner</option><option value="intermediate">Intermediate</option><option value="advanced">Expert</option>
            </select>
          </div>
        </div>
      ))}
    </>
  );
}

export default async function PlayPage({ params, searchParams }: { params: Promise<{ code: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { code } = await params;
  const sp = await searchParams;
  const s = await sessionByCode(code);
  if (!s) notFound();
  const [auth, venue, games] = await Promise.all([
    getSession(),
    q1<{ name: string; slug: string; place: string; secret: string | null }>("SELECT name, slug, place, paymongo_secret_enc AS secret FROM venue WHERE id=$1", [s.venue_id]),
    liveGames(s.id),
  ]);
  let players = await sessionPlayers(s.id);
  let me = auth ? players.find((p) => p.user_id === auth.user.id && p.status !== "left") : undefined;

  // Returning from PayMongo: record the payment right away (the webhook does the same, once).
  let paidNote: string | null = null;
  if (sp.paid && me?.checkout_session_id && venue?.secret) {
    try {
      const p = await checkoutPayments(decrypt(venue.secret), me.checkout_session_id);
      if (p.paidCents > 0 && (await markOpenPlayPaid(me.id, p.paidCents, p.paymentId, { checkoutId: me.checkout_session_id }))) {
        paidNote = "Paid. Show your check-in pass at the front desk when you arrive.";
        players = await sessionPlayers(s.id);
        me = players.find((x) => x.id === me!.id);
      }
    } catch (e) {
      console.error("open play payment check failed", e);
    }
  }
  const group: Player[] = me ? players.filter((p) => p.id === me!.id || p.leader_id === me!.id).filter((p) => p.id === me!.id || p.status !== "left") : [];
  const friends = group.filter((p) => p.id !== me?.id);
  const owing = group.filter((p) => p.status === "registered" && playerDue(p, s) > 0);
  const due = owing.reduce((n, p) => n + playerDue(p, s), 0);
  const onlineDue = owing.filter((p) => !p.paid_online).reduce((n, p) => n + playerDue(p, s), 0);
  const anyRegistered = group.some((p) => p.status === "registered");

  const [rentals, profile, qr, receipts] = await Promise.all([
    venueRentals(s.venue_id),
    auth ? skillFor(auth.user.id, s.sport) : Promise.resolve(null),
    venueQr(s.venue_id),
    me ? receiptsForPlayer(me.id) : Promise.resolve([]),
  ]);
  const pendingReceipt = receipts.find((r) => r.status === "pending");
  const rejected = !pendingReceipt ? receipts.find((r) => r.status === "rejected" && r.created_at > (receipts.find((x) => x.status === "approved")?.created_at ?? "")) : undefined;
  const base = process.env.BETTER_AUTH_URL || "https://playbook.databridgesol.space";
  const passSvg = me?.checkin_token && anyRegistered
    ? await QRCode.toString(`${base}/checkin/${me.checkin_token}`, { type: "svg", margin: 1, errorCorrectionLevel: "M", color: { dark: "#101713", light: "#ffffff" } })
    : null;

  const active = players.filter((p) => p.status !== "left");
  const waiting = players.filter((p) => p.status === "waiting");
  const posOf = (id: string) => waiting.findIndex((p) => p.id === id) + 1;
  const gameOf = (id: string) => games.find((g) => g.team_a.includes(id) || g.team_b.includes(id));
  const courtIds = [...new Set(group.map((p) => gameOf(p.id)?.resource_id).filter(Boolean))] as string[];
  const courtNames = new Map<string, string>();
  for (const c of courtIds) courtNames.set(c, (await q1<{ name: string }>("SELECT name FROM resource WHERE id=$1", [c]))?.name ?? "Court");
  const nameOf = (id: string) => publicName(players.find((p) => p.id === id)?.name ?? "");
  const freeCourts = s.court_ids.length - games.length;
  const ended = s.status === "ended" || s.status === "cancelled";
  const freeLeft = s.fee_cents > 0 && s.free_slots > 0
    ? Math.max(0, s.free_slots - players.filter((p) => p.fee_cents === 0 && !p.voided_at && (p.status !== "left" || p.checked_in_at)).length)
    : 0;
  const statusBtn = (st: string, label: string, playerId?: string, cls = "btn-outline") => (
    <form action={playerSelfStatus}>
      <input type="hidden" name="code" value={s.code} />
      <input type="hidden" name="status" value={st} />
      {playerId && <input type="hidden" name="player_id" value={playerId} />}
      <button className={`btn btn-xs ${cls}`} type="submit">{label}</button>
    </form>
  );
  const where = (p: Player) => {
    if (p.status === "waiting") {
      const pos = posOf(p.id);
      return `#${pos} in the queue${pos <= 4 && freeCourts > 0 ? " · up next, head to the courts" : ""}`;
    }
    if (p.status === "playing") {
      const g = gameOf(p.id);
      if (!g) return "On court";
      const mine = g.team_a.includes(p.id) ? g.team_a : g.team_b;
      const opp = g.team_a.includes(p.id) ? g.team_b : g.team_a;
      return `On ${courtNames.get(g.resource_id)} · with ${mine.filter((x) => x !== p.id).map(nameOf).join(", ") || "partner"} vs ${opp.map(nameOf).join(" & ")}`;
    }
    return STATUS_LABEL[p.status] ?? p.status;
  };
  const feeText = s.fee_cents
    ? `${peso(s.fee_cents)} per player${freeLeft > 0 ? ` · first ${s.free_slots} free (${freeLeft} free spot${freeLeft === 1 ? "" : "s"} left)` : s.free_slots > 0 ? ` · the ${s.free_slots} free spots are taken` : ""}`
    : "Free";

  return (
    <main id="main" className="app-shell">
      {s.status === "live" && me && <AutoRefresh seconds={10} />}
      <PortalHeader eyebrow={`${venue?.name ?? ""} · ${venue?.place ?? ""}`} title={s.title} actions={venue ? <Link href={`/venues/${venue.slug}#ask`} className="btn btn-xs btn-outline">Ask the venue</Link> : undefined} />
      <div className="app-body">
        <div className="container app-stack" style={{ maxWidth: 640 }}>
          <Flash ok={paidNote ?? sp.ok} error={sp.error} />
          <section className="app-card">
            <dl className="kv">
              <dt>When</dt><dd>{formatDate(s.date)}, {formatRange(s.start_min, s.end_min)}</dd>
              <dt>Fee</dt><dd>{feeText}</dd>
              <dt>Players</dt><dd>{active.length} / {s.max_players} · {s.court_ids.length} courts</dd>
              <dt>Status</dt><dd>{ended ? "Ended" : s.status === "live" ? `Live · ${waiting.length} waiting` : "Starts soon"}</dd>
            </dl>
          </section>

          {ended ? null : !auth ? (
            <section className="app-card">
              <h2>Join this session</h2>
              <p>Sign in or create a free account to join the queue. You can register friends too.</p>
              <Link className="btn" href={`/login?next=${encodeURIComponent(`/play/${s.code}`)}`}>Sign in to join</Link>
            </section>
          ) : !me ? (
            <form action={joinOpenPlay} className="app-card form-grid">
              <h2>Join this session</h2>
              <input type="hidden" name="code" value={s.code} />
              {profile ? (
                <>
                  <input type="hidden" name="skill" value={profile.level} />
                  <p>Your level: <strong>{LEVEL_LABEL[profile.level]}</strong> <span className="hint">({profile.wins} wins, {profile.losses} losses). It moves with your results.</span></p>
                </>
              ) : (
                <div className="field">
                  <label htmlFor="skill">Your level</label>
                  <select id="skill" name="skill" className="select" defaultValue="intermediate">
                    <option value="beginner">Beginner — learning the rules and the dink</option>
                    <option value="intermediate">Intermediate — consistent rallies, play the kitchen</option>
                    <option value="advanced">Expert — fast hands, competitive play</option>
                  </select>
                  <p className="hint">Saved to your profile. After your first games it follows your results.</p>
                </div>
              )}
              <details className="friends-box">
                <summary>Bringing friends? Register them with you (up to {MAX_GROUP - 1})</summary>
                <p className="hint">You run the group: you see where each friend is in the queue, put them on a break or take them out, and pay for everyone at once. Each friend takes a spot and pays the player fee.</p>
                <FriendRows count={MAX_GROUP - 1} />
                <p className="hint">Leave the extra rows empty. You can add friends later too.</p>
              </details>
              <RentalFields items={rentals} />
              <label className="check">
                <input type="checkbox" name="consent" required />
                <span>I agree to the <Link href="/terms">Terms</Link> and <Link href="/privacy">Privacy Policy</Link>, and to my name and my friends&apos; first names and last initials being shown on the venue&apos;s queue screen. My friends agreed to this.</span>
              </label>
              <button className="btn" type="submit">Join the queue</button>
            </form>
          ) : (
            <>
              {passSvg && (
                <section className="app-card pass-card">
                  <h2>Your check-in pass</h2>
                  <p>Show this at the front desk. The staff scan it to check in {friends.length ? `you and your ${friends.filter((f) => f.status === "registered").length} friend${friends.length > 1 ? "s" : ""}` : "you"}.</p>
                  <div className="pass-qr" role="img" aria-label="Check-in QR code" dangerouslySetInnerHTML={{ __html: passSvg }} />
                  <p className="pass-code">Code <strong>{me.checkin_code}</strong></p>
                  <p>{due > 0
                    ? <span className="badge badge-warn">{peso(due)} to pay{pendingReceipt ? " · receipt being checked" : " at the desk"}</span>
                    : <span className="badge badge-ok">{group.some((p) => p.paid_cents > 0) ? "Paid" : "Nothing to pay"}</span>}</p>
                  {rejected && <div className="alert alert-error">The venue couldn&apos;t accept your receipt: {rejected.reason}.</div>}
                  {pendingReceipt && <p className="hint">Receipt for {peso(pendingReceipt.amount_cents)} sent {when(pendingReceipt.created_at)}. The venue is checking it.</p>}
                  {onlineDue > 0 && !pendingReceipt && venue?.secret && (
                    <form action={payOpenPlayFee}><input type="hidden" name="code" value={s.code} /><button className="btn btn-sm" type="submit">Pay {peso(onlineDue)} now{owing.length > 1 ? ` for ${owing.length} players` : ""} · GCash, Maya, QR Ph, card</button></form>
                  )}
                  {due > 0 && !pendingReceipt && qrReady(qr) && (
                    <details className="qr-pay">
                      <summary>Pay {peso(due)} with the venue&apos;s QR and upload your receipt</summary>
                      <div className="qr-pay-body">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={`/api/venue/${s.venue_id}/qr`} alt={`Payment QR for ${venue?.name}`} className="qr-pay-img" width={220} height={220} />
                        <div><p><strong>{qr!.qr_pay_label}</strong></p><p className="hint">Pay exactly {peso(due)}, then upload the screenshot. The money goes straight to the venue.</p></div>
                      </div>
                      <form action={uploadPlayReceipt} className="form-grid">
                        <input type="hidden" name="code" value={s.code} />
                        <div className="field-row">
                          <div className="field"><label htmlFor="amount">Amount you paid (₱)</label><input id="amount" name="amount" inputMode="decimal" className="input" defaultValue={due / 100} required /></div>
                          <div className="field"><label htmlFor="reference">Reference number</label><input id="reference" name="reference" className="input" maxLength={60} /></div>
                        </div>
                        <ImageInput id="receipt" name="receipt" label="Payment screenshot" required hint="Only you and the venue can see it; it is deleted after 60 days." />
                        <button className="btn btn-sm" type="submit">Send receipt</button>
                      </form>
                    </details>
                  )}
                  <p className="hint">No payment, no play: everyone joins the queue once the desk checks the pass.</p>
                </section>
              )}

              <section className={`app-card op-me op-me-${me.status}`}>
                <h2>{friends.length ? "Your group" : me.status === "playing" ? "You're on court" : me.status === "waiting" ? "You're in the queue" : me.status === "resting" ? "You're resting" : "You're registered"}</h2>
                <ul className="group-list">
                  {group.map((p) => (
                    <li key={p.id} className={`group-row is-${p.status}`}>
                      <div>
                        <strong>{p.id === me!.id ? `${p.name} (you)` : p.name}</strong>
                        <span className="hint"> · {where(p)}{p.fee_cents === 0 && s.fee_cents > 0 ? " · free spot" : ""}</span>
                        {p.status === "playing" && <p className="op-big">{courtNames.get(gameOf(p.id)?.resource_id ?? "")}</p>}
                      </div>
                      <div className="chip-row">
                        {p.status === "waiting" && statusBtn("resting", "Break", p.id === me!.id ? undefined : p.id)}
                        {p.status === "resting" && statusBtn("waiting", "Back in", p.id === me!.id ? undefined : p.id, "")}
                        {(p.status === "waiting" || p.status === "resting" || p.status === "registered") && statusBtn("left", p.id === me!.id && friends.length ? "Leave (with friends not checked in)" : "Leave", p.id === me!.id ? undefined : p.id)}
                      </div>
                    </li>
                  ))}
                </ul>
                <p className="hint">Games played: {group.map((p) => `${publicName(p.name)} ${p.games_played}`).join(" · ")}</p>
              </section>

              {friends.filter((f) => f.status !== "left").length < MAX_GROUP - 1 && (
                <form action={addGroupFriends} className="app-card form-grid">
                  <h3>Add a friend</h3>
                  <input type="hidden" name="code" value={s.code} />
                  <FriendRows count={1} start={friends.length} />
                  <button className="btn btn-sm btn-outline" type="submit">Add to my group</button>
                </form>
              )}
            </>
          )}
          {venue && <p><Link href={`/venues/${venue.slug}`}>More at {venue.name} →</Link></p>}
        </div>
      </div>
    </main>
  );
}
