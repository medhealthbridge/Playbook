import "server-only";
import { randomInt } from "node:crypto";
import {
  MAX_BRACKETS, MAX_ENTRIES, MIN_ENTRIES, checkScore, nextSlot, roundRobin, shuffle, singleElimination, winnerOf,
  type Format, type Level, type Match,
} from "@/lib/tournament/bracket";
import { audit, q, q1, tx } from "./db";

export class TournamentError extends Error {}

export type Tournament = {
  id: string; venue_id: string; code: string; name: string; sport: string; date: string; team_size: number;
  status: "draft" | "published" | "done"; notes: string | null; created_at: string;
};
export type Bracket = { id: string; tournament_id: string; name: string; level: Level; format: Format; sort: number; generated_at: string | null };
export type Entry = { id: string; bracket_id: string; name: string; seed: number };
export type MatchRow = Match & { bracket_id: string; bye: boolean; court: string | null };

const T_COLS = "id, venue_id, code, name, sport, to_char(date,'YYYY-MM-DD') AS date, team_size, status, notes, created_at";
const UUID = /^[0-9a-f-]{36}$/i;
// No 0/O/1/I so codes can be read aloud and typed from a poster.
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const newCode = () => Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");

export const tournamentById = (id: string) => (UUID.test(id) ? q1<Tournament>(`SELECT ${T_COLS} FROM tournament WHERE id=$1`, [id]) : Promise.resolve(null));
/** Public lookup: only published or finished events are visible. */
export const publicTournament = (code: string) =>
  /^[A-Z0-9]{6}$/i.test(code) ? q1<Tournament>(`SELECT ${T_COLS} FROM tournament WHERE code=$1 AND status <> 'draft'`, [code.toUpperCase()]) : Promise.resolve(null);
export const venueTournaments = (venueId: string) =>
  q<Tournament & { brackets: number; entries: number }>(
    `SELECT t.id, t.venue_id, t.code, t.name, t.sport, to_char(t.date,'YYYY-MM-DD') AS date, t.team_size, t.status, t.notes, t.created_at,
            (SELECT count(*)::int FROM tournament_bracket b WHERE b.tournament_id=t.id) AS brackets,
            (SELECT count(*)::int FROM tournament_entry e JOIN tournament_bracket b ON b.id=e.bracket_id WHERE b.tournament_id=t.id) AS entries
       FROM tournament t WHERE t.venue_id=$1 AND t.free_session_id IS NULL ORDER BY t.date DESC, t.created_at DESC LIMIT 100`,
    [venueId],
  );
/** Upcoming published events for the public venue page. */
export const upcomingTournaments = (venueId: string) =>
  q<{ code: string; name: string; date: string }>(
    "SELECT code, name, to_char(date,'YYYY-MM-DD') AS date FROM tournament WHERE venue_id=$1 AND free_session_id IS NULL AND status='published' AND date >= (now() AT TIME ZONE 'Asia/Manila')::date - 1 ORDER BY date LIMIT 5",
    [venueId],
  );

export const bracketsOf = (tournamentId: string) =>
  q<Bracket>("SELECT id, tournament_id, name, level, format, sort, generated_at FROM tournament_bracket WHERE tournament_id=$1 ORDER BY sort, created_at", [tournamentId]);
export const entriesOf = (bracketIds: string[]) =>
  bracketIds.length ? q<Entry>("SELECT id, bracket_id, name, seed FROM tournament_entry WHERE bracket_id = ANY($1) ORDER BY seed", [bracketIds]) : Promise.resolve([]);
export const matchesOf = (bracketIds: string[]) =>
  bracketIds.length
    ? q<MatchRow>("SELECT id, bracket_id, round, slot, entry_a, entry_b, bye, score_a, score_b, winner, court FROM tournament_match WHERE bracket_id = ANY($1) ORDER BY round, slot", [bracketIds])
    : Promise.resolve([]);

/** The bracket and its tournament, checked to belong to the venue. */
export async function bracketInVenue(bracketId: string, venueId: string) {
  if (!UUID.test(bracketId)) return null;
  return q1<Bracket & { venue_id: string; status: Tournament["status"] }>(
    `SELECT b.id, b.tournament_id, b.name, b.level, b.format, b.sort, b.generated_at, t.venue_id, t.status
       FROM tournament_bracket b JOIN tournament t ON t.id=b.tournament_id WHERE b.id=$1 AND t.venue_id=$2`,
    [bracketId, venueId],
  );
}

