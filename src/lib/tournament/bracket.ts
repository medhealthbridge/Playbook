// Tournament brackets: pure functions, no database. Used by the server code and the unit tests.

export type Format = "single_elim" | "round_robin";
export type Level = "open" | "beginner" | "intermediate" | "advanced";

export const LEVELS: Level[] = ["open", "beginner", "intermediate", "advanced"];
export const LEVEL_NAME: Record<Level, string> = { open: "Open (any level)", beginner: "Beginner", intermediate: "Intermediate", advanced: "Advanced" };
export const FORMAT_NAME: Record<Format, string> = { single_elim: "Knockout (single elimination)", round_robin: "Round robin (everyone plays everyone)" };

export const MAX_BRACKETS = 12;
export const MAX_ENTRIES = { single_elim: 64, round_robin: 16 } as const;
export const MIN_ENTRIES = 2;

/** A match slot as stored. Entries are referenced by id; null means "not decided yet" (or a bye in round 1). */
export type Slot = { round: number; slot: number; a: string | null; b: string | null; bye?: boolean };
export type Match = { id: string; round: number; slot: number; entry_a: string | null; entry_b: string | null; score_a: number | null; score_b: number | null; winner: "a" | "b" | null };

const pow2 = (n: number) => { let s = 1; while (s < n) s *= 2; return s; };

/**
 * Bracket positions for a power-of-two field, so that seed 1 and seed 2 can only meet in the final.
 * 8 -> [1, 8, 4, 5, 2, 7, 3, 6].
 */
export function seedPositions(size: number): number[] {
  let order = [1];
  while (order.length < size) {
    const n = order.length * 2;
    order = order.flatMap((s) => [s, n + 1 - s]);
  }
  return order;
}

/** Number of rounds in a knockout for n entries. */
export const roundsFor = (n: number) => Math.max(1, Math.log2(pow2(Math.max(2, n))));

/**
 * Every match of a knockout. Round 1 pairs seeds by `seedPositions`; seeds above n are byes, and the
 * entry facing a bye is already placed in round 2. Later rounds start empty.
 * `ids` are entry ids in seed order (index 0 = seed 1).
 */
export function singleElimination(ids: string[]): Slot[] {
  const n = ids.length;
  const size = pow2(Math.max(2, n));
  const rounds = roundsFor(n);
  const pos = seedPositions(size);
  const out: Slot[] = [];
  for (let r = 1; r <= rounds; r++) {
    const count = size / 2 ** r;
    for (let s = 0; s < count; s++) out.push({ round: r, slot: s, a: null, b: null });
  }
  const at = (r: number, s: number) => out.find((m) => m.round === r && m.slot === s)!;
  for (let s = 0; s < size / 2; s++) {
    const sa = pos[2 * s], sb = pos[2 * s + 1];
    const a = sa <= n ? ids[sa - 1] : null;
    const b = sb <= n ? ids[sb - 1] : null;
    const m = at(1, s);
    m.a = a; m.b = b;
    if (!a || !b) {
      m.bye = true;
      const through = a ?? b;
      if (through && rounds > 1) {
        const next = at(2, Math.floor(s / 2));
        if (s % 2 === 0) next.a = through; else next.b = through;
      }
    }
  }
  return out;
}

/** Where the winner of a knockout match goes next, or null after the final. */
export function nextSlot(round: number, slot: number, rounds: number): { round: number; slot: number; side: "a" | "b" } | null {
  if (round >= rounds) return null;
  return { round: round + 1, slot: Math.floor(slot / 2), side: slot % 2 === 0 ? "a" : "b" };
}

/**
 * Round robin by the circle method: every entry plays every other entry once.
 * With an odd count, one entry sits out each round.
 */
export function roundRobin(ids: string[]): Slot[] {
  const list: (string | null)[] = [...ids];
  if (list.length % 2 === 1) list.push(null);
  const n = list.length;
  const out: Slot[] = [];
  for (let r = 0; r < n - 1; r++) {
    let slot = 0;
    for (let i = 0; i < n / 2; i++) {
      const a = list[i], b = list[n - 1 - i];
      if (a && b) out.push({ round: r + 1, slot: slot++, a, b });
    }
    list.splice(1, 0, list.pop()!); // keep the first fixed, rotate the rest
  }
  return out;
}

export function roundName(round: number, rounds: number, format: Format): string {
  if (format === "round_robin") return `Round ${round}`;
  const left = rounds - round;
  if (left === 0) return "Final";
  if (left === 1) return "Semifinals";
  if (left === 2) return "Quarterfinals";
  return `Round of ${2 ** (left + 1)}`;
}

/** Validate a typed score. Knockout games can't end level; round robin can. */
export function checkScore(a: number, b: number, format: Format): string | null {
  if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0 || a > 99 || b > 99) return "Scores must be whole numbers from 0 to 99.";
  if (format === "single_elim" && a === b) return "A knockout match needs a winner. Check the score.";
  return null;
}

