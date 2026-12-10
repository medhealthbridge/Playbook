import "server-only";
import { createHash } from "node:crypto";
import { FAQ_TOPICS, topicByKey, type FaqAuto } from "@/content/venue-faq";
import { MAX_QUESTION, bestMatch, keywordsFrom } from "@/lib/chat/match";
import { formatDate, formatRange } from "@/lib/booking/time";
import { SPORTS } from "@/content/sports";
import { q, q1, tx } from "./db";
import { isPlatformAdmin, venueRole } from "./session";
import { actionEmail, sendEmail } from "./email";
import { MAX_GROUP, upcomingPublicSessions } from "./openplay";
import { venueRentals } from "./rentals";

export class ChatError extends Error {}

/** Limits, all counted in the database so they hold across serverless instances. */
export const LIMITS = {
  asksPer10Min: 20,          // bot questions per visitor (IP hash) or account
  inquiriesPerDay: 5,        // new conversations per account per venue
  inquiriesPerDayTotal: 15,  // new conversations per account across all venues
  messagesPerHour: 30,       // messages per account (player or venue side)
  body: 1000,
  customFaqs: 40,
};

const base = () => process.env.BETTER_AUTH_URL || "https://playbook.databridgesol.space";
const php = (c: number) => `₱${(c / 100).toLocaleString("en-PH", { maximumFractionDigits: 2 })}`;
const sportName = (id: string) => SPORTS.find((s) => s.id === id)?.name ?? id;

/** Plain text in: control characters out (keeps newlines and tabs), trimmed, bounded. */
export function cleanText(raw: unknown, max: number): string {
  return String(raw ?? "")
    .normalize("NFC")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​-‏‪-‮⁦-⁩]/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, max);
}
const oneLine = (s: string) => s.replace(/[\r\n]+/g, " ").slice(0, 120);

/** A visitor key that is stable for rate limiting but stores no IP. */
export function clientKey(ip: string | null | undefined): string {
  const salt = process.env.BETTER_AUTH_SECRET ?? "playbook";
  return createHash("sha256").update(`${salt}:${(ip ?? "unknown").split(",")[0].trim()}`).digest("hex").slice(0, 32);
}

// ------------------------------------------------------------------ quick answers

export type FaqRow = { id: string; venue_id: string; topic_key: string | null; question: string | null; keywords: string[]; answer: string; enabled: boolean; updated_at: string };
type VenueFacts = {
  id: string; name: string; status: string; address: string; place: string; phone: string | null; open_time: string; close_time: string;
  deposit_percent: number; free_cancel_hours: number; allow_pay_at_venue: boolean; paymongo_connected_at: string | null; qr_pay_enabled: boolean; qr_pay_label: string | null;
};

export const venueFaqs = (venueId: string) =>
  q<FaqRow>("SELECT id, venue_id, topic_key, question, keywords, answer, enabled, updated_at FROM venue_faq WHERE venue_id=$1 ORDER BY topic_key NULLS LAST, updated_at", [venueId]);

const venueFacts = (venueId: string) =>
  q1<VenueFacts>(
    `SELECT id, name, status, address, place, phone, to_char(open_time,'HH24:MI') AS open_time, to_char(close_time,'HH24:MI') AS close_time,
            deposit_percent, free_cancel_hours, allow_pay_at_venue, paymongo_connected_at, qr_pay_enabled, qr_pay_label FROM venue WHERE id=$1`,
    [venueId],
  );

const hm = (t: string) => {
  const [h, m] = t.split(":").map(Number);
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, "0")}` : ""} ${h < 12 ? "AM" : "PM"}`;
};

