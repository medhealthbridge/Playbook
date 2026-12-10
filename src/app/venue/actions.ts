"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { audit, q, q1, tx } from "@/lib/server/db";
import { checkLocation, normalizeCity } from "@/lib/geo/places";
import type { VenueFormState } from "@/lib/booking/types";
import { int, pesoToCents, slugify, str } from "@/lib/server/form";
import { requireUser, requireVenueRole, type VenueRole } from "@/lib/server/session";
import { SPORTS } from "@/content/sports";
import { BookingError, bookingById, confirmBooking, courtPrice, expireHolds, venueById, venueResources } from "@/lib/server/bookings";
import { cutCents, makeRef, priceCents } from "@/lib/booking/engine";
import { encrypt, decrypt } from "@/lib/server/crypto";
import { PaymongoError, createCheckout, createWebhook, disableWebhook, keyMode, verifySecretKey } from "@/lib/server/paymongo";
import { cutSettings, platformPaymongo, venuePaused } from "@/lib/server/billing";
import { setLevel } from "@/lib/server/skills";
import { manilaToday } from "@/lib/booking/time";
import { ReceiptError, approveReceipt, cleanImage, qrReady, rejectReceipt, venueQr } from "@/lib/server/receipts";
import { emailBookingConfirmed } from "@/lib/server/notify";

const SPORT_IDS = new Set(SPORTS.map((s) => s.id));
const KIND_FOR: Record<string, string> = { billiards: "table", "table-tennis": "table", futsal: "pitch" };
const back = (path: string, msg: { ok?: string; error?: string }) =>
  redirect(`${path}${path.includes("?") ? "&" : "?"}${msg.ok ? `ok=${encodeURIComponent(msg.ok)}` : `error=${encodeURIComponent(msg.error!)}`}`);

function readCourt(f: FormData, i: number) {
  const name = str(f, `court_name_${i}`, 60);
  const sport = str(f, `court_sport_${i}`, 30);
  const rate = pesoToCents(f, `court_rate_${i}`);
  if (!name) return null;
  return { i, name, sport, rate, indoor: str(f, `court_indoor_${i}`) !== "outdoor" };
}

export async function createVenue(prev: VenueFormState, formData: FormData): Promise<VenueFormState> {
  const user = await requireUser("/venue/new");
  // Whatever goes wrong, the form gets everything back so nothing has to be typed twice.
  const values = Object.fromEntries([...formData.entries()].filter(([k, v]) => !k.startsWith("$") && typeof v === "string")) as Record<string, string>;
  const fail = (error: string, field?: string): VenueFormState => ({ error, field, values, n: (prev?.n ?? 0) + 1 });

  const name = str(formData, "name", 80);
  const country = str(formData, "country", 8).toUpperCase() || "PH";
  // Read well past the limits so an over-long value is refused by checkLocation, not silently cut short.
  const province = str(formData, "province", 120);
  const area = normalizeCity(str(formData, "area", 120), province);
  const address = str(formData, "address", 200);
  const phone = str(formData, "phone", 30);
  const businessName = str(formData, "business_name", 120);
  const regNo = str(formData, "business_reg_no", 60);
  const description = str(formData, "description", 600);
  const open = str(formData, "open_time", 5) || "07:00";
  const close = str(formData, "close_time", 5) || "22:00";
  const deposit = int(formData, "deposit_percent", 50);
  const cancelHours = int(formData, "free_cancel_hours", 24);
  const courts = [0, 1, 2, 3, 4, 5].map((i) => readCourt(formData, i)).filter((c): c is NonNullable<ReturnType<typeof readCourt>> => !!c);

  const placeError = checkLocation(country, province, area);
  if (name.length < 3) return fail("Enter the venue name.", "name");
  if (placeError) return fail(placeError.message, placeError.field);
  if (address.length < 8) return fail("Enter the full address.", "address");
  if (!/^\+?[\d\s-]{7,}$/.test(phone)) return fail("Enter a contact number.", "phone");
  if (businessName.length < 3) return fail("Enter the registered business name.", "business_name");
  if (regNo.length < 4) return fail("Enter the DTI or SEC registration number.", "business_reg_no");
  if (!/^\d{2}:\d{2}$/.test(open) || !/^\d{2}:\d{2}$/.test(close) || open >= close) return fail("Opening hours look wrong: it must open before it closes.", "open_time");
  if (deposit < 0 || deposit > 100) return fail("Deposit must be 0–100%.", "deposit_percent");
  // A row with a sport or a price but no name used to be skipped without a word; say so instead.
  const nameless = [0, 1, 2, 3, 4, 5].find((i) => !str(formData, `court_name_${i}`, 60) && (str(formData, `court_sport_${i}`, 30) || str(formData, `court_rate_${i}`, 30)));
  if (nameless !== undefined) return fail(`Row ${nameless + 1} has a sport or price but no name. Add a name, or clear that row.`, `court_name_${nameless}`);
  if (courts.length === 0) return fail("Add at least one court, table or pitch.", "court_name_0");
  const noSport = courts.find((c) => !SPORT_IDS.has(c.sport as never));
  if (noSport) return fail(`Choose a sport for “${noSport.name}”.`, `court_sport_${noSport.i}`);
  const badRate = courts.find((c) => !Number.isFinite(c.rate) || c.rate < 0);
  if (badRate) return fail(`Enter an hourly rate for “${badRate.name}”, for example 500. Enter 0 if the court is free.`, `court_rate_${badRate.i}`);
  if (!formData.get("agree")) return fail("Please accept the venue agreement.", "agree");
  if (!formData.get("agree_privacy")) return fail("Please accept the Privacy Policy.", "agree_privacy");

  const base = slugify(`${name}-${area}`);
  const taken = await q<{ slug: string }>("SELECT slug FROM venue WHERE slug LIKE $1", [`${base}%`]);
  let slug = base;
  for (let n = 2; taken.some((t) => t.slug === slug); n++) slug = `${base}-${n}`;

  let venueId: string;
  try {
    venueId = await tx(async (run) => {
      const [v] = await run<{ id: string }>(
        `INSERT INTO venue (slug, name, country, province, area, address, phone, description, business_name, business_reg_no, open_time, close_time, deposit_percent, free_cancel_hours, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
        [slug, name, country, province, area, address, phone, description || null, businessName, regNo, open, close, deposit, cancelHours, user.id],
      );
      await run("INSERT INTO venue_member (venue_id, user_id, role) VALUES ($1, $2, 'owner')", [v.id, user.id]);
      let i = 0;
      for (const c of courts) {
        await run(
          `INSERT INTO resource (venue_id, name, kind, sports, indoor, hourly_rate_cents, sort) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [v.id, c.name, KIND_FOR[c.sport] ?? "court", [c.sport], c.indoor, c.rate, i++],
        );
      }
      return v.id;
    });
  } catch (e) {
    console.error("createVenue failed", { user: user.id, error: (e as Error).message });
    return fail("We couldn't save the venue just now. Your answers are still here, please try again in a moment.");
  }
  await audit(user.id, "venue.create", "venue", venueId, { name, area, province, country }).catch((e) => console.error("audit failed", (e as Error).message));
  redirect(`/venue/${venueId}?ok=${encodeURIComponent("Venue submitted. We'll review it and email you once it's approved.")}`);
}

