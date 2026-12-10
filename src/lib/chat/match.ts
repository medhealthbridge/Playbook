/**
 * Keyword matching for "Ask the venue". Pure functions, no I/O, so they are unit-tested directly.
 * Text is normalized (lowercase, accents and punctuation removed, spaces collapsed) and keywords match whole words.
 * A keyword of n words scores n², so a specific phrase ("open play") beats a general word ("open").
 * A keyword starting with "!" is strong (scores 9): a word that settles the topic on its own, like "pasko" in
 * "bukas ba kayo sa pasko?" (holidays, not opening hours).
 */
export type Matchable = { key: string; keywords: string[] };

export const MAX_QUESTION = 300;

export function normalize(text: string): string {
  return text
    .slice(0, MAX_QUESTION * 2)
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9ñ\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Score of one entry against an already-normalized question (padded with spaces for whole-word search). */
function score(padded: string, keywords: string[]): number {
  let s = 0;
  for (const k of keywords) {
    const strong = k.startsWith("!");
    const n = normalize(strong ? k.slice(1) : k);
    if (!n) continue;
    // Whole words only; a trailing "s" on either side still matches (court/courts, holiday/holidays).
    const stem = n.endsWith("s") && n.length > 3 ? n.slice(0, -1) : n;
    if (padded.includes(` ${n} `) || padded.includes(` ${stem} `) || padded.includes(` ${stem}s `)) {
      const words = n.split(" ").length;
      s += strong ? 9 : words * words;
    }
  }
  return s;
}

/** Best entry for a question, or null when nothing matches. Ties go to the earlier entry (catalog order, then custom). */
export function bestMatch<T extends Matchable>(question: string, entries: T[]): { entry: T; score: number } | null {
  const padded = ` ${normalize(question)} `;
  if (padded.trim().length < 2) return null;
  let best: { entry: T; score: number } | null = null;
  for (const e of entries) {
    const s = score(padded, e.keywords);
    if (s > 0 && (!best || s > best.score)) best = { entry: e, score: s };
  }
  return best;
}

const STOP = new Set(
  ("a an the is are am be do does did can could i you we they it to of in on at for with and or but my your our me "
  + "po ba ang ng mga sa na ay ko mo kayo namin natin yung yun ito iyan pwede puwede may meron wala hello hi good morning afternoon evening "
  + "what how when where why who which there this that please thanks thank "
  // Words in almost every question to a venue: as keywords they would make one answer catch everything.
  + "bring brought get got have has had use used want need allowed allow also just like make take give any some "
  + "play playing game games court courts venue place book booking ask question here dito today tomorrow time "
  + "magdala dala gusto kailangan lang din rin talaga").split(" "),
);

/** Keywords for a quick answer saved from a reply: the meaningful words of the player's question (max 8). */
export function keywordsFrom(question: string): string[] {
  const words = normalize(question).split(" ").filter((w) => w.length > 2 && !STOP.has(w));
  return [...new Set(words)].slice(0, 8);
}

/** Owner-typed keywords: comma or newline separated, normalized, de-duplicated, at most 20 of up to 40 characters. */
export function parseKeywords(raw: string): string[] {
  return [...new Set(raw.split(/[,\n]/).map((k) => normalize(k).slice(0, 40)).filter((k) => k.length >= 2))].slice(0, 20);
}
