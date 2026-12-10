"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { q1 } from "@/lib/server/db";
import { int, pesoToCents, str } from "@/lib/server/form";
import {
  MAX_GROUP, OpenPlayError, addFriends, addWalkIn, checkInGroup, checkInPlayer, createSession, endGame, fillCourts, groupOf, joinSession, playerByCode, playerByToken,
  playerDue, sessionByCode, sessionById, setPlayerStatus, setSessionStatus, voidPlayer, type Friend, type Player,
} from "@/lib/server/openplay";
import { getSession, requireVenueRole } from "@/lib/server/session";
import type { Skill } from "@/lib/openplay/queue";
import { decrypt } from "@/lib/server/crypto";
import { createCheckout } from "@/lib/server/paymongo";
import { readRentalLines } from "@/lib/server/rentals";
import { venuePaused } from "@/lib/server/billing";
import { ReceiptError, cleanImage, qrReady, submitPlayerReceipt, venueQr } from "@/lib/server/receipts";

const SKILLS: Skill[] = ["beginner", "intermediate", "advanced"];
/** Friends typed on the join form: friend_name_0..6 with friend_skill_i. Blank rows are ignored. */
function readFriends(formData: FormData, fallback: Skill): Friend[] {
  const out: Friend[] = [];
  for (let i = 0; i < MAX_GROUP - 1; i++) {
    const name = str(formData, `friend_name_${i}`, 60);
    if (!name) continue;
    const sk = str(formData, `friend_skill_${i}`, 15) as Skill;
    out.push({ name, skill: SKILLS.includes(sk) ? sk : fallback });
  }
  return out;
}
const to = (path: string, m: { ok?: string; error?: string }) =>
  redirect(`${path}${path.includes("?") ? "&" : "?"}${m.ok ? `ok=${encodeURIComponent(m.ok)}` : `error=${encodeURIComponent(m.error!)}`}`);
const hm = (s: string) => {
  const m = /^(\d{2}):(\d{2})$/.exec(s);
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
};

async function staff(formData: FormData) {
  const venueId = str(formData, "venue_id", 60);
  const sessionId = str(formData, "session_id", 60);
  const { user } = await requireVenueRole(venueId, "staff");
  const s = await sessionById(sessionId);
  if (!s || s.venue_id !== venueId) redirect(`/venue/${venueId}?tab=openplay`);
  return { user, venueId, s: s!, path: `/venue/${venueId}/openplay/${sessionId}` };
}
async function guard(path: string, fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (e) {
    if (e instanceof OpenPlayError) to(path, { error: e.message });
    const code = (e as { code?: string }).code;
    if (code === "23505") to(path, { error: "That court just got a game. Refreshing." });
    throw e;
  }
}

export async function createOpenPlay(formData: FormData) {
  const venueId = str(formData, "venue_id", 60);
  const { user } = await requireVenueRole(venueId, "manager");
  const path = `/venue/${venueId}?tab=openplay`;
  const title = str(formData, "title", 80) || "Open play";
  const date = str(formData, "date", 10);
  const startMin = hm(str(formData, "start", 5));
  const endMin = hm(str(formData, "end", 5));
  const courtIds = formData.getAll("courts").map(String).slice(0, 20);
  const fee = String(formData.get("fee") ?? "").trim() === "" ? 0 : pesoToCents(formData, "fee");
  const maxPlayers = int(formData, "max_players", 24);
  const freeSlots = str(formData, "free_first") === "1" ? int(formData, "free_slots", 0) : 0;
  const mode = str(formData, "mode", 20) === "winners_stay" ? "winners_stay" : "all_off";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !(startMin < endMin)) to(path, { error: "Check the date and times." });
  if (await venuePaused(venueId)) to(path, { error: "New sessions are paused until your Playbook billing is settled (see Statements)." });
  if (courtIds.length === 0) to(path, { error: "Choose at least one court." });
  if (!Number.isFinite(fee) || maxPlayers < 4 || maxPlayers > 200) to(path, { error: "Check the fee and player limit." });
  if (freeSlots < 0 || freeSlots > maxPlayers) to(path, { error: "Free spots must be between 0 and the player limit." });
  const owned = await q1<{ n: number }>("SELECT count(*)::int AS n FROM resource WHERE venue_id=$1 AND id = ANY($2)", [venueId, courtIds]);
  if (owned!.n !== courtIds.length) to(path, { error: "Choose courts from this venue." });
  let id = "";
  await guard(path, async () => {
    id = await createSession(venueId, user.id, { title, date, startMin, endMin, courtIds, feeCents: fee, freeSlots, maxPlayers, mode, skillMatch: str(formData, "skill_match") === "1" });
  });
  redirect(`/venue/${venueId}/openplay/${id}?ok=${encodeURIComponent("Session created. Those courts are blocked from regular bookings for this time.")}`);
}

