// Run: npm test  (keyword matching for "Ask the venue")
import assert from "node:assert/strict";
import { bestMatch, keywordsFrom, normalize, parseKeywords } from "../src/lib/chat/match.ts";
import { FAQ_TOPICS } from "../src/content/venue-faq.ts";

let passed = 0;
const test = (name: string, fn: () => void) => {
  try { fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) { console.error(`  ✗ ${name}`); throw e; }
};
const ask = (q: string) => bestMatch(q, FAQ_TOPICS)?.entry.key ?? null;

test("normalize drops accents, case and punctuation", () => {
  assert.equal(normalize("  Magkáno PO?? ₱500/hr!! "), "magkano po 500 hr");
});

// What real players type, in English, Tagalog and Taglish, with the topic a person would expect.
const CASES: [string, string][] = [
  ["Magkano po per hour?", "prices"],
  ["how much is a court", "prices"],
  ["Anong oras kayo bukas?", "hours"],
  ["are you open today?", "hours"],
  ["Bukas ba kayo sa Pasko?", "holidays"],
  ["open on new year?", "holidays"],
  ["may parking ba?", "parking"],
  ["Saan po kayo located?", "location"],
  ["can i bring my barkada", "friends"],
  ["is open play beginner friendly", "level"],
  ["When is open play?", "openplay"],
  ["pwede ba mag rent ng paddle", "rentals"],
  ["can I pay with gcash?", "payment"],
  ["paano magbayad", "payment"],
  ["how do I cancel my booking", "cancel"],
  ["can i get a refund", "cancel"],
  ["umuulan, tuloy ba?", "rain"],
  ["may CR ba kayo", "amenities"],
  ["need ba rubber shoes", "dress"],
  ["pwede ba ang bata", "kids"],
  ["do you have student discount", "discounts"],
  ["company outing for 40 people", "events"],
  ["do you have lights for night games", "lights"],
  ["indoor or outdoor courts?", "courts"],
  ["ma-late kami ng 10 mins", "late"],
  ["how does the queue work", "queue"],
  ["do you offer lessons", "coach"],
  ["what's your fb page", "contact"],
];
test(`${CASES.length} real phrasings land on the expected topic`, () => {
  const wrong = CASES.map(([q, want]) => [q, want, ask(q)]).filter(([, want, got]) => want !== got);
  assert.deepEqual(wrong, [], `mismatches: ${JSON.stringify(wrong)}`);
});

test("a phrase beats a single word (open play vs open)", () => {
  assert.equal(ask("is open play free?"), "openplay");
});
test("whole words only: 'cr' (comfort room) does not match inside 'scratch'", () => {
  assert.equal(ask("scratch on my racket"), "rentals");
});
test("nothing matches gibberish or an empty question", () => {
  assert.equal(ask("asdkjh qwe"), null);
  assert.equal(ask(""), null);
  assert.equal(ask("?!"), null);
});
test("custom entries match on owner keywords, and catalog order wins ties", () => {
  const custom = [{ key: "a", keywords: ["sauna"] }, { key: "b", keywords: ["sauna"] }];
  assert.equal(bestMatch("Do you have a sauna?", custom)?.entry.key, "a");
});
test("very long input is bounded and still matches", () => {
  assert.equal(ask(`${"x ".repeat(5000)} magkano`), null); // the question is cut before the keyword: bounded work
  assert.equal(ask(`magkano ${"x ".repeat(5000)}`), "prices");
});
test("keywordsFrom keeps the meaningful words of a question", () => {
  assert.deepEqual(keywordsFrom("Hi po, may sauna ba kayo dito?"), ["sauna"]);
});
test("keywordsFrom skips words that are in almost every question (bring, game, court…)", () => {
  assert.deepEqual(keywordsFrom("Can I bring my drone to film our game?"), ["drone", "film"]);
  assert.deepEqual(keywordsFrom("Pwede ba magdala ng speaker sa court?"), ["speaker"]);
});
test("parseKeywords splits, normalizes, de-duplicates and bounds", () => {
  assert.deepEqual(parseKeywords("Sauna, steam room\nSAUNA, a, "), ["sauna", "steam room"]);
  assert.equal(parseKeywords(Array.from({ length: 50 }, (_, i) => `k${i}`).join(",")).length, 20);
});
test("every catalog topic has a question, keywords, and either an auto answer or ready answers", () => {
  const keys = new Set<string>();
  for (const t of FAQ_TOPICS) {
    assert.ok(!keys.has(t.key), `duplicate key ${t.key}`); keys.add(t.key);
    assert.ok(t.question.endsWith("?"), t.key);
    assert.ok(t.keywords.length >= 3, t.key);
    assert.ok(!!t.auto !== !!t.choices?.length, `${t.key}: needs exactly one of auto / choices`);
  }
});

console.log(`${passed} chat checks passed.`);