export async function createTournament(venueId: string, actorId: string, t: { name: string; date: string; sport: string; teamSize: number; notes: string | null }) {
  const active = await q1<{ n: number }>("SELECT count(*)::int AS n FROM tournament WHERE venue_id=$1 AND free_session_id IS NULL AND status <> 'done'", [venueId]);
  if (active!.n >= 30) throw new TournamentError("You have 30 open tournaments. Mark finished ones as done first.");
  for (let i = 0; i < 5; i++) {
    const r = await q1<{ id: string }>(
      `INSERT INTO tournament (venue_id, code, name, sport, date, team_size, notes, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (code) DO NOTHING RETURNING id`,
      [venueId, newCode(), t.name, t.sport, t.date, t.teamSize, t.notes, actorId],
    );
    if (r) {
      await audit(actorId, "tournament.create", "tournament", r.id, { venueId });
      return r.id;
    }
  }
  throw new TournamentError("Couldn't create the tournament. Try again.");
}

export async function updateTournament(id: string, actorId: string, t: { name: string; date: string; notes: string | null; teamSize: number }) {
  await q("UPDATE tournament SET name=$2, date=$3, notes=$4, team_size=$5 WHERE id=$1", [id, t.name, t.date, t.notes, t.teamSize]);
  await audit(actorId, "tournament.update", "tournament", id);
}

export async function setTournamentStatus(id: string, actorId: string, status: Tournament["status"]) {
  await q("UPDATE tournament SET status=$2 WHERE id=$1", [id, status]);
  await audit(actorId, `tournament.${status}`, "tournament", id);
}

export async function deleteTournament(id: string, actorId: string, venueId: string) {
  const t = await q1<{ name: string }>("DELETE FROM tournament WHERE id=$1 AND venue_id=$2 RETURNING name", [id, venueId]);
  if (t) await audit(actorId, "tournament.delete", "tournament", id, { venueId, name: t.name });
}

export async function addBracket(tournamentId: string, actorId: string, b: { name: string; level: Level; format: Format }) {
  await tx(async (run) => {
    await run("SELECT id FROM tournament WHERE id=$1 FOR UPDATE", [tournamentId]);
    const [{ n, top }] = await run<{ n: number; top: number }>("SELECT count(*)::int AS n, coalesce(max(sort),0)::int AS top FROM tournament_bracket WHERE tournament_id=$1", [tournamentId]);
    if (n >= MAX_BRACKETS) throw new TournamentError(`A tournament can have up to ${MAX_BRACKETS} brackets.`);
    const dup = await run("SELECT 1 FROM tournament_bracket WHERE tournament_id=$1 AND lower(name)=lower($2)", [tournamentId, b.name]);
    if (dup.length) throw new TournamentError(`There is already a bracket called “${b.name}”.`);
    await run("INSERT INTO tournament_bracket (tournament_id, name, level, format, sort) VALUES ($1,$2,$3,$4,$5)", [tournamentId, b.name, b.level, b.format, top + 1]);
  });
  await audit(actorId, "tournament.bracket_add", "tournament", tournamentId, { name: b.name });
}

/** Rename or relabel a bracket at any time; the format can only change before the matches are made. */
export async function updateBracket(bracketId: string, actorId: string, b: { name: string; level: Level; format: Format }) {
  await tx(async (run) => {
    const [cur] = await run<{ tournament_id: string; generated_at: string | null; format: Format }>(
      "SELECT tournament_id, generated_at, format FROM tournament_bracket WHERE id=$1 FOR UPDATE", [bracketId]);
    if (!cur) throw new TournamentError("That bracket no longer exists.");
    if (cur.generated_at && cur.format !== b.format) throw new TournamentError("Reset the bracket before changing its format.");
    const dup = await run("SELECT 1 FROM tournament_bracket WHERE tournament_id=$1 AND lower(name)=lower($2) AND id<>$3", [cur.tournament_id, b.name, bracketId]);
    if (dup.length) throw new TournamentError(`There is already a bracket called “${b.name}”.`);
    await run("UPDATE tournament_bracket SET name=$2, level=$3, format=$4 WHERE id=$1", [bracketId, b.name, b.level, b.format]);
  });
  await audit(actorId, "tournament.bracket_update", "tournament_bracket", bracketId, { name: b.name });
}

export async function deleteBracket(bracketId: string, actorId: string) {
  await q("DELETE FROM tournament_bracket WHERE id=$1", [bracketId]);
  await audit(actorId, "tournament.bracket_delete", "tournament_bracket", bracketId);
}

