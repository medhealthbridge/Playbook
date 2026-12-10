import "server-only";
import { addDays, manilaToday } from "@/lib/booking/time";
import { periodRange, type CutRule } from "@/lib/booking/engine";
import { audit, q, q1, tx } from "./db";
import { actionEmail, sendEmail } from "./email";

export type CutSettings = { open_play: CutRule; court: CutRule; staff_bookings: boolean };
export type Period = "weekly" | "monthly";
export type BillingSettings = {
  manual_instructions: string; due_days: number; auto_pause?: boolean;
  /** How often statements are made. */
  period?: Period;
  /** Switch a venue to pay-first credit after this many late statements (0 = never automatically). */
  prepaid_after_late?: number;
};
export type PlatformPaymongo = { public_key: string; secret_enc: string; webhook_id: string; webhook_secret_enc: string; livemode: boolean; connected_at: string };

export const DEFAULT_CUT: CutSettings = {
  open_play: { mode: "fixed", value: 3000, min_cents: 0 },
  court: { mode: "percent", value: 20, min_cents: 0 },
  staff_bookings: true,
};

async function setting<T>(key: string, fallback: T): Promise<T> {
  const r = await q1<{ value: T }>("SELECT value FROM platform_setting WHERE key=$1", [key]);
  return (r?.value as T) ?? fallback;
}
export const cutSettings = async (): Promise<CutSettings> => ({ ...DEFAULT_CUT, ...(await setting<Partial<CutSettings>>("cut", {})) });
export const billingSettings = async (): Promise<Required<BillingSettings>> => ({
  manual_instructions: "", due_days: 7, auto_pause: true, period: "weekly", prepaid_after_late: 1,
  ...(await setting<Partial<BillingSettings>>("billing", {})),
});
export const platformPaymongo = () => setting<PlatformPaymongo | null>("platform_paymongo", null);

export async function putSetting(key: string, value: unknown, actorId: string) {
  await q(
    "INSERT INTO platform_setting (key, value, updated_by, updated_at) VALUES ($1,$2,$3,now()) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_by=EXCLUDED.updated_by, updated_at=now()",
    [key, JSON.stringify(value), actorId],
  );
}

/** Playbook's cut for a period: court bookings by play date, open play by check-in date. Voided and cancelled entries carry no cut. Free ones carry none either. */
export async function usageFor(venueId: string, start: string, end: string) {
  const [court, play, free] = await Promise.all([
    q1<{ n: number; fees: number }>(
      `SELECT count(*)::int AS n, coalesce(sum(platform_fee_cents),0)::int AS fees FROM booking
        WHERE venue_id=$1 AND platform_fee_cents > 0 AND status IN ('confirmed','completed','no_show') AND date BETWEEN $2 AND $3`,
      [venueId, start, end],
    ),
    q1<{ n: number; fees: number }>(
      `SELECT count(*)::int AS n, coalesce(sum(p.platform_fee_cents),0)::int AS fees FROM open_play_player p JOIN open_play_session s ON s.id=p.session_id
        WHERE s.venue_id=$1 AND p.platform_fee_cents > 0 AND (p.checked_in_at AT TIME ZONE 'Asia/Manila')::date BETWEEN $2 AND $3`,
      [venueId, start, end],
    ),
    freeUsage(venueId, start, end),
  ]);
  return { courtCount: court!.n, courtFees: court!.fees, playCount: play!.n, playFees: play!.fees, total: court!.fees + play!.fees, ...free };
}

/** Free bookings and free open-play players in a period (no cut). Shown to the venue and the platform admin. */
export async function freeUsage(venueId: string, start: string, end: string) {
  const r = await q1<{ courts: number; players: number }>(
    `SELECT (SELECT count(*)::int FROM booking WHERE venue_id=$1 AND price_cents = 0 AND status IN ('confirmed','completed','no_show') AND date BETWEEN $2 AND $3) AS courts,
            (SELECT count(*)::int FROM open_play_player p JOIN open_play_session s ON s.id=p.session_id
              WHERE s.venue_id=$1 AND coalesce(p.fee_cents, s.fee_cents) = 0 AND p.voided_at IS NULL AND p.checked_in_at IS NOT NULL
                AND (p.checked_in_at AT TIME ZONE 'Asia/Manila')::date BETWEEN $2 AND $3) AS players`,
    [venueId, start, end],
  );
  return { freeCourts: r?.courts ?? 0, freePlayers: r?.players ?? 0 };
}

