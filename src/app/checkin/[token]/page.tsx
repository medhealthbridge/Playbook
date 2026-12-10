import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import type { Metadata } from "next";
import { Flash, PortalHeader, peso } from "@/components/portal/Portal";
import { formatDate, formatRange } from "@/lib/booking/time";
import { q1 } from "@/lib/server/db";
import { groupOf, playerByToken, playerDue, sessionById } from "@/lib/server/openplay";
import { pendingReceipts } from "@/lib/server/receipts";
import { getSession, isPlatformAdmin, venueRole } from "@/lib/server/session";
import { checkInPass } from "../../openplay/actions";

export const metadata: Metadata = { title: "Check-in pass — Playbook", robots: { index: false } };
export const dynamic = "force-dynamic";

const SKILL: Record<string, string> = { beginner: "Beginner", intermediate: "Intermediate", advanced: "Expert" };
const STATUS: Record<string, [string, string]> = {
  registered: ["Not checked in", "badge-warn"], waiting: ["In the queue", "badge-ok"], playing: ["On court", "badge-ok"], resting: ["Resting", "badge-muted"], left: ["Left", "badge-muted"],
};

// Opened by the venue's staff when they scan a player's pass with their phone camera. Players and other venues see nothing.
export default async function CheckinPass({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { token } = await params;
  const sp = await searchParams;
  const auth = await getSession();
  if (!auth) redirect(`/login?next=${encodeURIComponent(`/checkin/${token}`)}`);
  const leader = await playerByToken(token);
  if (!leader) notFound();
  const s = await sessionById(leader.session_id);
  if (!s) notFound();
  if (!isPlatformAdmin(auth.user) && !(await venueRole(auth.user.id, s.venue_id))) notFound();
  const [group, venue, receipts] = await Promise.all([
    groupOf(leader.id),
    q1<{ name: string }>("SELECT name FROM venue WHERE id=$1", [s.venue_id]),
    pendingReceipts(s.venue_id),
  ]);
  const members = group.filter((p) => p.status !== "left" || p.checked_in_at);
  const todo = members.filter((p) => p.status === "registered");
  const due = todo.reduce((n, p) => n + playerDue(p, s), 0);
  const receipt = receipts.find((r) => r.open_play_player_id === leader.id);
  const sessionOver = s.status === "ended" || s.status === "cancelled";

  return (
    <main id="main" className="app-shell">
      <PortalHeader eyebrow={`${venue?.name ?? ""} · check-in pass ${leader.checkin_code ?? ""}`} title={leader.name} actions={<Link href={`/venue/${s.venue_id}/openplay/${s.id}`} className="btn btn-xs btn-ghost">Session console</Link>} />
      <div className="app-body">
        <div className="container app-stack" style={{ maxWidth: 640 }}>
          <Flash ok={sp.ok} error={sp.error} />
          <section className="app-card">
            <p><strong>{s.title}</strong> · {formatDate(s.date)}, {formatRange(s.start_min, s.end_min)}</p>
            <ul className="group-list">
              {members.map((p) => {
                const [label, cls] = STATUS[p.status] ?? [p.status, "badge-muted"];
                const owe = p.status === "registered" ? playerDue(p, s) : 0;
                return (
                  <li key={p.id} className="group-row">
                    <div><strong>{p.name}</strong>{p.id === leader.id && <span className="hint"> · registered the group</span>}<br /><span className="hint">{SKILL[p.skill]}{p.rental_cents > 0 ? ` · rentals ${peso(p.rental_cents)}` : ""}{p.fee_cents === 0 && s.fee_cents > 0 ? " · free spot" : ""}</span></div>
                    <div className="chip-row">
                      <span className={`badge ${cls}`}>{label}</span>
                      {p.status === "registered" && (owe > 0 ? <span className="badge badge-warn">{peso(owe)} due</span> : <span className="badge badge-ok">{p.pay_method === "qr" ? "Paid by QR" : p.paid_online ? "Paid online" : "Nothing due"}</span>)}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
          {sessionOver ? <div className="alert alert-info">This session has {s.status}.</div> : todo.length === 0 ? (
            <div className="alert alert-ok">Everyone on this pass is checked in.</div>
          ) : (
            <form action={checkInPass} className="app-card form-grid">
              <h2>Check in {todo.length === 1 ? todo[0].name : `${todo.length} players`}</h2>
              <input type="hidden" name="token" value={token} />
              {receipt && <div className="alert alert-info">They sent a QR receipt for {peso(receipt.amount_cents)} that hasn&apos;t been checked yet. <Link href={`/venue/${s.venue_id}?tab=payments`}>Review it</Link> first, or take cash now.</div>}
              {due > 0 ? (
                <div className="field">
                  <label htmlFor="paid">Cash received for the group (₱)</label>
                  <input id="paid" name="paid" inputMode="decimal" className="input" placeholder={String(due / 100)} required style={{ maxWidth: 160 }} />
                  <p className="hint">{peso(due)} is due. No payment, no play.</p>
                </div>
              ) : <input type="hidden" name="paid" value="0" />}
              <p className="hint">Check that the people in front of you match the names above.</p>
              <button className="btn" type="submit">Check in and add to the queue</button>
            </form>
          )}
        </div>
      </div>
    </main>
  );
}
