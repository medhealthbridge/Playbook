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
import { hmToMin, weekRange, type CutRule } from "@/lib/booking/engine";
import { blocksOn, expireHolds, venueBookingsOn, venueById as getVenue } from "@/lib/server/bookings";
import { billingSettings, cutSettings, usageFor, venuePaused } from "@/lib/server/billing";
import { venueRentals } from "@/lib/server/rentals";
import { LEVEL_LABEL } from "@/lib/openplay/rating";
import { PaymentBell } from "@/components/portal/PaymentBell";
import { venueSessions } from "@/lib/server/openplay";
import { createOpenPlay } from "../../openplay/actions";
import { deleteAnnouncement, postAnnouncement } from "../../messages/actions";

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
  const tab = ["overview", "calendar", "recurring", "openplay", "players", "announcements", "courts", "staff", "payments", "billing", "settings"].includes(sp.tab ?? "") ? sp.tab! : "overview";
  const canManage = role === "owner" || role === "manager";
  const tabs = [
    { key: "overview", label: "Overview", href: `/venue/${id}` },
    { key: "calendar", label: "Calendar", href: `/venue/${id}?tab=calendar` },
    { key: "recurring", label: "Recurring", href: `/venue/${id}?tab=recurring` },
    { key: "openplay", label: "Open play", href: `/venue/${id}?tab=openplay` },
    { key: "players", label: "Players", href: `/venue/${id}?tab=players` },
    ...(canManage ? [{ key: "announcements", label: "News", href: `/venue/${id}?tab=announcements` }] : []),
    { key: "courts", label: "Courts", href: `/venue/${id}?tab=courts` },
    ...(canManage ? [{ key: "staff", label: "Staff", href: `/venue/${id}?tab=staff` }] : []),
    ...(role === "owner" ? [{ key: "payments", label: "Payments", href: `/venue/${id}?tab=payments` }, { key: "billing", label: "Statements", href: `/venue/${id}?tab=billing` }] : []),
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
          {tab === "players" && <PlayersTab venueId={id} isOwner={role === "owner"} />}
          {tab === "announcements" && canManage && <Announcements venueId={id} />}
          {tab === "courts" && <><Courts venueId={id} canManage={canManage} /><Rentals venueId={id} canManage={canManage} /></>}
          {tab === "payments" && role === "owner" && <Payments venueId={id} />}
          {tab === "billing" && role === "owner" && <BillingTab venue={venue} />}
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
  const courts = await q<Court>("SELECT id, name, kind, sports, indoor, hourly_rate_cents, active FROM resource WHERE venue_id=$1 ORDER BY sort, created_at", [venueId]);
  return (
    <section className="app-card">
      <h2>Courts, tables and pitches</h2>
      <div className="table-wrap">
        <table className="data-table">
          <thead><tr><th scope="col">Name</th><th scope="col">Sport</th><th scope="col">Type</th><th scope="col">Rate / hour</th>{canManage && <th scope="col">Edit</th>}</tr></thead>
          <tbody>
            {courts.map((c) => (
              <tr key={c.id}>
                <td><strong>{c.name}</strong>{!c.active && <> <span className="badge badge-muted">Inactive</span></>}</td>
                <td>{c.sports.map(sportName).join(", ")}</td>
                <td>{c.kind} · {c.indoor ? "indoor" : "outdoor"}</td>
                <td>{peso(c.hourly_rate_cents)}</td>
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

async function Payments({ venueId }: { venueId: string }) {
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
      <div className="stat-row">
        <div className="stat"><b>{m.bookings}</b><span>Confirmed bookings this month</span></div>
        <div className="stat"><b>{peso(m.collected)}</b><span>Recorded as paid this month</span></div>
        <div className="stat"><b>{peso(m.fees)}</b><span>Playbook booking fees this month (billed monthly)</span></div>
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
    </>
  );
}

async function BillingTab({ venue }: { venue: Venue }) {
  const wk = weekRange(manilaToday());
  const [cut, billing, usage, paused, invoices] = await Promise.all([
    cutSettings(), billingSettings(), usageFor(venue.id, wk.start, wk.end), venuePaused(venue.id),
    q<{ id: string; number: string; period: string; total_cents: number; status: string; due_date: string; overdue: boolean }>(
      `SELECT id, number, to_char(period_start,'Mon DD') || ' – ' || to_char(period_end,'Mon DD, YYYY') AS period, total_cents, status, to_char(due_date,'Mon DD, YYYY') AS due_date,
              (status='open' AND due_date < (now() AT TIME ZONE 'Asia/Manila')::date) AS overdue
         FROM invoice WHERE venue_id=$1 ORDER BY period_start DESC LIMIT 60`,
      [venue.id],
    ),
  ]);
  return (
    <>
      {paused && <div className="alert alert-error">A statement is past due, so new bookings and check-ins are paused. Pay it below and they resume as soon as it is marked paid.</div>}
      <div className="stat-row">
        <div className="stat"><b>{usage.playCount}</b><span>Open-play players this week ({peso(usage.playFees)} cut)</span></div>
        <div className="stat"><b>{usage.courtCount}</b><span>Court bookings this week ({peso(usage.courtFees)} cut)</span></div>
        <div className="stat"><b>{peso(usage.total)}</b><span>Owed to Playbook this week so far</span></div>
      </div>
      <section className="app-card">
        <h2>How it works</h2>
        <ul className="plain-list">
          <li>• Listing on Playbook is free. There is no subscription.</li>
          <li>• Players pay you directly, by cash or online.</li>
          <li>• Playbook&apos;s cut: <strong>{cutText(cut.open_play)}</strong> per open-play player checked in, and <strong>{cutText(cut.court)}</strong> per court booking{cut.staff_bookings ? ", including walk-ins and recurring bookings you add" : " made online"}. No cut on rentals.</li>
          <li>• Every Monday you get a statement for the week before. You have <strong>{billing.due_days} days</strong> to pay it.{billing.auto_pause ? " After that, new bookings and check-ins pause until it is paid." : ""}</li>
        </ul>
      </section>
      <section className="app-card">
        <h2>Statements</h2>
        {invoices.length === 0 ? <p className="hint">No statements yet. The first one arrives the Monday after your first paid week.</p> : (
          <div className="table-wrap">
            <table className="data-table">
              <thead><tr><th scope="col">Statement</th><th scope="col">Week</th><th scope="col">Total</th><th scope="col">Status</th></tr></thead>
              <tbody>
                {invoices.map((i) => (
                  <tr key={i.id}>
                    <td><Link href={`/venue/${venue.id}/invoice/${i.id}`}>{i.number}</Link></td>
                    <td>{i.period}</td>
                    <td>{peso(i.total_cents)}</td>
                    <td><span className={`badge ${i.status === "paid" ? "badge-ok" : i.overdue ? "badge-bad" : i.status === "open" ? "badge-warn" : "badge-muted"}`}>{i.overdue ? "overdue" : i.status}</span>{i.status === "open" && <span className="hint"> · due {i.due_date}</span>}</td>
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
                    <td>{s.players} / {s.max_players}</td>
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
            <div className="field"><label htmlFor="op-fee">Fee per player (₱)</label><input id="op-fee" name="fee" inputMode="decimal" className="input" defaultValue="250" /></div>
          </div>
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
  const [items, followers, threads] = await Promise.all([
    q<{ id: string; title: string; body: string; created_at: string }>("SELECT id, title, body, created_at FROM venue_announcement WHERE venue_id=$1 ORDER BY created_at DESC LIMIT 50", [venueId]),
    q1<{ n: number }>("SELECT count(*)::int AS n FROM venue_follower WHERE venue_id=$1", [venueId]),
    q<{ booking_id: string; ref: string; customer_name: string; body: string; created_at: string; author_side: string }>(
      `SELECT DISTINCT ON (m.booking_id) m.booking_id, b.ref, b.customer_name, m.body, m.created_at, m.author_side
         FROM booking_message m JOIN booking b ON b.id=m.booking_id WHERE b.venue_id=$1 ORDER BY m.booking_id, m.created_at DESC`,
      [venueId],
    ),
  ]);
  const inbox = threads.sort((a, b) => +new Date(b.created_at) - +new Date(a.created_at)).slice(0, 30);
  return (
    <>
      <section className="app-card">
        <h2>Player messages</h2>
        {inbox.length === 0 ? <p className="hint">No messages yet. Players can message you from their booking page.</p> : (
          <ul className="plain-list">
            {inbox.map((t) => (
              <li key={t.booking_id}>
                <Link href={`/bookings/${t.booking_id}#messages`}>{t.customer_name} · {t.ref}</Link> {t.author_side === "player" && <span className="badge badge-warn">needs reply</span>}
                <br /><span className="hint">{t.body.slice(0, 120)} · {when(t.created_at)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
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
