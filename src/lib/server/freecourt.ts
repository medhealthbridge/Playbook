import "server-only";
import { createHash } from "node:crypto";
import { joinCode, type Skill } from "@/lib/openplay/queue";
import { manilaParts, parseHM, toEpoch } from "@/lib/booking/time";
import { audit, q, q1, tx } from "./db";
import { OpenPlayError, endGame, fillCourts, type Game, type Player, type Session } from "./openplay";
import { walkoverWith } from "./tournament";

// Free court: a self-serve open-play queue with no accounts. The owner only marks courts as free.
// The first player starts today's queue and is its host (their phone shows the QR). A phone is identified by a
// random cookie, stored here only as a hash. Everything for a day is deleted after midnight, Manila time.

export class FreeCourtError extends Error {}

export const FC = {
  groupMax: 4,          // a phone can add itself plus 3 friends
  // Whole venues share one connection (venue Wi-Fi, mobile carriers), so these only stop floods, not normal play.
  perConnection: 40,    // active names from one internet connection
  perQueue: 60,         // active names on one venue's free court
  joinsPerHour: 30,     // groups joining from one connection per hour
  stuckMinutes: 20,     // after this, anyone in the queue may end a game
  stays: [30, 60, 120, 0] as const, // minutes; 0 = until closing
};

export type FreeVenue = { id: string; name: string; slug: string; status: string; open_time: string; close_time: string };
type Run = <R = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<R[]>;

const SESSION_COLS = "id, venue_id, code, title, sport, to_char(date,'YYYY-MM-DD') AS date, start_min, end_min, court_ids, fee_cents, free_slots, max_players, mode, skill_match, status, host_player_id";
export type FreeSession = Session & { host_player_id: string | null };

export const deviceHash = (token: string) => createHash("sha256").update(`fc:${token}`).digest("hex").slice(0, 40);

export const venueForFree = (slug: string) =>
  q1<FreeVenue>("SELECT id, name, slug, status, to_char(open_time,'HH24:MI') AS open_time, to_char(close_time,'HH24:MI') AS close_time FROM venue WHERE slug=$1", [slug]);
export const freeCourts = (venueId: string) =>
  q<{ id: string; name: string }>("SELECT id, name FROM resource WHERE venue_id=$1 AND active AND free_play ORDER BY sort, created_at", [venueId]);

/** Opening hours as minutes; a close at or before the open means "until midnight". */
function hours(v: FreeVenue) {
  const open = parseHM(v.open_time);
  const close = parseHM(v.close_time);
  return { open, close: close <= open ? 1440 : close };
}

/** Why the free court can't be used right now, or null if it can. */
export async function closedReason(v: FreeVenue): Promise<string | null> {
  if (v.status !== "active") return "This venue isn't on Playbook right now.";
  if ((await freeCourts(v.id)).length === 0) return "There's no free court here right now.";
  const { minutes } = manilaParts(Date.now());
  const h = hours(v);
  if (minutes < h.open || minutes >= h.close) return `The free court is open during venue hours (${v.open_time}–${v.close_time === "00:00" ? "midnight" : v.close_time}).`;
  return null;
}

/** Delete free-court days before today (the midnight wipe). Called by the cron and lazily on every visit. */
export async function purgeOldFreeCourts(venueId?: string) {
  const today = manilaParts(Date.now()).date;
  const rows = await q<{ id: string }>(
    `DELETE FROM open_play_session WHERE self_serve AND date < $1 ${venueId ? "AND venue_id=$2" : ""} RETURNING id`,
    venueId ? [today, venueId] : [today],
  );
  return rows.length;
}

export async function todayFreeSession(venueId: string): Promise<FreeSession | null> {
  await purgeOldFreeCourts(venueId);
  return q1<FreeSession>(`SELECT ${SESSION_COLS} FROM open_play_session WHERE venue_id=$1 AND self_serve AND date=$2`, [venueId, manilaParts(Date.now()).date]);
}

