import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { AutoRefresh } from "@/components/portal/AutoRefresh";
import { Flash, PortalHeader, peso } from "@/components/portal/Portal";
import { formatDate, formatRange } from "@/lib/booking/time";
import { publicName } from "@/lib/openplay/queue";
import { q1 } from "@/lib/server/db";
import { liveGames, sessionByCode, sessionPlayers } from "@/lib/server/openplay";
import { getSession } from "@/lib/server/session";
import { joinOpenPlay, payOpenPlayFee, playerSelfStatus } from "../../openplay/actions";
import { decrypt } from "@/lib/server/crypto";
import { checkoutPayments } from "@/lib/server/paymongo";
import { markOpenPlayPaid } from "@/lib/server/openplay";
import { RentalFields } from "@/components/portal/RentalFields";
import { venueRentals } from "@/lib/server/rentals";
import { skillFor } from "@/lib/server/skills";
import { LEVEL_LABEL } from "@/lib/openplay/rating";

export const metadata: Metadata = { title: "Join open play — Playbook", robots: { index: false } };
export const dynamic = "force-dynamic";

export default async function PlayPage({ params, searchParams }: { params: Promise<{ code: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { code } = await params;
  const sp = await searchParams;
  const s = await sessionByCode(code);
  if (!s) notFound();
  const [auth, venue, players, games] = await Promise.all([
    getSession(),
    q1<{ name: string; slug: string; place: string }>("SELECT name, slug, place FROM venue WHERE id=$1", [s.venue_id]),
    sessionPlayers(s.id),
    liveGames(s.id),
  ]);
  let me = auth ? players.find((p) => p.user_id === auth.user.id && p.status !== "left") : undefined;
  const venuePay = await q1<{ secret: string | null }>("SELECT paymongo_secret_enc AS secret FROM venue WHERE id=$1", [s.venue_id]);
  const extra = me ? await q1<{ checkout_session_id: string | null; paid_online: boolean }>("SELECT checkout_session_id, paid_online FROM open_play_player WHERE id=$1", [me.id]) : null;
  let paidNote: string | null = null;
  if (sp.paid && me && extra?.checkout_session_id && !extra.paid_online && venuePay?.secret) {
    try {
      const p = await checkoutPayments(decrypt(venuePay.secret), extra.checkout_session_id);
      if (p.paidCents > 0 && (await markOpenPlayPaid(me.id, p.paidCents, p.paymentId))) {
        paidNote = "Fee paid. Just check in at the front desk when you arrive.";
        me = { ...me, paid_cents: me.paid_cents + p.paidCents };
      }
    } catch (e) {
      console.error("open play payment check failed", e);
    }
  }
  const paidOnline = !!extra?.paid_online || !!paidNote;
  const [rentals, profile] = await Promise.all([venueRentals(s.venue_id), auth ? skillFor(auth.user.id, s.sport) : Promise.resolve(null)]);
  const due = me ? Math.max(0, s.fee_cents + me.rental_cents - me.paid_cents) : 0;
  const waiting = players.filter((p) => p.status === "waiting");
  const pos = me ? waiting.findIndex((p) => p.id === me.id) + 1 : 0;
  const myGame = me ? games.find((g) => g.team_a.includes(me.id) || g.team_b.includes(me.id)) : undefined;
  const court = myGame ? await q1<{ name: string }>("SELECT name FROM resource WHERE id=$1", [myGame.resource_id]) : null;
  const nameOf = (id: string) => publicName(players.find((p) => p.id === id)?.name ?? "");
  const mates = myGame && me ? (myGame.team_a.includes(me.id) ? myGame.team_a : myGame.team_b).filter((x) => x !== me.id).map(nameOf) : [];
  const opps = myGame && me ? (myGame.team_a.includes(me.id) ? myGame.team_b : myGame.team_a).map(nameOf) : [];
  const freeCourts = s.court_ids.length - games.length;
  const ended = s.status === "ended" || s.status === "cancelled";
  const status = (st: string, label: string, cls = "btn-outline") => (
    <form action={playerSelfStatus}><input type="hidden" name="code" value={s.code} /><input type="hidden" name="status" value={st} /><button className={`btn btn-sm ${cls}`} type="submit">{label}</button></form>
  );

  return (
    <main id="main" className="app-shell">
      {s.status === "live" && me && <AutoRefresh seconds={10} />}
      <PortalHeader eyebrow={`${venue?.name ?? ""} · ${venue?.place ?? ""}`} title={s.title} />
      <div className="app-body">
        <div className="container app-stack" style={{ maxWidth: 640 }}>
          <Flash ok={paidNote ?? sp.ok} error={sp.error} />
          <section className="app-card">
            <dl className="kv">
              <dt>When</dt><dd>{formatDate(s.date)}, {formatRange(s.start_min, s.end_min)}</dd>
              <dt>Fee</dt><dd>{s.fee_cents ? `${peso(s.fee_cents)} per player${venuePay?.secret ? ", pay online or at the front desk" : ", paid at the front desk"}` : "Free"}</dd>
              <dt>Players</dt><dd>{players.filter((p) => p.status !== "left").length} / {s.max_players} · {s.court_ids.length} courts</dd>
              <dt>Status</dt><dd>{ended ? "Ended" : s.status === "live" ? `Live · ${waiting.length} waiting` : "Starts soon"}</dd>
            </dl>
          </section>

          {ended ? null : !auth ? (
            <section className="app-card">
              <h2>Join this session</h2>
              <p>Sign in or create a free account to join the queue.</p>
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
              <RentalFields items={rentals} />
              <label className="check">
                <input type="checkbox" name="consent" required />
                <span>I agree to the <Link href="/terms">Terms</Link> and <Link href="/privacy">Privacy Policy</Link>, and to my first name and last initial being shown on the venue&apos;s queue screen.</span>
              </label>
              <button className="btn" type="submit">Join the queue</button>
            </form>
          ) : (
            <section className={`app-card op-me op-me-${me.status}`}>
              {me.status === "registered" && (<><h2>You&apos;re registered</h2><p>Show this screen at the front desk to check in{due > 0 ? ` and pay ${peso(due)}` : ""}. No payment, no play: you join the queue once it is recorded.</p><p className="op-big">{me.name}</p></>)}
              {me.status === "waiting" && (<><h2>You&apos;re in the queue</h2><p className="op-big">#{pos}</p><p>{pos <= 4 && freeCourts > 0 ? "You're up next — head to the courts." : pos <= 4 ? "You're in the next group. Stay close to the courts." : `${pos - 1} players ahead of you.`}</p></>)}
              {me.status === "playing" && myGame && (<><h2>You&apos;re on {court?.name}</h2><p className="op-big">{court?.name}</p><p>With {mates.join(", ") || "your partner"} · vs {opps.join(" & ")}</p></>)}
              {me.status === "resting" && (<><h2>You&apos;re resting</h2><p>Jump back in whenever you&apos;re ready. You&apos;ll go to the end of the queue.</p></>)}
              {paidOnline ? <p><span className="badge badge-ok">Paid online</span></p> : due > 0 && me.status === "registered" && venuePay?.secret && (
                <form action={payOpenPlayFee}><input type="hidden" name="code" value={s.code} /><button className="btn btn-sm" type="submit">Pay {peso(due)} now · GCash, Maya, QR Ph, card</button></form>
              )}
              <p className="hint">Games played: {me.games_played}</p>
              <div className="chip-row">
                {me.status === "waiting" && status("resting", "Take a break")}
                {me.status === "resting" && status("waiting", "Back in the queue", "")}
                {(me.status === "waiting" || me.status === "resting" || me.status === "registered") && status("left", "Leave session")}
              </div>
            </section>
          )}
          {venue && <p><Link href={`/venues/${venue.slug}`}>More at {venue.name} →</Link></p>}
        </div>
      </div>
    </main>
  );
}
