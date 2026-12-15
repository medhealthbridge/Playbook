import "server-only";
import { randomInt } from "node:crypto";
import { pairUp, roundRobin, shuffle, singleElimination, type CupPlayer, type Format } from "@/lib/tournament/bracket";
import { audit, q, q1, tx } from "./db";
import { FreeCourtError, freeCourts, myGroup, type FreeSession } from "./freecourt";
import { fillCourts } from "./openplay";
import { TournamentError, clearScore, newCode, recordScore, type Entry, type MatchRow, type Tournament } from "./tournament";

// Quick cup: a tournament started by the free-court host from players in the line. The cup takes some of the free
// courts; the rest of the line keeps rotating on the others. Players in the cup enter their own scores.
// Everything hangs off the day's free court, so it is deleted at midnight with it.

export const CUP = {
  maxEntries: { single_elim: 32, round_robin: 8 } as Record<Format, number>,
  perDay: 20, // cups one free court can start in a day
};

export type Cup = Tournament & { free_session_id: string; cup_court_ids: string[] };
export type CupEntry = Entry & { player_ids: string[] | null };
type Run = <R = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<R[]>;

const CUP_COLS = "id, venue_id, code, name, sport, to_char(date,'YYYY-MM-DD') AS date, team_size, status, notes, created_at, free_session_id, cup_court_ids";

/** The running cup, or else the last one finished today (to show the champion). */
export async function cupOf(sessionId: string) {
  const t = await q1<Cup>(`SELECT ${CUP_COLS} FROM tournament WHERE free_session_id=$1 ORDER BY (status <> 'done') DESC, created_at DESC LIMIT 1`, [sessionId]);
  if (!t) return null;
  const bracket = await q1<{ id: string; name: string; level: "open"; format: Format; generated_at: string | null }>(
    "SELECT id, name, level, format, generated_at FROM tournament_bracket WHERE tournament_id=$1 ORDER BY sort LIMIT 1", [t.id]);
  if (!bracket) return null;
  const [entries, matches] = await Promise.all([
    q<CupEntry>("SELECT id, bracket_id, name, seed, player_ids FROM tournament_entry WHERE bracket_id=$1 ORDER BY seed", [bracket.id]),
    q<MatchRow>("SELECT id, bracket_id, round, slot, entry_a, entry_b, bye, score_a, score_b, winner, court FROM tournament_match WHERE bracket_id=$1 ORDER BY round, slot", [bracket.id]),
  ]);
  return { t, bracket, entries, matches, live: t.status !== "done" };
}

/** Courts held by the running cup (kept out of the rotation). */
export async function cupCourtsWith(run: Run, sessionId: string) {
  const [c] = await run<{ ids: string[] | null }>("SELECT cup_court_ids AS ids FROM tournament WHERE free_session_id=$1 AND status <> 'done'", [sessionId]);
  return c?.ids ?? [];
}

const hostOf = async (s: FreeSession, device: string) => {
  const group = await myGroup(s.id, device);
  if (!s.host_player_id || !group.some((p) => p.id === s.host_player_id)) throw new FreeCourtError("Only the host can do that.");
  return group;
};

export type CupOptions = { playerIds: string[]; teamSize: 1 | 2; pairing: "balanced" | "random"; format: Format; courts: number };