/** Names whose time is up leave (players mid-game leave once the game ends); the host role passes on if needed. */
async function sweepWith(run: Run, s: FreeSession) {
  await run(
    `UPDATE open_play_player SET status='left' WHERE session_id=$1 AND status IN ('registered','waiting','resting') AND until_at IS NOT NULL AND until_at <= now()`,
    [s.id],
  );
  const [host] = s.host_player_id ? await run<{ status: string }>("SELECT status FROM open_play_player WHERE id=$1", [s.host_player_id]) : [];
  if (!host || host.status === "left") {
    // The person who has been here longest, preferring someone who joined on their own phone.
    const [next] = await run<{ id: string }>(
      `SELECT id FROM open_play_player WHERE session_id=$1 AND status <> 'left' ORDER BY (device_key IS NULL), created_at LIMIT 1`, [s.id]);
    await run("UPDATE open_play_session SET host_player_id=$2 WHERE id=$1", [s.id, next?.id ?? null]);
    s.host_player_id = next?.id ?? null;
  }
  await cupWalkovers(run, s.id);
}

/** In a running quick cup, an entry whose players have all left gives a walkover to its opponents. */
async function cupWalkovers(run: Run, sessionId: string) {
  const [cup] = await run<{ bracket_id: string }>(
    `SELECT b.id AS bracket_id FROM tournament t JOIN tournament_bracket b ON b.tournament_id=t.id WHERE t.free_session_id=$1 AND t.status <> 'done'`, [sessionId]);
  if (!cup) return;
  const gone = await run<{ id: string }>(
    `SELECT e.id FROM tournament_entry e WHERE e.bracket_id=$1 AND e.player_ids IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM open_play_player p WHERE p.id = ANY(e.player_ids) AND p.status <> 'left')
        AND EXISTS (SELECT 1 FROM tournament_match m WHERE m.bracket_id=e.bracket_id AND NOT m.bye AND m.winner IS NULL AND m.score_a IS NULL
                      AND m.entry_a IS NOT NULL AND m.entry_b IS NOT NULL AND e.id IN (m.entry_a, m.entry_b))`, [cup.bracket_id]);
  await walkoverWith(run, cup.bracket_id, gone.map((g) => g.id));
}

export async function sweep(s: FreeSession) {
  await tx(async (run) => {
    await run("SELECT id FROM open_play_session WHERE id=$1 FOR UPDATE", [s.id]);
    await sweepWith(run, s);
  });
  return s;
}

/** Everyone still here (not left), queue order, plus the live games. */
export async function freeState(s: FreeSession) {
  const [players, games, courts] = await Promise.all([
    q<Player & { device_key: string | null; until_at: string | null }>(
      "SELECT * FROM open_play_player WHERE session_id=$1 AND status <> 'left' ORDER BY queue_at NULLS LAST, created_at", [s.id]),
    q<Game>("SELECT id, session_id, resource_id, team_a, team_b, winner, status, started_at FROM open_play_game WHERE session_id=$1 AND status='playing'", [s.id]),
    // Every free court, including any a quick cup has taken out of the rotation.
    q<{ id: string; name: string }>("SELECT id, name FROM resource WHERE id = ANY($1) OR (venue_id=$2 AND active AND free_play) ORDER BY sort, created_at", [s.court_ids, s.venue_id]),
  ]);
  return { players, games, courts };
}

/** The phone's own names: the one who joined first, then their friends. */
export const myGroup = (sessionId: string, device: string) =>
  q<Player>("SELECT * FROM open_play_player WHERE session_id=$1 AND device_key=$2 AND status <> 'left' ORDER BY (leader_id IS NULL) DESC, created_at", [sessionId, device]);