// ---------------------------------------------------------------- credit (pay first)
export const creditBalance = async (venueId: string) =>
  (await q1<{ n: number }>("SELECT coalesce(sum(cents),0)::int AS n FROM venue_credit WHERE venue_id=$1", [venueId]))!.n;

export const creditLedger = (venueId: string) =>
  q<{ id: number; cents: number; kind: string; note: string | null; number: string | null; created_at: string }>(
    `SELECT c.id, c.cents, c.kind, c.note, i.number, c.created_at FROM venue_credit c LEFT JOIN invoice i ON i.id=c.invoice_id
      WHERE c.venue_id=$1 ORDER BY c.created_at DESC LIMIT 40`,
    [venueId],
  );

type VenueBilling = { billing_mode: "standard" | "prepaid"; billing_mode_reason: string | null; billed_through: string | null; approved_on: string | null };
export const venueBilling = (venueId: string) =>
  q1<VenueBilling>(
    `SELECT billing_mode, billing_mode_reason, to_char(billed_through,'YYYY-MM-DD') AS billed_through,
            to_char((approved_at AT TIME ZONE 'Asia/Manila')::date,'YYYY-MM-DD') AS approved_on FROM venue WHERE id=$1`,
    [venueId],
  );

/** First day not yet covered by a statement. */
const nextUnbilled = (v: Pick<VenueBilling, "billed_through" | "approved_on">) => (v.billed_through ? addDays(v.billed_through, 1) : v.approved_on);

/** Cut earned since the last statement, not billed yet. */
export async function unbilledUsage(venueId: string) {
  const v = await venueBilling(venueId);
  const from = v ? nextUnbilled(v) : null;
  if (!from) return 0;
  const r = await q1<{ n: number }>(
    `SELECT ((SELECT coalesce(sum(platform_fee_cents),0) FROM booking WHERE venue_id=$1 AND invoice_id IS NULL AND platform_fee_cents > 0
                AND status IN ('confirmed','completed','no_show') AND date >= $2 AND date <= (now() AT TIME ZONE 'Asia/Manila')::date)
          + (SELECT coalesce(sum(p.platform_fee_cents),0) FROM open_play_player p JOIN open_play_session s ON s.id=p.session_id
              WHERE s.venue_id=$1 AND p.invoice_id IS NULL AND p.platform_fee_cents > 0 AND (p.checked_in_at AT TIME ZONE 'Asia/Manila')::date >= $2))::int AS n`,
    [venueId, from],
  );
  return r?.n ?? 0;
}

export type PauseState = null | "overdue" | "credit";
/** Why new bookings and check-ins are stopped, if they are:
 *  - "overdue": a statement is past its due date (and the admin has auto-pause on);
 *  - "credit": the venue is on pay-first credit and its balance doesn't cover what it has used. */
export async function pauseState(venueId: string): Promise<PauseState> {
  const [b, v] = await Promise.all([billingSettings(), venueBilling(venueId)]);
  if (b.auto_pause) {
    const r = await q1<{ n: number }>(
      "SELECT count(*)::int AS n FROM invoice WHERE venue_id=$1 AND status='open' AND due_date < (now() AT TIME ZONE 'Asia/Manila')::date",
      [venueId],
    );
    if ((r?.n ?? 0) > 0) return "overdue";
  }
  if (v?.billing_mode === "prepaid") {
    const [balance, used, open] = await Promise.all([
      creditBalance(venueId),
      unbilledUsage(venueId),
      q1<{ n: number }>("SELECT coalesce(sum(total_cents),0)::int AS n FROM invoice WHERE venue_id=$1 AND status='open'", [venueId]),
    ]);
    if (balance - used - (open?.n ?? 0) <= 0) return "credit";
  }
  return null;
}
export const venuePaused = async (venueId: string) => (await pauseState(venueId)) !== null;

