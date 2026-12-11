import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { CourtFields } from "@/components/portal/CourtFields";
import { Flash, PortalHeader, VenueStatus, peso, when } from "@/components/portal/Portal";
import { SPORTS } from "@/content/sports";
import { q, q1 } from "@/lib/server/db";
import { requireVenueRole } from "@/lib/server/session";
import { addRental, blockPlayer, cancelSeries, createSeries, setPlayerLevel, updateRental, addBlock, addCourt, addMember, checkIn, connectPaymongo, disconnectPaymongo, markNoShow, removeBlock, removeMember, setPayAtVenue, updateCourt, updateVenue, walkIn } from "../actions";
import { addDays, formatDate, formatRange, formatTime, manilaToday } from "@/lib/booking/time";
import { hmToMin, periodRange, weekRange, type CutRule } from "@/lib/booking/engine";
import { blocksOn, expireHolds, venueBookingsOn, venueById as getVenue } from "@/lib/server/bookings";
import { addCredit, billingSettings, creditLedger, cutSettings, pauseState, platformPaymongo, unbilledUsage, usageFor, venueBilling, venuePaused } from "@/lib/server/billing";
import { decrypt } from "@/lib/server/crypto";
import { checkoutPayments } from "@/lib/server/paymongo";
import { venueRentals } from "@/lib/server/rentals";
import { LEVEL_LABEL } from "@/lib/openplay/rating";
import { PaymentBell } from "@/components/portal/PaymentBell";
import { venueSessions } from "@/lib/server/openplay";
import { createOpenPlay } from "../../openplay/actions";
import { addFreeDay, removeFreeDay, reviewReceipt, saveQrPay, topUpCredit } from "../actions";
import { pendingReceipts, venueQr } from "@/lib/server/receipts";
import { ImageInput } from "@/components/portal/ImageInput";
import { creditBalance } from "@/lib/server/billing";
import { deleteAnnouncement, deleteOwnQuestion, postAnnouncement, saveOwnQuestion, saveQuickAnswer, unblockInquirySender } from "../../messages/actions";
import { FAQ_GROUPS, FAQ_TOPICS } from "@/content/venue-faq";
import { askStats, autoAnswer, blockedSenders, bookingThreadsWaiting, unansweredQuestions, unreadForVenue, venueFaqs, venueInbox } from "@/lib/server/chat";
import { QuickAnswerField } from "@/components/portal/QuickAnswerField";
import { venueTournaments } from "@/lib/server/tournament";
import { newTournament } from "../../tournament/actions";
import { clearFree, toggleFreeCourt } from "../../free/actions";

export const metadata: Metadata = { title: "Venue dashboard — Playbook", robots: { index: false } };
export const dynamic = "force-dynamic";

type Venue = {
  id: string; name: string; place: string; address: string; phone: string | null; description: string | null; status: string; status_reason: string | null;
  plan: string; trial_ends_at: string | null; open_time: string; close_time: string; deposit_percent: number; free_cancel_hours: number; created_at: string;
};
type Court = { id: string; name: string; kind: string; sports: string[]; indoor: boolean; hourly_rate_cents: number; active: boolean };
const sportName = (id: string) => SPORTS.find((s) => s.id === id)?.name ?? id;
const ROLE: Record<string, string> = { owner: "Owner", manager: "Manager", staff: "Facilitator" };
const cutText = (r: CutRule) => (r.mode === "fixed" ? peso(r.value) : `${r.value}%${r.min_cents ? ` (at least ${peso(r.min_cents)})` : ""}`);