/** Replace the entry list (in seed order). Only before the matches are made. */
export async function setEntries(bracketId: string, actorId: string, names: string[]) {
  await tx(async (run) => {
    const [b] = await run<{ generated_at: string | null; format: Format }>("SELECT generated_at, format FROM tournament_bracket WHERE id=$1 FOR UPDATE", [bracketId]);
    if (!b) throw new TournamentError("That bracket no longer exists.");
    if (b.generated_at) throw new TournamentError("The matches are already made. Reset the bracket to change the entries.");
    if (names.length > MAX_ENTRIES[b.format]) throw new TournamentError(`This format takes up to ${MAX_ENTRIES[b.format]} entries.`);
    await run("DELETE FROM tournament_entry WHERE bracket_id=$1", [bracketId]);
    for (let i = 0; i < names.length; i++) await run("INSERT INTO tournament_entry (bracket_id, name, seed) VALUES ($1,$2,$3)", [bracketId, names[i], i + 1]);
  });
  await audit(actorId, "tournament.entries", "tournament_bracket", bracketId, { count: names.length });
}

/** Make the matches from the entries. `draw` shuffles the order first (a random draw instead of seeding). */
export async function generateBracket(bracketId: string, actorId: string | null, draw: boolean) {
  await tx(async (run) => {
    const [b] = await run<{ generated_at: string | null; format: Format }>("SELECT generated_at, format FROM tournament_bracket WHERE id=$1 FOR UPDATE", [bracketId]);
    if (!b) throw new TournamentError("That bracket no longer exists.");
    if (b.generated_at) throw new TournamentError("The matches are already made.");
    let entries = await run<{ id: string; name: string }>("SELECT id, name FROM tournament_entry WHERE bracket_id=$1 ORDER BY seed", [bracketId]);
    if (entries.length < MIN_ENTRIES) throw new TournamentError("Add at least two entries first.");
    if (draw) {
      entries = shuffle(entries, () => randomInt(1_000_000) / 1_000_000);
      for (let i = 0; i < entries.length; i++) await run("UPDATE tournament_entry SET seed=$2 WHERE id=$1", [entries[i].id, i + 1]);
    }
    const ids = entries.map((e) => e.id);
    const slots = b.format === "single_elim" ? singleElimination(ids) : roundRobin(ids);
    for (const s of slots) {
      const winner = s.bye ? (s.a ? "a" : s.b ? "b" : null) : null;
      await run("INSERT INTO tournament_match (bracket_id, round, slot, entry_a, entry_b, bye, winner) VALUES ($1,$2,$3,$4,$5,$6,$7)",
        [bracketId, s.round, s.slot, s.a, s.b, !!s.bye, winner]);
    }
    await run("UPDATE tournament_bracket SET generated_at=now() WHERE id=$1", [bracketId]);
  });
  await audit(actorId, "tournament.generate", "tournament_bracket", bracketId, { draw });
}

/** Throw away the matches (and scores) so the entries can be edited again. */
export async function resetBracket(bracketId: string, actorId: string) {
  await tx(async (run) => {
    await run("SELECT id FROM tournament_bracket WHERE id=$1 FOR UPDATE", [bracketId]);
    await run("DELETE FROM tournament_match WHERE bracket_id=$1", [bracketId]);
    await run("UPDATE tournament_bracket SET generated_at=NULL WHERE id=$1", [bracketId]);
  });
  await audit(actorId, "tournament.reset", "tournament_bracket", bracketId);
}

type Run = <R = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<R[]>;

/** Put (or take back) a knockout winner in the next round. Refuses if that next match already has a score. */
async function advance(run: Run, bracketId: string, m: MatchRow, rounds: number, entry: string | null) {
  const next = nextSlot(m.round, m.slot, rounds);
  if (!next) return;
  const [n] = await run<{ id: string; score_a: number | null; winner: string | null }>("SELECT id, score_a, winner FROM tournament_match WHERE bracket_id=$1 AND round=$2 AND slot=$3", [bracketId, next.round, next.slot]);
  if (!n) return;
  // A score or a walkover there means that match is decided.
  if (n.score_a != null || n.winner != null) throw new TournamentError("The next-round match already has a score. Clear that score first.");
  await run(`UPDATE tournament_match SET entry_${next.side}=$2, updated_at=now() WHERE id=$1`, [n.id, entry]);
}

