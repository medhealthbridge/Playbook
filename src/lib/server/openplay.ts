import "server-only";
import { randomBytes, randomInt } from "node:crypto";
import { afterGame, joinCode, nextGroup, teams, type QPlayer, type Skill } from "@/lib/openplay/queue";
import { cutCents } from "@/lib/booking/engine";
import { cutSettings, venuePaused } from "./billing";
import { audit, q, q1, tx } from "./db";
import { replaceRentalLines, rentalTotal, type RentalLine } from "./rentals";
import { applyResult, ensureSkill } from "./skills";

export type Session = {
  id: string; venue_id: string; code: string; title: string; sport: string; date: string; start_min: number; end_min: number; court_ids: string[];
  fee_cents: number; free_slots: number; max_players: number; mode: "all_off" | "winners_stay"; skill_match: boolean; status: string;
};
export type Player = {
  id: string; session_id: string; user_id: string | null; name: string; skill: Skill; status: string; queue_at: string | null;
  games_played: number; win_streak: number; paid_cents: number; checked_in_at: string | null;
  platform_fee_cents: number; pay_method: string | null; paid_online: boolean; rental_cents: number; voided_at: string | null; void_reason: string | null;
  fee_cents: number | null; leader_id: string | null; registered_by: string | null; checkin_token: string | null; checkin_code: string | null; created_at: string;
  checkout_session_id: string | null;
};
export type Friend = { name: string; skill: Skill };
/** A group is the person who registered plus up to 7 friends. */
export const MAX_GROUP = 8;

/** What a player still owes: their own session fee (0 for a free slot) plus rentals, less what is recorded as paid. */
export const playerDue = (p: Pick<Player, "fee_cents" | "rental_cents" | "paid_cents">, s: Pick<Session, "fee_cents">) =>
  Math.max(0, (p.fee_cents ?? s.fee_cents) + p.rental_cents - p.paid_cents);
const feeOf = (p: Pick<Player, "fee_cents">, s: Pick<Session, "fee_cents">) => p.fee_cents ?? s.fee_cents;
export type Game = { id: string; session_id: string; resource_id: string; team_a: string[]; team_b: string[]; winner: string | null; status: string; started_at: string };
const PAUSED = "Check-ins are paused until the venue's Playbook billing is settled (see Statements).";
const peso = (c: number) => `₱${(c / 100).toLocaleString("en-PH")}`;

const SESSION_COLS = "id, venue_id, code, title, sport, to_char(date,'YYYY-MM-DD') AS date, start_min, end_min, court_ids, fee_cents, free_slots, max_players, mode, skill_match, status";
export class OpenPlayError extends Error {}

export const sessionById = (id: string) => q1<Session>(`SELECT ${SESSION_COLS} FROM open_play_session WHERE id=$1`, [id]);
export const sessionByCode = (code: string) => q1<Session>(`SELECT ${SESSION_COLS} FROM open_play_session WHERE code=$1 AND NOT self_serve`, [code.toUpperCase()]);
export const venueSessions = (venueId: string) =>
  q<Session & { players: number }>(
    `SELECT ${SESSION_COLS}, (SELECT count(*)::int FROM open_play_player p WHERE p.session_id=s.id AND p.status <> 'left') AS players
       FROM open_play_session s WHERE venue_id=$1 AND NOT self_serve AND date >= (now() AT TIME ZONE 'Asia/Manila')::date - 7 ORDER BY date, start_min`,
    [venueId],
  );
export const upcomingPublicSessions = (venueId: string) =>
  q<Session & { players: number }>(
    `SELECT ${SESSION_COLS}, (SELECT count(*)::int FROM open_play_player p WHERE p.session_id=s.id AND p.status <> 'left') AS players
       FROM open_play_session s WHERE venue_id=$1 AND NOT self_serve AND status IN ('scheduled','live') AND date >= (now() AT TIME ZONE 'Asia/Manila')::date ORDER BY date, start_min LIMIT 10`,
    [venueId],
  );
