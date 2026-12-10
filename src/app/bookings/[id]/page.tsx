import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import type { Metadata } from "next";
import { HoldTimer } from "@/components/portal/HoldTimer";
import { Flash, PortalHeader, peso, when } from "@/components/portal/Portal";
import { SPORTS } from "@/content/sports";
import { canCancel, refundCents } from "@/lib/booking/engine";
import { formatDate, formatRange } from "@/lib/booking/time";
import { bookingById, confirmBooking, expireHolds, venueById } from "@/lib/server/bookings";
import { decrypt } from "@/lib/server/crypto";
import { q1 } from "@/lib/server/db";
import { emailBookingConfirmed } from "@/lib/server/notify";
import { checkoutPayments } from "@/lib/server/paymongo";
import { getSession, isPlatformAdmin, venueRole } from "@/lib/server/session";
import { cancelBooking, confirmAtVenue, payOnline, updateBookingExtras, uploadBookingReceipt } from "../actions";
import { qrReady, receiptsForBooking, venueQr } from "@/lib/server/receipts";
import { ImageInput } from "@/components/portal/ImageInput";
import { reviewReceipt } from "../../venue/actions";
import { RentalFields } from "@/components/portal/RentalFields";
import { rentalLinesFor, venueRentals } from "@/lib/server/rentals";
import { postBookingMessage } from "../../messages/actions";
import { q } from "@/lib/server/db";

export const metadata: Metadata = { title: "Booking — Playbook", robots: { index: false } };
export const dynamic = "force-dynamic";

const STATUS: Record<string, [string, string]> = {
  held: ["Waiting for confirmation", "badge-warn"], confirmed: ["Confirmed", "badge-ok"], completed: ["Completed", "badge-ok"],
  cancelled: ["Cancelled", "badge-muted"], no_show: ["No-show", "badge-bad"],
};

