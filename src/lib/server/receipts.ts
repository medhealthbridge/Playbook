import "server-only";
import sharp from "sharp";
import { audit, q, q1, tx } from "./db";
import { BookingError, confirmBooking } from "./bookings";
import { markOpenPlayPaid } from "./openplay";

/** Pay-by-QR: the venue shows its own GCash/Maya/bank QR, the player pays and uploads a screenshot, the venue approves.
 *  Playbook never sees the money. A receipt here is proof of payment for the venue, not an official (BIR) receipt. */

export class ReceiptError extends Error {}

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const KEEP_DAYS = 60;

function sniff(buf: Buffer): "jpeg" | "png" | "webp" | null {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpeg";
  if (buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (buf.length > 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "webp";
  return null;
}

/** Check an uploaded image by its bytes (not its name or declared type), then re-encode it: this strips EXIF (location, device) and anything hidden in the file. */
export async function cleanImage(file: FormDataEntryValue | null, kind: "receipt" | "qr"): Promise<{ data: Buffer; mime: string }> {
  if (!file || typeof file === "string" || file.size === 0) throw new ReceiptError(kind === "qr" ? "Choose your QR code image." : "Attach a screenshot of your payment.");
  if (file.size > MAX_UPLOAD_BYTES) throw new ReceiptError("That image is too large. Use a screenshot under 5 MB.");
  const buf = Buffer.from(await file.arrayBuffer());
  if (!sniff(buf)) throw new ReceiptError("Upload a JPG, PNG or WebP image.");
  try {
    const img = sharp(buf, { limitInputPixels: 40_000_000 }).rotate();
    // QR codes stay PNG so the squares stay sharp; receipts become a smaller JPEG.
    const data = kind === "qr"
      ? await img.resize({ width: 1000, height: 1000, fit: "inside", withoutEnlargement: true }).png().toBuffer()
      : await img.resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();
    return { data, mime: kind === "qr" ? "image/png" : "image/jpeg" };
  } catch {
    throw new ReceiptError("That image couldn't be read. Try another screenshot.");
  }
}

export type Receipt = {
  id: string; venue_id: string; booking_id: string | null; open_play_player_id: string | null; amount_cents: number; reference: string | null;
  status: "pending" | "approved" | "rejected"; reason: string | null; created_by: string | null; created_at: string; reviewed_at: string | null; has_image: boolean;
};
const COLS = "id, venue_id, booking_id, open_play_player_id, amount_cents, reference, status, reason, created_by, created_at, reviewed_at, (image IS NOT NULL) AS has_image";

export const receiptsForBooking = (bookingId: string) => q<Receipt>(`SELECT ${COLS} FROM payment_receipt WHERE booking_id=$1 ORDER BY created_at DESC`, [bookingId]);
export const receiptsForPlayer = (playerId: string) => q<Receipt>(`SELECT ${COLS} FROM payment_receipt WHERE open_play_player_id=$1 ORDER BY created_at DESC`, [playerId]);
export const receiptById = (id: string) => q1<Receipt>(`SELECT ${COLS} FROM payment_receipt WHERE id=$1`, [id]);

export const pendingReceipts = (venueId: string) =>
  q<Receipt & { who: string; what: string; due_cents: number; when_label: string }>(
    `SELECT r.id, r.venue_id, r.booking_id, r.open_play_player_id, r.amount_cents, r.reference, r.status, r.reason, r.created_by, r.created_at, r.reviewed_at, (r.image IS NOT NULL) AS has_image,
            coalesce(b.customer_name, p.name) AS who,
            CASE WHEN b.id IS NOT NULL THEN 'Court booking ' || b.ref ELSE 'Open play · ' || s.title END AS what,
            CASE WHEN b.id IS NOT NULL THEN greatest(0, b.price_cents - b.paid_cents) ELSE 0 END AS due_cents,
            to_char(coalesce(b.date, s.date), 'Mon DD') AS when_label
       FROM payment_receipt r
       LEFT JOIN booking b ON b.id = r.booking_id
       LEFT JOIN open_play_player p ON p.id = r.open_play_player_id
       LEFT JOIN open_play_session s ON s.id = p.session_id
      WHERE r.venue_id=$1 AND r.status='pending' ORDER BY r.created_at`,
    [venueId],
  );

export const venueQr = (venueId: string) =>
  q1<{ qr_pay_enabled: boolean; qr_pay_label: string | null; has_qr: boolean }>(
    "SELECT qr_pay_enabled, qr_pay_label, (qr_pay_image IS NOT NULL) AS has_qr FROM venue WHERE id=$1",
    [venueId],
  );
export const qrReady = (v: { qr_pay_enabled: boolean; has_qr: boolean } | null | undefined) => !!v && v.qr_pay_enabled && v.has_qr;

function amountOk(cents: number) {
  if (!Number.isFinite(cents) || cents <= 0) throw new ReceiptError("Enter the amount you paid.");
  if (cents > 10_000_000) throw new ReceiptError("Check the amount you paid.");
}

/** Player uploads proof for a held court booking. The hold is stretched (up to 12 hours, never past the start) so the venue has time to check. */
export async function submitBookingReceipt(bookingId: string, userId: string, amountCents: number, reference: string, image: { data: Buffer; mime: string }) {
  amountOk(amountCents);
  return tx(async (run) => {
    const [b] = await run<{ id: string; venue_id: string; status: string; user_id: string | null; expired: boolean }>(
      "SELECT id, venue_id, status, user_id, (hold_expires_at < now()) AS expired FROM booking WHERE id=$1 FOR UPDATE",
      [bookingId],
    );
    if (!b || b.user_id !== userId) throw new ReceiptError("Booking not found.");
    if (b.status !== "held" || b.expired) throw new ReceiptError("This booking isn't waiting for payment any more.");
    const [r] = await run<{ id: string }>(
      `INSERT INTO payment_receipt (venue_id, booking_id, amount_cents, reference, image, mime, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING id`,
      [b.venue_id, b.id, amountCents, reference || null, image.data, image.mime, userId],
    );
    if (!r) throw new ReceiptError("Your receipt is already waiting for the venue to check it.");
    await run(
      `UPDATE booking SET hold_expires_at = greatest(hold_expires_at, least(now() + interval '12 hours', ((date + make_interval(mins => start_min)) AT TIME ZONE 'Asia/Manila'))), updated_at=now()
        WHERE id=$1`,
      [b.id],
    );
    await run("INSERT INTO audit_log (actor_id, action, target_type, target_id, meta) VALUES ($1,'receipt.submit','booking',$2,$3)", [userId, b.id, JSON.stringify({ receipt: r.id, amountCents })]);
    return r.id;
  });
}

/** Group leader uploads proof for what their group owes in an open-play session. */
export async function submitPlayerReceipt(leaderId: string, venueId: string, userId: string, amountCents: number, reference: string, image: { data: Buffer; mime: string }) {
  amountOk(amountCents);
  const r = await q1<{ id: string }>(
    `INSERT INTO payment_receipt (venue_id, open_play_player_id, amount_cents, reference, image, mime, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING id`,
    [venueId, leaderId, amountCents, reference || null, image.data, image.mime, userId],
  );
  if (!r) throw new ReceiptError("Your receipt is already waiting for the venue to check it.");
  await audit(userId, "receipt.submit", "open_play_player", leaderId, { receipt: r.id, amountCents });
  return r.id;
}

/** Venue approves: the booking is confirmed (method "qr"), or the group is marked paid. Each receipt is approved once. */
export async function approveReceipt(id: string, venueId: string, actorId: string) {
  const claimed = await q1<Receipt>(
    `UPDATE payment_receipt SET status='approved', reviewed_by=$3, reviewed_at=now() WHERE id=$1 AND venue_id=$2 AND status='pending' RETURNING ${COLS}`,
    [id, venueId, actorId],
  );
  if (!claimed) throw new ReceiptError("That receipt was already reviewed.");
  try {
    if (claimed.booking_id) {
      const b = await q1<{ paid_cents: number }>("SELECT paid_cents FROM booking WHERE id=$1", [claimed.booking_id]);
      await confirmBooking(claimed.booking_id, { method: "qr", paidCents: (b?.paid_cents ?? 0) + claimed.amount_cents, paymentId: `receipt:${id}`, actorId });
    } else if (claimed.open_play_player_id) {
      await markOpenPlayPaid(claimed.open_play_player_id, claimed.amount_cents, `receipt:${id}`, { method: "qr" });
    }
  } catch (e) {
    // Couldn't apply it (for example the slot was taken after the hold ran out): put it back so the venue can reject and refund.
    await q("UPDATE payment_receipt SET status='pending', reviewed_by=NULL, reviewed_at=NULL WHERE id=$1", [id]);
    if (e instanceof BookingError) throw new ReceiptError(`${e.message} Reject the receipt and return the money to the player.`);
    if ((e as { code?: string }).code === "23P01") throw new ReceiptError("Someone else booked that time after the hold ran out. Reject the receipt and return the money to the player.");
    throw e;
  }
  await audit(actorId, "receipt.approve", "payment_receipt", id, { amount: claimed.amount_cents });
  return claimed;
}

/** Venue rejects with a reason. A held booking gets 30 more minutes so the player can upload again or pay another way. */
export async function rejectReceipt(id: string, venueId: string, actorId: string, reason: string) {
  const r = await q1<Receipt>(
    `UPDATE payment_receipt SET status='rejected', reason=$4, reviewed_by=$3, reviewed_at=now() WHERE id=$1 AND venue_id=$2 AND status='pending' RETURNING ${COLS}`,
    [id, venueId, actorId, reason],
  );
  if (!r) throw new ReceiptError("That receipt was already reviewed.");
  if (r.booking_id) await q("UPDATE booking SET hold_expires_at = now() + interval '30 minutes', updated_at=now() WHERE id=$1 AND status='held'", [r.booking_id]);
  await audit(actorId, "receipt.reject", "payment_receipt", id, { reason });
  return r;
}

/** Receipt screenshots are only needed while a payment is checked. Clear the images after 60 days; the record stays. */
export async function purgeOldReceiptImages() {
  const r = await q<{ id: string }>(`UPDATE payment_receipt SET image=NULL WHERE image IS NOT NULL AND created_at < now() - make_interval(days => $1) RETURNING id`, [KEEP_DAYS]);
  return r.length;
}
