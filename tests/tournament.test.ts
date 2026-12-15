// Run: npm test
import assert from "node:assert/strict";
import {
  champion, checkScore, nextSlot, pairUp, parseEntries, publicTeam, roundName, roundRobin, roundsFor, seedPositions, shuffle, singleElimination, standings, type Match, type CupPlayer,
} from "../src/lib/tournament/bracket.ts";

let passed = 0;
const test = (name: string, fn: () => void) => {
  try { fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) { console.error(`  ✗ ${name}`); throw e; }
};
const ids = (n: number) => Array.from({ length: n }, (_, i) => `e${i + 1}`);

test("seed positions keep seeds 1 and 2 apart until the final", () => {
  assert.deepEqual(seedPositions(8), [1, 8, 4, 5, 2, 7, 3, 6]);
  assert.deepEqual(seedPositions(4), [1, 4, 2, 3]);
  const p16 = seedPositions(16);
  assert.equal(p16.length, 16);
  assert.equal(new Set(p16).size, 16);
  assert.ok(p16.indexOf(1) < 8 && p16.indexOf(2) >= 8, "1 and 2 in different halves");
});
test("rounds for field sizes", () => {
  assert.equal(roundsFor(2), 1); assert.equal(roundsFor(3), 2); assert.equal(roundsFor(8), 3); assert.equal(roundsFor(9), 4); assert.equal(roundsFor(64), 6);
});
test("full knockout of 8: 7 matches, round 1 filled, no byes", () => {
  const m = singleElimination(ids(8));
  assert.equal(m.length, 7);
  const r1 = m.filter((x) => x.round === 1);
  assert.equal(r1.length, 4);
  assert.ok(r1.every((x) => x.a && x.b && !x.bye));
  assert.deepEqual([r1[0].a, r1[0].b], ["e1", "e8"]);
});
test("knockout of 6: top two seeds get byes and are already in round 2", () => {
  const m = singleElimination(ids(6));
  const byes = m.filter((x) => x.bye);
  assert.equal(byes.length, 2);
  const r2 = m.filter((x) => x.round === 2);
  const placed = r2.flatMap((x) => [x.a, x.b]).filter(Boolean);
  assert.deepEqual(placed.sort(), ["e1", "e2"]);
});
test("knockout of 5 and 3 and 2 build without a match of two byes", () => {
  for (const n of [2, 3, 5, 7, 13, 33]) {
    const m = singleElimination(ids(n));
    assert.ok(m.filter((x) => x.round === 1).every((x) => x.a || x.b), `n=${n}`);
    const placed = new Set(m.flatMap((x) => [x.a, x.b]).filter(Boolean));
    assert.equal(placed.size, n, `every entry placed, n=${n}`);
  }
});
test("winner moves to the right next slot", () => {
  assert.deepEqual(nextSlot(1, 0, 3), { round: 2, slot: 0, side: "a" });
  assert.deepEqual(nextSlot(1, 3, 3), { round: 2, slot: 1, side: "b" });
  assert.equal(nextSlot(3, 0, 3), null);
});
test("round robin: everyone meets everyone exactly once", () => {
  for (const n of [2, 3, 4, 5, 8, 9, 16]) {
    const m = roundRobin(ids(n));
    assert.equal(m.length, (n * (n - 1)) / 2, `n=${n}`);
    const pairs = new Set(m.map((x) => [x.a, x.b].sort().join("-")));
    assert.equal(pairs.size, m.length, `no repeats n=${n}`);
    for (const r of new Set(m.map((x) => x.round))) {
      const inRound = m.filter((x) => x.round === r).flatMap((x) => [x.a, x.b]);
      assert.equal(new Set(inRound).size, inRound.length, `nobody plays twice in a round n=${n}`);
    }
  }
});
test("round names", () => {
  assert.equal(roundName(3, 3, "single_elim"), "Final");
  assert.equal(roundName(2, 3, "single_elim"), "Semifinals");
  assert.equal(roundName(1, 3, "single_elim"), "Quarterfinals");
  assert.equal(roundName(1, 4, "single_elim"), "Round of 16");
  assert.equal(roundName(2, 5, "round_robin"), "Round 2");
});
test("scores: knockout needs a winner, round robin may draw", () => {
  assert.ok(checkScore(11, 11, "single_elim"));
  assert.equal(checkScore(11, 11, "round_robin"), null);
  assert.ok(checkScore(-1, 5, "round_robin"));
  assert.ok(checkScore(100, 5, "round_robin"));
  assert.ok(checkScore(1.5, 5, "round_robin"));
  assert.equal(checkScore(11, 7, "single_elim"), null);
});
const mm = (a: string, b: string, sa: number | null, sb: number | null, round = 1): Match =>
  ({ id: `${a}${b}`, round, slot: 0, entry_a: a, entry_b: b, score_a: sa, score_b: sb, winner: sa == null || sb == null ? null : sa > sb ? "a" : sb > sa ? "b" : null });