/** An answer built from the venue's own data, so it is always current. Empty string when there is nothing to say. */
export async function autoAnswer(kind: FaqAuto, v: VenueFacts): Promise<string> {
  switch (kind) {
    case "hours":
      return `We're open daily, ${hm(v.open_time)} to ${hm(v.close_time)}.`;
    case "cancel":
      return `Cancel from your booking page. Cancelling at least ${v.free_cancel_hours} hours before your time is free and any payment is refunded; closer to the time, it isn't refunded.${v.deposit_percent > 0 ? ` A ${v.deposit_percent}% deposit confirms a booking.` : ""}`;
    case "prices": {
      const courts = await q<{ name: string; sports: string[]; hourly_rate_cents: number }>(
        "SELECT name, sports, hourly_rate_cents FROM resource WHERE venue_id=$1 AND active ORDER BY hourly_rate_cents, name LIMIT 30", [v.id]);
      if (courts.length === 0) return "";
      const bySport = new Map<string, number[]>();
      for (const c of courts) for (const s of c.sports) bySport.set(s, [...(bySport.get(s) ?? []), c.hourly_rate_cents]);
      const parts = [...bySport].map(([s, rates]) => {
        const lo = Math.min(...rates), hi = Math.max(...rates);
        const r = lo === hi ? (lo === 0 ? "free" : `${php(lo)} per hour`) : `${lo === 0 ? "free" : php(lo)} to ${php(hi)} per hour`;
        return `${sportName(s)}: ${r}`;
      });
      return `${parts.join(". ")}. You'll see the exact price before you book.`;
    }
    case "payment": {
      const ways = [
        v.paymongo_connected_at ? "online (card, GCash or Maya) when you book" : null,
        v.qr_pay_enabled ? `by scanning our QR${v.qr_pay_label ? ` (${v.qr_pay_label})` : ""} and uploading your receipt` : null,
        v.allow_pay_at_venue ? "at the venue" : null,
      ].filter(Boolean);
      return ways.length ? `You can pay ${ways.join(", or ")}.` : "";
    }
    case "courts": {
      const courts = await q<{ name: string; sports: string[]; indoor: boolean; surface: string | null }>(
        "SELECT name, sports, indoor, surface FROM resource WHERE venue_id=$1 AND active ORDER BY name LIMIT 30", [v.id]);
      if (courts.length === 0) return "";
      const list = courts.map((c) => `${c.name} (${c.sports.map(sportName).join("/")}, ${c.indoor ? "indoor" : "outdoor"}${c.surface ? `, ${c.surface}` : ""})`);
      return `We have ${courts.length} court${courts.length > 1 ? "s" : ""}: ${list.join("; ")}.`;
    }
    case "openplay": {
      const s = await upcomingPublicSessions(v.id);
      if (s.length === 0) return "No open play is scheduled right now. Follow us to hear when the next one is posted.";
      const list = s.slice(0, 4).map((o) => `${o.title}: ${formatDate(o.date)}, ${formatRange(o.start_min, o.end_min)}, ${o.fee_cents ? php(o.fee_cents) : "free"} (${o.players}/${o.max_players} joined)`);
      return `Upcoming open play: ${list.join("; ")}. Join from our venue page.`;
    }
    case "location":
      return `We're at ${v.address}, ${v.place}.`;
    case "freedays": {
      const days = await q<{ date: string; note: string | null }>(
        "SELECT to_char(date,'YYYY-MM-DD') AS date, note FROM venue_free_day WHERE venue_id=$1 AND date >= (now() AT TIME ZONE 'Asia/Manila')::date ORDER BY date LIMIT 5", [v.id]);
      const freeCourt = await q1<{ n: number }>("SELECT count(*)::int AS n FROM resource WHERE venue_id=$1 AND active AND hourly_rate_cents=0", [v.id]);
      const parts = [
        days.length ? `Free play days coming up: ${days.map((d) => `${formatDate(d.date)}${d.note ? ` (${d.note})` : ""}`).join(", ")}.` : null,
        freeCourt?.n ? `${freeCourt.n} of our courts ${freeCourt.n > 1 ? "are" : "is"} always free to book.` : null,
      ].filter(Boolean);
      return parts.length ? parts.join(" ") : "No free play days are scheduled right now. Follow us to hear about the next one.";
    }
    case "friends":
      return `Yes. When you join open play you can add up to ${MAX_GROUP - 1} friends. You pay once for the group and get one check-in pass for everyone.`;
    case "rentals": {
      const items = await venueRentals(v.id);
      return items.length ? `You can rent: ${items.map((i) => `${i.name} ${i.price_cents ? php(i.price_cents) : "free"}`).join(", ")}. Add them when you book or join open play.` : "";
    }
  }
}

type Entry = { key: string; keywords: string[]; question: string; auto?: FaqAuto; answer: string };