export const sessionPlayers = (sessionId: string) =>
  q<Player>("SELECT * FROM open_play_player WHERE session_id=$1 ORDER BY queue_at NULLS LAST, created_at", [sessionId]);
export const liveGames = (sessionId: string) =>
  q<Game>("SELECT id, session_id, resource_id, team_a, team_b, winner, status, started_at FROM open_play_game WHERE session_id=$1 AND status='playing'", [sessionId]);
/** The leader (the account that registered) and their friends, leader first. */
export const groupOf = (leaderId: string) =>
  q<Player>("SELECT * FROM open_play_player WHERE id=$1 OR leader_id=$1 ORDER BY (id=$1) DESC, created_at", [leaderId]);
export const playerByToken = (token: string) =>
  /^[A-Za-z0-9_-]{20,40}$/.test(token) ? q1<Player>("SELECT * FROM open_play_player WHERE checkin_token=$1", [token]) : Promise.resolve(null);
export const playerByCode = (sessionId: string, code: string) =>
  q1<Player>("SELECT * FROM open_play_player WHERE session_id=$1 AND checkin_code=$2", [sessionId, code.toUpperCase().replace(/[^A-Z0-9]/g, "")]);
export const gamesPlayed = (sessionId: string) => q1<{ n: number }>("SELECT count(*)::int AS n FROM open_play_game WHERE session_id=$1 AND status='done'", [sessionId]);

export async function createSession(venueId: string, actorId: string, s: {
  title: string; date: string; startMin: number; endMin: number; courtIds: string[]; feeCents: number; freeSlots?: number; maxPlayers: number; mode: "all_off" | "winners_stay"; skillMatch: boolean;
}) {
  return tx(async (run) => {
    const clash = await run<{ n: number }>(
      `SELECT count(*)::int AS n FROM booking WHERE resource_id = ANY($1) AND date=$2 AND status IN ('held','confirmed') AND start_min < $4 AND end_min > $3`,
      [s.courtIds, s.date, s.startMin, s.endMin],
    );
    if (clash[0].n > 0) throw new OpenPlayError("Some of those courts already have bookings in that time. Pick other courts or another time.");
    let id = "";
    for (let i = 0; i < 5 && !id; i++) {
      const r = await run<{ id: string }>(
        `INSERT INTO open_play_session (venue_id, code, title, date, start_min, end_min, court_ids, fee_cents, max_players, mode, skill_match, created_by, free_slots)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT (code) DO NOTHING RETURNING id`,
        [venueId, joinCode(), s.title, s.date, s.startMin, s.endMin, s.courtIds, s.feeCents, s.maxPlayers, s.mode, s.skillMatch, actorId, Math.min(s.freeSlots ?? 0, s.maxPlayers)],
      );
      id = r[0]?.id ?? "";
    }
    if (!id) throw new OpenPlayError("Couldn't create the session. Try again.");
    for (const c of s.courtIds) {
      await run("INSERT INTO resource_block (resource_id, date, start_min, end_min, reason, created_by, open_play_session_id) VALUES ($1,$2,$3,$4,$5,$6,$7)",
        [c, s.date, s.startMin, s.endMin, `Open play: ${s.title}`, actorId, id]);
    }
    await run("INSERT INTO audit_log (actor_id, action, target_type, target_id, meta) VALUES ($1,'openplay.create','open_play_session',$2,$3)", [actorId, id, JSON.stringify({ venueId, date: s.date })]);
    return id;
  });
}

type Run = <R = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<R[]>;