export const winnerOf = (a: number, b: number): "a" | "b" | null => (a > b ? "a" : b > a ? "b" : null);

export type Standing = { id: string; played: number; won: number; lost: number; drawn: number; pointsFor: number; pointsAgainst: number; diff: number };

/** Round robin table: most wins, then point difference, then points scored, then seed. */
export function standings(ids: string[], matches: Match[]): Standing[] {
  const t = new Map<string, Standing>(ids.map((id) => [id, { id, played: 0, won: 0, lost: 0, drawn: 0, pointsFor: 0, pointsAgainst: 0, diff: 0 }]));
  for (const m of matches) {
    if (!m.entry_a || !m.entry_b) continue;
    const a = t.get(m.entry_a), b = t.get(m.entry_b);
    if (!a || !b) continue;
    if (m.score_a == null || m.score_b == null) {
      // A walkover (the other side left): counts as played, won and lost, with no points.
      if (m.winner) { a.played++; b.played++; if (m.winner === "a") { a.won++; b.lost++; } else { b.won++; a.lost++; } }
      continue;
    }
    a.played++; b.played++;
    a.pointsFor += m.score_a; a.pointsAgainst += m.score_b;
    b.pointsFor += m.score_b; b.pointsAgainst += m.score_a;
    if (m.score_a > m.score_b) { a.won++; b.lost++; } else if (m.score_b > m.score_a) { b.won++; a.lost++; } else { a.drawn++; b.drawn++; }
  }
  for (const s of t.values()) s.diff = s.pointsFor - s.pointsAgainst;
  const seed = new Map(ids.map((id, i) => [id, i]));
  return [...t.values()].sort((x, y) => y.won - x.won || y.diff - x.diff || y.pointsFor - x.pointsFor || seed.get(x.id)! - seed.get(y.id)!);
}

/** The champion: the final's winner in a knockout; in a round robin, the leader once every match has a score. */
export function champion(format: Format, ids: string[], matches: Match[]): string | null {
  if (matches.length === 0) return null;
  if (format === "single_elim") {
    const last = matches.reduce((a, m) => (m.round > a.round ? m : a), matches[0]);
    return last.winner === "a" ? last.entry_a : last.winner === "b" ? last.entry_b : null;
  }
  if (matches.some((m) => m.score_a == null && !m.winner)) return null;
  return standings(ids, matches)[0]?.id ?? null;
}

/** Entries typed one per line. Blank lines and duplicates (ignoring case) are dropped; names are trimmed to 80 characters. */
export function parseEntries(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const name = raw.replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]/g, "").replace(/\s+/g, " ").trim().slice(0, 80);
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    out.push(name);
  }
  return out;
}

/** Fisher-Yates with an injectable random source (tests pass a fixed one). */
export function shuffle<T>(list: T[], rnd: () => number = Math.random): T[] {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Public display of a team name: each person as first name + last initial. "Ana Cruz & Ben Reyes" -> "Ana C. & Ben R." */
export function publicTeam(name: string): string {
  return name.split(/\s*(&|\/|\+|,| and )\s*/i).map((part, i) => {
    if (i % 2 === 1) return part.trim() === "," ? ", " : ` ${part.trim()} `;
    const w = part.trim().split(/\s+/).filter(Boolean);
    return w.length > 1 ? `${w[0]} ${w[w.length - 1][0]}.` : w[0] ?? "";
  }).join("").replace(/\s+/g, " ").replace(/ ,/g, ",").trim() || "Team";
}

// ---------------------------------------------------------------- quick cup (free court)
export type CupPlayer = { id: string; name: string; skill: "beginner" | "intermediate" | "advanced" };
const SKILL_RANK = { beginner: 0, intermediate: 1, advanced: 2 } as const;

/**
 * Doubles teams for a quick cup. "balanced" pairs the strongest with the weakest (in line order within a level),
 * so teams come out even; "random" shuffles. Needs an even number of players.
 */
export function pairUp(players: CupPlayer[], mode: "balanced" | "random", rnd: () => number = Math.random): CupPlayer[][] {
  if (players.length % 2) throw new Error("Doubles needs an even number of players.");
  if (mode === "random") {
    const s = shuffle(players, rnd);
    return Array.from({ length: s.length / 2 }, (_, i) => [s[2 * i], s[2 * i + 1]]);
  }
  const sorted = players.map((p, i) => ({ p, i })).sort((x, y) => SKILL_RANK[y.p.skill] - SKILL_RANK[x.p.skill] || x.i - y.i).map((x) => x.p);
  const n = sorted.length;
  return Array.from({ length: n / 2 }, (_, i) => [sorted[i], sorted[n - 1 - i]]);
}