/** Everything the bot can answer for a venue, in catalog order then the owner's own questions. */
async function venueEntries(venueId: string): Promise<Entry[]> {
  const rows = await venueFaqs(venueId);
  const byTopic = new Map(rows.filter((r) => r.topic_key).map((r) => [r.topic_key!, r]));
  const entries: Entry[] = [];
  for (const t of FAQ_TOPICS) {
    const row = byTopic.get(t.key);
    if (row && !row.enabled) continue;
    // Auto topics are on unless switched off; the rest need the owner's answer.
    if (t.auto || row?.answer) entries.push({ key: t.key, keywords: t.keywords, question: t.question, auto: t.auto, answer: row?.answer ?? "" });
  }
  // The owner's own keywords are specific to this venue, so they count as strong.
  for (const r of rows) if (!r.topic_key && r.enabled && r.answer && r.question)
    entries.push({ key: `custom:${r.id}`, keywords: r.keywords.map((k) => `!${k}`), question: r.question, answer: r.answer });
  return entries;
}

async function answerFor(e: Entry, v: VenueFacts): Promise<string> {
  const auto = e.auto ? await autoAnswer(e.auto, v) : "";
  return [auto, e.answer].filter(Boolean).join(" ");
}

/** Up to n questions the bot can answer, for the chips under the chat. */
export async function suggestedQuestions(venueId: string, n = 6) {
  const order = ["prices", "hours", "openplay", "parking", "payment", "location", "cancel", "rentals"];
  const entries = await venueEntries(venueId);
  const rank = (k: string) => (order.includes(k) ? order.indexOf(k) : order.length);
  const ranked = [...entries].sort((a, b) => rank(a.key) - rank(b.key));
  return ranked.slice(0, n).map((e) => e.question);
}

export type BotReply = { matched: true; question: string; answer: string } | { matched: false };

/** Answer a player's question from the venue's quick answers. Logged (for the owner and the rate limit). */
export async function askBot(venueId: string, rawQuestion: string, who: { userId: string | null; key: string }): Promise<BotReply> {
  const question = cleanText(rawQuestion, MAX_QUESTION);
  if (question.length < 2) throw new ChatError("Type a question first.");
  const v = await venueFacts(venueId);
  if (!v || v.status !== "active") throw new ChatError("This venue isn't taking questions right now.");
  const recent = await q1<{ n: number }>(
    "SELECT count(*)::int AS n FROM venue_ask WHERE (client_key=$1 OR ($2::text IS NOT NULL AND user_id=$2)) AND created_at > now() - interval '10 minutes'",
    [who.key, who.userId]);
  if (recent!.n >= LIMITS.asksPer10Min) throw new ChatError("That's a lot of questions at once. Please wait a few minutes, or send your question to the venue.");

  const entries = await venueEntries(venueId);
  const hit = bestMatch(question, entries);
  let reply: BotReply = { matched: false };
  if (hit) {
    const answer = await answerFor(hit.entry, v);
    if (answer) reply = { matched: true, question: hit.entry.question, answer };
  }
  await q("INSERT INTO venue_ask (venue_id, user_id, client_key, question, topic) VALUES ($1,$2,$3,$4,$5)",
    [venueId, who.userId, who.key, question, reply.matched ? hit!.entry.key : null]);
  return reply;
}

/** What players asked that the bot couldn't answer (last 30 days), most asked first. Shown to managers. */
export const unansweredQuestions = (venueId: string) =>
  q<{ question: string; n: number; last: string }>(
    `SELECT min(question) AS question, count(*)::int AS n, max(created_at) AS last FROM venue_ask
      WHERE venue_id=$1 AND topic IS NULL AND created_at > now() - interval '30 days'
      GROUP BY lower(question) ORDER BY n DESC, last DESC LIMIT 15`,
    [venueId]);

export const askStats = (venueId: string) =>
  q1<{ total: number; answered: number }>(
    "SELECT count(*)::int AS total, count(topic)::int AS answered FROM venue_ask WHERE venue_id=$1 AND created_at > now() - interval '30 days'", [venueId]);

export async function saveTopicAnswer(venueId: string, topicKey: string, answer: string, enabled: boolean, actorId: string) {
  const t = topicByKey(topicKey);
  if (!t) throw new ChatError("Unknown question.");
  const text = cleanText(answer, 1000);
  await q(
    `INSERT INTO venue_faq (venue_id, topic_key, answer, enabled, updated_by) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (venue_id, topic_key) WHERE topic_key IS NOT NULL DO UPDATE SET answer=EXCLUDED.answer, enabled=EXCLUDED.enabled, updated_by=EXCLUDED.updated_by, updated_at=now()`,
    [venueId, topicKey, text, enabled, actorId]);
}