export default async function BookingPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params;
  const sp = await searchParams;
  const session = await getSession();
  if (!session) redirect(`/login?next=/bookings/${id}`);
  await expireHolds();
  let b = await bookingById(id);
  if (!b) notFound();
  const isPlayer = b.user_id === session.user.id;
  const staffRole = isPlatformAdmin(session.user) ? "owner" : await venueRole(session.user.id, b.venue_id);
  if (!isPlayer && !staffRole) notFound();
  const v = (await venueById(b.venue_id))!;

  // Returning from PayMongo: confirm right away if the payment went through (the webhook does the same).
  let paidNote: string | null = null;
  if (sp.paid && b.checkout_session_id && (b.status === "held" || b.status === "cancelled")) {
    const enc = await q1<{ s: string | null }>("SELECT paymongo_secret_enc AS s FROM venue WHERE id=$1", [v.id]);
    if (enc?.s) {
      try {
        const p = await checkoutPayments(decrypt(enc.s), b.checkout_session_id);
        if (p.paidCents > 0) {
          b = await confirmBooking(b.id, { method: "online", paidCents: p.paidCents, paymentId: p.paymentId ?? undefined });
          paidNote = "Payment received. You're booked!";
          const court = await q1<{ name: string }>("SELECT name FROM resource WHERE id=$1", [b.resource_id]);
          await emailBookingConfirmed(b, v, court?.name ?? "Court");
        } else paidNote = null;
      } catch (e) {
        console.error("payment check failed", e);
      }
    }
  }
  const court = await q1<{ name: string }>("SELECT name FROM resource WHERE id=$1", [b.resource_id]);
  const messages = await q<{ id: string; author_side: string; body: string; created_at: string }>("SELECT id, author_side, body, created_at FROM booking_message WHERE booking_id=$1 ORDER BY created_at", [b.id]);
  const [label, cls] = STATUS[b.status] ?? [b.status, "badge-muted"];
  const sport = SPORTS.find((s) => s.id === b!.sport)?.name ?? b.sport;
  const online = !!v.paymongo_connected_at;
  const cancellable = canCancel(b.status, b.date, b.start_min, Date.now());
  const refundIfNow = refundCents(b.paid_cents, b.date, b.start_min, v.free_cancel_hours, Date.now());
  const balance = Math.max(0, b.price_cents - b.paid_cents);
  const [rentalItems, rentalLines, qr, receipts] = await Promise.all([
    b.status === "held" ? venueRentals(v.id) : Promise.resolve([]), rentalLinesFor({ bookingId: b.id }), venueQr(v.id), receiptsForBooking(b.id),
  ]);
  const pending = receipts.find((r) => r.status === "pending");
  const lastRejected = !pending ? receipts.find((r) => r.status === "rejected") : undefined;
  const free = b.price_cents <= 0;
  const qrOn = qrReady(qr);
  const payNow = b.deposit_cents > 0 && b.deposit_cents < b.price_cents ? b.deposit_cents : b.price_cents;

  return (
    <main id="main" className="app-shell">
      <PortalHeader eyebrow={`Booking ${b.ref}`} title={v.name} actions={<span className={`badge ${cls}`}>{label}</span>} />
      <div className="app-body">
        <div className="container app-stack" style={{ maxWidth: 820 }}>
          <Flash ok={paidNote ?? sp.ok} error={sp.error} />
          {sp.paid && !paidNote && b.status === "held" && <div className="alert alert-info">We&apos;re waiting for PayMongo to confirm your payment. This page updates once it does; refresh in a moment.</div>}
          <section className="app-card">
            <dl className="kv">
              <dt>When</dt><dd>{formatDate(b.date)}, {formatRange(b.start_min, b.end_min)}</dd>
              <dt>Where</dt><dd>{court?.name} · {v.place}<br /><span className="hint">{v.address}</span></dd>
              <dt>Sport</dt><dd>{sport}</dd>
              <dt>Booked by</dt><dd>{b.customer_name}{b.customer_email ? ` · ${b.customer_email}` : ""}</dd>
              {b.party_size && (<><dt>Players</dt><dd>{b.party_size}</dd></>)}
              {rentalLines.length > 0 && (<><dt>Rentals</dt><dd>{rentalLines.map((l) => `${l.qty} × ${l.name}`).join(", ")} · {peso(b.rental_cents)}</dd></>)}
              <dt>Total</dt><dd><strong>{peso(b.price_cents)}</strong>{b.paid_cents > 0 && <> · paid {peso(b.paid_cents)}</>}{b.status !== "cancelled" && balance > 0 && b.status === "confirmed" && <> · <strong>{peso(balance)}</strong> due at the venue</>}</dd>
              {b.status === "cancelled" && (<><dt>Cancelled</dt><dd>{when(b.cancelled_at)}{b.cancel_reason ? ` · ${b.cancel_reason}` : ""}{b.refund_cents > 0 ? ` · refund ${peso(b.refund_cents)}` : ""}</dd></>)}
              {b.checked_in_at && (<><dt>Checked in</dt><dd>{when(b.checked_in_at)}</dd></>)}
            </dl>
          </section>

          {b.status === "held" && isPlayer && (
            <form action={updateBookingExtras} className="app-card form-grid">
              <h2>1. Who&apos;s playing</h2>
              <input type="hidden" name="id" value={b.id} />
              <div className="field"><label htmlFor="party_size">How many people are playing?</label><input id="party_size" name="party_size" type="number" min={1} max={60} className="input" defaultValue={b.party_size ?? 4} required style={{ maxWidth: 120 }} /></div>
              <RentalFields items={rentalItems} />
              <button className="btn btn-sm btn-outline" type="submit">Save players{rentalItems.length > 0 ? " and rentals" : ""}</button>
            </form>
          )}

          {b.status === "held" && isPlayer && (
            <section className="app-card">
              <div className="inline-form"><h2 style={{ marginRight: "auto" }}>2. Confirm your booking</h2>{b.hold_expires_at && <HoldTimer until={b.hold_expires_at} />}</div>
              <p className="hint">{pending ? "Your receipt is with the venue. We keep this time for you until they check it." : "We're holding this time for you. Confirm before the timer runs out."}</p>
              {lastRejected && <div className="alert alert-error">The venue couldn&apos;t accept your receipt: {lastRejected.reason}. Upload a new one or pay another way.</div>}
              {pending ? (
                <div className="alert alert-info">Receipt for {peso(pending.amount_cents)} sent {when(pending.created_at)}{pending.reference ? ` · ref ${pending.reference}` : ""}. You&apos;ll see Confirmed here once {v.name} approves it.</div>
              ) : free ? (
                <form action={confirmAtVenue}>
                  <input type="hidden" name="id" value={b.id} />
                  <button className="btn" type="submit">Confirm free booking</button>
                </form>
              ) : (
              <div className="chip-row">
                {online && (
                  <form action={payOnline}>
                    <input type="hidden" name="id" value={b.id} />
                    <button className="btn" type="submit">Pay {b.deposit_cents > 0 && b.deposit_cents < b.price_cents ? `${peso(b.deposit_cents)} deposit` : peso(b.price_cents)} · GCash, Maya, QR Ph, card</button>
                  </form>
                )}
                {v.allow_pay_at_venue && (
                  <form action={confirmAtVenue}>
                    <input type="hidden" name="id" value={b.id} />
                    <button className={`btn ${online ? "btn-outline" : ""}`} type="submit">Confirm · pay {peso(b.price_cents)} at the venue</button>
                  </form>
                )}
                {!online && !v.allow_pay_at_venue && !qrOn && <p className="hint">This venue hasn&apos;t set up payments yet. Contact them at {v.phone}.</p>}
              </div>
              )}
              {!pending && !free && qrOn && (
                <details className="qr-pay" open={!online && !v.allow_pay_at_venue}>
                  <summary>Pay {peso(payNow)} with the venue&apos;s QR (GCash, Maya or bank) and upload your receipt</summary>
                  <div className="qr-pay-body">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={`/api/venue/${v.id}/qr`} alt={`Payment QR for ${v.name}`} className="qr-pay-img" width={240} height={240} />
                    <div>
                      <p><strong>{qr!.qr_pay_label}</strong></p>
                      <ol className="plain-list">
                        <li>1. Scan or save this QR in your GCash, Maya or bank app.</li>
                        <li>2. Pay exactly <strong>{peso(payNow)}</strong>{payNow < b.price_cents ? ` (deposit; ${peso(b.price_cents - payNow)} at the venue)` : ""}.</li>
                        <li>3. Upload the screenshot of the successful payment below.</li>
                      </ol>
                      <p className="hint">The money goes straight to the venue. Check the account name matches before you pay.</p>
                    </div>
                  </div>
                  <form action={uploadBookingReceipt} className="form-grid">
                    <input type="hidden" name="id" value={b.id} />
                    <div className="field-row">
                      <div className="field"><label htmlFor="amount">Amount you paid (₱)</label><input id="amount" name="amount" inputMode="decimal" className="input" defaultValue={payNow / 100} required /></div>
                      <div className="field"><label htmlFor="reference">Reference number</label><input id="reference" name="reference" className="input" maxLength={60} placeholder="From the receipt" /></div>
                    </div>
                    <ImageInput id="receipt" name="receipt" label="Payment screenshot" required hint="JPG, PNG or WebP. Only you and the venue can see it; it is deleted after 60 days." />
                    <button className="btn" type="submit">Send receipt</button>
                  </form>
                </details>
              )}
            </section>
          )}

          {(staffRole === "owner" || staffRole === "manager") && pending && (
            <section className="app-card">
              <h2>Receipt to review</h2>
              <p>{b.customer_name} says they paid <strong>{peso(pending.amount_cents)}</strong>{pending.reference ? ` · ref ${pending.reference}` : ""} · {when(pending.created_at)}. Booking total {peso(b.price_cents)}.</p>
              {pending.has_image && <p><a href={`/api/receipt/${pending.id}`} target="_blank" rel="noopener">Open the screenshot</a> and check it against your GCash, Maya or bank app before approving.</p>}
              <div className="chip-row">
                <form action={reviewReceipt}><input type="hidden" name="venue_id" value={b.venue_id} /><input type="hidden" name="id" value={pending.id} /><input type="hidden" name="back" value={`/venue/${b.venue_id}?tab=payments`} /><input type="hidden" name="decision" value="approve" /><button className="btn btn-sm" type="submit">Approve and confirm</button></form>
                <form action={reviewReceipt} className="inline-form"><input type="hidden" name="venue_id" value={b.venue_id} /><input type="hidden" name="id" value={pending.id} /><input type="hidden" name="back" value={`/venue/${b.venue_id}?tab=payments`} /><input type="hidden" name="decision" value="reject" /><input className="input" name="reason" placeholder="Reason (the player sees it)" aria-label="Reason for rejecting" /><button className="btn btn-sm btn-outline" type="submit">Reject</button></form>
              </div>
            </section>
          )}

          {cancellable && (isPlayer || staffRole) && (
            <section className="app-card">
              <h3>Cancel booking</h3>
              <p className="hint">
                {isPlayer
                  ? b.paid_cents > 0
                    ? refundIfNow > 0 ? `Cancel now for a full refund of ${peso(refundIfNow)}.` : `Free cancellation ended ${v.free_cancel_hours} hours before the start, so no refund applies.`
                    : "Nothing has been paid, so there's no charge to cancel."
                  : "Cancelling as the venue refunds the full amount paid."}
              </p>
              <form action={cancelBooking} className="inline-form">
                <input type="hidden" name="id" value={b.id} />
                {!isPlayer && <input type="hidden" name="as" value="venue" />}
                <input className="input" name="reason" placeholder="Reason (optional)" aria-label="Reason" />
                <button className="btn btn-sm btn-danger" type="submit">Cancel booking</button>
              </form>
            </section>
          )}
          <section className="app-card" id="messages">
            <h3>Messages</h3>
            <p className="hint">{isPlayer ? `Questions about this booking? Message ${v.name} here.` : "Messages with the player about this booking."}</p>
            {messages.length > 0 && (
              <ul className="thread">
                {messages.map((m) => (
                  <li key={m.id} className={`msg ${m.author_side === (isPlayer ? "player" : "venue") ? "mine" : ""}`}>
                    <span className="msg-who">{m.author_side === "venue" ? v.name : b!.customer_name} · {when(m.created_at)}</span>
                    <p>{m.body}</p>
                  </li>
                ))}
              </ul>
            )}
            <form action={postBookingMessage} className="form-grid">
              <input type="hidden" name="booking_id" value={b.id} />
              {!isPlayer && <input type="hidden" name="as" value="venue" />}
              <textarea className="input textarea" name="body" maxLength={2000} required aria-label="Message" placeholder={isPlayer ? "e.g. Can we add 30 minutes?" : "Reply to the player"} />
              <button className="btn btn-sm" type="submit">Send</button>
            </form>
          </section>
          <p><Link href={isPlayer ? "/account" : `/venue/${b.venue_id}?tab=calendar&date=${b.date}`}>← Back</Link></p>
        </div>
      </div>
    </main>
  );
}
