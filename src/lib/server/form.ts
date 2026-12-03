import "server-only";

export const str = (f: FormData, k: string, max = 200) => String(f.get(k) ?? "").trim().slice(0, max);
export const int = (f: FormData, k: string, def = 0) => {
  const n = Number.parseInt(String(f.get(k) ?? ""), 10);
  return Number.isFinite(n) ? n : def;
};
/**
 * A peso amount typed by a person, in cents. Accepts how people really write prices: "500", "₱1,200.50",
 * "P500", "Php 500", "500/hr", "1 500". The first number found is used; no number, or a minus sign, gives NaN.
 */
export const pesoToCents = (f: FormData, k: string) => {
  const raw = String(f.get(k) ?? "");
  const m = raw.replace(/(?<=\d)[,\s](?=\d)/g, "").match(/\d+(?:\.\d+)?/);
  if (!m || /^\s*[-−–]/.test(raw)) return NaN;
  const n = Number.parseFloat(m[0]);
  return Number.isFinite(n) ? Math.round(n * 100) : NaN;
};
export const slugify = (s: string) =>
  s.toLowerCase().normalize("NFKD").replace(/[^\w\s-]/g, "").trim().replace(/[\s_-]+/g, "-").slice(0, 50) || "venue";