export async function saveCustomFaq(venueId: string, input: { id?: string; question: string; keywords: string[]; answer: string; enabled: boolean }, actorId: string) {
  const question = cleanText(input.question, 200);
  const answer = cleanText(input.answer, 1000);
  const keywords = input.keywords.length ? input.keywords : keywordsFrom(question);
  if (question.length < 3) throw new ChatError("Write the question as a player would ask it.");
  if (!answer) throw new ChatError("Write the answer.");
  if (keywords.length === 0) throw new ChatError("Add a few words players would use, separated by commas.");
  if (input.id) {
    const r = await q("UPDATE venue_faq SET question=$3, keywords=$4, answer=$5, enabled=$6, updated_by=$7, updated_at=now() WHERE id=$1 AND venue_id=$2 AND topic_key IS NULL RETURNING id",
      [input.id, venueId, question, keywords, answer, input.enabled, actorId]);
    if (r.length === 0) throw new ChatError("That question isn't on this venue's list.");
    return input.id;
  }
  const count = await q1<{ n: number }>("SELECT count(*)::int AS n FROM venue_faq WHERE venue_id=$1 AND topic_key IS NULL", [venueId]);
  if (count!.n >= LIMITS.customFaqs) throw new ChatError(`You can add up to ${LIMITS.customFaqs} of your own questions.`);
  const r = await q1<{ id: string }>("INSERT INTO venue_faq (venue_id, question, keywords, answer, enabled, updated_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
    [venueId, question, keywords, answer, input.enabled, actorId]);
  return r!.id;
}

export async function deleteCustomFaq(venueId: string, id: string) {
  const r = await q("DELETE FROM venue_faq WHERE id=$1 AND venue_id=$2 AND topic_key IS NULL RETURNING id", [id, venueId]);
  if (r.length === 0) throw new ChatError("That question isn't on this venue's list.");
}

// ------------------------------------------------------------------ conversations

export type Inquiry = { id: string; venue_id: string; user_id: string; subject: string; status: "open" | "answered" | "done"; venue_unread: boolean; player_unread: boolean; last_message_at: string; created_at: string };
export type InquiryMessage = { id: string; side: "player" | "venue"; body: string; created_at: string; author: string | null };

/**
 * Who the signed-in user is on a conversation: the player who started it, or venue staff.
 * Anyone else gets null (the page shows "not found", so the conversation's existence doesn't leak).
 */
export async function viewerOf(inq: Inquiry, user: { id: string; role?: string | null }) {
  if (inq.user_id === user.id) return { side: "player" as const, canReply: true, canManage: false };
  const role = isPlatformAdmin(user) ? "owner" : await venueRole(user.id, inq.venue_id);
  if (!role) return null;
  const canManage = role === "owner" || role === "manager";
  return { side: "venue" as const, canReply: canManage, canManage };
}

export const inquiryById = (id: string) =>
  /^[0-9a-f-]{36}$/.test(id) ? q1<Inquiry>("SELECT * FROM venue_inquiry WHERE id=$1", [id]) : Promise.resolve(null);

export const inquiryMessages = (id: string) =>
  q<InquiryMessage>(
    `SELECT m.id::text, m.side, m.body, m.created_at, u.name AS author FROM venue_inquiry_message m LEFT JOIN "user" u ON u.id=m.author_id
      WHERE m.inquiry_id=$1 ORDER BY m.created_at, m.id LIMIT 500`, [id]);

export const isBlocked = (venueId: string, userId: string) =>
  q1("SELECT 1 FROM venue_message_block WHERE venue_id=$1 AND user_id=$2", [venueId, userId]).then(Boolean);

async function checkMessageRate(userId: string) {
  const r = await q1<{ n: number }>("SELECT count(*)::int AS n FROM venue_inquiry_message WHERE author_id=$1 AND created_at > now() - interval '1 hour'", [userId]);
  if (r!.n >= LIMITS.messagesPerHour) throw new ChatError("You've sent a lot of messages in the last hour. Please wait a little before sending more.");
}

async function emailVenue(venueId: string, subject: string, body: string, inquiryId: string) {
  const staff = await q<{ email: string }>(`SELECT u.email FROM venue_member m JOIN "user" u ON u.id=m.user_id WHERE m.venue_id=$1 AND m.role IN ('owner','manager')`, [venueId]);
  for (const s of staff) {
    const m = actionEmail(subject, body.length > 280 ? `${body.slice(0, 280)}…` : body, "Reply", `${base()}/messages/${inquiryId}`);
    await sendEmail({ to: s.email, subject: oneLine(subject), ...m }).catch((e) => console.error("email failed", e));
  }
}