/** Host only: start a cup with the chosen players from the line. */
export async function startCup(s: FreeSession, device: string, o: CupOptions) {
  await hostOf(s, device);
  const courts = await freeCourts(s.venue_id);
  if (courts.length === 0) throw new FreeCourtError("There's no free court here right now.");
  let k = Math.min(Math.max(1, Math.floor(o.courts) || 1), courts.length);
  // Don't let a cup stop the line: with 4 or more people outside the cup, leave them at least one court.
  const [{ others }] = await q<{ others: number }>(
    "SELECT count(*)::int AS others FROM open_play_player WHERE session_id=$1 AND status IN ('waiting','playing') AND NOT (id = ANY($2))", [s.id, [...new Set(o.playerIds)]]);
  const capped = courts.length >= 2 && others >= 4 && k === courts.length;
  if (capped) k = courts.length - 1;
  // Idle courts first, so the cup doesn't wait on a rotation game that is still going.
  const busy = new Set((await q<{ resource_id: string }>("SELECT resource_id FROM open_play_game WHERE session_id=$1 AND status='playing'", [s.id])).map((g) => g.resource_id));
  const cupCourts = [...courts.filter((c) => !busy.has(c.id)), ...courts.filter((c) => busy.has(c.id))].slice(0, k).map((c) => c.id);
  const ids = [...new Set(o.playerIds)];

  const id = await tx(async (run) => {
    await run("SELECT id FROM open_play_session WHERE id=$1 FOR UPDATE", [s.id]);
    const [counts] = await run<{ live: number; today: number }>(
      "SELECT count(*) FILTER (WHERE status <> 'done')::int AS live, count(*)::int AS today FROM tournament WHERE free_session_id=$1", [s.id]);
    if (counts.live) throw new FreeCourtError("A cup is already running. End it first.");
    if (counts.today >= CUP.perDay) throw new FreeCourtError("That's enough cups for today.");
    // Only names waiting in line (not mid-game, not gone), in line order.
    const players = await run<CupPlayer>(
      "SELECT id, name, skill FROM open_play_player WHERE session_id=$1 AND id = ANY($2) AND status='waiting' ORDER BY queue_at, created_at", [s.id, ids]);
    if (players.length < ids.length) throw new FreeCourtError("Someone you picked is playing a game or has left. Check the list and try again.");
    if (o.teamSize === 2 && players.length % 2) throw new FreeCourtError("Doubles needs an even number of players. Pick one more or one fewer.");
    const teams = o.teamSize === 2 ? pairUp(players, o.pairing, () => randomInt(1_000_000) / 1_000_000) : players.map((p) => [p]);
    if (teams.length < 2) throw new FreeCourtError(o.teamSize === 2 ? "Pick at least 4 players for doubles." : "Pick at least 2 players.");
    if (teams.length > CUP.maxEntries[o.format]) throw new FreeCourtError(`A quick ${o.format === "single_elim" ? "knockout" : "round robin"} takes up to ${CUP.maxEntries[o.format]} ${o.teamSize === 2 ? "teams" : "players"}.`);

    let t: { id: string } | undefined;
    for (let i = 0; i < 5 && !t; i++) {
      [t] = await run<{ id: string }>(
        `INSERT INTO tournament (venue_id, code, name, date, team_size, status, free_session_id, cup_court_ids)
         VALUES ($1,$2,'Quick cup',$3,$4,'published',$5,$6) ON CONFLICT (code) DO NOTHING RETURNING id`,
        [s.venue_id, newCode(), s.date, o.teamSize, s.id, cupCourts]);
    }
    if (!t) throw new FreeCourtError("Couldn't start the cup. Try again.");
    const [b] = await run<{ id: string }>(
      "INSERT INTO tournament_bracket (tournament_id, name, level, format, generated_at) VALUES ($1,'Cup','open',$2,now()) RETURNING id", [t.id, o.format]);
    // A random draw, so the line order doesn't decide who meets whom.
    const drawn = shuffle(teams, () => randomInt(1_000_000) / 1_000_000);
    const entryIds: string[] = [];
    for (let i = 0; i < drawn.length; i++) {
      const [e] = await run<{ id: string }>(
        "INSERT INTO tournament_entry (bracket_id, name, seed, player_ids) VALUES ($1,$2,$3,$4) RETURNING id",
        [b.id, drawn[i].map((p) => p.name).join(" & ").slice(0, 80), i + 1, drawn[i].map((p) => p.id)]);
      entryIds.push(e.id);
    }
    const slots = o.format === "single_elim" ? singleElimination(entryIds) : roundRobin(entryIds);
    for (const sl of slots) {
      await run("INSERT INTO tournament_match (bracket_id, round, slot, entry_a, entry_b, bye, winner) VALUES ($1,$2,$3,$4,$5,$6,$7)",
        [b.id, sl.round, sl.slot, sl.a, sl.b, !!sl.bye, sl.bye ? (sl.a ? "a" : sl.b ? "b" : null) : null]);
    }
    // Cup players sit out of the rotation, and the cup courts leave it (a game already on them finishes first).
    await run("UPDATE open_play_player SET status='resting' WHERE id = ANY($1) AND status='waiting'", [players.map((p) => p.id)]);
    await run("UPDATE open_play_session SET court_ids=$2 WHERE id=$1", [s.id, courts.map((c) => c.id).filter((c) => !cupCourts.includes(c))]);
    return t.id;
  });
  await audit(null, "freecourt.cup_start", "tournament", id, { sessionId: s.id, players: ids.length, format: o.format, courts: k });
  await fillCourts(s.id).catch(() => 0); // the courts left to the line start their next games
  return { id, courts: k, capped };
}

/** A player in the match, or the host, enters (or clears) the score of a cup match. */
export async function scoreCup(s: FreeSession, device: string, matchId: string, score: { a: number; b: number } | null) {
  const group = await myGroup(s.id, device);
  if (group.length === 0) throw new FreeCourtError("Join the line first.");
  const cup = await cupOf(s.id);
  if (!cup?.live) throw new FreeCourtError("The cup has ended.");
  const m = cup.matches.find((x) => x.id === matchId);
  if (!m) throw new FreeCourtError("That match is no longer in the cup.");
  const mine = new Set(group.map((p) => p.id));
  const inMatch = cup.entries.some((e) => (e.id === m.entry_a || e.id === m.entry_b) && (e.player_ids ?? []).some((id) => mine.has(id)));
  const isHost = !!s.host_player_id && mine.has(s.host_player_id);
  if (!inMatch && !isHost) throw new FreeCourtError("Only the players in that match (or the host) can enter its score.");
  try {
    if (score) await recordScore(cup.bracket.id, m.id, null, score.a, score.b, null);
    else await clearScore(cup.bracket.id, m.id, null);
  } catch (e) {
    if (e instanceof TournamentError) throw new FreeCourtError(e.message);
    throw e;
  }
}

/** Host only: end the cup. Its players go back to the end of the line and its courts rejoin the rotation. */
export async function endCup(s: FreeSession, device: string) {
  await hostOf(s, device);
  const done = await tx(async (run) => {
    await run("SELECT id FROM open_play_session WHERE id=$1 FOR UPDATE", [s.id]);
    const [t] = await run<{ id: string }>("UPDATE tournament SET status='done' WHERE free_session_id=$1 AND status <> 'done' RETURNING id", [s.id]);
    if (!t) return null;
    await run(
      `UPDATE open_play_player SET status='waiting', queue_at=now() WHERE session_id=$1 AND status='resting'
          AND id IN (SELECT unnest(e.player_ids) FROM tournament_entry e JOIN tournament_bracket b ON b.id=e.bracket_id WHERE b.tournament_id=$2)`,
      [s.id, t.id]);
    await run("UPDATE open_play_session SET court_ids=$2 WHERE id=$1", [s.id, (await freeCourts(s.venue_id)).map((c) => c.id)]);
    return t.id;
  });
  if (!done) throw new FreeCourtError("There's no cup running.");
  await audit(null, "freecourt.cup_end", "tournament", done, { sessionId: s.id });
  await fillCourts(s.id).catch(() => 0);
}