export async function addCourt(formData: FormData) {
  const venueId = str(formData, "venue_id", 60);
  const { user } = await requireVenueRole(venueId, "manager");
  const path = `/venue/${venueId}?tab=courts`;
  const c = readCourt(formData, 0);
  if (!c) back(path, { error: "Enter a name." });
  if (!SPORT_IDS.has(c!.sport as never)) back(path, { error: "Choose a sport." });
  if (!Number.isFinite(c!.rate) || c!.rate < 0) back(path, { error: "Enter an hourly rate (0 if the court is free)." });
  const r = await q1<{ id: string }>(
    `INSERT INTO resource (venue_id, name, kind, sports, indoor, hourly_rate_cents, sort)
     VALUES ($1,$2,$3,$4,$5,$6,(SELECT coalesce(max(sort),0)+1 FROM resource WHERE venue_id=$1)) RETURNING id`,
    [venueId, c!.name, KIND_FOR[c!.sport] ?? "court", [c!.sport], c!.indoor, c!.rate],
  );
  await audit(user.id, "resource.create", "resource", r!.id, { venueId, name: c!.name });
  revalidatePath(`/venue/${venueId}`);
  back(path, { ok: `${c!.name} added.` });
}

export async function updateCourt(formData: FormData) {
  const venueId = str(formData, "venue_id", 60);
  const id = str(formData, "id", 60);
  const { user } = await requireVenueRole(venueId, "manager");
  const path = `/venue/${venueId}?tab=courts`;
  const rate = pesoToCents(formData, "rate");
  const active = str(formData, "active") === "1";
  if (!Number.isFinite(rate) || rate < 0) back(path, { error: "Enter a valid hourly rate (0 if the court is free)." });
  const updated = await q("UPDATE resource SET hourly_rate_cents=$1, active=$2, updated_at=now() WHERE id=$3 AND venue_id=$4 RETURNING id", [rate, active, id, venueId]);
  if (updated.length === 0) back(path, { error: "Court not found at this venue." });
  await audit(user.id, "resource.update", "resource", id, { rate, active });
  revalidatePath(`/venue/${venueId}`);
  back(path, { ok: "Court updated." });
}

export async function updateVenue(formData: FormData) {
  const venueId = str(formData, "venue_id", 60);
  const { user } = await requireVenueRole(venueId, "manager");
  const path = `/venue/${venueId}?tab=settings`;
  const open = str(formData, "open_time", 5);
  const close = str(formData, "close_time", 5);
  const deposit = int(formData, "deposit_percent", 50);
  const cancel = int(formData, "free_cancel_hours", 24);
  const phone = str(formData, "phone", 30);
  const description = str(formData, "description", 600);
  if (!/^\d{2}:\d{2}$/.test(open) || !/^\d{2}:\d{2}$/.test(close) || open >= close) back(path, { error: "Opening hours look wrong." });
  if (deposit < 0 || deposit > 100) back(path, { error: "Deposit must be 0–100%." });
  if (cancel < 0 || cancel > 168) back(path, { error: "Free cancellation must be 0–168 hours." });
  await q(
    "UPDATE venue SET open_time=$1, close_time=$2, deposit_percent=$3, free_cancel_hours=$4, phone=$5, description=$6, updated_at=now() WHERE id=$7",
    [open, close, deposit, cancel, phone, description || null, venueId],
  );
  await audit(user.id, "venue.update", "venue", venueId, { open, close, deposit, cancel });
  revalidatePath(`/venue/${venueId}`);
  back(path, { ok: "Settings saved." });
}