/** A signed-in player opens a conversation with an active venue. */
export async function startInquiry(venueId: string, user: { id: string; name: string }, rawBody: string) {
  const body = cleanText(rawBody, LIMITS.body);
  if (body.length < 2) throw new ChatError("Write your question first.");
  const v = await venueFacts(venueId);
  if (!v || v.status !== "active") throw new ChatError("This venue isn't taking messages right now.");
  if (await isBlocked(venueId, user.id)) throw new ChatError("This venue isn't accepting messages from your account.");
  if (await q1("SELECT 1 FROM venue_member WHERE venue_id=$1 AND user_id=$2", [venueId, user.id])) throw new ChatError("You're on this venue's team, so there's no one to message here.");
  const counts = await q1<{ here: number; total: number }>(
    `SELECT count(*) FILTER (WHERE venue_id=$2)::int AS here, count(*)::int AS total FROM venue_inquiry WHERE user_id=$1 AND created_at > now() - interval '1 day'`,
    [user.id, venueId]);
  if (counts!.here >= LIMITS.inquiriesPerDay || counts!.total >= LIMITS.inquiriesPerDayTotal)
    throw new ChatError("You've started a lot of conversations today. Please continue in one you already have.");
  await checkMessageRate(user.id);
  const subject = oneLine(body).slice(0, 120);
  const id = await tx(async (run) => {
    const [i] = await run<{ id: string }>("INSERT INTO venue_inquiry (venue_id, user_id, subject) VALUES ($1,$2,$3) RETURNING id", [venueId, user.id, subject]);
    await run("INSERT INTO venue_inquiry_message (inquiry_id, author_id, side, body) VALUES ($1,$2,'player',$3)", [i.id, user.id, body]);
    return i.id;
  });
  await emailVenue(venueId, `New question from ${oneLine(user.name)}`, body, id);
  return id;
}

/** A reply on a conversation. The caller has already decided which side the author is on. */
export async function postInquiryMessage(inq: Inquiry, author: { id: string; name: string }, side: "player" | "venue", rawBody: string) {
  const body = cleanText(rawBody, LIMITS.body);
  if (body.length < 1) throw new ChatError("Write a message first.");
  if (side === "player" && await isBlocked(inq.venue_id, author.id)) throw new ChatError("This venue isn't accepting messages from your account.");
  if (side === "player") {
    const v = await venueFacts(inq.venue_id);
    if (!v || v.status !== "active") throw new ChatError("This venue isn't taking messages right now.");
  }
  await checkMessageRate(author.id);
  // Email the other side only when they had nothing unread, so a burst of messages sends one email.
  const prev = await tx(async (run) => {
    const [before] = await run<{ venue_unread: boolean; player_unread: boolean }>("SELECT venue_unread, player_unread FROM venue_inquiry WHERE id=$1 FOR UPDATE", [inq.id]);
    await run("INSERT INTO venue_inquiry_message (inquiry_id, author_id, side, body) VALUES ($1,$2,$3,$4)", [inq.id, author.id, side, body]);
    await run(
      side === "player"
        ? "UPDATE venue_inquiry SET status='open', venue_unread=true, player_unread=false, last_message_at=now() WHERE id=$1"
        : "UPDATE venue_inquiry SET status='answered', player_unread=true, venue_unread=false, last_message_at=now() WHERE id=$1",
      [inq.id]);
    return before;
  });
  if (side === "player" && !prev.venue_unread) await emailVenue(inq.venue_id, `${oneLine(author.name)} replied`, body, inq.id);
  if (side === "venue" && !prev.player_unread) {
    const p = await q1<{ email: string; venue: string }>(`SELECT u.email, v.name AS venue FROM "user" u, venue v WHERE u.id=$1 AND v.id=$2`, [inq.user_id, inq.venue_id]);
    if (p) {
      const m = actionEmail(`${p.venue} replied`, body.length > 280 ? `${body.slice(0, 280)}…` : body, "View conversation", `${base()}/messages/${inq.id}`);
      await sendEmail({ to: p.email, subject: oneLine(`Message from ${p.venue}`), ...m }).catch((e) => console.error("email failed", e));
    }
  }
}

