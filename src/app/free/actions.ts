"use server";
import { randomBytes } from "node:crypto";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { str } from "@/lib/server/form";
import { requireVenueRole } from "@/lib/server/session";
import { clientKey } from "@/lib/server/chat";
import type { Skill } from "@/lib/openplay/queue";
import {
  FC, FreeCourtError, clearFreeCourt, deviceHash, finishFreeGame, hostRemove, joinFreeCourt, leaveFreeCourt, passHost, setFreeCourt,
  todayFreeSession, venueForFree,
} from "@/lib/server/freecourt";
import { endCup, scoreCup, startCup } from "@/lib/server/freecup";

// Player actions need no account: a phone is known by a random cookie (only its hash is stored).
// Every action re-checks the venue, today's queue, and what this phone is allowed to do.

const COOKIE = "pb_fc";
const SKILLS: Skill[] = ["beginner", "intermediate", "advanced"];
const cleanName = (s: string) => s.replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩<>]/g, "").replace(/\s+/g, " ").trim().slice(0, 40);
const to = (slug: string, m: { ok?: string; error?: string }) =>
  redirect(`/free/${encodeURIComponent(slug)}?${m.ok ? `ok=${encodeURIComponent(m.ok)}` : `error=${encodeURIComponent(m.error!)}`}`);