/** Start today's free court (becoming its host) or join it. Returns the session id. */
export async function joinFreeCourt(v: FreeVenue, device: string, client: string, names: { name: string; skill: Skill }[], stayMin: number) {
  const why = await closedReason(v);
  if (why) throw new FreeCourtError(why);
  if (names.length === 0) throw new FreeCourtError("Type your name.");
  if (names.length > FC.groupMax) throw new FreeCourtError(`One phone can add up to ${FC.groupMax} names. Friends with a phone can scan the QR.`);
  const courts = await freeCourts(v.id);
  const { date, minutes } = manilaParts(Date.now());
  const h = hours(v);
  const untilMin = stayMin === 0 ? h.close : Math.min(h.close, minutes + stayMin);
  const id = await tx(async (run) => {
    await run(
      `INSERT INTO open_play_session (venue_id, code, title, date, start_min, end_min, court_ids, fee_cents, max_players, mode, skill_match, status, self_serve)
       VALUES ($1,$2,'Free court',$3,$4,$5,$6,0,$7,'all_off',true,'live',true) ON CONFLICT DO NOTHING`,
      [v.id, joinCode(), date, h.open, h.close, courts.map((c) => c.id), FC.perQueue],
    );
    const [s] = await run<FreeSession>(`SELECT ${SESSION_COLS} FROM open_play_session WHERE venue_id=$1 AND self_serve AND date=$2 FOR UPDATE`, [v.id, date]);
    if (!s) throw new FreeCourtError("Couldn't start the free court. Try again.");
    // Courts the owner switched on or off since this morning, less any a running quick cup is using.
    const [cup] = await run<{ ids: string[] | null }>("SELECT cup_court_ids AS ids FROM tournament WHERE free_session_id=$1 AND status <> 'done'", [s.id]);
    s.court_ids = courts.map((c) => c.id).filter((c) => !(cup?.ids ?? []).includes(c));
    await run("UPDATE open_play_session SET court_ids=$2 WHERE id=$1", [s.id, s.court_ids]);
    await sweepWith(run, s);
    const [counts] = await run<{ mine: number; conn: number; all: number; recent: number }>(
      `SELECT count(*) FILTER (WHERE device_key=$2)::int AS mine,
              count(*) FILTER (WHERE client_key=$3)::int AS conn,
              count(*)::int AS all,
              (SELECT count(*)::int FROM open_play_player r WHERE r.session_id=$1 AND r.client_key=$3 AND r.leader_id IS NULL AND r.created_at > now() - interval '1 hour') AS recent
         FROM open_play_player WHERE session_id=$1 AND status <> 'left'`,
      [s.id, device, client],
    );
    if (counts.mine > 0) throw new FreeCourtError("This phone is already in the queue. Leave first to change names.");
    if (counts.recent >= FC.joinsPerHour) throw new FreeCourtError("Too many joins from this connection. Try again later.");
    if (counts.conn + names.length > FC.perConnection) throw new FreeCourtError("Too many names from this connection. Ask friends to join on their own phone.");
    if (counts.all + names.length > FC.perQueue) throw new FreeCourtError("The free court queue is full right now.");
    let leader: string | null = null;
    for (let i = 0; i < names.length; i++) {
      const [p]: { id: string }[] = await run<{ id: string }>(
        `INSERT INTO open_play_player (session_id, name, skill, status, queue_at, fee_cents, device_key, client_key, until_at, leader_id)
         VALUES ($1,$2,$3,'waiting', now() + make_interval(secs => $4), 0, $5, $6, $7, $8) RETURNING id`,
        [s.id, names[i].name, names[i].skill, i * 0.001, device, client, new Date(toEpoch(date, untilMin)), leader],
      );
      leader ??= p.id;
    }
    if (!s.host_player_id) await run("UPDATE open_play_session SET host_player_id=$2 WHERE id=$1", [s.id, leader]);
    return s.id;
  });
  await fillCourts(id).catch(() => 0);
  return id;
}

/** The phone's names leave. If this phone was the host, the role goes to `nextHost` or, by default, the longest here. */
export async function leaveFreeCourt(s: FreeSession, device: string, nextHost: string | null) {
  await tx(async (run) => {
    const [cur] = await run<FreeSession>(`SELECT ${SESSION_COLS} FROM open_play_session WHERE id=$1 FOR UPDATE`, [s.id]);
    const mine = await run<{ id: string; status: string }>("SELECT id, status FROM open_play_player WHERE session_id=$1 AND device_key=$2 AND status <> 'left'", [s.id, device]);
    if (mine.length === 0) return;
    // Waiting names leave now; anyone mid-game finishes the game first.
    await run("UPDATE open_play_player SET status='left' WHERE id = ANY($1) AND status <> 'playing'", [mine.map((m) => m.id)]);
    await run("UPDATE open_play_player SET until_at=now() WHERE id = ANY($1) AND status = 'playing'", [mine.map((m) => m.id)]);
    if (cur.host_player_id && mine.some((m) => m.id === cur.host_player_id)) {
      const [ok] = nextHost ? await run<{ id: string }>("SELECT id FROM open_play_player WHERE id=$1 AND session_id=$2 AND status <> 'left' AND NOT (id = ANY($3))", [nextHost, s.id, mine.map((m) => m.id)]) : [];
      await run("UPDATE open_play_session SET host_player_id=$2 WHERE id=$1", [s.id, ok?.id ?? null]);
      cur.host_player_id = ok?.id ?? null;
    }
    await sweepWith(run, cur);
  });
}