export async function markRead(inq: Inquiry, side: "player" | "venue") {
  if (side === "player" ? inq.player_unread : inq.venue_unread)
    await q(`UPDATE venue_inquiry SET ${side === "player" ? "player_unread" : "venue_unread"}=false WHERE id=$1`, [inq.id]);
}

export const setInquiryStatus = (inq: Inquiry, status: "open" | "done") =>
  q("UPDATE venue_inquiry SET status=$2, venue_unread = CASE WHEN $2='done' THEN false ELSE venue_unread END WHERE id=$1", [inq.id, status]);

export async function blockSender(venueId: string, userId: string, reason: string, actorId: string) {
  await q("INSERT INTO venue_message_block (venue_id, user_id, reason, created_by) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING",
    [venueId, userId, cleanText(reason, 200) || null, actorId]);
  await q("UPDATE venue_inquiry SET status='done', venue_unread=false WHERE venue_id=$1 AND user_id=$2", [venueId, userId]);
}
export const unblockSender = (venueId: string, userId: string) => q("DELETE FROM venue_message_block WHERE venue_id=$1 AND user_id=$2 RETURNING user_id", [venueId, userId]);
export const blockedSenders = (venueId: string) =>
  q<{ user_id: string; name: string; reason: string | null; created_at: string }>(
    `SELECT b.user_id, u.name, b.reason, b.created_at FROM venue_message_block b JOIN "user" u ON u.id=b.user_id WHERE b.venue_id=$1 ORDER BY b.created_at DESC LIMIT 100`, [venueId]);

/** A venue's inbox: its conversations, newest activity first. */
export const venueInbox = (venueId: string, status: "active" | "done") =>
  q<Inquiry & { player: string; last_body: string; last_side: string }>(
    `SELECT i.*, u.name AS player, lm.body AS last_body, lm.side AS last_side FROM venue_inquiry i JOIN "user" u ON u.id=i.user_id
       LEFT JOIN LATERAL (SELECT body, side FROM venue_inquiry_message WHERE inquiry_id=i.id ORDER BY created_at DESC, id DESC LIMIT 1) lm ON true
      WHERE i.venue_id=$1 AND ${status === "done" ? "i.status='done'" : "i.status<>'done'"} ORDER BY i.venue_unread DESC, i.last_message_at DESC LIMIT 100`,
    [venueId]);

/** Booking threads at the venue whose last message is from the player (they're waiting on the venue). */
export const bookingThreadsWaiting = (venueId: string) =>
  q<{ booking_id: string; ref: string; customer_name: string; body: string; created_at: string; author_side: string }>(
    `SELECT * FROM (SELECT DISTINCT ON (m.booking_id) m.booking_id, b.ref, b.customer_name, m.body, m.created_at, m.author_side
       FROM booking_message m JOIN booking b ON b.id=m.booking_id WHERE b.venue_id=$1 AND m.created_at > now() - interval '60 days'
      ORDER BY m.booking_id, m.created_at DESC) t ORDER BY created_at DESC LIMIT 50`,
    [venueId]);

export const unreadForVenue = (venueId: string) =>
  q1<{ n: number }>("SELECT count(*)::int AS n FROM venue_inquiry WHERE venue_id=$1 AND venue_unread AND status<>'done'", [venueId]).then((r) => r!.n);

export const playerInbox = (userId: string) =>
  q<Inquiry & { venue: string; slug: string; last_body: string; last_side: string }>(
    `SELECT i.*, v.name AS venue, v.slug, lm.body AS last_body, lm.side AS last_side FROM venue_inquiry i JOIN venue v ON v.id=i.venue_id
       LEFT JOIN LATERAL (SELECT body, side FROM venue_inquiry_message WHERE inquiry_id=i.id ORDER BY created_at DESC, id DESC LIMIT 1) lm ON true
      WHERE i.user_id=$1 ORDER BY i.player_unread DESC, i.last_message_at DESC LIMIT 100`,
    [userId]);

export const unreadForPlayer = (userId: string) =>
  q1<{ n: number }>("SELECT count(*)::int AS n FROM venue_inquiry WHERE user_id=$1 AND player_unread", [userId]).then((r) => r!.n);

/** Cron: questions asked to the bot are kept 90 days. */
export const purgeOldAsks = () => q("DELETE FROM venue_ask WHERE created_at < now() - interval '90 days' RETURNING id").then((r) => r.length);