export async function sessionStatus(formData: FormData) {
  const { user, s, path } = await staff(formData);
  const status = str(formData, "status", 10) as "live" | "ended" | "cancelled";
  if (!["live", "ended", "cancelled"].includes(status)) to(path, { error: "Unknown action." });
  await setSessionStatus(s.id, status, user.id);
  revalidatePath(path);
  to(path, { ok: status === "live" ? "Session is live. Fill the courts when players are checked in." : status === "ended" ? "Session ended." : "Session cancelled and courts released." });
}

export async function fill(formData: FormData) {
  const { s, path } = await staff(formData);
  let n = 0;
  await guard(path, async () => {
    n = await fillCourts(s.id);
  });
  revalidatePath(path);
  to(path, n ? { ok: `${n} game${n > 1 ? "s" : ""} started.` } : { error: "No free court with four players waiting." });
}

export async function gameOver(formData: FormData) {
  const { user, s, path } = await staff(formData);
  const noResult = str(formData, "no_result") === "1";
  const a = int(formData, "score_a", -1);
  const b = int(formData, "score_b", -1);
  if (!noResult && (a < 0 || b < 0)) to(path, { error: "Enter the final score for both teams." });
  await guard(path, () => endGame(s.id, str(formData, "game_id", 60), noResult ? null : { a, b }, user.id));
  revalidatePath(path);
  to(path, { ok: noResult ? "Game closed without a result. Next players are up." : `Final score ${a}-${b} saved. Next players are up.` });
}

export async function staffCheckIn(formData: FormData) {
  const { s, path } = await staff(formData);
  const paid = pesoToCents(formData, "paid");
  await guard(path, () => checkInPlayer(s, str(formData, "player_id", 60), Number.isFinite(paid) ? paid : 0));
  revalidatePath(path);
  to(path, { ok: "Checked in and added to the queue." });
}

export async function staffWalkIn(formData: FormData) {
  const { s, venueId, path } = await staff(formData);
  const name = str(formData, "name", 60);
  const skill = str(formData, "skill", 15) as Skill;
  const paid = pesoToCents(formData, "paid");
  if (name.length < 2 || !SKILLS.includes(skill)) to(path, { error: "Enter a name and skill level." });
  const rentals = await readRentalLines(formData, venueId);
  await guard(path, () => addWalkIn(s, name, skill, Number.isFinite(paid) ? paid : 0, rentals));
  revalidatePath(path);
  to(path, { ok: `${name} added to the queue.` });
}

export async function staffVoid(formData: FormData) {
  const { user, s, path } = await staff(formData);
  const reason = str(formData, "reason", 200);
  if (reason.length < 4) to(path, { error: "Give a reason for the void (for example: refunded, added by mistake)." });
  await guard(path, () => voidPlayer(s, str(formData, "player_id", 60), reason, user.id));
  revalidatePath(path);
  to(path, { ok: "Player voided. Return any payment they made." });
}