export default async function VenueDashboard({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params;
  const sp = await searchParams;
  const { role } = await requireVenueRole(id, "staff");
  const venue = await q1<Venue>(
    "SELECT id, name, place, address, phone, description, status, status_reason, plan, trial_ends_at, to_char(open_time,'HH24:MI') AS open_time, to_char(close_time,'HH24:MI') AS close_time, deposit_percent, free_cancel_hours, created_at FROM venue WHERE id = $1",
    [id],
  );
  if (!venue) notFound();
  const tab = ["overview", "calendar", "recurring", "openplay", "tournaments", "players", "messages", "answers", "announcements", "courts", "staff", "payments", "billing", "settings"].includes(sp.tab ?? "") ? sp.tab! : "overview";
  const canManage = role === "owner" || role === "manager";
  const unread = await unreadForVenue(id);
  const pendingCount = canManage ? (await q1<{ n: number }>("SELECT count(*)::int AS n FROM payment_receipt WHERE venue_id=$1 AND status='pending'", [id]))!.n : 0;
  const tabs = [
    { key: "overview", label: "Overview", href: `/venue/${id}` },
    { key: "calendar", label: "Calendar", href: `/venue/${id}?tab=calendar` },
    { key: "recurring", label: "Recurring", href: `/venue/${id}?tab=recurring` },
    { key: "openplay", label: "Open play", href: `/venue/${id}?tab=openplay` },
    { key: "tournaments", label: "Tournaments", href: `/venue/${id}?tab=tournaments` },
    { key: "players", label: "Players", href: `/venue/${id}?tab=players` },
    { key: "messages", label: unread ? `Messages (${unread})` : "Messages", href: `/venue/${id}?tab=messages` },
    ...(canManage ? [{ key: "answers", label: "Quick answers", href: `/venue/${id}?tab=answers` }] : []),
    ...(canManage ? [{ key: "announcements", label: "News", href: `/venue/${id}?tab=announcements` }] : []),
    { key: "courts", label: "Courts", href: `/venue/${id}?tab=courts` },
    ...(canManage ? [{ key: "staff", label: "Staff", href: `/venue/${id}?tab=staff` }] : []),
    ...(canManage ? [{ key: "payments", label: pendingCount ? `Payments (${pendingCount})` : "Payments", href: `/venue/${id}?tab=payments` }] : []),
    ...(role === "owner" ? [{ key: "billing", label: "Statements", href: `/venue/${id}?tab=billing` }] : []),
    ...(canManage ? [{ key: "settings", label: "Settings", href: `/venue/${id}?tab=settings` }] : []),
  ];

  return (
    <main id="main" className="app-shell">
      <PortalHeader
        eyebrow={`${venue.place} · ${role}`}
        title={venue.name}
        actions={<><VenueStatus status={venue.status} /><Link href="/venue" className="btn btn-xs btn-ghost">All venues</Link></>}
        tabs={tabs}
        active={tab}
      />
      <div className="app-body">
        <div className="container app-stack">
          <Flash ok={sp.ok} error={sp.error} />
          <PaymentBell venueId={id} />
          {tab === "overview" && <Overview venue={venue} />}
          {tab === "calendar" && <Calendar venueId={id} date={/^\d{4}-\d{2}-\d{2}$/.test(sp.date ?? "") ? sp.date! : manilaToday()} canManage={canManage} />}
          {tab === "recurring" && <RecurringTab venueId={id} canManage={canManage} />}
          {tab === "openplay" && <OpenPlayTab venueId={id} canManage={canManage} />}
          {tab === "tournaments" && <TournamentsTab venueId={id} canManage={canManage} sport="pickleball" />}
          {tab === "players" && <PlayersTab venueId={id} isOwner={role === "owner"} />}
          {tab === "messages" && <MessagesTab venueId={id} canManage={canManage} done={sp.view === "done"} />}
          {tab === "answers" && canManage && <QuickAnswersTab venueId={id} />}
          {tab === "announcements" && canManage && <Announcements venueId={id} />}
          {tab === "courts" && <><Courts venueId={id} canManage={canManage} /><FreeDays venueId={id} canManage={canManage} /><Rentals venueId={id} canManage={canManage} /></>}
          {tab === "payments" && canManage && <Payments venueId={id} isOwner={role === "owner"} />}
          {tab === "billing" && role === "owner" && <BillingTab venue={venue} topup={sp.topup === "1"} />}
          {tab === "staff" && canManage && <Staff venueId={id} isOwner={role === "owner"} />}
          {tab === "settings" && canManage && <Settings venue={venue} />}
        </div>
      </div>
    </main>
  );
}

async function Overview({ venue }: { venue: Venue }) {
  const [stats] = await q<{ courts: number; today: number; upcoming: number; fees: number }>(
    `SELECT (SELECT count(*)::int FROM resource WHERE venue_id=$1 AND active) AS courts,
            (SELECT count(*)::int FROM booking WHERE venue_id=$1 AND date=(now() AT TIME ZONE 'Asia/Manila')::date AND status IN ('held','confirmed')) AS today,
            (SELECT count(*)::int FROM booking WHERE venue_id=$1 AND date>(now() AT TIME ZONE 'Asia/Manila')::date AND status IN ('held','confirmed')) AS upcoming,
            0 AS fees`,
    [venue.id],
  );
  const wk = weekRange(manilaToday());
  const [usage, paused] = await Promise.all([usageFor(venue.id, wk.start, wk.end), venuePaused(venue.id)]);
  return (
    <>
      {paused && <div className="alert alert-error">New bookings and check-ins are paused because a Playbook statement is past due. <Link href={`/venue/${venue.id}?tab=billing`}>Open Statements</Link> to pay it.</div>}
      {venue.status === "pending" && <div className="alert alert-info">Your venue is under review. We check the business details and courts, then email you when it&apos;s live. Players can&apos;t see it yet.</div>}
      {venue.status === "rejected" && <div className="alert alert-error">Not approved{venue.status_reason ? `: ${venue.status_reason}` : "."} Update your details and contact support to request another review.</div>}
      {venue.status === "suspended" && <div className="alert alert-error">Suspended{venue.status_reason ? `: ${venue.status_reason}` : "."} New bookings are paused. Contact support.</div>}
      <div className="stat-row">
        <div className="stat"><b>{stats.courts}</b><span>Active courts</span></div>
        <div className="stat"><b>{stats.today}</b><span>Bookings today</span></div>
        <div className="stat"><b>{stats.upcoming}</b><span>Upcoming bookings</span></div>
        <div className="stat"><b>{peso(usage.total)}</b><span>Playbook cut this week so far</span></div>
      </div>
      <div className="app-grid">
        <section className="app-card">
          <h2>Next steps</h2>
          <ul className="plain-list">
            <li>{venue.status === "active" ? "✓" : "•"} Venue approved by Playbook</li>
            <li>{venue.status === "active" ? "✓" : "•"} Players can find you at <Link href="/venues">playbook / venues</Link> once live</li>
            <li>• <Link href={`/venue/${venue.id}?tab=payments`}>Connect PayMongo</Link> so players can pay you online (optional; pay-at-venue works without it)</li>
            <li>• Use the <Link href={`/venue/${venue.id}?tab=calendar`}>calendar</Link> for walk-ins, check-ins and maintenance blocks</li>
          </ul>
        </section>
        <aside className="app-card">
          <h3>Listing</h3>
          <dl className="kv">
            <dt>Cost</dt><dd>Free. Playbook keeps a cut per player or booking.</dd>
            <dt>Listed</dt><dd>{when(venue.created_at)}</dd>
          </dl>
        </aside>
      </div>
    </>
  );
}

async function Courts({ venueId, canManage }: { venueId: string; canManage: boolean }) {
  const courts = await q<Court & { free_play: boolean }>("SELECT id, name, kind, sports, indoor, hourly_rate_cents, active, free_play FROM resource WHERE venue_id=$1 ORDER BY sort, created_at", [venueId]);
  const slug = (await q1<{ slug: string }>("SELECT slug FROM venue WHERE id=$1", [venueId]))?.slug;
  const anyFree = courts.some((c) => c.free_play && c.active);
  return (
    <section className="app-card">
      <h2>Courts, tables and pitches</h2>
      <div className="table-wrap">
        <table className="data-table">
          <thead><tr><th scope="col">Name</th><th scope="col">Sport</th><th scope="col">Type</th><th scope="col">Rate / hour</th><th scope="col">Free court</th>{canManage && <th scope="col">Edit</th>}</tr></thead>
          <tbody>
            {courts.map((c) => (
              <tr key={c.id}>
                <td><strong>{c.name}</strong>{!c.active && <> <span className="badge badge-muted">Inactive</span></>}</td>
                <td>{c.sports.map(sportName).join(", ")}</td>
                <td>{c.kind} · {c.indoor ? "indoor" : "outdoor"}</td>
                <td>{c.hourly_rate_cents > 0 ? peso(c.hourly_rate_cents) : <span className="badge badge-lime">Free</span>}</td>
                <td>
                  {c.free_play ? <span className="badge badge-ok">Free court · no booking</span> : <span className="hint">Bookable</span>}
                  {canManage && (
                    <form action={toggleFreeCourt} style={{ marginTop: 6 }}>
                      <input type="hidden" name="venue_id" value={venueId} />
                      <input type="hidden" name="resource_id" value={c.id} />
                      <input type="hidden" name="on" value={c.free_play ? "0" : "1"} />
                      <button className="btn btn-xs btn-outline" type="submit">{c.free_play ? "Make bookable" : "Make free court"}</button>
                    </form>
                  )}
                </td>
                {canManage && (
                  <td>
                    <form action={updateCourt} className="inline-form">
                      <input type="hidden" name="venue_id" value={venueId} />
                      <input type="hidden" name="id" value={c.id} />
                      <input className="input" name="rate" defaultValue={c.hourly_rate_cents / 100} inputMode="decimal" aria-label={`${c.name} hourly rate`} />
                      <select className="select" name="active" defaultValue={c.active ? "1" : "0"} aria-label={`${c.name} status`}>
                        <option value="1">Active</option>
                        <option value="0">Inactive</option>
                      </select>
                      <button className="btn btn-xs" type="submit">Save</button>
                    </form>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {anyFree && (
        <div className="form-section">
          <h3>Free court</h3>
          <p className="hint">Players run it themselves: the first to arrive opens <a href={`/free/${slug}`} target="_blank" rel="noreferrer">/free/{slug}</a> (also linked from your venue page) and becomes the host; others scan the host&apos;s QR. Names clear at midnight. Free courts can&apos;t be booked.</p>
          {canManage && (
            <form action={clearFree} className="chip-row" style={{ alignItems: "center" }}>
              <input type="hidden" name="venue_id" value={venueId} />
              <label className="check"><input type="checkbox" name="confirm" value="1" /> Remove everyone from today&apos;s free court queue</label>
              <button className="btn btn-xs btn-ghost" type="submit">Clear the queue</button>
            </form>
          )}
        </div>
      )}
      {canManage && (
        <form action={addCourt} className="form-section">
          <h3>Add a court</h3>
          <input type="hidden" name="venue_id" value={venueId} />
          <CourtFields i={0} required />
          <button className="btn btn-sm" type="submit">Add</button>
        </form>
      )}
    </section>
  );
}

async function FreeDays({ venueId, canManage }: { venueId: string; canManage: boolean }) {
  const [days, courts] = await Promise.all([
    q<{ id: string; date: string; resource_ids: string[] | null; note: string | null }>(
      "SELECT id, to_char(date,'YYYY-MM-DD') AS date, resource_ids, note FROM venue_free_day WHERE venue_id=$1 AND date >= (now() AT TIME ZONE 'Asia/Manila')::date ORDER BY date LIMIT 60",
      [venueId],
    ),
    q<{ id: string; name: string }>("SELECT id, name FROM resource WHERE venue_id=$1 AND active ORDER BY sort, created_at", [venueId]),
  ]);
  const courtName = (id: string) => courts.find((c) => c.id === id)?.name ?? "court";
  return (
    <section className="app-card">
      <h2>Free play days</h2>
      <p className="hint">Make a day free, for a promo or a community day. New bookings on that day are ₱0 and Playbook takes no cut. A court with a ₱0 rate is always free. For free open play, set the fee to 0 or make the first players free when you create the session.</p>
      {days.length === 0 ? <p className="hint">No free days coming up.</p> : (
        <ul className="plain-list">
          {days.map((d) => (
            <li key={d.id} className="inline-form">
              <strong>{formatDate(d.date)}</strong>
              <span>{d.resource_ids ? d.resource_ids.map(courtName).join(", ") : "All courts"}{d.note ? ` · ${d.note}` : ""}</span>
              {canManage && (
                <form action={removeFreeDay}><input type="hidden" name="venue_id" value={venueId} /><input type="hidden" name="id" value={d.id} /><button className="btn btn-xs btn-outline" type="submit">Remove</button></form>
              )}
            </li>
          ))}
        </ul>
      )}
      {canManage && (
        <form action={addFreeDay} className="form-section form-grid">
          <h3>Make a day free</h3>
          <input type="hidden" name="venue_id" value={venueId} />
          <div className="field-row">
            <div className="field"><label htmlFor="fd-date">Date</label><input id="fd-date" name="date" type="date" className="input" min={manilaToday()} defaultValue={manilaToday()} required /></div>
            <div className="field"><label htmlFor="fd-note">Note (optional)</label><input id="fd-note" name="note" className="input" maxLength={120} placeholder="e.g. Free for today, community day" /></div>
          </div>
          <fieldset className="field">
            <legend className="label">Courts (leave all unticked for every court)</legend>
            <div className="chip-row">{courts.map((c) => <label key={c.id} className="check"><input type="checkbox" name="courts" value={c.id} /> {c.name}</label>)}</div>
          </fieldset>
          <button className="btn btn-sm" type="submit">Make it free</button>
        </form>
      )}
    </section>
  );
}

async function Staff({ venueId, isOwner }: { venueId: string; isOwner: boolean }) {
  const members = await q<{ user_id: string; name: string; email: string; role: string }>(
    `SELECT m.user_id, u.name, u.email, m.role FROM venue_member m JOIN "user" u ON u.id = m.user_id WHERE m.venue_id=$1 ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'manager' THEN 1 ELSE 2 END, u.name`,
    [venueId],
  );
  return (
    <section className="app-card">
      <h2>Staff access</h2>
      <p className="hint">Facilitators run the day: calendar, check-ins, walk-ins, open-play matches and scores. Only the owner sees payments and statements.</p>
      <div className="table-wrap">
        <table className="data-table">
          <thead><tr><th scope="col">Name</th><th scope="col">Email</th><th scope="col">Role</th>{isOwner && <th scope="col" />}</tr></thead>
          <tbody>
            {members.map((m) => (
              <tr key={m.user_id}>
                <td>{m.name}</td><td>{m.email}</td><td>{ROLE[m.role] ?? m.role}</td>
                {isOwner && (
                  <td>
                    {m.role !== "owner" && (
                      <form action={removeMember}>
                        <input type="hidden" name="venue_id" value={venueId} />
                        <input type="hidden" name="user_id" value={m.user_id} />
                        <button className="btn btn-xs btn-outline" type="submit">Remove</button>
                      </form>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <form action={addMember} className="form-section">
        <h3>Add a facilitator</h3>
        <p className="hint">They need a Playbook account first.</p>
        <input type="hidden" name="venue_id" value={venueId} />
        <div className="inline-form">
          <input className="input" name="email" type="email" placeholder="Their email" required aria-label="Email" />
          <input type="hidden" name="role" value="staff" />
          <button className="btn btn-sm" type="submit">Add facilitator</button>
        </div>
      </form>
    </section>
  );
}

function Settings({ venue }: { venue: Venue }) {
  return (
    <form action={updateVenue} className="app-card form-grid" style={{ maxWidth: 760 }}>
      <h2>Venue settings</h2>
      <input type="hidden" name="venue_id" value={venue.id} />
      <div className="field-row">
        <div className="field"><label htmlFor="open_time">Opens</label><input id="open_time" name="open_time" type="time" className="input" defaultValue={venue.open_time} /></div>
        <div className="field"><label htmlFor="close_time">Closes</label><input id="close_time" name="close_time" type="time" className="input" defaultValue={venue.close_time} /></div>
      </div>
      <div className="field-row">
        <div className="field"><label htmlFor="deposit_percent">Deposit to confirm (%)</label><input id="deposit_percent" name="deposit_percent" type="number" min={0} max={100} className="input" defaultValue={venue.deposit_percent} /></div>
        <div className="field"><label htmlFor="free_cancel_hours">Free cancellation (hours before)</label><input id="free_cancel_hours" name="free_cancel_hours" type="number" min={0} max={168} className="input" defaultValue={venue.free_cancel_hours} /></div>
      </div>
      <div className="field"><label htmlFor="phone">Contact number</label><input id="phone" name="phone" className="input" defaultValue={venue.phone ?? ""} /></div>
      <div className="field"><label htmlFor="description">About the venue</label><textarea id="description" name="description" className="input textarea" defaultValue={venue.description ?? ""} maxLength={600} /></div>
      <p className="hint">Name, address and business details are verified, so changes go through support.</p>
      <button className="btn" type="submit">Save settings</button>
    </form>
  );
}

const STATUS_CLS: Record<string, string> = { held: "held", confirmed: "confirmed", completed: "confirmed", no_show: "noshow" };

async function Calendar({ venueId, date, canManage }: { venueId: string; date: string; canManage: boolean }) {
  await expireHolds();
  const [venue, courts, bookings, blocks] = await Promise.all([getVenue(venueId), q<Court>("SELECT id, name, kind, sports, indoor, hourly_rate_cents, active FROM resource WHERE venue_id=$1 AND active ORDER BY sort, created_at", [venueId]), venueBookingsOn(venueId, date), blocksOn(venueId, date)]);
  const open = hmToMin(venue!.open_time);
  const close = hmToMin(venue!.close_time);
  const span = close - open;
  const pct = (m: number) => `${((Math.min(Math.max(m, open), close) - open) / span) * 100}%`;
  const hours = Array.from({ length: Math.floor(span / 60) + 1 }, (_, i) => open + i * 60).filter((m) => m <= close);
  const courtName = (rid: string) => courts.find((c) => c.id === rid)?.name ?? "Court";
  const today = manilaToday();
  return (
    <>
      <section className="app-card">
        <div className="inline-form">
          <h2 style={{ marginRight: "auto" }}>{formatDate(date)}{date === today ? " · today" : ""}</h2>
          <Link className="btn btn-xs btn-outline" href={`/venue/${venueId}?tab=calendar&date=${addDays(date, -1)}`}>← Prev</Link>
          <Link className="btn btn-xs btn-outline" href={`/venue/${venueId}?tab=calendar&date=${today}`}>Today</Link>
          <Link className="btn btn-xs btn-outline" href={`/venue/${venueId}?tab=calendar&date=${addDays(date, 1)}`}>Next →</Link>
          <form action={`/venue/${venueId}`} className="inline-form">
            <input type="hidden" name="tab" value="calendar" />
            <input className="input" type="date" name="date" defaultValue={date} aria-label="Go to date" />
            <button className="btn btn-xs" type="submit">Go</button>
          </form>
        </div>
        <div className="day-grid" role="img" aria-label={`Bookings on ${formatDate(date)}`}>
          <div className="day-hours">
            {hours.map((m) => <span key={m} style={{ left: pct(m) }}>{formatTime(m)}</span>)}
          </div>
          {courts.map((c) => (
            <div key={c.id} className="day-row">
              <span className="day-label">{c.name}</span>
              <div className="day-lane">
                {blocks.filter((b) => b.resource_id === c.id).map((b) => (
                  <span key={b.id} className="day-blk block" style={{ left: pct(b.start_min), width: `calc(${pct(b.end_min)} - ${pct(b.start_min)})` }} title={b.reason}>{b.reason}</span>
                ))}
                {bookings.filter((b) => b.resource_id === c.id).map((b) => (
                  <Link key={b.id} href={`/bookings/${b.id}`} className={`day-blk ${STATUS_CLS[b.status] ?? ""}`} style={{ left: pct(b.start_min), width: `calc(${pct(b.end_min)} - ${pct(b.start_min)})` }} title={`${b.customer_name} · ${formatRange(b.start_min, b.end_min)}`}>
                    {b.customer_name}
                  </Link>
                ))}
              </div>
            </div>
          ))}
        </div>
        <p className="hint"><span className="legend confirmed" /> Confirmed <span className="legend held" /> Waiting for payment <span className="legend noshow" /> No-show <span className="legend block" /> Blocked</p>
      </section>

      <section className="app-card">
        <h2>Bookings</h2>
        {bookings.length === 0 ? <p className="hint">No bookings on this day yet.</p> : (
          <div className="table-wrap">
            <table className="data-table">
              <thead><tr><th scope="col">Time</th><th scope="col">Court</th><th scope="col">Player</th><th scope="col">Status</th><th scope="col">Paid</th><th scope="col">Front desk</th></tr></thead>
              <tbody>
                {bookings.map((b) => (
                  <tr key={b.id}>
                    <td>{formatRange(b.start_min, b.end_min)}</td>
                    <td>{courtName(b.resource_id)}</td>
                    <td><Link href={`/bookings/${b.id}`}>{b.customer_name}</Link><br /><span className="hint">{b.ref}{b.customer_phone ? ` · ${b.customer_phone}` : ""}{b.source === "walk_in" ? " · walk-in" : ""}</span></td>
                    <td>{b.status === "held" ? "waiting for payment" : b.status.replace("_", "-")}{b.checked_in_at && <><br /><span className="badge badge-ok">checked in</span></>}</td>
                    <td>{peso(b.paid_cents)} / {peso(b.price_cents)}</td>
                    <td>
                      {b.status === "confirmed" && !b.checked_in_at && (
                        <div className="app-stack" style={{ gap: 6 }}>
                          <form action={checkIn} className="inline-form">
                            <input type="hidden" name="venue_id" value={venueId} />
                            <input type="hidden" name="id" value={b.id} />
                            {b.price_cents > b.paid_cents && <input className="input" name="collected" inputMode="decimal" placeholder={`Collect ₱${(b.price_cents - b.paid_cents) / 100}`} aria-label="Amount collected" style={{ maxWidth: 140 }} />}
                            <button className="btn btn-xs" type="submit">Check in</button>
                          </form>
                          <form action={markNoShow}>
                            <input type="hidden" name="venue_id" value={venueId} />
                            <input type="hidden" name="id" value={b.id} />
                            <button className="btn btn-xs btn-outline" type="submit">No-show</button>
                          </form>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <div className="app-grid">
        <form action={walkIn} className="app-card form-grid">
          <h3>Add a walk-in or phone booking</h3>
          <input type="hidden" name="venue_id" value={venueId} />
          <input type="hidden" name="date" value={date} />
          <div className="field-row">
            <div className="field"><label htmlFor="wi-court">Court</label>
              <select id="wi-court" name="resource_id" className="select" required>{courts.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
            </div>
            <div className="field"><label htmlFor="wi-start">Start</label><input id="wi-start" name="start" type="time" step={900} className="input" required /></div>
          </div>
          <div className="field-row">
            <div className="field"><label htmlFor="wi-dur">Duration (minutes)</label><input id="wi-dur" name="duration" type="number" min={15} step={15} defaultValue={60} className="input" /></div>
            <div className="field"><label htmlFor="wi-paid">Paid now (₱, optional)</label><input id="wi-paid" name="paid" inputMode="decimal" className="input" /></div>
          </div>
          <div className="field-row">
            <div className="field"><label htmlFor="wi-name">Name</label><input id="wi-name" name="customer_name" className="input" /></div>
            <div className="field"><label htmlFor="wi-phone">Phone (optional)</label><input id="wi-phone" name="customer_phone" className="input" inputMode="tel" /></div>
          </div>
          <button className="btn btn-sm" type="submit">Add booking</button>
        </form>
        {canManage && (
          <div className="app-stack">
            <form action={addBlock} className="app-card form-grid">
              <h3>Block time</h3>
              <input type="hidden" name="venue_id" value={venueId} />
              <input type="hidden" name="date" value={date} />
              <div className="field"><label htmlFor="bl-court">Court</label>
                <select id="bl-court" name="resource_id" className="select" required>{courts.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
              </div>
              <div className="field-row">
                <div className="field"><label htmlFor="bl-s">From</label><input id="bl-s" name="start" type="time" step={900} className="input" required /></div>
                <div className="field"><label htmlFor="bl-e">To</label><input id="bl-e" name="end" type="time" step={900} className="input" required /></div>
              </div>
              <div className="field"><label htmlFor="bl-r">Reason</label><input id="bl-r" name="reason" className="input" placeholder="Maintenance, private event…" /></div>
              <button className="btn btn-sm btn-outline" type="submit">Block</button>
            </form>
            {blocks.length > 0 && (
              <section className="app-card">
                <h3>Blocks on this day</h3>
                <ul className="plain-list">
                  {blocks.map((b) => (
                    <li key={b.id} className="inline-form">
                      <span style={{ marginRight: "auto" }}>{courtName(b.resource_id)} · {formatRange(b.start_min, b.end_min)} · {b.reason}</span>
                      <form action={removeBlock}>
                        <input type="hidden" name="venue_id" value={venueId} />
                        <input type="hidden" name="date" value={date} />
                        <input type="hidden" name="id" value={b.id} />
                        <button className="btn btn-xs btn-outline" type="submit">Remove</button>
                      </form>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        )}
      </div>
    </>
  );
}

async function Receipts({ venueId }: { venueId: string }) {
  const list = await pendingReceipts(venueId);
  return (
    <section className="app-card" id="receipts">
      <h2>QR receipts to check {list.length > 0 && <span className="badge badge-warn">{list.length}</span>}</h2>
      {list.length === 0 ? <p className="hint">Nothing waiting. When a player pays your QR and uploads a receipt, it shows here.</p> : (
        <>
          <p className="hint">Open the screenshot and check the money arrived in your GCash, Maya or bank app before approving. Approving confirms the booking or marks the open-play group paid.</p>
          <div className="table-wrap">
            <table className="data-table">
              <thead><tr><th scope="col">Player</th><th scope="col">For</th><th scope="col">Amount</th><th scope="col">Decision</th></tr></thead>
              <tbody>
                {list.map((r) => (
                  <tr key={r.id}>
                    <td><strong>{r.who}</strong><br /><span className="hint">sent {when(r.created_at)}</span></td>
                    <td>{r.booking_id ? <Link href={`/bookings/${r.booking_id}`}>{r.what}</Link> : r.what}<br /><span className="hint">{r.when_label}</span></td>
                    <td><strong>{peso(r.amount_cents)}</strong>{r.reference && <><br /><span className="hint">ref {r.reference}</span></>}{r.has_image && <><br /><a href={`/api/receipt/${r.id}`} target="_blank" rel="noopener">View screenshot</a></>}</td>
                    <td>
                      <div className="chip-row">
                        <form action={reviewReceipt}><input type="hidden" name="venue_id" value={venueId} /><input type="hidden" name="id" value={r.id} /><input type="hidden" name="decision" value="approve" /><button className="btn btn-xs" type="submit">Approve</button></form>
                        <form action={reviewReceipt} className="inline-form"><input type="hidden" name="venue_id" value={venueId} /><input type="hidden" name="id" value={r.id} /><input type="hidden" name="decision" value="reject" /><input className="input" name="reason" placeholder="Reason" aria-label={`Reason for rejecting ${r.who}'s receipt`} style={{ maxWidth: 140 }} /><button className="btn btn-xs btn-outline" type="submit">Reject</button></form>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

async function QrPaySettings({ venueId }: { venueId: string }) {
  const qr = await venueQr(venueId);
  return (
    <form action={saveQrPay} className="app-card form-grid">
      <h2>Pay with your own QR (no PayMongo needed)</h2>
      <p>Upload the QR from your GCash, Maya or bank app. Players scan it, pay you directly, and upload a screenshot of the payment. You check it and approve. Good if you are not BIR-registered yet or don&apos;t want a payment gateway.</p>
      <input type="hidden" name="venue_id" value={venueId} />
      {qr?.has_qr && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={`/api/venue/${venueId}/qr`} alt="Your payment QR" className="qr-pay-img" width={200} height={200} />
      )}
      <ImageInput id="qr" name="qr" label={qr?.has_qr ? "Replace QR image" : "QR code image"} keepSharp hint="A screenshot of the QR from your app. We remove hidden photo data and keep only the image." />
      <div className="field"><label htmlFor="qr-label">Account name shown to players</label><input id="qr-label" name="label" className="input" maxLength={120} defaultValue={qr?.qr_pay_label ?? ""} placeholder="GCash · Juan D. · 0917 ••• 1234" /></div>
      <label className="check"><input type="checkbox" name="enabled" value="1" defaultChecked={qr?.qr_pay_enabled} /> Let players pay with this QR</label>
      <p className="hint">Receipts are proof of payment between you and the player, not official receipts. Approved QR payments count like any other payment for Playbook&apos;s cut.</p>
      <button className="btn btn-sm" type="submit">Save QR payments</button>
    </form>
  );
}

async function Payments({ venueId, isOwner }: { venueId: string; isOwner: boolean }) {
  if (!isOwner) {
    return (<><Receipts venueId={venueId} /><QrPaySettings venueId={venueId} /></>);
  }
  const v = await q1<{ allow_pay_at_venue: boolean; paymongo_public_key: string | null; paymongo_livemode: boolean | null; paymongo_connected_at: string | null }>(
    "SELECT allow_pay_at_venue, paymongo_public_key, paymongo_livemode, paymongo_connected_at FROM venue WHERE id=$1",
    [venueId],
  );
  const [m] = await q<{ bookings: number; collected: number; fees: number }>(
    `SELECT count(*)::int AS bookings, coalesce(sum(paid_cents),0)::int AS collected, coalesce(sum(platform_fee_cents),0)::int AS fees
       FROM booking WHERE venue_id=$1 AND status IN ('confirmed','completed') AND date_trunc('month', confirmed_at) = date_trunc('month', now())`,
    [venueId],
  );
  return (
    <>
      <Receipts venueId={venueId} />
      <div className="stat-row">
        <div className="stat"><b>{m.bookings}</b><span>Confirmed bookings this month</span></div>
        <div className="stat"><b>{peso(m.collected)}</b><span>Recorded as paid this month</span></div>
        <div className="stat"><b>{peso(m.fees)}</b><span>Playbook cut on court bookings this month</span></div>
      </div>
      <section className="app-card">
        <h2>Online payments with PayMongo</h2>
        <p>Players pay <strong>you directly</strong> through your own PayMongo account (GCash, Maya, cards, GrabPay, QR Ph). Money goes straight to your PayMongo balance; Playbook never holds it.</p>
        {v?.paymongo_connected_at ? (
          <>
            <div className="alert alert-ok">Connected in <strong>{v.paymongo_livemode ? "live" : "test"}</strong> mode since {when(v.paymongo_connected_at)} · key {v.paymongo_public_key?.slice(0, 12)}…</div>
            {!v.paymongo_livemode && <p className="hint">Test mode: no real money moves. Connect your live keys when you&apos;re ready to accept real payments.</p>}
            <form action={disconnectPaymongo}>
              <input type="hidden" name="venue_id" value={venueId} />
              <button className="btn btn-sm btn-outline" type="submit">Disconnect</button>
            </form>
          </>
        ) : null}
        <form action={connectPaymongo} className="form-section form-grid">
          <h3>{v?.paymongo_connected_at ? "Replace keys" : "Connect your account"}</h3>
          <p className="hint">In the PayMongo dashboard open Developers → API keys. Paste both keys from the same mode. Your secret key is encrypted and only used to create checkouts, confirm payments and process refunds.</p>
          <input type="hidden" name="venue_id" value={venueId} />
          <div className="field"><label htmlFor="pk">Public key</label><input id="pk" name="public_key" className="input" placeholder="pk_test_… or pk_live_…" autoComplete="off" required /></div>
          <div className="field"><label htmlFor="sk">Secret key</label><input id="sk" name="secret_key" type="password" className="input" placeholder="sk_test_… or sk_live_…" autoComplete="off" required /></div>
          <button className="btn btn-sm" type="submit">Connect PayMongo</button>
        </form>
      </section>
      <form action={setPayAtVenue} className="app-card form-grid">
        <h2>Pay at the venue</h2>
        <p>{v?.allow_pay_at_venue ? "On: players can confirm a booking now and pay at the front desk." : "Off: players must pay online to confirm."}</p>
        <input type="hidden" name="venue_id" value={venueId} />
        <input type="hidden" name="allow" value={v?.allow_pay_at_venue ? "0" : "1"} />
        <button className="btn btn-sm btn-outline" type="submit">{v?.allow_pay_at_venue ? "Require online payment" : "Allow pay at the venue"}</button>
      </form>
      <QrPaySettings venueId={venueId} />
    </>
  );
}

async function BillingTab({ venue, topup }: { venue: Venue; topup: boolean }) {
  // Back from a credit top-up: record it now if PayMongo says it's paid (the webhook does the same; whichever comes first counts once).
  let topupNote: string | null = null;
  if (topup) {
    const [pm, row] = await Promise.all([platformPaymongo(), q1<{ cs: string | null }>("SELECT credit_checkout_id AS cs FROM venue WHERE id=$1", [venue.id])]);
    if (pm && row?.cs) {
      try {
        const p = await checkoutPayments(decrypt(pm.secret_enc), row.cs);
        if (p.paidCents > 0 && p.paymentId) {
          await addCredit(venue.id, p.paidCents, { kind: "topup", paymentRef: `pm:${p.paymentId}`, note: "Online top-up" });
          topupNote = `Thanks, ${peso(p.paidCents)} credit added.`;
        }
      } catch (e) {
        console.error("top-up check failed", e);
      }
    }
  }
  const billing = await billingSettings();
  const per = periodRange(manilaToday(), billing.period);
  const [cut, usage, paused, invoices, vb, balance, unbilled, ledger, pm] = await Promise.all([
    cutSettings(), usageFor(venue.id, per.start, per.end), pauseState(venue.id),
    q<{ id: string; number: string; period: string; total_cents: number; status: string; due_date: string; overdue: boolean; paid_via: string | null }>(
      `SELECT id, number, to_char(period_start,'Mon DD') || ' – ' || to_char(period_end,'Mon DD, YYYY') AS period, total_cents, status, to_char(due_date,'Mon DD, YYYY') AS due_date, paid_via,
              (status='open' AND due_date < (now() AT TIME ZONE 'Asia/Manila')::date) AS overdue
         FROM invoice WHERE venue_id=$1 ORDER BY period_start DESC, created_at DESC LIMIT 60`,
      [venue.id],
    ),
    venueBilling(venue.id), creditBalance(venue.id), unbilledUsage(venue.id), creditLedger(venue.id), platformPaymongo(),
  ]);
  const prepaid = vb?.billing_mode === "prepaid";
  const openTotal = invoices.filter((i) => i.status === "open").reduce((n, i) => n + i.total_cents, 0);
  const available = balance - unbilled - openTotal;
  const periodWord = billing.period === "monthly" ? "month" : "week";
  return (
    <>
      {topupNote && <div className="alert alert-ok">{topupNote}</div>}
      {paused === "overdue" && <div className="alert alert-error">A statement is past due, so new bookings and check-ins are paused. Pay it below and they resume as soon as it is marked paid.</div>}
      {paused === "credit" && <div className="alert alert-error">Your Playbook credit is used up, so new bookings and check-ins are paused. Top up below and they resume right away.</div>}
      <div className="stat-row">
        <div className="stat"><b>{usage.playCount}</b><span>Open-play players this {periodWord} ({peso(usage.playFees)} cut)</span></div>
        <div className="stat"><b>{usage.courtCount}</b><span>Court bookings this {periodWord} ({peso(usage.courtFees)} cut)</span></div>
        <div className="stat"><b>{peso(usage.total)}</b><span>Owed to Playbook this {periodWord} so far</span></div>
        <div className="stat"><b>{usage.freeCourts + usage.freePlayers}</b><span>Free bookings and players this {periodWord} (no cut)</span></div>
      </div>
      {(prepaid || balance !== 0) && (
        <section className="app-card">
          <h2>Pay-first credit</h2>
          {prepaid && <p>Your venue pays first: top up your Playbook balance and each statement is paid from it automatically.{vb?.billing_mode_reason ? <span className="hint"> ({vb.billing_mode_reason})</span> : null}</p>}
          <div className="stat-row">
            <div className="stat"><b>{peso(balance)}</b><span>Credit balance</span></div>
            <div className="stat"><b>{peso(unbilled)}</b><span>Used since your last statement</span></div>
            <div className="stat"><b className={available <= 0 ? "text-bad" : ""}>{peso(available)}</b><span>Available{prepaid ? " (bookings pause at ₱0)" : ""}</span></div>
          </div>
          {pm ? (
            <form action={topUpCredit} className="inline-form">
              <input type="hidden" name="venue_id" value={venue.id} />
              <label htmlFor="topup">Top up (₱)</label>
              <input id="topup" name="amount" inputMode="decimal" className="input" defaultValue={Math.max(500, Math.ceil(Math.max(0, unbilled + openTotal - balance) / 10000) * 100)} style={{ maxWidth: 140 }} />
              <button className="btn btn-sm" type="submit">Top up · GCash, Maya, card</button>
            </form>
          ) : <p className="hint">{billing.manual_instructions || "Send your top-up to Playbook and we add the credit."}</p>}
          {ledger.length > 0 && (
            <details>
              <summary>Credit history</summary>
              <ul className="plain-list">{ledger.map((l) => <li key={l.id}>{when(l.created_at)} · {l.cents > 0 ? "+" : ""}{peso(l.cents)} · {l.kind === "statement" ? `paid ${l.number ?? "statement"}` : l.note ?? l.kind}</li>)}</ul>
            </details>
          )}
        </section>
      )}
      <section className="app-card">
        <h2>How it works</h2>
        <ul className="plain-list">
          <li>• Listing on Playbook is free. There is no subscription.</li>
          <li>• Players pay you directly: cash, online, or your own QR.</li>
          <li>• Playbook&apos;s cut: <strong>{cutText(cut.open_play)}</strong> per open-play player checked in, and <strong>{cutText(cut.court)}</strong> per court booking{cut.staff_bookings ? ", including walk-ins and recurring bookings you add" : " made online"}. No cut on rentals, and none on anything free.</li>
          <li>• {billing.period === "monthly" ? "On the 1st of each month you get a statement for the month before." : "Every Monday you get a statement for the week before."} You have <strong>{billing.due_days} days</strong> to pay it.{billing.auto_pause ? " After that, new bookings and check-ins pause until it is paid." : ""}</li>
          {billing.prepaid_after_late > 0 && !prepaid && <li>• Paying {billing.prepaid_after_late === 1 ? "a statement" : `${billing.prepaid_after_late} statements`} late moves your venue to pay-first credit.</li>}
        </ul>
      </section>
      <section className="app-card">
        <h2>Statements</h2>
        {invoices.length === 0 ? <p className="hint">No statements yet. The first one arrives after your first {periodWord} with paid bookings or check-ins.</p> : (
          <div className="table-wrap">
            <table className="data-table">
              <thead><tr><th scope="col">Statement</th><th scope="col">Period</th><th scope="col">Total</th><th scope="col">Status</th></tr></thead>
              <tbody>
                {invoices.map((i) => (
                  <tr key={i.id}>
                    <td><Link href={`/venue/${venue.id}/invoice/${i.id}`}>{i.number}</Link></td>
                    <td>{i.period}</td>
                    <td>{peso(i.total_cents)}</td>
                    <td><span className={`badge ${i.status === "paid" ? "badge-ok" : i.overdue ? "badge-bad" : i.status === "open" ? "badge-warn" : "badge-muted"}`}>{i.overdue ? "overdue" : i.status}</span>{i.status === "open" && <span className="hint"> · due {i.due_date}</span>}{i.paid_via === "credit" && <span className="hint"> · from credit</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

async function PlayersTab({ venueId, isOwner }: { venueId: string; isOwner: boolean }) {
  const players = await q<{ id: string; name: string; email: string; bookings: number; sessions: number; last_seen: string | null; blocked: string | null; skills: { sport: string; level: "beginner" | "intermediate" | "advanced"; games: number; wins: number; losses: number }[] | null }>(
    `SELECT u.id, u.name, u.email,
            (SELECT count(*)::int FROM booking b WHERE b.venue_id=$1 AND b.user_id=u.id AND b.status IN ('confirmed','completed','no_show')) AS bookings,
            (SELECT count(*)::int FROM open_play_player p JOIN open_play_session s ON s.id=p.session_id WHERE s.venue_id=$1 AND p.user_id=u.id AND p.checked_in_at IS NOT NULL) AS sessions,
            to_char(greatest((SELECT max(b.date) FROM booking b WHERE b.venue_id=$1 AND b.user_id=u.id), (SELECT max(s.date) FROM open_play_player p JOIN open_play_session s ON s.id=p.session_id WHERE s.venue_id=$1 AND p.user_id=u.id)),'Mon DD, YYYY') AS last_seen,
            (SELECT reason FROM venue_player_block k WHERE k.venue_id=$1 AND k.user_id=u.id) AS blocked,
            (SELECT json_agg(json_build_object('sport', k.sport, 'level', k.level, 'games', k.games, 'wins', k.wins, 'losses', k.losses)) FROM player_skill k WHERE k.user_id=u.id) AS skills
       FROM "user" u
      WHERE u.id IN (SELECT user_id FROM booking WHERE venue_id=$1 AND user_id IS NOT NULL
                     UNION SELECT p.user_id FROM open_play_player p JOIN open_play_session s ON s.id=p.session_id WHERE s.venue_id=$1 AND p.user_id IS NOT NULL)
      ORDER BY u.name LIMIT 300`,
    [venueId],
  );
  return (
    <section className="app-card">
      <h2>Players</h2>
      <p className="hint">Everyone with an account who has booked or joined open play here. Levels move on their own with game results; set one here if a player is clearly in the wrong group.{isOwner ? " Blocking stops a player from booking or joining at this venue only." : ""}</p>
      {players.length === 0 ? <p className="hint">No players yet.</p> : (
        <div className="table-wrap">
          <table className="data-table">
            <thead><tr><th scope="col">Player</th><th scope="col">Levels and record</th><th scope="col">Visits</th><th scope="col">Set level</th>{isOwner && <th scope="col">Access</th>}</tr></thead>
            <tbody>
              {players.map((p) => (
                <tr key={p.id}>
                  <td><strong>{p.name}</strong>{p.blocked && <> <span className="badge badge-bad">Blocked</span></>}<br /><span className="hint">{p.email}</span></td>
                  <td>{(p.skills ?? []).length === 0 ? <span className="hint">No level yet</span> : (p.skills ?? []).map((k) => <div key={k.sport}>{sportName(k.sport)}: <strong>{LEVEL_LABEL[k.level]}</strong> <span className="hint">{k.wins}W–{k.losses}L</span></div>)}</td>
                  <td>{p.sessions} open play · {p.bookings} bookings<br /><span className="hint">{p.last_seen ? `Last: ${p.last_seen}` : ""}</span></td>
                  <td>
                    <form action={setPlayerLevel} className="inline-form">
                      <input type="hidden" name="venue_id" value={venueId} /><input type="hidden" name="user_id" value={p.id} />
                      <select className="select" name="sport" defaultValue="pickleball" aria-label={`Sport for ${p.name}`}>{SPORTS.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
                      <select className="select" name="level" defaultValue="intermediate" aria-label={`Level for ${p.name}`}><option value="beginner">Beginner</option><option value="intermediate">Intermediate</option><option value="advanced">Expert</option></select>
                      <button className="btn btn-xs" type="submit">Set</button>
                    </form>
                  </td>
                  {isOwner && (
                    <td>
                      <form action={blockPlayer} className="inline-form">
                        <input type="hidden" name="venue_id" value={venueId} /><input type="hidden" name="user_id" value={p.id} />
                        <input type="hidden" name="action" value={p.blocked ? "unblock" : "block"} />
                        {!p.blocked && <input className="input" name="reason" placeholder="Reason" aria-label={`Reason to block ${p.name}`} required minLength={4} />}
                        <button className={`btn btn-xs ${p.blocked ? "" : "btn-danger"}`} type="submit">{p.blocked ? "Unblock" : "Block"}</button>
                      </form>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

async function Rentals({ venueId, canManage }: { venueId: string; canManage: boolean }) {
  const items = await venueRentals(venueId, false);
  return (
    <section className="app-card">
      <h2>Rentals</h2>
      <p className="hint">Balls, paddles, rackets and anything else players can add when they book or join open play. Rental money is all yours: Playbook takes no cut on it.</p>
      {items.length === 0 ? <p className="hint">No rental items yet.</p> : (
        <div className="table-wrap">
          <table className="data-table">
            <thead><tr><th scope="col">Item</th><th scope="col">Price</th>{canManage && <th scope="col">Edit</th>}</tr></thead>
            <tbody>
              {items.map((it) => (
                <tr key={it.id}>
                  <td>{it.name}{!it.active && <> <span className="badge badge-muted">Hidden</span></>}</td><td>{peso(it.price_cents)}</td>
                  {canManage && (
                    <td>
                      <form action={updateRental} className="inline-form">
                        <input type="hidden" name="venue_id" value={venueId} /><input type="hidden" name="id" value={it.id} />
                        <input className="input" name="price" defaultValue={it.price_cents / 100} inputMode="decimal" aria-label={`${it.name} price`} />
                        <select className="select" name="active" defaultValue={it.active ? "1" : "0"} aria-label={`${it.name} status`}><option value="1">Offered</option><option value="0">Hidden</option></select>
                        <button className="btn btn-xs" type="submit">Save</button>
                      </form>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {canManage && (
        <form action={addRental} className="form-section">
          <h3>Add a rental item</h3>
          <input type="hidden" name="venue_id" value={venueId} />
          <div className="inline-form">
            <input className="input" name="name" placeholder="e.g. Paddle" required maxLength={60} aria-label="Rental item name" />
            <input className="input" name="price" placeholder="₱ each" inputMode="decimal" required aria-label="Rental price in pesos" />
            <button className="btn btn-sm" type="submit">Add</button>
          </div>
        </form>
      )}
    </section>
  );
}

async function OpenPlayTab({ venueId, canManage }: { venueId: string; canManage: boolean }) {
  const [sessions, courts] = await Promise.all([
    venueSessions(venueId),
    q<Court>("SELECT id, name, kind, sports, indoor, hourly_rate_cents, active FROM resource WHERE venue_id=$1 AND active ORDER BY sort, created_at", [venueId]),
  ]);
  const today = manilaToday();
  return (
    <>
      <section className="app-card">
        <h2>Open play sessions</h2>
        <p className="hint">Players join with a QR code, the system rotates four players onto each free court, and a TV board shows who&apos;s up next.</p>
        {sessions.length === 0 ? <p className="hint">No sessions yet.</p> : (
          <div className="table-wrap">
            <table className="data-table">
              <thead><tr><th scope="col">Session</th><th scope="col">When</th><th scope="col">Courts</th><th scope="col">Players</th><th scope="col">Status</th></tr></thead>
              <tbody>
                {sessions.map((s) => (
                  <tr key={s.id}>
                    <td><Link href={`/venue/${venueId}/openplay/${s.id}`}><strong>{s.title}</strong></Link><br /><span className="hint">Code {s.code}</span></td>
                    <td>{formatDate(s.date)}<br /><span className="hint">{formatRange(s.start_min, s.end_min)}</span></td>
                    <td>{s.court_ids.length}</td>
                    <td>{s.players} / {s.max_players}{s.fee_cents === 0 ? <><br /><span className="hint">free</span></> : s.free_slots > 0 ? <><br /><span className="hint">first {s.free_slots} free</span></> : null}</td>
                    <td><span className={`badge ${s.status === "live" ? "badge-ok" : s.status === "scheduled" ? "badge-warn" : "badge-muted"}`}>{s.status}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {canManage && (
        <form action={createOpenPlay} className="app-card form-grid" style={{ maxWidth: 760 }}>
          <h3>New open play session</h3>
          <input type="hidden" name="venue_id" value={venueId} />
          <div className="field"><label htmlFor="op-title">Title</label><input id="op-title" name="title" className="input" defaultValue="Open play doubles" /></div>
          <div className="field-row">
            <div className="field"><label htmlFor="op-date">Date</label><input id="op-date" name="date" type="date" className="input" min={today} defaultValue={today} required /></div>
            <div className="field"><label htmlFor="op-fee">Fee per player (₱, 0 = free)</label><input id="op-fee" name="fee" inputMode="decimal" className="input" defaultValue="250" /></div>
          </div>
          <div className="field-row">
            <label className="check"><input type="checkbox" name="free_first" value="1" /> Make the first players free</label>
            <div className="field"><label htmlFor="op-free">How many free spots</label><input id="op-free" name="free_slots" type="number" min={0} max={200} className="input" defaultValue={10} /></div>
          </div>
          <p className="hint">Free spots go to whoever joins first (online or walk-in). Playbook takes no cut on free players.</p>
          <div className="field-row">
            <div className="field"><label htmlFor="op-s">Starts</label><input id="op-s" name="start" type="time" step={900} className="input" defaultValue="18:00" required /></div>
            <div className="field"><label htmlFor="op-e">Ends</label><input id="op-e" name="end" type="time" step={900} className="input" defaultValue="21:00" required /></div>
          </div>
          <fieldset className="field">
            <legend className="label">Courts</legend>
            <div className="chip-row">{courts.map((c) => <label key={c.id} className="check"><input type="checkbox" name="courts" value={c.id} defaultChecked={c.sports.includes("pickleball")} /> {c.name}</label>)}</div>
          </fieldset>
          <div className="field-row">
            <div className="field"><label htmlFor="op-max">Max players</label><input id="op-max" name="max_players" type="number" min={4} max={200} className="input" defaultValue={24} /></div>
            <div className="field"><label htmlFor="op-mode">Rotation</label>
              <select id="op-mode" name="mode" className="select" defaultValue="all_off">
                <option value="all_off">All four off after each game</option>
                <option value="winners_stay">Winners stay (max 2 games)</option>
              </select>
            </div>
          </div>
          <label className="check"><input type="checkbox" name="skill_match" value="1" defaultChecked /> Match players by level (beginner, intermediate, expert) when possible</label>
          <button className="btn" type="submit">Create session</button>
        </form>
      )}
    </>
  );
}

async function TournamentsTab({ venueId, canManage, sport }: { venueId: string; canManage: boolean; sport: string }) {
  const list = await venueTournaments(venueId);
  const today = manilaToday();
  const STATUS: Record<string, [string, string]> = { draft: ["Draft", "badge-warn"], published: ["Published", "badge-ok"], done: ["Finished", "badge-muted"] };
  return (
    <>
      <section className="app-card">
        <h2>Tournaments</h2>
        <p className="hint">Run a tournament with named brackets — for example “Bracket A” for Intermediate and “Bracket B” for Beginners. Players follow the live bracket at a public link and QR code.</p>
        {list.length === 0 ? <p className="hint">No tournaments yet.</p> : (
          <div className="table-wrap">
            <table className="data-table">
              <thead><tr><th scope="col">Tournament</th><th scope="col">Date</th><th scope="col">Brackets</th><th scope="col">Entries</th><th scope="col">Status</th></tr></thead>
              <tbody>
                {list.map((t) => (
                  <tr key={t.id}>
                    <td><Link href={`/venue/${venueId}/tournament/${t.id}`}><strong>{t.name}</strong></Link>{t.status !== "draft" && <><br /><span className="hint">Public code {t.code}</span></>}</td>
                    <td>{formatDate(t.date)}</td>
                    <td>{t.brackets}</td>
                    <td>{t.entries}</td>
                    <td><span className={`badge ${STATUS[t.status][1]}`}>{STATUS[t.status][0]}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {canManage && (
        <form action={newTournament} className="app-card form-grid" style={{ maxWidth: 760 }}>
          <h3>New tournament</h3>
          <input type="hidden" name="venue_id" value={venueId} />
          <div className="field"><label htmlFor="tn-name">Name</label><input id="tn-name" name="name" className="input" maxLength={80} placeholder="December Pickleball Cup" required /></div>
          <div className="field-row">
            <div className="field"><label htmlFor="tn-date">Date</label><input id="tn-date" name="date" type="date" className="input" defaultValue={today} required /></div>
            <div className="field"><label htmlFor="tn-sport">Sport</label>
              <select id="tn-sport" name="sport" className="select" defaultValue={SPORTS.some((s) => s.id === sport) ? sport : "pickleball"}>{SPORTS.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
            </div>
            <div className="field"><label htmlFor="tn-size">Entries are</label>
              <select id="tn-size" name="team_size" className="select" defaultValue="2"><option value="2">Doubles teams</option><option value="1">Single players</option></select>
            </div>
          </div>
          <div className="field"><label htmlFor="tn-notes">Notes for players (optional)</label><textarea id="tn-notes" name="notes" className="input" rows={2} maxLength={1000} placeholder="Check-in 8:00 AM. Games to 11, win by 2." /></div>
          <button className="btn" type="submit">Create tournament</button>
        </form>
      )}
    </>
  );
}

const WEEKDAYS = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"];

async function RecurringTab({ venueId, canManage }: { venueId: string; canManage: boolean }) {
  const [series, courts] = await Promise.all([
    q<{ id: string; customer_name: string; customer_phone: string | null; court: string; weekday: number; start_min: number; end_min: number; first_date: string; weeks: number; price_cents: number; status: string; upcoming: number; last_date: string | null }>(
      `SELECT s.id, s.customer_name, s.customer_phone, r.name AS court, s.weekday, s.start_min, s.end_min, to_char(s.first_date,'YYYY-MM-DD') AS first_date, s.weeks, s.price_cents, s.status,
              (SELECT count(*)::int FROM booking b WHERE b.series_id=s.id AND b.status='confirmed' AND b.date >= (now() AT TIME ZONE 'Asia/Manila')::date) AS upcoming,
              (SELECT to_char(max(b.date),'YYYY-MM-DD') FROM booking b WHERE b.series_id=s.id AND b.status <> 'cancelled') AS last_date
         FROM booking_series s JOIN resource r ON r.id=s.resource_id WHERE s.venue_id=$1 ORDER BY s.status, s.created_at DESC LIMIT 100`,
      [venueId],
    ),
    q<Court>("SELECT id, name, kind, sports, indoor, hourly_rate_cents, active FROM resource WHERE venue_id=$1 AND active ORDER BY sort, created_at", [venueId]),
  ]);
  const today = manilaToday();
  return (
    <>
      <section className="app-card">
        <h2>Recurring bookings</h2>
        <p className="hint">Weekly slots for leagues, teams and regular groups. Booked as confirmed, paid at the venue, no Playbook booking fee.</p>
        {series.length === 0 ? <p className="hint">None yet.</p> : (
          <div className="table-wrap">
            <table className="data-table">
              <thead><tr><th scope="col">For</th><th scope="col">When</th><th scope="col">Court</th><th scope="col">Price</th><th scope="col">Upcoming</th><th scope="col" /></tr></thead>
              <tbody>
                {series.map((r) => (
                  <tr key={r.id}>
                    <td><strong>{r.customer_name}</strong>{r.customer_phone && <><br /><span className="hint">{r.customer_phone}</span></>}</td>
                    <td>{WEEKDAYS[r.weekday]} · {formatRange(r.start_min, r.end_min)}<br /><span className="hint">{formatDate(r.first_date)} → {r.last_date ? formatDate(r.last_date) : "—"}</span></td>
                    <td>{r.court}</td>
                    <td>{peso(r.price_cents)}</td>
                    <td>{r.status === "cancelled" ? <span className="badge badge-muted">cancelled</span> : r.upcoming}</td>
                    <td>
                      {canManage && r.status === "active" && (
                        <form action={cancelSeries}>
                          <input type="hidden" name="venue_id" value={venueId} />
                          <input type="hidden" name="id" value={r.id} />
                          <button className="btn btn-xs btn-outline" type="submit">Cancel remaining</button>
                        </form>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {canManage && (
        <form action={createSeries} className="app-card form-grid" style={{ maxWidth: 760 }}>
          <h3>New recurring booking</h3>
          <input type="hidden" name="venue_id" value={venueId} />
          <div className="field-row">
            <div className="field"><label htmlFor="rs-name">Team or person</label><input id="rs-name" name="customer_name" className="input" required /></div>
            <div className="field"><label htmlFor="rs-phone">Phone (optional)</label><input id="rs-phone" name="customer_phone" className="input" inputMode="tel" /></div>
          </div>
          <div className="field-row">
            <div className="field"><label htmlFor="rs-court">Court</label>
              <select id="rs-court" name="resource_id" className="select" required>{courts.map((c) => <option key={c.id} value={c.id}>{c.name} · {peso(c.hourly_rate_cents)}/hr</option>)}</select>
            </div>
            <div className="field"><label htmlFor="rs-first">First date (repeats weekly on this day)</label><input id="rs-first" name="first_date" type="date" min={today} defaultValue={today} className="input" required /></div>
          </div>
          <div className="field-row">
            <div className="field"><label htmlFor="rs-start">Start</label><input id="rs-start" name="start" type="time" step={900} className="input" defaultValue="19:00" required /></div>
            <div className="field"><label htmlFor="rs-dur">Duration (minutes)</label><input id="rs-dur" name="duration" type="number" min={15} step={15} defaultValue={120} className="input" /></div>
          </div>
          <div className="field-row">
            <div className="field"><label htmlFor="rs-weeks">Number of weeks</label><input id="rs-weeks" name="weeks" type="number" min={1} max={52} defaultValue={8} className="input" /></div>
            <div className="field"><label htmlFor="rs-price">Price per session (₱, blank = court rate)</label><input id="rs-price" name="price" inputMode="decimal" className="input" /></div>
          </div>
          <div className="field"><label htmlFor="rs-email">Email (optional)</label><input id="rs-email" name="customer_email" type="email" className="input" /></div>
          <button className="btn" type="submit">Create weekly bookings</button>
          <p className="hint">Dates that are already booked or blocked are skipped, and we tell you which.</p>
        </form>
      )}
    </>
  );
}

async function Announcements({ venueId }: { venueId: string }) {
  const [items, followers] = await Promise.all([
    q<{ id: string; title: string; body: string; created_at: string }>("SELECT id, title, body, created_at FROM venue_announcement WHERE venue_id=$1 ORDER BY created_at DESC LIMIT 50", [venueId]),
    q1<{ n: number }>("SELECT count(*)::int AS n FROM venue_follower WHERE venue_id=$1", [venueId]),
  ]);
  return (
    <>
      <p className="hint">Player messages are now under <Link href={`/venue/${venueId}?tab=messages`}>Messages</Link>.</p>
      <form action={postAnnouncement} className="app-card form-grid" style={{ maxWidth: 760 }}>
        <h2>Post an announcement</h2>
        <p className="hint">Shown on your venue page. {followers?.n ?? 0} player{followers?.n === 1 ? "" : "s"} follow{followers?.n === 1 ? "s" : ""} you.</p>
        <input type="hidden" name="venue_id" value={venueId} />
        <div className="field"><label htmlFor="an-title">Title</label><input id="an-title" name="title" className="input" maxLength={120} placeholder="Court 3 resurfacing on Saturday" required /></div>
        <div className="field"><label htmlFor="an-body">Message</label><textarea id="an-body" name="body" className="input textarea" maxLength={2000} required /></div>
        <label className="check"><input type="checkbox" name="email" value="1" defaultChecked /> Also email followers</label>
        <button className="btn" type="submit">Post</button>
      </form>
      {items.length > 0 && (
        <section className="app-card">
          <h3>Past announcements</h3>
          {items.map((n) => (
            <article key={n.id} className="news-item">
              <div className="inline-form">
                <strong style={{ marginRight: "auto" }}>{n.title}</strong>
                <form action={deleteAnnouncement}><input type="hidden" name="venue_id" value={venueId} /><input type="hidden" name="id" value={n.id} /><button className="btn btn-xs btn-outline" type="submit">Delete</button></form>
              </div>
              <p>{n.body}</p>
              <span className="hint">{when(n.created_at)}</span>
            </article>
          ))}
        </section>
      )}
    </>
  );
}

const INQ_STATUS: Record<string, string> = { open: "needs reply", answered: "replied", done: "done" };

async function MessagesTab({ venueId, canManage, done }: { venueId: string; canManage: boolean; done: boolean }) {
  const [threads, bookingThreads] = await Promise.all([venueInbox(venueId, done ? "done" : "active"), bookingThreadsWaiting(venueId)]);
  return (
    <>
      <section className="app-card">
        <div className="inline-form">
          <h2 style={{ marginRight: "auto" }}>Questions from players</h2>
          <Link className={`btn btn-xs ${done ? "btn-outline" : ""}`} href={`/venue/${venueId}?tab=messages`}>Active</Link>
          <Link className={`btn btn-xs ${done ? "" : "btn-outline"}`} href={`/venue/${venueId}?tab=messages&view=done`}>Done</Link>
        </div>
        {!canManage && <p className="hint">You can read these. The owner or a manager replies.</p>}
        {threads.length === 0 ? (
          <p className="hint">{done ? "Nothing marked done yet." : <>No questions waiting. Players ask from your venue page; the bot answers what it can from your <Link href={`/venue/${venueId}?tab=answers`}>Quick answers</Link> and sends the rest here.</>}</p>
        ) : (
          <ul className="plain-list inbox">
            {threads.map((t) => (
              <li key={t.id} className={t.venue_unread ? "unread" : ""}>
                <Link href={`/messages/${t.id}`}><strong>{t.player}</strong> · {t.subject}</Link>{" "}
                <span className={`badge ${t.status === "open" ? "badge-warn" : ""}`}>{t.venue_unread ? "new" : INQ_STATUS[t.status]}</span>
                <br /><span className="hint">{t.last_side === "venue" ? "You: " : ""}{(t.last_body ?? "").slice(0, 120)} · {when(t.last_message_at)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="app-card">
        <h3>Messages on bookings</h3>
        {bookingThreads.length === 0 ? <p className="hint">No booking messages in the last 60 days. Players can message you from their booking page.</p> : (
          <ul className="plain-list">
            {bookingThreads.map((t) => (
              <li key={t.booking_id}>
                <Link href={`/bookings/${t.booking_id}#messages`}>{t.customer_name} · {t.ref}</Link> {t.author_side === "player" && <span className="badge badge-warn">needs reply</span>}
                <br /><span className="hint">{t.body.slice(0, 120)} · {when(t.created_at)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

async function QuickAnswersTab({ venueId }: { venueId: string }) {
  const [rows, unanswered, stats, blocked, facts] = await Promise.all([
    venueFaqs(venueId), unansweredQuestions(venueId), askStats(venueId), blockedSenders(venueId),
    q1<Parameters<typeof autoAnswer>[1]>(
      `SELECT id, name, status, address, place, phone, to_char(open_time,'HH24:MI') AS open_time, to_char(close_time,'HH24:MI') AS close_time,
              deposit_percent, free_cancel_hours, allow_pay_at_venue, paymongo_connected_at, qr_pay_enabled, qr_pay_label FROM venue WHERE id=$1`, [venueId]),
  ]);
  const byTopic = new Map(rows.filter((r) => r.topic_key).map((r) => [r.topic_key!, r]));
  const own = rows.filter((r) => !r.topic_key);
  const autos = Object.fromEntries(await Promise.all(FAQ_TOPICS.filter((t) => t.auto).map(async (t) => [t.key, await autoAnswer(t.auto!, facts!)] as const)));
  const answered = FAQ_TOPICS.filter((t) => { const r = byTopic.get(t.key); return r ? r.enabled && (!!t.auto || !!r.answer) : !!t.auto; }).length;
  return (
    <>
      <section className="app-card">
        <h2>Quick answers</h2>
        <p>Players ask from your venue page and get these answers right away. Anything the bot can&apos;t answer, they can send to your <Link href={`/venue/${venueId}?tab=messages`}>Messages</Link>.</p>
        <p className="hint">{answered} of {FAQ_TOPICS.length} common questions answered{own.length ? `, plus ${own.length} of your own` : ""}. Last 30 days: {stats?.total ?? 0} question{stats?.total === 1 ? "" : "s"} asked, {stats?.answered ?? 0} answered by the bot. <strong>Players can see every answer here</strong>, so don&apos;t put private details in them.</p>
      </section>
      {unanswered.length > 0 && (
        <section className="app-card">
          <h3>Questions the bot couldn&apos;t answer (last 30 days)</h3>
          <ul className="plain-list">{unanswered.map((u) => <li key={u.question}>“{u.question}”{u.n > 1 ? <span className="hint"> · asked {u.n} times</span> : null}</li>)}</ul>
          <p className="hint">Answer them below, or add them as your own question.</p>
        </section>
      )}
      {FAQ_GROUPS.map((g) => (
        <section key={g} className="app-card">
          <h3>{g}</h3>
          {FAQ_TOPICS.filter((t) => t.group === g).map((t) => {
            const r = byTopic.get(t.key);
            const enabled = r ? r.enabled : true;
            return (
              <form key={t.key} action={saveQuickAnswer} className="form-grid qa-item" id={`q-${t.key}`}>
                <input type="hidden" name="venue_id" value={venueId} />
                <input type="hidden" name="topic_key" value={t.key} />
                <label htmlFor={`qa-${t.key}`}><strong>{t.question}</strong></label>
                {t.auto && (
                  <p className="hint">Answered from your venue details: <em>{autos[t.key] || "nothing to show yet (add it in Courts or Settings)"}</em>{" "}Add a note below if you like.</p>
                )}
                <QuickAnswerField id={`qa-${t.key}`} defaultValue={r?.answer ?? ""} choices={t.choices ?? []} placeholder={t.auto ? "Optional note, e.g. Peak hours are 5–10 PM on weekdays." : "Your answer"} />
                <div className="inline-form">
                  <label className="check"><input type="checkbox" name="enabled" value="1" defaultChecked={enabled} /> Bot uses this answer</label>
                  <button className="btn btn-xs" type="submit">Save</button>
                  {!t.auto && !r?.answer && <span className="hint">Not answered yet</span>}
                </div>
              </form>
            );
          })}
        </section>
      ))}
      <section className="app-card" id="own">
        <h3>Your own questions</h3>
        <p className="hint">For anything specific to your venue. Keywords are the words players would type (English or Tagalog), separated by commas.</p>
        {own.map((r) => (
          <div key={r.id} className="qa-item">
            <form action={saveOwnQuestion} className="form-grid">
              <input type="hidden" name="venue_id" value={venueId} />
              <input type="hidden" name="id" value={r.id} />
              <label htmlFor={`oq-${r.id}`}>Question</label>
              <input id={`oq-${r.id}`} name="question" className="input" maxLength={200} defaultValue={r.question ?? ""} required />
              <label htmlFor={`ok-${r.id}`}>Keywords</label>
              <input id={`ok-${r.id}`} name="keywords" className="input" maxLength={1000} defaultValue={r.keywords.join(", ")} />
              <label htmlFor={`oa-${r.id}`}>Answer</label>
              <textarea id={`oa-${r.id}`} name="answer" className="input textarea" maxLength={1000} defaultValue={r.answer} required />
              <div className="inline-form">
                <label className="check"><input type="checkbox" name="enabled" value="1" defaultChecked={r.enabled} /> Bot uses this answer</label>
                <input type="hidden" name="enabled" value="0" />
                <button className="btn btn-xs" type="submit">Save</button>
              </div>
            </form>
            <form action={deleteOwnQuestion}><input type="hidden" name="venue_id" value={venueId} /><input type="hidden" name="id" value={r.id} /><button className="btn btn-xs btn-outline" type="submit">Remove</button></form>
          </div>
        ))}
        <form action={saveOwnQuestion} className="form-grid qa-item">
          <input type="hidden" name="venue_id" value={venueId} />
          <label htmlFor="oq-new">New question</label>
          <input id="oq-new" name="question" className="input" maxLength={200} placeholder="Do you have a sauna?" required />
          <label htmlFor="ok-new">Keywords</label>
          <input id="ok-new" name="keywords" className="input" maxLength={1000} placeholder="sauna, steam, steam room" />
          <label htmlFor="oa-new">Answer</label>
          <textarea id="oa-new" name="answer" className="input textarea" maxLength={1000} placeholder="Yes, free for players. Open 7 AM to 9 PM." required />
          <button className="btn" type="submit">Add question</button>
        </form>
      </section>
      {blocked.length > 0 && (
        <section className="app-card">
          <h3>Blocked from messaging</h3>
          <ul className="plain-list">
            {blocked.map((b) => (
              <li key={b.user_id} className="inline-form">
                <span style={{ marginRight: "auto" }}>{b.name}{b.reason ? <span className="hint"> · {b.reason}</span> : null} <span className="hint">· {when(b.created_at)}</span></span>
                <form action={unblockInquirySender}><input type="hidden" name="venue_id" value={venueId} /><input type="hidden" name="user_id" value={b.user_id} /><button className="btn btn-xs btn-outline" type="submit">Unblock</button></form>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