export async function addMember(formData: FormData) {
  const venueId = str(formData, "venue_id", 60);
  const { user, role: myRole } = await requireVenueRole(venueId, "manager");
  const path = `/venue/${venueId}?tab=staff`;
  const email = str(formData, "email", 120).toLowerCase();
  const role = str(formData, "role", 10) as VenueRole;
  if (!["manager", "staff"].includes(role)) back(path, { error: "Choose a role." });
  if (role === "manager" && myRole !== "owner") back(path, { error: "Only the owner can add managers." });
  const target = await q1<{ id: string; name: string }>('SELECT id, name FROM "user" WHERE lower(email) = $1', [email]);
  if (!target) back(path, { error: "No Playbook account uses that email. Ask them to sign up first, then add them." });
  await q(
    "INSERT INTO venue_member (venue_id, user_id, role) VALUES ($1,$2,$3) ON CONFLICT (venue_id, user_id) DO UPDATE SET role = EXCLUDED.role WHERE venue_member.role <> 'owner'",
    [venueId, target!.id, role],
  );
  await audit(user.id, "member.add", "venue", venueId, { userId: target!.id, role });
  revalidatePath(`/venue/${venueId}`);
  back(path, { ok: `${target!.name} added as ${role}.` });
}

export async function removeMember(formData: FormData) {
  const venueId = str(formData, "venue_id", 60);
  const userId = str(formData, "user_id", 60);
  const { user } = await requireVenueRole(venueId, "owner");
  const path = `/venue/${venueId}?tab=staff`;
  await q("DELETE FROM venue_member WHERE venue_id=$1 AND user_id=$2 AND role <> 'owner'", [venueId, userId]);
  await audit(user.id, "member.remove", "venue", venueId, { userId });
  revalidatePath(`/venue/${venueId}`);
  back(path, { ok: "Access removed." });
}

// ---------------------------------------------------------------- Phase 2: calendar

const cal = (venueId: string, date: string) => `/venue/${venueId}?tab=calendar&date=${date}`;
const hm = (s: string) => {
  const m = /^(\d{2}):(\d{2})$/.exec(s);
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
};

const PAUSED = "New bookings and check-ins are paused until your Playbook billing is settled (see Statements).";

export async function walkIn(formData: FormData) {
  const venueId = str(formData, "venue_id", 60);
  const date = str(formData, "date", 10);
  const { user } = await requireVenueRole(venueId, "staff");
  const path = cal(venueId, date);
  const resourceId = str(formData, "resource_id", 60);
  const start = hm(str(formData, "start", 5));
  const dur = int(formData, "duration", 60);
  const name = str(formData, "customer_name", 80) || "Walk-in";
  const phone = str(formData, "customer_phone", 30);
  const paid = pesoToCents(formData, "paid");
  const r = (await venueResources(venueId)).find((x) => x.id === resourceId);
  if (!r) back(path, { error: "Choose a court." });
  if (!Number.isFinite(start) || dur < 15 || dur > 600) back(path, { error: "Check the start time and duration." });
  const price = await courtPrice(venueId, r!, date, dur);
  if (await venuePaused(venueId)) back(path, { error: PAUSED });
  await expireHolds(); // an expired online hold must not block the desk
  try {
    const row = await q1<{ id: string }>(
      `INSERT INTO booking (ref, venue_id, resource_id, customer_name, customer_phone, sport, date, start_min, end_min, status, source, price_cents, deposit_cents, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'held','walk_in',$10,0,$11) RETURNING id`,
      [makeRef(), venueId, r!.id, name, phone || null, r!.sports[0], date, start, start + dur, price, user.id],
    );
    await confirmBooking(row!.id, { method: price <= 0 ? "free" : Number.isFinite(paid) && paid > 0 ? "cash" : "at_venue", paidCents: Number.isFinite(paid) ? paid : 0, actorId: user.id });
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code === "23P01") back(path, { error: "That court is already booked at that time." });
    if (e instanceof BookingError) back(path, { error: e.message });
    throw e;
  }
  revalidatePath(`/venue/${venueId}`);
  back(path, { ok: `Walk-in added for ${name}.` });
}

async function staffBooking(formData: FormData) {
  const venueId = str(formData, "venue_id", 60);
  const id = str(formData, "id", 60);
  const { user } = await requireVenueRole(venueId, "staff");
  const b = await q1<{ id: string; date: string; status: string; price_cents: number; paid_cents: number }>(
    "SELECT id, to_char(date,'YYYY-MM-DD') AS date, status, price_cents, paid_cents FROM booking WHERE id=$1 AND venue_id=$2",
    [id, venueId],
  );
  if (!b) back(`/venue/${venueId}?tab=calendar`, { error: "Booking not found." });
  return { user, venueId, b: b! };
}