export async function staffPlayerStatus(formData: FormData) {
  const { s, path } = await staff(formData);
  const st = str(formData, "status", 10) as "waiting" | "resting" | "left";
  if (!["waiting", "resting", "left"].includes(st)) to(path, { error: "Unknown action." });
  await setPlayerStatus(s.id, str(formData, "player_id", 60), st);
  revalidatePath(path);
  redirect(path);
}

// ---------------------------------------------------------------- players
export async function joinOpenPlay(formData: FormData) {
  const code = str(formData, "code", 10).toUpperCase();
  const path = `/play/${code}`;
  const session = await getSession();
  if (!session) redirect(`/login?next=${encodeURIComponent(path)}`);
  const s = await sessionByCode(code);
  if (!s) redirect("/venues");
  const skill = str(formData, "skill", 15) as Skill;
  if (!SKILLS.includes(skill)) to(path, { error: "Choose your level." });
  if (!formData.get("consent")) to(path, { error: "Please tick the box to agree before joining." });
  const rentals = await readRentalLines(formData, s!.venue_id);
  const friends = readFriends(formData, skill);
  await guard(path, () => joinSession(s!, session!.user, skill, rentals, friends));
  to(path, { ok: friends.length ? `You're in, with ${friends.length} friend${friends.length > 1 ? "s" : ""}! Show your check-in pass at the front desk.` : "You're in! Show your check-in pass at the front desk." });
}

/** The signed-in player's own row in a session (the group leader), or null. */
async function myRow(code: string) {
  const path = `/play/${code}`;
  const session = await getSession();
  if (!session) redirect(`/login?next=${encodeURIComponent(path)}`);
  const s = await sessionByCode(code);
  if (!s) redirect("/venues");
  const me = await q1<Player>("SELECT * FROM open_play_player WHERE session_id=$1 AND user_id=$2", [s!.id, session!.user.id]);
  return { s: s!, me, user: session!.user, path };
}

export async function addGroupFriends(formData: FormData) {
  const code = str(formData, "code", 10).toUpperCase();
  const { s, me, user, path } = await myRow(code);
  if (!me || me.status === "left") to(path, { error: "Join the session first." });
  const friends = readFriends(formData, me!.skill);
  await guard(path, () => addFriends(s, me!, user.id, friends));
  revalidatePath(path);
  to(path, { ok: `${friends.map((f) => f.name).join(", ")} added to your group.` });
}

/** A player moves themselves, or the group leader moves one of their friends: break, back in the queue, or leave. */
export async function playerSelfStatus(formData: FormData) {
  const code = str(formData, "code", 10).toUpperCase();
  const { s, me, path } = await myRow(code);
  if (!me) redirect(path);
  const st = str(formData, "status", 10) as "waiting" | "resting" | "left";
  if (!["waiting", "resting", "left"].includes(st)) redirect(path);
  const target = str(formData, "player_id", 60) || me!.id;
  if (target !== me!.id && !(await q1("SELECT 1 FROM open_play_player WHERE id=$1 AND leader_id=$2 AND session_id=$3", [target, me!.id, s.id]))) redirect(path);
  await setPlayerStatus(s.id, target, st);
  // The leader leaving before check-in takes their not-yet-checked-in friends along (they can't be checked in without the pass).
  if (target === me!.id && st === "left") {
    for (const f of (await groupOf(me!.id)).filter((p) => p.id !== me!.id && p.status === "registered")) await setPlayerStatus(s.id, f.id, "left");
  }
  revalidatePath(path);
  redirect(path);
}