/** Lock the session (so two joins can't over-fill it) and hand out fees in join order: the first `free_slots` players pay nothing. */
async function seatAllocator(run: Run, sessionId: string, need: number) {
  const [s] = await run<Session>(`SELECT ${SESSION_COLS} FROM open_play_session WHERE id=$1 FOR UPDATE`, [sessionId]);
  if (!s || s.status === "ended" || s.status === "cancelled") throw new OpenPlayError("This session has ended.");
  const [c] = await run<{ active: number; free_taken: number }>(
    `SELECT count(*) FILTER (WHERE status <> 'left')::int AS active,
            count(*) FILTER (WHERE fee_cents = 0 AND voided_at IS NULL AND (status <> 'left' OR checked_in_at IS NOT NULL))::int AS free_taken
       FROM open_play_player WHERE session_id=$1`,
    [sessionId],
  );
  if (c.active + need > s.max_players) {
    const left = Math.max(0, s.max_players - c.active);
    throw new OpenPlayError(left === 0 ? "This session is full." : `Only ${left} spot${left === 1 ? "" : "s"} left in this session.`);
  }
  let freeTaken = c.free_taken;
  const nextFee = () => {
    if (s.fee_cents <= 0) return 0;
    if (freeTaken < s.free_slots) {
      freeTaken++;
      return 0;
    }
    return s.fee_cents;
  };
  return { s, nextFee };
}

const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
/** Give the leader a check-in pass once: a long token for the QR, a short code to type. Runs under the session lock. */
async function ensurePass(run: Run, sessionId: string, playerId: string) {
  const [have] = await run<{ checkin_code: string | null }>("SELECT checkin_code FROM open_play_player WHERE id=$1", [playerId]);
  if (have?.checkin_code) return;
  for (let i = 0; i < 6; i++) {
    const code = Array.from({ length: 6 }, () => CODE_CHARS[randomInt(CODE_CHARS.length)]).join("");
    const taken = await run("SELECT 1 FROM open_play_player WHERE session_id=$1 AND checkin_code=$2", [sessionId, code]);
    if (taken.length) continue;
    await run("UPDATE open_play_player SET checkin_token = $2, checkin_code = $3 WHERE id=$1", [playerId, randomBytes(18).toString("base64url"), code]);
    return;
  }
  throw new OpenPlayError("Couldn't make your check-in pass. Try again.");
}

function cleanFriends(friends: Friend[]) {
  const out = friends.map((f) => ({ name: f.name.replace(/\s+/g, " ").trim().slice(0, 60), skill: f.skill })).filter((f) => f.name.length > 0);
  if (out.some((f) => f.name.length < 2)) throw new OpenPlayError("Enter each friend's name (at least 2 letters).");
  return out;
}

async function insertFriends(run: Run, s: Session, leaderId: string, userId: string, friends: Friend[], nextFee: () => number) {
  const [n] = await run<{ n: number }>("SELECT count(*)::int AS n FROM open_play_player WHERE leader_id=$1 AND status <> 'left'", [leaderId]);
  if (n.n + friends.length > MAX_GROUP - 1) throw new OpenPlayError(`A group can have up to ${MAX_GROUP - 1} friends.`);
  for (const f of friends) {
    await run("INSERT INTO open_play_player (session_id, name, skill, leader_id, registered_by, fee_cents) VALUES ($1,$2,$3,$4,$5,$6)", [s.id, f.name, f.skill, leaderId, userId, nextFee()]);
  }
}