export async function checkIn(formData: FormData) {
  const { user, venueId, b } = await staffBooking(formData);
  const collected = pesoToCents(formData, "collected");
  if (b.status !== "confirmed") back(cal(venueId, b.date), { error: "Only confirmed bookings can be checked in." });
  const add = Number.isFinite(collected) ? collected : 0;
  await q(
    `UPDATE booking SET checked_in_at=coalesce(checked_in_at, now()), paid_cents=paid_cents+$2,
            payment_status = CASE WHEN paid_cents+$2 >= price_cents THEN 'paid' WHEN paid_cents+$2 > 0 THEN 'deposit_paid' ELSE payment_status END,
            updated_at=now() WHERE id=$1`,
    [b.id, add],
  );
  await audit(user.id, "booking.check_in", "booking", b.id, { collected: add });
  revalidatePath(`/venue/${venueId}`);
  back(cal(venueId, b.date), { ok: `Checked in${add ? `, collected ₱${(add / 100).toLocaleString("en-PH")}` : ""}.` });
}

export async function markNoShow(formData: FormData) {
  const { user, venueId, b } = await staffBooking(formData);
  if (b.status !== "confirmed") back(cal(venueId, b.date), { error: "Only confirmed bookings can be marked as no-show." });
  await q("UPDATE booking SET status='no_show', updated_at=now() WHERE id=$1", [b.id]);
  await audit(user.id, "booking.no_show", "booking", b.id);
  revalidatePath(`/venue/${venueId}`);
  back(cal(venueId, b.date), { ok: "Marked as no-show." });
}

export async function addBlock(formData: FormData) {
  const venueId = str(formData, "venue_id", 60);
  const date = str(formData, "date", 10);
  const { user } = await requireVenueRole(venueId, "manager");
  const path = cal(venueId, date);
  const resourceId = str(formData, "resource_id", 60);
  const s = hm(str(formData, "start", 5));
  const e = hm(str(formData, "end", 5));
  const reason = str(formData, "reason", 120) || "Maintenance";
  if (!(await venueResources(venueId, false)).some((r) => r.id === resourceId)) back(path, { error: "Choose a court." });
  if (!(s < e)) back(path, { error: "End must be after start." });
  const clash = await q1<{ n: number }>(
    "SELECT count(*)::int AS n FROM booking WHERE resource_id=$1 AND date=$2 AND status IN ('held','confirmed') AND start_min < $4 AND end_min > $3",
    [resourceId, date, s, e],
  );
  if (clash!.n > 0) back(path, { error: "There are bookings in that window. Move or cancel them first." });
  await q("INSERT INTO resource_block (resource_id, date, start_min, end_min, reason, created_by) VALUES ($1,$2,$3,$4,$5,$6)", [resourceId, date, s, e, reason, user.id]);
  await audit(user.id, "block.create", "resource", resourceId, { date, s, e, reason });
  revalidatePath(`/venue/${venueId}`);
  back(path, { ok: "Time blocked." });
}

export async function removeBlock(formData: FormData) {
  const venueId = str(formData, "venue_id", 60);
  const date = str(formData, "date", 10);
  const id = str(formData, "id", 60);
  const { user } = await requireVenueRole(venueId, "manager");
  const removed = await q("DELETE FROM resource_block b USING resource r WHERE b.id=$1 AND r.id=b.resource_id AND r.venue_id=$2 RETURNING b.id", [id, venueId]);
  if (removed.length === 0) back(cal(venueId, date), { error: "Block not found at this venue." });
  await audit(user.id, "block.remove", "venue", venueId, { id });
  revalidatePath(`/venue/${venueId}`);
  back(cal(venueId, date), { ok: "Block removed." });
}

// ---------------------------------------------------------------- Phase 2: payments
export async function connectPaymongo(formData: FormData) {
  const venueId = str(formData, "venue_id", 60);
  const { user } = await requireVenueRole(venueId, "owner");
  const path = `/venue/${venueId}?tab=payments`;
  const pk = str(formData, "public_key", 200);
  const sk = str(formData, "secret_key", 200);
  const pkMode = keyMode(pk);
  const skMode = keyMode(sk);
  if (!pk.startsWith("pk_") || !sk.startsWith("sk_") || !pkMode || pkMode !== skMode) back(path, { error: "Paste your PayMongo public key (pk_…) and secret key (sk_…) from the same mode (test or live)." });
  const base = process.env.BETTER_AUTH_URL || "https://playbook.databridgesol.space";
  try {
    await verifySecretKey(sk);
    const old = await q1<{ id: string | null; s: string | null }>("SELECT paymongo_webhook_id AS id, paymongo_secret_enc AS s FROM venue WHERE id=$1", [venueId]);
    if (old?.id && old.s) await disableWebhook(decrypt(old.s), old.id);
    const wh = await createWebhook(sk, `${base}/api/paymongo/webhook/${venueId}`);
    await q(
      `UPDATE venue SET paymongo_public_key=$2, paymongo_secret_enc=$3, paymongo_webhook_id=$4, paymongo_webhook_secret_enc=$5,
              paymongo_livemode=$6, paymongo_connected_at=now(), updated_at=now() WHERE id=$1`,
      [venueId, pk, encrypt(sk), wh.id, encrypt(wh.secretKey), skMode === "live"],
    );
  } catch (e) {
    if (e instanceof PaymongoError) back(path, { error: `PayMongo said: ${e.message}` });
    console.error("paymongo connect failed", e);
    back(path, { error: "Couldn't reach PayMongo. Please try again." });
  }
  await audit(user.id, "payments.connect", "venue", venueId, { mode: skMode });
  revalidatePath(`/venue/${venueId}`);
  back(path, { ok: `PayMongo connected (${skMode} mode). Players can now pay you online.` });
}