/** Use credit to pay open statements, oldest first, while the balance covers them. */
export async function settleFromCredit(venueId: string, actorId: string | null) {
  const paid: string[] = [];
  await tx(async (run) => {
    await run("SELECT id FROM venue WHERE id=$1 FOR UPDATE", [venueId]);
    const [{ n: balance }] = await run<{ n: number }>("SELECT coalesce(sum(cents),0)::int AS n FROM venue_credit WHERE venue_id=$1", [venueId]);
    let left = balance;
    const open = await run<{ id: string; total_cents: number }>("SELECT id, total_cents FROM invoice WHERE venue_id=$1 AND status='open' ORDER BY period_start, created_at", [venueId]);
    for (const inv of open) {
      if (inv.total_cents > left) break;
      await run("INSERT INTO venue_credit (venue_id, cents, kind, invoice_id, created_by) VALUES ($1,$2,'statement',$3,$4)", [venueId, -inv.total_cents, inv.id, actorId]);
      await run("UPDATE invoice SET status='paid', paid_at=now(), paid_via='credit' WHERE id=$1 AND status='open'", [inv.id]);
      left -= inv.total_cents;
      paid.push(inv.id);
    }
  });
  for (const id of paid) await audit(actorId, "invoice.paid", "invoice", id, { via: "credit" });
  return paid.length;
}

/** Add credit (an online top-up or one the admin records). `paymentRef` makes it idempotent. Then pays what it can. */
export async function addCredit(venueId: string, cents: number, opts: { kind?: "topup" | "adjust"; paymentRef?: string | null; note?: string | null; actorId?: string | null }) {
  if (!Number.isInteger(cents) || cents === 0) throw new Error("credit amount must be a non-zero whole number of centavos");
  const r = await q1<{ id: number }>(
    "INSERT INTO venue_credit (venue_id, cents, kind, payment_ref, note, created_by) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (payment_ref) DO NOTHING RETURNING id",
    [venueId, cents, opts.kind ?? "topup", opts.paymentRef ?? null, opts.note ?? null, opts.actorId ?? null],
  );
  if (!r) return false;
  await audit(opts.actorId ?? null, "credit.add", "venue", venueId, { cents, kind: opts.kind ?? "topup", ref: opts.paymentRef });
  await settleFromCredit(venueId, opts.actorId ?? null);
  return true;
}

export async function setBillingMode(venueId: string, mode: "standard" | "prepaid", reason: string, actorId: string | null) {
  await q("UPDATE venue SET billing_mode=$2, billing_mode_reason=$3, billing_mode_at=now(), updated_at=now() WHERE id=$1", [venueId, mode, reason]);
  await audit(actorId, "billing.mode", "venue", venueId, { mode, reason });
}

/** Venues that paid late (or are late now) at least N times since their billing mode was last set move to pay-first credit. */
export async function applyPrepaidRule() {
  const b = await billingSettings();
  const n = b.prepaid_after_late;
  if (!(n > 0)) return 0;
  const late = await q<{ id: string; late: number }>(
    `SELECT v.id, count(i.id)::int AS late FROM venue v JOIN invoice i ON i.venue_id=v.id
      WHERE v.billing_mode='standard' AND i.created_at > coalesce(v.billing_mode_at, 'epoch')
        AND ((i.status='paid' AND (i.paid_at AT TIME ZONE 'Asia/Manila')::date > i.due_date)
          OR (i.status='open' AND i.due_date < (now() AT TIME ZONE 'Asia/Manila')::date))
      GROUP BY v.id HAVING count(i.id) >= $1`,
    [n],
  );
  for (const v of late) {
    await setBillingMode(v.id, "prepaid", `Automatic: ${v.late} late statement${v.late > 1 ? "s" : ""}`, null);
    await emailOwners(v.id, "Your Playbook billing is now pay-first",
      `Because ${v.late > 1 ? `${v.late} statements were` : "a statement was"} paid late, your venue now uses pay-first credit: top up your Playbook balance and each statement is paid from it automatically. Bookings and check-ins continue while your balance covers your usage.`,
      "Top up credit", "billing").catch((e) => console.error("prepaid email failed", e));
  }
  return late.length;
}