/** Join with your account, optionally bringing friends who have no account. You run the group and get one check-in pass. */
export async function joinSession(session: Session, user: { id: string; name: string }, declared: Skill, rentals: RentalLine[] = [], friends: Friend[] = []) {
  if (session.status === "ended" || session.status === "cancelled") throw new OpenPlayError("This session has ended.");
  if (await q1("SELECT 1 FROM venue_player_block WHERE venue_id=$1 AND user_id=$2", [session.venue_id, user.id])) throw new OpenPlayError("This venue isn't taking sign-ups from your account. Contact the venue.");
  const crew = cleanFriends(friends);
  if (crew.length > MAX_GROUP - 1) throw new OpenPlayError(`You can register up to ${MAX_GROUP - 1} friends.`);
  // The profile level wins over what the form says once it exists.
  const skill = await ensureSkill(user.id, session.sport, declared);
  await tx(async (run) => {
    const [existing] = await run<{ id: string; status: string; voided_at: string | null }>("SELECT id, status, voided_at FROM open_play_player WHERE session_id=$1 AND user_id=$2", [session.id, user.id]);
    if (existing?.voided_at) throw new OpenPlayError("You were removed from this session. Ask the front desk.");
    const coming = existing && existing.status !== "left" ? 0 : 1;
    const { s, nextFee } = await seatAllocator(run, session.id, coming + crew.length);
    const fee = coming && !existing ? nextFee() : null;
    const [p] = await run<{ id: string; status: string }>(
      `INSERT INTO open_play_player (session_id, user_id, name, skill, registered_by, fee_cents) VALUES ($1,$2,$3,$4,$2,$5)
       ON CONFLICT (session_id, user_id) DO UPDATE SET status = CASE WHEN open_play_player.status='left' AND open_play_player.voided_at IS NULL THEN 'registered' ELSE open_play_player.status END, skill=EXCLUDED.skill
       RETURNING id, status`,
      [s.id, user.id, user.name, skill, fee ?? s.fee_cents],
    );
    if (p.status === "left") throw new OpenPlayError("You were removed from this session. Ask the front desk.");
    if (p.status === "registered") {
      await replaceRentalLines(run, s.venue_id, { playerId: p.id }, rentals);
      await run("UPDATE open_play_player SET rental_cents=$2 WHERE id=$1 AND NOT paid_online", [p.id, rentalTotal(rentals)]);
    }
    await insertFriends(run, s, p.id, user.id, crew, nextFee);
    await ensurePass(run, s.id, p.id);
  });
}

/** Add friends to a group you already registered. */
export async function addFriends(session: Session, leader: Player, userId: string, friends: Friend[]) {
  const crew = cleanFriends(friends);
  if (crew.length === 0) throw new OpenPlayError("Enter your friend's name.");
  await tx(async (run) => {
    const { s, nextFee } = await seatAllocator(run, session.id, crew.length);
    await insertFriends(run, s, leader.id, userId, crew, nextFee);
    await ensurePass(run, s.id, leader.id);
  });
}

/** Front desk adds someone without a phone. Payment must be recorded: no payment, no play. */
export async function addWalkIn(session: Session, name: string, skill: Skill, paidCents: number, rentals: RentalLine[] = []) {
  if (await venuePaused(session.venue_id)) throw new OpenPlayError(PAUSED);
  const cut = await cutSettings();
  await tx(async (run) => {
    const { s, nextFee } = await seatAllocator(run, session.id, 1);
    const fee = nextFee();
    const due = fee + rentalTotal(rentals);
    if (paidCents < due) throw new OpenPlayError(`Record the payment first: ${peso(due)} is due.`);
    const [p] = await run<{ id: string }>(
      `INSERT INTO open_play_player (session_id, name, skill, status, queue_at, checked_in_at, paid_cents, rental_cents, pay_method, paid_at, platform_fee_cents, fee_cents)
       VALUES ($1,$2,$3,'waiting',now(),now(),$4,$5,$7,now(),$6,$8) RETURNING id`,
      [s.id, name, skill, paidCents, rentalTotal(rentals), cutCents(fee, cut.open_play), due > 0 ? "cash" : "free", fee],
    );
    await replaceRentalLines(run, s.venue_id, { playerId: p.id }, rentals);
  });
}

/** Check registered players in. They must have paid (online, approved QR receipt or a free slot), or the cash must be recorded now.
 *  The cut is owed from this moment, on each player's own fee (none on a free slot). */