export async function disconnectPaymongo(formData: FormData) {
  const venueId = str(formData, "venue_id", 60);
  const { user } = await requireVenueRole(venueId, "owner");
  const old = await q1<{ id: string | null; s: string | null }>("SELECT paymongo_webhook_id AS id, paymongo_secret_enc AS s FROM venue WHERE id=$1", [venueId]);
  if (old?.id && old.s) await disableWebhook(decrypt(old.s), old.id).catch(() => {});
  await q(
    `UPDATE venue SET paymongo_public_key=NULL, paymongo_secret_enc=NULL, paymongo_webhook_id=NULL, paymongo_webhook_secret_enc=NULL,
            paymongo_livemode=NULL, paymongo_connected_at=NULL, updated_at=now() WHERE id=$1`,
    [venueId],
  );
  await audit(user.id, "payments.disconnect", "venue", venueId);
  revalidatePath(`/venue/${venueId}`);
  back(`/venue/${venueId}?tab=payments`, { ok: "PayMongo disconnected." });
}

export async function setPayAtVenue(formData: FormData) {
  const venueId = str(formData, "venue_id", 60);
  const { user } = await requireVenueRole(venueId, "manager");
  const allow = str(formData, "allow") === "1";
  const v = await venueById(venueId);
  const qr = await venueQr(venueId);
  if (!allow && !v?.paymongo_connected_at && !qrReady(qr)) back(`/venue/${venueId}?tab=payments`, { error: "Connect PayMongo or turn on QR payments before turning off pay-at-venue, or players can't book." });
  await q("UPDATE venue SET allow_pay_at_venue=$2, updated_at=now() WHERE id=$1", [venueId, allow]);
  await audit(user.id, "payments.pay_at_venue", "venue", venueId, { allow });
  revalidatePath(`/venue/${venueId}`);
  back(`/venue/${venueId}?tab=payments`, { ok: allow ? "Players can confirm now and pay at the venue." : "Players must pay online to confirm." });
}

// ---------------------------------------------------------------- Pay by QR (the venue's own GCash / Maya / bank QR)
export async function saveQrPay(formData: FormData) {
  const venueId = str(formData, "venue_id", 60);
  const { user } = await requireVenueRole(venueId, "manager");
  const path = `/venue/${venueId}?tab=payments`;
  const enabled = str(formData, "enabled") === "1";
  const label = str(formData, "label", 120);
  const file = formData.get("qr");
  const hasFile = file && typeof file !== "string" && file.size > 0;
  let img: { data: Buffer; mime: string } | null = null;
  if (hasFile) {
    try {
      img = await cleanImage(file, "qr");
    } catch (e) {
      if (e instanceof ReceiptError) back(path, { error: e.message });
      throw e;
    }
  }
  const cur = await venueQr(venueId);
  if (enabled && !img && !cur?.has_qr) back(path, { error: "Upload your QR code image first." });
  if (enabled && label.length < 3) back(path, { error: "Add the account name shown on the QR (for example: GCash · Juan D. · 0917 ••• 1234), so players can check they're paying you." });
  await q(
    "UPDATE venue SET qr_pay_enabled=$2, qr_pay_label=$3, qr_pay_image=coalesce($4, qr_pay_image), qr_pay_mime=coalesce($5, qr_pay_mime), updated_at=now() WHERE id=$1",
    [venueId, enabled, label || null, img?.data ?? null, img?.mime ?? null],
  );
  await audit(user.id, "payments.qr", "venue", venueId, { enabled, newImage: !!img });
  revalidatePath(`/venue/${venueId}`);
  back(path, { ok: enabled ? "QR payments are on. Players see your QR and upload their receipt; you approve it under Payments." : "QR payments saved (off)." });
}

export async function reviewReceipt(formData: FormData) {
  const venueId = str(formData, "venue_id", 60);
  const { user } = await requireVenueRole(venueId, "manager");
  const path = str(formData, "back", 200).startsWith(`/venue/${venueId}`) ? str(formData, "back", 200) : `/venue/${venueId}?tab=payments`;
  const id = str(formData, "id", 60);
  const approve = str(formData, "decision") === "approve";
  const reason = str(formData, "reason", 200);
  if (!approve && reason.length < 4) back(path, { error: "Say why you're rejecting it (for example: amount doesn't match, no payment received). The player sees this." });
  try {
    const r = approve ? await approveReceipt(id, venueId, user.id) : await rejectReceipt(id, venueId, user.id, reason);
    if (approve && r.booking_id) {
      const b = await bookingById(r.booking_id);
      const v = await venueById(venueId);
      const court = b && (await q1<{ name: string }>("SELECT name FROM resource WHERE id=$1", [b.resource_id]));
      if (b && v) await emailBookingConfirmed(b, v, court?.name ?? "Court").catch((e) => console.error("confirm email failed", e));
    }
  } catch (e) {
    if (e instanceof ReceiptError) back(path, { error: e.message });
    throw e;
  }
  revalidatePath(`/venue/${venueId}`);
  back(path, { ok: approve ? "Payment approved." : "Receipt rejected. The player can upload again or pay another way." });
}

