"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { audit, q, q1 } from "@/lib/server/db";
import { actionEmail, sendEmail } from "@/lib/server/email";
import { str } from "@/lib/server/form";
import { getSession, isPlatformAdmin, requireVenueRole, venueRole } from "@/lib/server/session";
import { headers } from "next/headers";
import { parseKeywords } from "@/lib/chat/match";
import {
  ChatError, askBot, blockSender, clientKey, deleteCustomFaq, inquiryById, postInquiryMessage, saveCustomFaq, saveTopicAnswer,
  setInquiryStatus, startInquiry, unblockSender as unblock, viewerOf,
} from "@/lib/server/chat";

const base = () => process.env.BETTER_AUTH_URL || "https://playbook.databridgesol.space";
/** Redirect with a flash message. The message goes in the query, before any #anchor (after it, the browser drops it). */
const to = (target: string, m: { ok?: string; error?: string }) => {
  const [path, hash] = target.split("#");
  redirect(`${path}${path.includes("?") ? "&" : "?"}${m.ok ? `ok=${encodeURIComponent(m.ok)}` : `error=${encodeURIComponent(m.error!)}`}${hash ? `#${hash}` : ""}`);
};

/** Player or venue staff writes on a booking's thread; the other side gets an email. */
export async function postBookingMessage(formData: FormData) {
  const id = str(formData, "booking_id", 60);
  const path = `/bookings/${id}`;
  const auth = await getSession();
  if (!auth) redirect(`/login?next=${encodeURIComponent(path)}`);
  const body = str(formData, "body", 2000);
  if (!body) to(path, { error: "Write a message first." });
  const b = await q1<{ id: string; ref: string; user_id: string | null; venue_id: string; customer_email: string | null; venue: string }>(
    "SELECT b.id, b.ref, b.user_id, b.venue_id, b.customer_email, v.name AS venue FROM booking b JOIN venue v ON v.id=b.venue_id WHERE b.id=$1",
    [id],
  );
  if (!b) redirect("/account");
  const isPlayer = b!.user_id === auth!.user.id;
  const staff = isPlatformAdmin(auth!.user) || !!(await venueRole(auth!.user.id, b!.venue_id));
  if (!isPlayer && !staff) redirect("/account");
  // Same limit as venue conversations: stops one account flooding a venue's inbox (and its email).
  const recent = await q1<{ n: number }>("SELECT count(*)::int AS n FROM booking_message WHERE author_id=$1 AND created_at > now() - interval '1 hour'", [auth!.user.id]);
  if (recent!.n >= 30) to(path, { error: "You've sent a lot of messages in the last hour. Please wait a little before sending more." });
  const side = isPlayer && str(formData, "as") !== "venue" ? "player" : "venue";
  await q("INSERT INTO booking_message (booking_id, author_id, author_side, body) VALUES ($1,$2,$3,$4)", [id, auth!.user.id, side, body]);
  const preview = body.length > 280 ? `${body.slice(0, 280)}…` : body;
  if (side === "player") {
    const staffEmails = await q<{ email: string }>(`SELECT u.email FROM venue_member m JOIN "user" u ON u.id=m.user_id WHERE m.venue_id=$1 AND m.role IN ('owner','manager')`, [b!.venue_id]);
    for (const s of staffEmails) {
      const m = actionEmail(`Message on booking ${b!.ref}`, `${auth!.user.name}: ${preview}`, "Reply", `${base()}${path}`);
      await sendEmail({ to: s.email, subject: `New message · ${b!.ref}`, ...m }).catch(() => {});
    }
  } else if (b!.customer_email) {
    const m = actionEmail(`${b!.venue} replied`, preview, "View conversation", `${base()}${path}`);
    await sendEmail({ to: b!.customer_email, subject: `Message from ${b!.venue} · ${b!.ref}`, ...m }).catch(() => {});
  }
  // Re-render the booking page in place (React resets the form after the action).
  revalidatePath(path);
}

export async function toggleFollow(formData: FormData) {
  const venueId = str(formData, "venue_id", 60);
  const slug = str(formData, "slug", 80);
  const path = `/venues/${slug}`;
  const auth = await getSession();
  if (!auth) redirect(`/login?next=${encodeURIComponent(path)}`);
  const existing = await q1<{ venue_id: string }>("SELECT venue_id FROM venue_follower WHERE venue_id=$1 AND user_id=$2", [venueId, auth!.user.id]);
  if (existing) await q("DELETE FROM venue_follower WHERE venue_id=$1 AND user_id=$2", [venueId, auth!.user.id]);
  else await q("INSERT INTO venue_follower (venue_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING", [venueId, auth!.user.id]);
  revalidatePath(path);
  to(path, { ok: existing ? "Unfollowed." : "Following. You'll get this venue's announcements." });
}

export async function postAnnouncement(formData: FormData) {
  const venueId = str(formData, "venue_id", 60);
  const { user } = await requireVenueRole(venueId, "manager");
  const path = `/venue/${venueId}?tab=announcements`;
  const title = str(formData, "title", 120);
  const body = str(formData, "body", 2000);
  if (title.length < 3 || body.length < 3) to(path, { error: "Add a title and a message." });
  const v = await q1<{ name: string; slug: string; status: string }>("SELECT name, slug, status FROM venue WHERE id=$1", [venueId]);
  const a = await q1<{ id: string }>("INSERT INTO venue_announcement (venue_id, title, body, created_by) VALUES ($1,$2,$3,$4) RETURNING id", [venueId, title, body, user.id]);
  let sent = 0;
  if (str(formData, "email") === "1" && v?.status === "active") {
    const followers = await q<{ email: string }>(`SELECT u.email FROM venue_follower f JOIN "user" u ON u.id=f.user_id WHERE f.venue_id=$1 AND f.email_ok LIMIT 2000`, [venueId]);
    for (const f of followers) {
      const m = actionEmail(`${v!.name}: ${title}`, body.length > 600 ? `${body.slice(0, 600)}…` : body, `Visit ${v!.name}`, `${base()}/venues/${v!.slug}`);
      await sendEmail({ to: f.email, subject: `${v!.name}: ${title}`, ...m }).then(() => sent++).catch(() => {});
    }
  }
  await audit(user.id, "announcement.post", "venue", venueId, { id: a!.id, emailed: sent });
  revalidatePath(path);
  to(path, { ok: `Posted.${sent ? ` Emailed to ${sent} follower${sent > 1 ? "s" : ""}.` : ""}` });
}

export async function deleteAnnouncement(formData: FormData) {
  const venueId = str(formData, "venue_id", 60);
  const { user } = await requireVenueRole(venueId, "manager");
  const removed = await q("DELETE FROM venue_announcement WHERE id=$1 AND venue_id=$2 RETURNING id", [str(formData, "id", 60), venueId]);
  if (removed.length === 0) to(`/venue/${venueId}?tab=announcements`, { error: "Announcement not found at this venue." });
  await audit(user.id, "announcement.delete", "venue", venueId);
  revalidatePath(`/venue/${venueId}`);
  to(`/venue/${venueId}?tab=announcements`, { ok: "Announcement removed." });
}

// ------------------------------------------------------------------ Ask the venue

export type AskState = { n: number; question?: string; reply?: { matched: true; question: string; answer: string } | { matched: false }; error?: string };

/** The chat on a venue page. Anyone may ask (answers are public); limited per visitor and per account. */
export async function askVenue(prev: AskState, formData: FormData): Promise<AskState> {
  const n = (prev?.n ?? 0) + 1;
  const question = str(formData, "question", 600);
  const h = await headers();
  const auth = await getSession();
  try {
    const reply = await askBot(str(formData, "venue_id", 60), question, {
      userId: auth?.user.id ?? null,
      key: clientKey(h.get("x-real-ip") ?? h.get("x-forwarded-for")),
    });
    return { n, question, reply };
  } catch (e) {
    if (e instanceof ChatError) return { n, question, error: e.message };
    throw e;
  }
}

/** "Send to the venue": opens a conversation. Signed-in players only. */
export async function sendToVenue(formData: FormData) {
  const venueId = str(formData, "venue_id", 60);
  const slug = str(formData, "slug", 80);
  const back = `/venues/${slug}`;
  const auth = await getSession();
  if (!auth) redirect(`/login?next=${encodeURIComponent(back)}`);
  let id: string;
  try {
    id = await startInquiry(venueId, auth!.user, String(formData.get("body") ?? ""));
  } catch (e) {
    if (e instanceof ChatError) to(back, { error: e.message });
    throw e;
  }
  redirect(`/messages/${id!}?ok=${encodeURIComponent("Sent. The venue will reply here, and we'll email you when they do.")}`);
}

async function loadInquiry(formData: FormData) {
  const id = str(formData, "inquiry_id", 60);
  const path = `/messages/${id}`;
  const auth = await getSession();
  if (!auth) redirect(`/login?next=${encodeURIComponent(path)}`);
  const inq = await inquiryById(id);
  const viewer = inq ? await viewerOf(inq, auth!.user) : null;
  if (!inq || !viewer) redirect("/messages?error=" + encodeURIComponent("Conversation not found."));
  return { inq: inq!, viewer: viewer!, user: auth!.user, path };
}

export async function replyInquiry(formData: FormData) {
  const { inq, viewer, user, path } = await loadInquiry(formData);
  if (!viewer.canReply) to(path, { error: "Only the venue's owner or a manager can reply." });
  const body = String(formData.get("body") ?? "");
  try {
    await postInquiryMessage(inq, user, viewer.side, body);
    // A venue reply can become a quick answer for the player's question, so the bot answers it next time.
    if (viewer.side === "venue" && str(formData, "save_faq") === "1") {
      const question = str(formData, "faq_question", 200);
      await saveCustomFaq(inq.venue_id, { question, keywords: [], answer: body, enabled: true }, user.id);
    }
  } catch (e) {
    if (e instanceof ChatError) to(path, { error: e.message });
    throw e;
  }
  if (viewer.side === "venue" && isPlatformAdmin(user) && !(await venueRole(user.id, inq.venue_id))) await audit(user.id, "inquiry.admin_reply", "venue_inquiry", inq.id);
  revalidatePath(path);
  to(path, { ok: str(formData, "save_faq") === "1" && viewer.side === "venue" ? "Sent, and saved as a quick answer." : "Sent." });
}

export async function changeInquiryStatus(formData: FormData) {
  const { inq, viewer, path } = await loadInquiry(formData);
  if (!viewer.canReply) to(path, { error: "Only the venue's owner or a manager can close conversations." });
  const status = str(formData, "status") === "open" ? "open" : "done";
  await setInquiryStatus(inq, status);
  revalidatePath(path);
  to(path, { ok: status === "done" ? "Marked as done." : "Reopened." });
}

export async function blockInquirySender(formData: FormData) {
  const { inq, viewer, user, path } = await loadInquiry(formData);
  if (!viewer.canManage) to(path, { error: "Only the venue's owner or a manager can block a player." });
  await blockSender(inq.venue_id, inq.user_id, str(formData, "reason", 200), user.id);
  await audit(user.id, "inquiry.block", "venue", inq.venue_id, { player: inq.user_id });
  revalidatePath(path);
  to(path, { ok: "Blocked. This player can't message your venue any more. Undo it in Quick answers." });
}

export async function unblockInquirySender(formData: FormData) {
  const venueId = str(formData, "venue_id", 60);
  const { user } = await requireVenueRole(venueId, "manager");
  const path = `/venue/${venueId}?tab=answers`;
  const r = await unblock(venueId, str(formData, "user_id", 60));
  if (r.length === 0) to(path, { error: "That player isn't blocked." });
  await audit(user.id, "inquiry.unblock", "venue", venueId);
  revalidatePath(path);
  to(path, { ok: "Unblocked." });
}

// ------------------------------------------------------------------ Quick answers (owner / manager)

export async function saveQuickAnswer(formData: FormData) {
  const venueId = str(formData, "venue_id", 60);
  const { user } = await requireVenueRole(venueId, "manager");
  const key = str(formData, "topic_key", 40);
  const path = `/venue/${venueId}?tab=answers#q-${key}`;
  try {
    await saveTopicAnswer(venueId, key, String(formData.get("answer") ?? ""), str(formData, "enabled") === "1", user.id);
  } catch (e) {
    if (e instanceof ChatError) to(path, { error: e.message });
    throw e;
  }
  revalidatePath(`/venue/${venueId}`);
  to(path, { ok: "Saved." });
}

export async function saveOwnQuestion(formData: FormData) {
  const venueId = str(formData, "venue_id", 60);
  const { user } = await requireVenueRole(venueId, "manager");
  const path = `/venue/${venueId}?tab=answers#own`;
  try {
    await saveCustomFaq(venueId, {
      id: str(formData, "id", 60) || undefined,
      question: String(formData.get("question") ?? ""),
      keywords: parseKeywords(String(formData.get("keywords") ?? "").slice(0, 1000)),
      answer: String(formData.get("answer") ?? ""),
      enabled: str(formData, "enabled") !== "0",
    }, user.id);
  } catch (e) {
    if (e instanceof ChatError) to(path, { error: e.message });
    throw e;
  }
  revalidatePath(`/venue/${venueId}`);
  to(path, { ok: "Saved." });
}

export async function deleteOwnQuestion(formData: FormData) {
  const venueId = str(formData, "venue_id", 60);
  await requireVenueRole(venueId, "manager");
  const path = `/venue/${venueId}?tab=answers#own`;
  try {
    await deleteCustomFaq(venueId, str(formData, "id", 60));
  } catch (e) {
    if (e instanceof ChatError) to(path, { error: e.message });
    throw e;
  }
  revalidatePath(`/venue/${venueId}`);
  to(path, { ok: "Removed." });
}