async function checkInRows(session: Session, ids: string[], cashCents: number) {
  if (await venuePaused(session.venue_id)) throw new OpenPlayError(PAUSED);
  const cut = await cutSettings();
  return tx(async (run) => {
    const rows = await run<Player>("SELECT * FROM open_play_player WHERE id = ANY($1) AND session_id=$2 ORDER BY array_position($1::text[], id) FOR UPDATE", [ids, session.id]);
    const todo = rows.filter((p) => p.status === "registered");
    if (todo.length === 0) throw new OpenPlayError(ids.length > 1 ? "Everyone in this group is already checked in or has left." : "That player is already checked in or has left.");
    const due = todo.reduce((n, p) => n + playerDue(p, session), 0);
    if (due > 0 && cashCents < due) {
      throw new OpenPlayError(`Record the payment first: ${peso(due)} is due${todo.length === 1 ? ` from ${todo[0].name}` : ` for ${todo.length} players`}. No payment, no play.`);
    }
    for (let i = 0; i < todo.length; i++) {
      const p = todo[i];
      const owe = playerDue(p, session);
      const fee = feeOf(p, session);
      await run(
        `UPDATE open_play_player SET status='waiting', queue_at = now() + make_interval(secs => $5), checked_in_at=now(), paid_cents=paid_cents+$2,
                pay_method = coalesce(pay_method, CASE WHEN $2 > 0 THEN 'cash' WHEN $4 = 0 THEN 'free' END), paid_at = coalesce(paid_at, CASE WHEN $2 > 0 THEN now() END), platform_fee_cents=$3
          WHERE id=$1`,
        [p.id, owe, cutCents(fee, cut.open_play), fee, i * 0.001],
      );
    }
    return todo.length;
  });
}

export const checkInPlayer = (session: Session, playerId: string, cashCents: number) => checkInRows(session, [playerId], cashCents);

/** Facilitator scanned the pass (or typed the code): check in the leader and every friend still registered, in one go. */
export async function checkInGroup(session: Session, leaderId: string, cashCents: number) {
  const group = await groupOf(leaderId);
  return checkInRows(session, group.filter((p) => p.session_id === session.id).map((p) => p.id), cashCents);
}

/** Remove a checked-in player who has not played yet (for example a refund). Needs a reason; the platform admin sees every void. */
export async function voidPlayer(session: Session, playerId: string, reason: string, actorId: string) {
  const r = await q1<{ id: string }>(
    `UPDATE open_play_player SET status='left', voided_at=now(), void_reason=$3, voided_by=$4, platform_fee_cents=0
      WHERE id=$1 AND session_id=$2 AND status IN ('waiting','resting') AND games_played=0 AND voided_at IS NULL RETURNING id`,
    [playerId, session.id, reason, actorId],
  );
  if (!r) throw new OpenPlayError("Only a checked-in player who hasn't played yet can be voided.");
  await audit(actorId, "openplay.void", "open_play_player", playerId, { sessionId: session.id, venueId: session.venue_id, reason });
}

/** waiting | resting | left. Back to the queue goes to the end of the line. Registered players can't jump into the queue here: that is check-in. */
export async function setPlayerStatus(sessionId: string, playerId: string, status: "waiting" | "resting" | "left") {
  await q(
    `UPDATE open_play_player SET status=$3, queue_at = CASE WHEN $3='waiting' THEN now() ELSE queue_at END
      WHERE id=$1 AND session_id=$2 AND voided_at IS NULL
        AND (status IN ('waiting','resting') OR (status='registered' AND $3='left'))`,
    [playerId, sessionId, status],
  );
}

async function fillWith(run: Run, s: Session) {
  const playing = await run<{ resource_id: string }>("SELECT resource_id FROM open_play_game WHERE session_id=$1 AND status='playing'", [s.id]);
  const free = s.court_ids.filter((c) => !playing.some((g) => g.resource_id === c));
  let started = 0;
  for (const court of free) {
    const waiting = await run<{ id: string; skill: Skill; queue_at: string }>(
      "SELECT id, skill, queue_at FROM open_play_player WHERE session_id=$1 AND status='waiting' ORDER BY queue_at",
      [s.id],
    );
    const group = nextGroup(waiting.map((p): QPlayer => ({ id: p.id, skill: p.skill, queueAt: new Date(p.queue_at).getTime() })), 4, s.skill_match);
    if (!group) break;
    const [a, b] = teams(group);
    await run("INSERT INTO open_play_game (session_id, resource_id, team_a, team_b) VALUES ($1,$2,$3,$4)", [s.id, court, a, b]);
    await run("UPDATE open_play_player SET status='playing' WHERE id = ANY($1)", [[...a, ...b]]);
    started++;
  }
  return started;
}