// ---------------------------------------------------------------- Free days
export async function addFreeDay(formData: FormData) {
  const venueId = str(formData, "venue_id", 60);
  const { user } = await requireVenueRole(venueId, "manager");
  const path = `/venue/${venueId}?tab=courts`;
  const date = str(formData, "date", 10);
  const courts = formData.getAll("courts").map(String).slice(0, 50);
  const note = str(formData, "note", 120);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < manilaToday()) back(path, { error: "Pick today or a later date." });
  if (courts.length) {
    const owned = await q1<{ n: number }>("SELECT count(*)::int AS n FROM resource WHERE venue_id=$1 AND id = ANY($2)", [venueId, courts]);
    if (owned!.n !== courts.length) back(path, { error: "Choose courts from this venue." });
  }
  await q(
    `INSERT INTO venue_free_day (venue_id, date, resource_ids, note, created_by) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (venue_id, date) DO UPDATE SET resource_ids=EXCLUDED.resource_ids, note=EXCLUDED.note`,
    [venueId, date, courts.length ? courts : null, note || null, user.id],
  );
  await audit(user.id, "venue.free_day", "venue", venueId, { date, courts: courts.length || "all" });
  revalidatePath(`/venue/${venueId}`);
  back(path, { ok: `Free play on ${date}: new bookings ${courts.length ? "on those courts " : ""}are ₱0 and carry no Playbook cut. Bookings already made keep their price.` });
}

export async function removeFreeDay(formData: FormData) {
  const venueId = str(formData, "venue_id", 60);
  const { user } = await requireVenueRole(venueId, "manager");
  const id = str(formData, "id", 60);
  await q("DELETE FROM venue_free_day WHERE id=$1 AND venue_id=$2", [id, venueId]);
  await audit(user.id, "venue.free_day_remove", "venue", venueId, { id });
  revalidatePath(`/venue/${venueId}`);
  back(`/venue/${venueId}?tab=courts`, { ok: "Free day removed." });
}

// ---------------------------------------------------------------- Phase 3: billing

export async function payInvoice(formData: FormData) {
  const venueId = str(formData, "venue_id", 60);
  const id = str(formData, "id", 60);
  await requireVenueRole(venueId, "owner");
  const path = `/venue/${venueId}/invoice/${id}`;
  const inv = await q1<{ number: string; total_cents: number; status: string; email: string; name: string }>(
    `SELECT i.number, i.total_cents, i.status, u.email, v.name FROM invoice i JOIN venue v ON v.id=i.venue_id
       JOIN venue_member m ON m.venue_id=v.id AND m.role='owner' JOIN "user" u ON u.id=m.user_id WHERE i.id=$1 AND i.venue_id=$2 LIMIT 1`,
    [id, venueId],
  );
  if (!inv || inv.status !== "open") back(path, { error: "This statement isn't open for payment." });
  const pm = await platformPaymongo();
  if (!pm) back(path, { error: "Online payment isn't available yet. Use the payment instructions below." });
  const base = process.env.BETTER_AUTH_URL || "https://playbook.databridgesol.space";
  let url: string;
  try {
    const c = await createCheckout(decrypt(pm!.secret_enc), {
      amountCents: inv!.total_cents, name: `Playbook invoice ${inv!.number}`, description: `${inv!.name} · ${inv!.number}`, reference: inv!.number,
      successUrl: `${base}${path}?paid=1`, cancelUrl: `${base}${path}`, customer: { name: inv!.name, email: inv!.email }, metadata: { invoice_id: id, venue_id: venueId },
    });
    await q("UPDATE invoice SET checkout_session_id=$2 WHERE id=$1", [id, c.id]);
    url = c.url;
  } catch (e) {
    console.error("invoice checkout failed", e);
    back(path, { error: "Couldn't start the payment. Please try again." });
  }
  redirect(url!);
}

/** Owner buys Playbook credit (pay-first): a checkout on Playbook's own PayMongo account. */
export async function topUpCredit(formData: FormData) {
  const venueId = str(formData, "venue_id", 60);
  await requireVenueRole(venueId, "owner");
  const path = `/venue/${venueId}?tab=billing`;
  const cents = pesoToCents(formData, "amount");
  if (!Number.isFinite(cents) || cents < 10000 || cents > 50_000_000) back(path, { error: "Top up at least ₱100." });
  const pm = await platformPaymongo();
  if (!pm) back(path, { error: "Online top-up isn't available yet. Use the payment instructions below and Playbook will add the credit." });
  const v = await q1<{ name: string; email: string }>(
    `SELECT v.name, u.email FROM venue v JOIN venue_member m ON m.venue_id=v.id AND m.role='owner' JOIN "user" u ON u.id=m.user_id WHERE v.id=$1 LIMIT 1`,
    [venueId],
  );
  const base = process.env.BETTER_AUTH_URL || "https://playbook.databridgesol.space";
  let url = "";
  try {
    const c = await createCheckout(decrypt(pm!.secret_enc), {
      amountCents: cents, name: "Playbook credit", description: `${v?.name ?? "Venue"} · pay-first credit`, reference: `CR-${venueId.slice(0, 6).toUpperCase()}`,
      successUrl: `${base}${path}&topup=1`, cancelUrl: `${base}${path}`, customer: { name: v?.name ?? "Venue", email: v?.email ?? "" }, metadata: { credit_topup: venueId },
    });
    await q("UPDATE venue SET credit_checkout_id=$2 WHERE id=$1", [venueId, c.id]);
    url = c.url;
  } catch (e) {
    console.error("credit checkout failed", e);
    back(path, { error: "Couldn't start the payment. Please try again." });
  }
  redirect(url);
}