async function device(create: boolean) {
  const jar = await cookies();
  let token = jar.get(COOKIE)?.value ?? "";
  if (!/^[A-Za-z0-9_-]{24,64}$/.test(token)) {
    if (!create) return null;
    token = randomBytes(24).toString("base64url");
    // Lasts past midnight on purpose: the names are wiped at midnight, the phone's id doesn't matter after that.
    jar.set(COOKIE, token, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/free", maxAge: 60 * 60 * 24 * 2 });
  }
  return deviceHash(token);
}
async function connection() {
  const h = await headers();
  return clientKey(h.get("x-real-ip") ?? h.get("x-forwarded-for"));
}
async function guard(slug: string, fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (e) {
    if (e instanceof FreeCourtError) to(slug, { error: e.message });
    throw e;
  }
}
async function context(formData: FormData) {
  const slug = str(formData, "slug", 80);
  const v = await venueForFree(slug);
  if (!v) redirect("/venues");
  const s = await todayFreeSession(v!.id);
  const dev = await device(false);
  if (!s || !dev) to(slug, { error: "The free court queue has been reset. Join again." });
  return { slug, v: v!, s: s!, dev: dev! };
}

export async function joinFree(formData: FormData) {
  const slug = str(formData, "slug", 80);
  const v = await venueForFree(slug);
  if (!v) redirect("/venues");
  const skill = (s: string) => (SKILLS.includes(s as Skill) ? (s as Skill) : "intermediate");
  const names = [{ name: cleanName(str(formData, "name", 80)), skill: skill(str(formData, "skill", 20)) }];
  for (let i = 0; i < FC.groupMax - 1; i++) {
    const n = cleanName(str(formData, `friend_name_${i}`, 80));
    if (n) names.push({ name: n, skill: skill(str(formData, `friend_skill_${i}`, 20)) });
  }
  if (!names[0].name) to(slug, { error: "Type your name." });
  const stay = Number(str(formData, "stay", 4));
  const stayMin = (FC.stays as readonly number[]).includes(stay) ? stay : 60;
  const dev = (await device(true))!;
  const client = await connection();
  await guard(slug, () => joinFreeCourt(v!, dev, client, names, stayMin));
  to(slug, { ok: names.length > 1 ? `You're in the queue, with ${names.length - 1} friend${names.length > 2 ? "s" : ""}.` : "You're in the queue." });
}

export async function leaveFree(formData: FormData) {
  const { slug, s, dev } = await context(formData);
  await leaveFreeCourt(s, dev, str(formData, "next_host", 60) || null);
  to(slug, { ok: "You've left the queue. Thanks for playing!" });
}

export async function doneFree(formData: FormData) {
  const { slug, s, dev } = await context(formData);
  const a = String(formData.get("score_a") ?? "").trim();
  const b = String(formData.get("score_b") ?? "").trim();
  let score: { a: number; b: number } | null = null;
  if (a || b) {
    if (!/^\d{1,2}$/.test(a) || !/^\d{1,2}$/.test(b)) to(slug, { error: "Type both scores (0–99), or leave both empty." });
    score = { a: Number(a), b: Number(b) };
  }
  await guard(slug, () => finishFreeGame(s, dev, str(formData, "game_id", 60), score));
  to(slug, { ok: "Game recorded. Next players are up." });
}

export async function removeFree(formData: FormData) {
  const { slug, s, dev } = await context(formData);
  await guard(slug, () => hostRemove(s, dev, str(formData, "player_id", 60)));
  to(slug, { ok: "Removed from the queue." });
}

export async function passHostFree(formData: FormData) {
  const { slug, s, dev } = await context(formData);
  await guard(slug, () => passHost(s, dev, str(formData, "player_id", 60)));
  to(slug, { ok: "Host role passed on." });
}

// ---------------------------------------------------------------- quick cup
export async function startCupFree(formData: FormData) {
  const { slug, s, dev } = await context(formData);
  const playerIds = formData.getAll("cup_player").map(String).filter((x) => /^[0-9a-f-]{36}$/i.test(x)).slice(0, 64);
  const teamSize = str(formData, "team_size", 2) === "1" ? 1 : 2;
  const pairing = str(formData, "pairing", 10) === "random" ? "random" : "balanced";
  const format = str(formData, "format", 20) === "round_robin" ? "round_robin" : "single_elim";
  const courts = Number(str(formData, "courts", 2)) || 1;
  let r: Awaited<ReturnType<typeof startCup>> | undefined;
  await guard(slug, async () => { r = await startCup(s, dev, { playerIds, teamSize, pairing, format, courts }); });
  to(slug, { ok: r?.capped
    ? `The cup is on, on ${r.courts} court${r.courts === 1 ? "" : "s"}: one court stays free for the others waiting. Players enter their own scores below.`
    : "The cup is on! Players enter their own scores below." });
}

export async function scoreCupFree(formData: FormData) {
  const { slug, s, dev } = await context(formData);
  let score: { a: number; b: number } | null = null;
  if (str(formData, "clear") !== "1") {
    const a = String(formData.get("score_a") ?? "").trim();
    const b = String(formData.get("score_b") ?? "").trim();
    if (!/^\d{1,2}$/.test(a) || !/^\d{1,2}$/.test(b)) to(slug, { error: "Type both scores (0–99)." });
    score = { a: Number(a), b: Number(b) };
  }
  await guard(slug, () => scoreCup(s, dev, str(formData, "match_id", 60), score));
  to(slug, { ok: score ? "Score saved." : "Score cleared." });
}

export async function endCupFree(formData: FormData) {
  const { slug, s, dev } = await context(formData);
  await guard(slug, () => endCup(s, dev));
  to(slug, { ok: "Cup ended. Everyone is back in the line." });
}

// ---------------------------------------------------------------- owner / manager
export async function toggleFreeCourt(formData: FormData) {
  const venueId = str(formData, "venue_id", 60);
  const { user } = await requireVenueRole(venueId, "manager");
  const on = str(formData, "on") === "1";
  const r = await setFreeCourt(venueId, str(formData, "resource_id", 60), on, user.id);
  const msg = !r ? "That court isn't at this venue." : on ? `${r.name} is now a free court. Players start the queue from your venue page; no booking needed.` : `${r.name} is bookable again.`;
  redirect(`/venue/${venueId}?tab=courts&${r ? "ok" : "error"}=${encodeURIComponent(msg)}`);
}

export async function clearFree(formData: FormData) {
  const venueId = str(formData, "venue_id", 60);
  const { user } = await requireVenueRole(venueId, "manager");
  if (str(formData, "confirm") !== "1") redirect(`/venue/${venueId}?tab=courts&error=${encodeURIComponent("Tick the box to confirm clearing the free court queue.")}`);
  await clearFreeCourt(venueId, user.id);
  redirect(`/venue/${venueId}?tab=courts&ok=${encodeURIComponent("Free court queue cleared.")}`);
}