/** Put the next players on every free court. */
export async function fillCourts(sessionId: string) {
  return tx(async (run) => {
    const [s] = await run<Session>(`SELECT ${SESSION_COLS} FROM open_play_session WHERE id=$1 FOR UPDATE`, [sessionId]);
    if (!s || s.status !== "live") throw new OpenPlayError("Start the session first.");
    return fillWith(run, s);
  });
}

/** Record a result, rotate players, and refill free courts. */
export async function endGame(sessionId: string, gameId: string, score: { a: number; b: number } | null, actorId: string | null) {
  if (score && (score.a === score.b || [score.a, score.b].some((n) => !Number.isInteger(n) || n < 0 || n > 99))) throw new OpenPlayError("Enter the final score for both teams. A game can't end level.");
  const winner: "a" | "b" | null = score ? (score.a > score.b ? "a" : "b") : null;
  await tx(async (run) => {
    const [s] = await run<Session>(`SELECT ${SESSION_COLS} FROM open_play_session WHERE id=$1 FOR UPDATE`, [sessionId]);
    const [g] = await run<Game>("SELECT id, session_id, resource_id, team_a, team_b, winner, status, started_at FROM open_play_game WHERE id=$1 AND session_id=$2 FOR UPDATE", [gameId, sessionId]);
    if (!s || !g || g.status !== "playing") throw new OpenPlayError("That game already ended.");
    await run("UPDATE open_play_game SET status='done', winner=$2, score_a=$3, score_b=$4, ended_at=now() WHERE id=$1", [gameId, winner, score?.a ?? null, score?.b ?? null]);
    const winners = winner === "a" ? g.team_a : winner === "b" ? g.team_b : [];
    const losers = winner === "a" ? g.team_b : winner === "b" ? g.team_a : [...g.team_a, ...g.team_b];
    await run("UPDATE open_play_player SET games_played=games_played+1, win_streak = CASE WHEN id = ANY($1) THEN win_streak+1 ELSE 0 END WHERE id = ANY($2)", [winners, [...g.team_a, ...g.team_b]]);
    if (winner) {
      // Results move each account's rating and level for this sport, and the level used for the rest of the session.
      const ps = await run<{ id: string; user_id: string | null; skill: Skill }>("SELECT id, user_id, skill FROM open_play_player WHERE id = ANY($1)", [[...g.team_a, ...g.team_b]]);
      const side = (ids: string[]) => ps.filter((p) => ids.includes(p.id)).map((p) => ({ userId: p.user_id, skill: p.skill }));
      await applyResult(run, s.sport, side(winners), side(losers));
      await run("UPDATE open_play_player p SET skill = k.level FROM player_skill k WHERE p.id = ANY($1) AND k.user_id = p.user_id AND k.sport = $2", [[...g.team_a, ...g.team_b], s.sport]);
    }
    const streak = winners.length ? (await run<{ s: number }>("SELECT max(win_streak)::int AS s FROM open_play_player WHERE id = ANY($1)", [winners]))[0].s : 0;
    const out = afterGame(s.mode, g.team_a, g.team_b, winner, streak);
    // Losers go back first, then winners rotating off, so ties keep a fair order.
    const ordered = [...losers.filter((id) => out.toQueue.includes(id)), ...out.toQueue.filter((id) => !losers.includes(id))];
    for (let i = 0; i < ordered.length; i++) {
      await run("UPDATE open_play_player SET status='waiting', queue_at = now() + make_interval(secs => $2), win_streak = CASE WHEN $3 THEN 0 ELSE win_streak END WHERE id=$1 AND status='playing'",
        [ordered[i], i * 0.001, out.stay.length === 0]);
    }
    if (out.stay.length && s.status === "live") {
      const waiting = await run<{ id: string; skill: Skill; queue_at: string }>("SELECT id, skill, queue_at FROM open_play_player WHERE session_id=$1 AND status='waiting' ORDER BY queue_at", [s.id]);
      const challengers = nextGroup(waiting.map((p) => ({ id: p.id, skill: p.skill, queueAt: new Date(p.queue_at).getTime() })), 2, s.skill_match);
      if (challengers) {
        await run("INSERT INTO open_play_game (session_id, resource_id, team_a, team_b) VALUES ($1,$2,$3,$4)", [s.id, g.resource_id, out.stay, challengers.map((c) => c.id)]);
        await run("UPDATE open_play_player SET status='playing' WHERE id = ANY($1)", [challengers.map((c) => c.id)]);
      } else {
        await run("UPDATE open_play_player SET status='waiting', queue_at=now(), win_streak=0 WHERE id = ANY($1)", [out.stay]);
      }
    }
    if (s.status === "live") await fillWith(run, s);
  });
  await audit(actorId, "openplay.game_end", "open_play_session", sessionId, { gameId, winner, score });
}