// ---------------------------------------------------------------- Recurring bookings
export async function createSeries(formData: FormData) {
  const venueId = str(formData, "venue_id", 60);
  const { user } = await requireVenueRole(venueId, "manager");
  await expireHolds();
  if (await venuePaused(venueId)) back(`/venue/${venueId}?tab=recurring`, { error: PAUSED });
  const cut = await cutSettings();
  const path = `/venue/${venueId}?tab=recurring`;
  const resourceId = str(formData, "resource_id", 60);
  const first = str(formData, "first_date", 10);
  const start = hm(str(formData, "start", 5));
  const dur = int(formData, "duration", 60);
  const weeks = int(formData, "weeks", 8);
  const name = str(formData, "customer_name", 80);
  const phone = str(formData, "customer_phone", 30);
  const email = str(formData, "customer_email", 120);
  const notes = str(formData, "notes", 200);
  const r = (await venueResources(venueId)).find((x) => x.id === resourceId);
  const v = await venueById(venueId);
  if (!r || !v) back(path, { error: "Choose a court." });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(first) || !Number.isFinite(start) || dur < 15 || dur > 600) back(path, { error: "Check the start date, time and duration." });
  if (weeks < 1 || weeks > 52) back(path, { error: "Weeks must be 1–52." });
  if (name.length < 2) back(path, { error: "Enter who the booking is for (team or person)." });
  const [oh, om] = v!.open_time.split(":").map(Number);
  const [ch, cm] = v!.close_time.split(":").map(Number);
  if (start < oh * 60 + om || start + dur > ch * 60 + cm) back(path, { error: "That time is outside opening hours." });
  const priceInput = pesoToCents(formData, "price");
  const price = Number.isFinite(priceInput) && priceInput >= 0 && String(formData.get("price") ?? "").trim() !== "" ? priceInput : priceCents(r!.hourly_rate_cents, dur);
  const freeDates = new Set((await q<{ d: string }>("SELECT to_char(date,'YYYY-MM-DD') AS d FROM venue_free_day WHERE venue_id=$1 AND (resource_ids IS NULL OR $2 = ANY(resource_ids))", [venueId, r!.id])).map((x) => x.d));
  const weekday = new Date(`${first}T12:00:00Z`).getUTCDay();
  const series = await q1<{ id: string }>(
    `INSERT INTO booking_series (venue_id, resource_id, customer_name, customer_phone, customer_email, weekday, start_min, end_min, first_date, weeks, price_cents, notes, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
    [venueId, r!.id, name, phone || null, email || null, weekday, start, start + dur, first, weeks, price, notes || null, user.id],
  );
  const made: string[] = [];
  const skipped: string[] = [];
  for (let i = 0; i < weeks; i++) {
    const [y, m, d] = first.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + i * 7));
    const date = dt.toISOString().slice(0, 10);
    const blocked = await q1<{ n: number }>("SELECT count(*)::int AS n FROM resource_block WHERE resource_id=$1 AND date=$2 AND start_min < $4 AND end_min > $3", [r!.id, date, start, start + dur]);
    if (blocked!.n > 0) {
      skipped.push(date);
      continue;
    }
    const dayPrice = freeDates.has(date) ? 0 : price;
    try {
      await q(
        `INSERT INTO booking (ref, venue_id, resource_id, customer_name, customer_phone, customer_email, sport, date, start_min, end_min, status, source,
                              price_cents, deposit_cents, pay_method, confirmed_at, series_id, notes, created_by, platform_fee_cents)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'confirmed','staff',$11,0,$16,now(),$12,$13,$14,$15)`,
        [makeRef(), venueId, r!.id, name, phone || null, email || null, r!.sports[0], date, start, start + dur, dayPrice, series!.id, notes || null, user.id, cut.staff_bookings ? cutCents(dayPrice, cut.court) : 0, dayPrice > 0 ? "at_venue" : "free"],
      );
      made.push(date);
    } catch (e) {
      if ((e as { code?: string }).code === "23P01" || (e as { code?: string }).code === "23505") skipped.push(date);
      else throw e;
    }
  }
  if (made.length === 0) await q("DELETE FROM booking_series WHERE id=$1", [series!.id]);
  else await audit(user.id, "series.create", "booking_series", series!.id, { weeks, made: made.length, skipped });
  revalidatePath(`/venue/${venueId}`);
  back(path, made.length
    ? { ok: `${made.length} weekly booking${made.length > 1 ? "s" : ""} created for ${name}.${skipped.length ? ` Skipped (already booked or blocked): ${skipped.join(", ")}.` : ""}` }
    : { error: `No dates were free. Skipped: ${skipped.join(", ")}.` });
}

export async function cancelSeries(formData: FormData) {
  const venueId = str(formData, "venue_id", 60);
  const id = str(formData, "id", 60);
  const { user } = await requireVenueRole(venueId, "manager");
  const r = await q1<{ n: number }>(
    `WITH c AS (UPDATE booking SET status='cancelled', cancelled_at=now(), cancel_reason='Recurring booking cancelled', updated_at=now()
                 WHERE series_id=$1 AND venue_id=$2 AND status IN ('held','confirmed') AND date >= (now() AT TIME ZONE 'Asia/Manila')::date RETURNING id)
     SELECT count(*)::int AS n FROM c`,
    [id, venueId],
  );
  await q("UPDATE booking_series SET status='cancelled' WHERE id=$1 AND venue_id=$2", [id, venueId]);
  await audit(user.id, "series.cancel", "booking_series", id, { cancelled: r?.n ?? 0 });
  revalidatePath(`/venue/${venueId}`);
  back(`/venue/${venueId}?tab=recurring`, { ok: `Recurring booking cancelled (${r?.n ?? 0} upcoming dates freed).` });
}

// ---------------------------------------------------------------- rentals and players

export async function addRental(formData: FormData) {
  const venueId = str(formData, "venue_id", 60);
  const { user } = await requireVenueRole(venueId, "manager");
  const path = `/venue/${venueId}?tab=courts`;
  const name = str(formData, "name", 60);
  const price = pesoToCents(formData, "price");
  if (name.length < 2) back(path, { error: "Enter what you rent out (for example: Paddle)." });
  if (!Number.isFinite(price) || price < 0) back(path, { error: "Enter a rental price." });
  await q("INSERT INTO rental_item (venue_id, name, price_cents) VALUES ($1,$2,$3)", [venueId, name, price]);
  await audit(user.id, "rental.add", "venue", venueId, { name, price });
  revalidatePath(`/venue/${venueId}`);
  back(path, { ok: `${name} added to rentals.` });
}

export async function updateRental(formData: FormData) {
  const venueId = str(formData, "venue_id", 60);
  const { user } = await requireVenueRole(venueId, "manager");
  const path = `/venue/${venueId}?tab=courts`;
  const price = pesoToCents(formData, "price");
  if (!Number.isFinite(price) || price < 0) back(path, { error: "Enter a rental price." });
  const r = await q1<{ id: string }>("UPDATE rental_item SET price_cents=$3, active=$4 WHERE id=$1 AND venue_id=$2 RETURNING id",
    [str(formData, "id", 60), venueId, price, str(formData, "active") === "1"]);
  if (!r) back(path, { error: "Rental item not found at this venue." });
  await audit(user.id, "rental.update", "venue", venueId, { id: r!.id, price });
  revalidatePath(`/venue/${venueId}`);
  back(path, { ok: "Rental updated." });
}

/** The player must have booked or joined open play at this venue for venue staff to manage them. */
async function venuePlayer(venueId: string, userId: string) {
  return q1<{ id: string; name: string }>(
    `SELECT u.id, u.name FROM "user" u WHERE u.id=$2 AND (
       EXISTS (SELECT 1 FROM booking b WHERE b.venue_id=$1 AND b.user_id=u.id)
       OR EXISTS (SELECT 1 FROM open_play_player p JOIN open_play_session s ON s.id=p.session_id WHERE s.venue_id=$1 AND p.user_id=u.id))`,
    [venueId, userId],
  );
}

export async function setPlayerLevel(formData: FormData) {
  const venueId = str(formData, "venue_id", 60);
  const { user } = await requireVenueRole(venueId, "staff");
  const path = `/venue/${venueId}?tab=players`;
  const level = str(formData, "level", 15);
  const sport = str(formData, "sport", 30);
  if (!["beginner", "intermediate", "advanced"].includes(level) || !SPORTS.some((s) => s.id === sport)) back(path, { error: "Choose a sport and level." });
  const p = await venuePlayer(venueId, str(formData, "user_id", 60));
  if (!p) back(path, { error: "Player not found at this venue." });
  await setLevel(p!.id, sport, level as "beginner" | "intermediate" | "advanced");
  await audit(user.id, "player.level", "user", p!.id, { venueId, sport, level });
  revalidatePath(`/venue/${venueId}`);
  back(path, { ok: `${p!.name} set to ${level === "advanced" ? "expert" : level}.` });
}

export async function blockPlayer(formData: FormData) {
  const venueId = str(formData, "venue_id", 60);
  const { user } = await requireVenueRole(venueId, "owner");
  const path = `/venue/${venueId}?tab=players`;
  const unblock = str(formData, "action") === "unblock";
  const p = await venuePlayer(venueId, str(formData, "user_id", 60));
  if (!p) back(path, { error: "Player not found at this venue." });
  if (unblock) await q("DELETE FROM venue_player_block WHERE venue_id=$1 AND user_id=$2", [venueId, p!.id]);
  else {
    const reason = str(formData, "reason", 200);
    if (reason.length < 4) back(path, { error: "Give a reason for blocking this player." });
    await q("INSERT INTO venue_player_block (venue_id, user_id, reason, created_by) VALUES ($1,$2,$3,$4) ON CONFLICT (venue_id, user_id) DO UPDATE SET reason=EXCLUDED.reason", [venueId, p!.id, reason, user.id]);
  }
  await audit(user.id, unblock ? "player.unblock" : "player.block", "user", p!.id, { venueId });
  revalidatePath(`/venue/${venueId}`);
  back(path, { ok: unblock ? `${p!.name} can book here again.` : `${p!.name} can no longer book or join here.` });
}