/** Record a final score. In a knockout the winner moves on; correcting a score moves the new winner instead. */
export async function recordScore(bracketId: string, matchId: string, actorId: string | null, a: number, b: number, court: string | null) {
  await tx(async (run) => {
    const [br] = await run<{ format: Format; generated_at: string | null }>("SELECT format, generated_at FROM tournament_bracket WHERE id=$1 FOR UPDATE", [bracketId]);
    if (!br?.generated_at) throw new TournamentError("Make the matches first.");
    const [m] = await run<MatchRow>("SELECT * FROM tournament_match WHERE id=$1 AND bracket_id=$2", [matchId, bracketId]);
    if (!m) throw new TournamentError("That match no longer exists. The bracket may have been reset.");
    if (m.bye) throw new TournamentError("That is a bye; there is nothing to score.");
    if (!m.entry_a || !m.entry_b) throw new TournamentError("Both sides of this match aren't known yet.");
    const bad = checkScore(a, b, br.format);
    if (bad) throw new TournamentError(bad);
    const w = winnerOf(a, b);
    if (br.format === "single_elim" && w !== m.winner) {
      const [{ rounds }] = await run<{ rounds: number }>("SELECT max(round)::int AS rounds FROM tournament_match WHERE bracket_id=$1", [bracketId]);
      await advance(run, bracketId, m, rounds, w === "a" ? m.entry_a : m.entry_b);
    }
    await run("UPDATE tournament_match SET score_a=$2, score_b=$3, winner=$4, court=$5, updated_by=$6, updated_at=now() WHERE id=$1", [matchId, a, b, w, court, actorId]);
  });
  await audit(actorId, "tournament.score", "tournament_match", matchId, { a, b });
}

export async function clearScore(bracketId: string, matchId: string, actorId: string | null) {
  await tx(async (run) => {
    const [br] = await run<{ format: Format }>("SELECT format FROM tournament_bracket WHERE id=$1 FOR UPDATE", [bracketId]);
    const [m] = await run<MatchRow>("SELECT * FROM tournament_match WHERE id=$1 AND bracket_id=$2", [matchId, bracketId]);
    if (!br || !m) throw new TournamentError("That match no longer exists.");
    if (m.bye) throw new TournamentError("That is a bye; there is nothing to clear.");
    if (br.format === "single_elim" && m.winner) {
      const [{ rounds }] = await run<{ rounds: number }>("SELECT max(round)::int AS rounds FROM tournament_match WHERE bracket_id=$1", [bracketId]);
      await advance(run, bracketId, m, rounds, null);
    }
    await run("UPDATE tournament_match SET score_a=NULL, score_b=NULL, winner=NULL, updated_by=$2, updated_at=now() WHERE id=$1", [matchId, actorId]);
  });
  await audit(actorId, "tournament.score_clear", "tournament_match", matchId);
}

/**
 * Walkovers: an entry in `gone` (everyone on it has left) loses each undecided match it is in, with no score.
 * In a knockout the opponent moves on, which can set up the next walkover, so this repeats until nothing changes.
 * Call inside a transaction.
 */
export async function walkoverWith(run: Run, bracketId: string, gone: string[]) {
  if (gone.length === 0) return 0;
  const [br] = await run<{ format: Format }>("SELECT format FROM tournament_bracket WHERE id=$1 FOR UPDATE", [bracketId]);
  if (!br) return 0;
  const out = new Set(gone);
  let changed = 0;
  for (let guard = 0; guard < 128; guard++) {
    const open = await run<MatchRow>(
      "SELECT * FROM tournament_match WHERE bracket_id=$1 AND NOT bye AND winner IS NULL AND score_a IS NULL AND entry_a IS NOT NULL AND entry_b IS NOT NULL ORDER BY round, slot",
      [bracketId]);
    const m = open.find((x) => out.has(x.entry_a!) || out.has(x.entry_b!));
    if (!m) break;
    const w: "a" | "b" = out.has(m.entry_a!) && !out.has(m.entry_b!) ? "b" : "a";
    if (br.format === "single_elim") {
      const [{ rounds }] = await run<{ rounds: number }>("SELECT max(round)::int AS rounds FROM tournament_match WHERE bracket_id=$1", [bracketId]);
      await advance(run, bracketId, m, rounds, w === "a" ? m.entry_a : m.entry_b);
    }
    await run("UPDATE tournament_match SET winner=$2, updated_by=NULL, updated_at=now() WHERE id=$1", [m.id, w]);
    changed++;
  }
  return changed;
}