const isHost = (s: FreeSession, group: Player[]) => !!s.host_player_id && group.some((p) => p.id === s.host_player_id);

/** "Done playing": a player in the game, the host, or (after FC.stuckMinutes) anyone in the queue. Score optional. */
export async function finishFreeGame(s: FreeSession, device: string, gameId: string, score: { a: number; b: number } | null) {
  const group = await myGroup(s.id, device);
  if (group.length === 0) throw new FreeCourtError("Join the queue first.");
  const g = await q1<Game>("SELECT id, session_id, resource_id, team_a, team_b, winner, status, started_at FROM open_play_game WHERE id=$1 AND session_id=$2", [gameId, s.id]);
  if (!g || g.status !== "playing") throw new FreeCourtError("That game already ended.");
  const inGame = group.some((p) => g.team_a.includes(p.id) || g.team_b.includes(p.id));
  const stuck = Date.now() - new Date(g.started_at).getTime() > FC.stuckMinutes * 60_000;
  if (!inGame && !isHost(s, group) && !stuck) throw new FreeCourtError(`Only the players in that game (or the host) can end it. Anyone can after ${FC.stuckMinutes} minutes.`);
  try {
    await endGame(s.id, gameId, score, null);
  } catch (e) {
    if (e instanceof OpenPlayError) throw new FreeCourtError(e.message);
    throw e;
  }
  await sweep(s);
}

/** Host only: take a name off the queue (no-show, typo, a name nobody knows). */
export async function hostRemove(s: FreeSession, device: string, playerId: string) {
  const group = await myGroup(s.id, device);
  if (!isHost(s, group)) throw new FreeCourtError("Only the host can remove names.");
  const r = await q1<{ name: string }>(
    "UPDATE open_play_player SET status='left' WHERE id=$1 AND session_id=$2 AND status IN ('registered','waiting','resting') RETURNING name", [playerId, s.id]);
  if (!r) throw new FreeCourtError("That name is mid-game or already gone. End the game first.");
  await audit(null, "freecourt.remove", "open_play_session", s.id, { playerId });
  await sweep(s);
}

/** Host only: hand the host role to someone still here. */
export async function passHost(s: FreeSession, device: string, playerId: string) {
  const group = await myGroup(s.id, device);
  if (!isHost(s, group)) throw new FreeCourtError("Only the host can pass the host role.");
  const ok = await q1("SELECT 1 FROM open_play_player WHERE id=$1 AND session_id=$2 AND status <> 'left'", [playerId, s.id]);
  if (!ok) throw new FreeCourtError("That person has left.");
  await q("UPDATE open_play_session SET host_player_id=$2 WHERE id=$1", [s.id, playerId]);
}

/** Owner / manager: clear today's free court (everyone off, start fresh). */
export async function clearFreeCourt(venueId: string, actorId: string) {
  const r = await q<{ id: string }>("DELETE FROM open_play_session WHERE venue_id=$1 AND self_serve RETURNING id", [venueId]);
  await audit(actorId, "freecourt.clear", "venue", venueId, { sessions: r.length });
}

export async function setFreeCourt(venueId: string, resourceId: string, on: boolean, actorId: string) {
  const r = await q1<{ name: string }>("UPDATE resource SET free_play=$3, updated_at=now() WHERE id=$1 AND venue_id=$2 RETURNING name", [resourceId, venueId, on]);
  if (r) await audit(actorId, on ? "freecourt.on" : "freecourt.off", "resource", resourceId, { venueId });
  return r;
}