export async function setSessionStatus(sessionId: string, status: "live" | "ended" | "cancelled", actorId: string) {
  await tx(async (run) => {
    await run("UPDATE open_play_session SET status=$2 WHERE id=$1", [sessionId, status]);
    if (status !== "live") {
      await run("UPDATE open_play_game SET status='done', ended_at=now() WHERE session_id=$1 AND status='playing'", [sessionId]);
      await run("UPDATE open_play_player SET status = CASE WHEN status='left' THEN 'left' ELSE 'resting' END WHERE session_id=$1", [sessionId]);
    }
    if (status === "cancelled") await run("DELETE FROM resource_block WHERE open_play_session_id=$1", [sessionId]);
  });
  await audit(actorId, `openplay.${status}`, "open_play_session", sessionId);
}

/** Record a payment for a player or their whole group, once (idempotent per row).
 *  Online: the rows stamped with that checkout (or just this player). QR receipt: every row of the group that still owes.
 *  Paying does not put anyone in the queue: the facilitator checks the group in by scanning the pass. */
export async function markOpenPlayPaid(playerId: string, cents: number, paymentId: string | null, opts: { checkoutId?: string | null; method?: "online" | "qr" } = {}) {
  const method = opts.method ?? "online";
  return tx(async (run) => {
    const [p] = await run<Player>("SELECT * FROM open_play_player WHERE id=$1", [playerId]);
    if (!p) return false;
    const leaderId = p.leader_id ?? p.id;
    const [s] = await run<Session>(`SELECT ${SESSION_COLS} FROM open_play_session WHERE id=$1`, [p.session_id]);
    const group = await run<Player>("SELECT * FROM open_play_player WHERE (id=$1 OR leader_id=$1) AND status <> 'left' ORDER BY (id=$1) DESC, created_at FOR UPDATE", [leaderId]);
    const targets = group.filter((m) => !m.paid_online && playerDue(m, s) > 0 && (method === "qr" || (opts.checkoutId ? m.checkout_session_id === opts.checkoutId : m.id === playerId)));
    if (targets.length === 0) return false;
    const owed = targets.reduce((n, m) => n + playerDue(m, s), 0);
    if (cents > 0 && cents < owed) console.warn("open play payment below amount due", { playerId, cents, owed });
    for (const m of targets) {
      await run(
        "UPDATE open_play_player SET paid_cents = paid_cents + $2, paid_online = paid_online OR $4 = 'online', pay_method=$4, paid_at=now(), payment_id = coalesce($3, payment_id) WHERE id=$1",
        [m.id, playerDue(m, s), paymentId, method],
      );
    }
    return true;
  });
}