test("standings: wins, then point difference, then points, then seed", () => {
  const s = standings(["x", "y", "z"], [mm("x", "y", 11, 9), mm("y", "z", 11, 2), mm("z", "x", 11, 5)]);
  // everyone 1-1; diffs: x -4, y +7, z -3
  assert.deepEqual(s.map((r) => r.id), ["y", "z", "x"]);
  assert.equal(s[0].won, 1);
});
test("champion: knockout final winner; round robin only when complete", () => {
  assert.equal(champion("single_elim", ["a", "b"], [mm("a", "b", 11, 4)]), "a");
  assert.equal(champion("round_robin", ["a", "b", "c"], [mm("a", "b", 11, 4), mm("b", "c", null, null)]), null);
  assert.equal(champion("round_robin", ["a", "b"], [mm("a", "b", 3, 11)]), "b");
});
test("entries: one per line, blanks and duplicates dropped, control characters removed", () => {
  assert.deepEqual(parseEntries("Ana & Ben\n\n  ana & ben \nCara‮ / Dino\r\nEli"), ["Ana & Ben", "Cara / Dino", "Eli"]);
  assert.equal(parseEntries("x".repeat(200))[0].length, 80);
});
test("shuffle keeps every entry", () => {
  let k = 0; const rnd = () => ((k = (k * 9301 + 49297) % 233280) / 233280);
  const s = shuffle(ids(10), rnd);
  assert.deepEqual([...s].sort(), ids(10).sort());
});
test("public team names show first name and last initial", () => {
  assert.equal(publicTeam("Ana Cruz & Ben Reyes"), "Ana C. & Ben R.");
  assert.equal(publicTeam("Juan dela Cruz / Pedro"), "Juan C. / Pedro");
  assert.equal(publicTeam("Smashers"), "Smashers");
  assert.equal(publicTeam("Ana Cruz and Ben Reyes"), "Ana C. and Ben R.");
});


test("quick cup doubles: balanced pairs strongest with weakest, random keeps everyone, odd refused", () => {
  const ps: CupPlayer[] = [
    { id: "1", name: "A", skill: "beginner" }, { id: "2", name: "B", skill: "advanced" },
    { id: "3", name: "C", skill: "intermediate" }, { id: "4", name: "D", skill: "advanced" },
  ];
  const bal = pairUp(ps, "balanced").map((t) => t.map((p) => p.id).sort().join(""));
  assert.deepEqual(bal, ["12", "34"]);
  const rnd = pairUp(ps, "random", () => 0.3);
  assert.equal(rnd.length, 2);
  assert.deepEqual(rnd.flat().map((p) => p.id).sort(), ["1", "2", "3", "4"]);
  assert.throws(() => pairUp(ps.slice(0, 3), "balanced"));
});
test("walkovers: a round robin walkover counts as a win with no points and completes the table", () => {
  const wo = { id: "w", round: 1, slot: 0, entry_a: "a", entry_b: "b", score_a: null, score_b: null, winner: "b" as const };
  const t = standings(["a", "b"], [wo]);
  assert.deepEqual([t[0].id, t[0].won, t[0].played, t[0].pointsFor, t[1].lost], ["b", 1, 1, 0, 1]);
  assert.equal(champion("round_robin", ["a", "b"], [wo]), "b");
});
console.log(`tournament: ${passed} passed`);