// ---------------------------------------------------------------- statements
/** Bill one venue for the cut earned from `from` to `to` (inclusive) that no statement covers yet.
 *  Under a lock on the venue row; every billed booking and check-in is marked with the statement, so nothing is billed twice. */
async function billVenue(venueId: string, from: string, to: string, actorId: string | null, dueDays: number) {
  const today = manilaToday();
  return tx(async (run) => {
    const [v] = await run<VenueBilling>(
      `SELECT billing_mode, billing_mode_reason, to_char(billed_through,'YYYY-MM-DD') AS billed_through,
              to_char((approved_at AT TIME ZONE 'Asia/Manila')::date,'YYYY-MM-DD') AS approved_on FROM venue WHERE id=$1 FOR UPDATE`,
      [venueId],
    );
    const floor = nextUnbilled(v);
    const start = floor && floor > from ? floor : from;
    const end = to > today ? today : to;
    if (!floor || start > end) return null;
    const court = await run<{ id: string; fee: number }>(
      `SELECT id, platform_fee_cents AS fee FROM booking WHERE venue_id=$1 AND invoice_id IS NULL AND platform_fee_cents > 0
          AND status IN ('confirmed','completed','no_show') AND date BETWEEN $2 AND $3 FOR UPDATE`,
      [venueId, start, end],
    );
    const play = await run<{ id: string; fee: number }>(
      `SELECT p.id, p.platform_fee_cents AS fee FROM open_play_player p JOIN open_play_session s ON s.id=p.session_id
        WHERE s.venue_id=$1 AND p.invoice_id IS NULL AND p.platform_fee_cents > 0 AND (p.checked_in_at AT TIME ZONE 'Asia/Manila')::date BETWEEN $2 AND $3 FOR UPDATE OF p`,
      [venueId, start, end],
    );
    // Days before today are closed: the next statement starts after them. Today stays open for later check-ins (they are unmarked).
    const closedThrough = end < today ? end : addDays(today, -1);
    if (!v.billed_through || closedThrough > v.billed_through) await run("UPDATE venue SET billed_through=$2 WHERE id=$1", [venueId, closedThrough]);
    const courtFees = court.reduce((n, r) => n + r.fee, 0);
    const playFees = play.reduce((n, r) => n + r.fee, 0);
    if (courtFees + playFees <= 0) return null;
    const prefix = `ST-${start.replaceAll("-", "")}-${venueId.slice(0, 6).toUpperCase()}`;
    const [{ n: same }] = await run<{ n: number }>("SELECT count(*)::int AS n FROM invoice WHERE number LIKE $1 || '%'", [prefix]);
    const [inv] = await run<{ id: string }>(
      `INSERT INTO invoice (number, venue_id, period_start, period_end, plan, subscription_cents, booking_count, booking_fee_cents, open_play_count, open_play_fee_cents, total_cents, due_date, created_by)
       VALUES ($1,$2,$3,$4,'free',0,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [same ? `${prefix}-${same + 1}` : prefix, venueId, start, end, court.length, courtFees, play.length, playFees, courtFees + playFees, addDays(end, 1 + dueDays), actorId],
    );
    if (court.length) await run("UPDATE booking SET invoice_id=$2 WHERE id = ANY($1)", [court.map((r) => r.id), inv.id]);
    if (play.length) await run("UPDATE open_play_player SET invoice_id=$2 WHERE id = ANY($1)", [play.map((r) => r.id), inv.id]);
    return inv.id;
  });
}

const billableVenues = (upTo: string) =>
  q<{ id: string }>(
    "SELECT id FROM venue WHERE status IN ('active','suspended') AND approved_at IS NOT NULL AND (approved_at AT TIME ZONE 'Asia/Manila')::date <= $1",
    [upTo],
  );

async function afterCreate(invoiceId: string, venueId: string, actorId: string | null) {
  await settleFromCredit(venueId, actorId).catch((e) => console.error("credit settle failed", e));
  await emailInvoice(invoiceId).catch((e) => console.error("statement email failed", e));
}

/** Admin button: bill the statement period containing `date`, up to today. Idempotent: a second run only bills what is new. */
export async function generateInvoices(date: string, actorId: string | null) {
  const billing = await billingSettings();
  const { start, end } = periodRange(date, billing.period);
  let created = 0;
  let skipped = 0;
  for (const v of await billableVenues(end)) {
    const id = await billVenue(v.id, start, end, actorId, billing.due_days);
    if (id) {
      created++;
      await afterCreate(id, v.id, actorId);
    } else skipped++;
  }
  await audit(actorId, "invoices.generate", "platform", null, { start, end, created, skipped });
  return { start, end, created, skipped };
}

/** Daily job: for each venue, bill every statement period that has fully ended and isn't billed yet. Catches up after a missed day. */
export async function generateDueStatements(actorId: string | null = null) {
  const billing = await billingSettings();
  const today = manilaToday();
  let created = 0;
  for (const v of await billableVenues(today)) {
    const vb = await venueBilling(v.id);
    let cursor = vb ? nextUnbilled(vb) : null;
    for (let i = 0; cursor && i < 120; i++) {
      const { end } = periodRange(cursor, billing.period);
      if (end >= today) break;
      const id = await billVenue(v.id, cursor, end, actorId, billing.due_days);
      if (id) {
        created++;
        await afterCreate(id, v.id, actorId);
      }
      cursor = addDays(end, 1);
    }
  }
  await audit(actorId, "invoices.daily", "platform", null, { today, created, period: billing.period });
  return { today, created, period: billing.period };
}

export async function markInvoicePaid(id: string, via: string, actorId: string | null, paymentId?: string) {
  const r = await q1<{ id: string }>(
    "UPDATE invoice SET status='paid', paid_at=now(), paid_via=$2, payment_id=coalesce($3, payment_id) WHERE id=$1 AND status='open' RETURNING id",
    [id, via, paymentId ?? null],
  );
  if (r) await audit(actorId, "invoice.paid", "invoice", id, { via });
  return !!r;
}

async function emailOwners(venueId: string, subject: string, body: string, cta: string, tab: string) {
  const owners = await q<{ email: string }>(`SELECT u.email FROM venue_member m JOIN "user" u ON u.id=m.user_id WHERE m.venue_id=$1 AND m.role='owner'`, [venueId]);
  const base = process.env.BETTER_AUTH_URL || "https://playbook.databridgesol.space";
  for (const o of owners) await sendEmail({ to: o.email, subject, ...actionEmail(subject, body, cta, `${base}/venue/${venueId}?tab=${tab}`) });
}

/** Email the venue owner(s) that a statement is ready. */
export async function emailInvoice(invoiceId: string) {
  const inv = await q1<{ number: string; total_cents: number; due: string; venue_id: string; venue: string; status: string; period: string }>(
    `SELECT i.number, i.total_cents, i.status, to_char(i.due_date,'Mon DD, YYYY') AS due, v.id AS venue_id, v.name AS venue,
            to_char(i.period_start,'Mon DD') || ' – ' || to_char(i.period_end,'Mon DD, YYYY') AS period
       FROM invoice i JOIN venue v ON v.id=i.venue_id WHERE i.id=$1`,
    [invoiceId],
  );
  if (!inv) return;
  const owners = await q<{ email: string }>(`SELECT u.email FROM venue_member m JOIN "user" u ON u.id=m.user_id WHERE m.venue_id=$1 AND m.role='owner'`, [inv.venue_id]);
  const base = process.env.BETTER_AUTH_URL || "https://playbook.databridgesol.space";
  const amount = `₱${(inv.total_cents / 100).toLocaleString("en-PH")}`;
  const text = inv.status === "paid"
    ? `Your Playbook statement for ${inv.venue} (${inv.period}) is ${amount}. It was paid from your Playbook credit; nothing to do.`
    : `Your Playbook statement for ${inv.venue} (${inv.period}) is ready: ${amount}, due ${inv.due}. New bookings and check-ins pause if it is unpaid after the due date.`;
  for (const o of owners) {
    const m = actionEmail(`Statement ${inv.number}`, text, "View statement", `${base}/venue/${inv.venue_id}/invoice/${invoiceId}`);
    await sendEmail({ to: o.email, subject: `Playbook statement ${inv.number} · ${amount}`, ...m });
  }
}