export async function payOpenPlayFee(formData: FormData) {
  const code = str(formData, "code", 10).toUpperCase();
  const path = `/play/${code}`;
  const auth = await getSession();
  if (!auth) redirect(`/login?next=${encodeURIComponent(path)}`);
  const s = await sessionByCode(code);
  if (!s) redirect("/venues");
  const me = await q1<{ id: string; name: string; email: string }>(
    `SELECT p.id, p.name, u.email FROM open_play_player p JOIN "user" u ON u.id=p.user_id WHERE p.session_id=$1 AND p.user_id=$2 AND p.status <> 'left'`,
    [s!.id, auth!.user.id],
  );
  if (!me) to(path, { error: "Join the session first." });
  // One payment covers the leader and every friend who still owes and isn't checked in yet.
  const owing = (await groupOf(me!.id)).filter((p) => p.status === "registered" && !p.paid_online && playerDue(p, s!) > 0);
  const due = owing.reduce((n, p) => n + playerDue(p, s!), 0);
  if (due <= 0) to(path, { error: "Nothing to pay." });
  const v = await q1<{ name: string; secret: string | null }>("SELECT name, paymongo_secret_enc AS secret FROM venue WHERE id=$1", [s!.venue_id]);
  if (!v?.secret) to(path, { error: "This venue takes payment at the front desk." });
  const base = process.env.BETTER_AUTH_URL || "https://playbook.databridgesol.space";
  let url = "";
  try {
    const c = await createCheckout(decrypt(v!.secret!), {
      amountCents: due, name: `Open play · ${s!.title}${owing.length > 1 ? ` · ${owing.length} players` : ""}`, description: `${v!.name} · ${s!.date}`, reference: `OP-${s!.code}`,
      successUrl: `${base}${path}?paid=1`, cancelUrl: `${base}${path}`, customer: { name: me!.name, email: me!.email },
      metadata: { open_play_player_id: me!.id, venue_id: s!.venue_id },
    });
    await q1("UPDATE open_play_player SET checkout_session_id=$2 WHERE id = ANY($1)", [owing.map((p) => p.id), c.id]);
    url = c.url;
  } catch (e) {
    console.error("open play checkout failed", e);
    to(path, { error: "Couldn't start the payment. Please try again." });
  }
  redirect(url);
}

/** Group leader paid the venue's QR and uploads the screenshot for everything the group owes. */
export async function uploadPlayReceipt(formData: FormData) {
  const code = str(formData, "code", 10).toUpperCase();
  const { s, me, user, path } = await myRow(code);
  if (!me || me.status === "left") to(path, { error: "Join the session first." });
  if (!qrReady(await venueQr(s.venue_id))) to(path, { error: "This venue doesn't take QR payments." });
  try {
    const img = await cleanImage(formData.get("receipt"), "receipt");
    await submitPlayerReceipt(me!.id, s.venue_id, user.id, pesoToCents(formData, "amount"), str(formData, "reference", 60), img);
  } catch (e) {
    if (e instanceof ReceiptError) to(path, { error: e.message });
    throw e;
  }
  revalidatePath(path);
  to(path, { ok: "Receipt sent. The venue checks it; your pass shows Paid once they approve." });
}

// ---------------------------------------------------------------- check-in pass (facilitator)
/** Facilitator typed the 6-character code from the player's pass: open the same page the QR opens. */
export async function findPass(formData: FormData) {
  const { s, path } = await staff(formData);
  const code = str(formData, "pass_code", 12);
  const p = code ? await playerByCode(s.id, code) : null;
  if (!p?.checkin_token) to(path, { error: "No pass with that code in this session. Check the letters on the player's screen." });
  redirect(`/checkin/${p!.checkin_token}`);
}

/** Check in everyone on a pass. Staff of the session's venue only. */
export async function checkInPass(formData: FormData) {
  const token = str(formData, "token", 40);
  const path = `/checkin/${token}`;
  const p = await playerByToken(token);
  if (!p) redirect("/");
  const s = await sessionById(p!.session_id);
  if (!s) redirect("/");
  await requireVenueRole(s!.venue_id, "staff");
  const paid = pesoToCents(formData, "paid");
  let n = 0;
  await guard(path, async () => {
    n = await checkInGroup(s!, p!.id, Number.isFinite(paid) ? paid : 0);
  });
  revalidatePath(`/venue/${s!.venue_id}/openplay/${s!.id}`);
  to(path, { ok: `${n} player${n > 1 ? "s" : ""} checked in and added to the queue.` });
}
