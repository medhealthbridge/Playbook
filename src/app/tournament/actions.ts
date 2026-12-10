"use server";
import { redirect } from "next/navigation";
import { int, str } from "@/lib/server/form";
import { requireVenueRole } from "@/lib/server/session";
import { SPORTS } from "@/content/sports";
import { FORMAT_NAME, LEVELS, MAX_ENTRIES, parseEntries, type Format, type Level } from "@/lib/tournament/bracket";
import {
  TournamentError, addBracket, bracketInVenue, clearScore, createTournament, deleteBracket, deleteTournament, generateBracket, recordScore, resetBracket,
  setEntries, setTournamentStatus, tournamentById, updateBracket, updateTournament,
} from "@/lib/server/tournament";

// Every action checks the caller's role at this venue and that the tournament / bracket belongs to it.
// Managers and owners set tournaments up; any staff member can enter scores on the day.

const to = (path: string, m: { ok?: string; error?: string }, anchor = "") =>
  redirect(`${path}${path.includes("?") ? "&" : "?"}${m.ok ? `ok=${encodeURIComponent(m.ok)}` : `error=${encodeURIComponent(m.error!)}`}${anchor}`);

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const readLevel = (f: FormData): Level => (LEVELS.includes(str(f, "level", 20) as Level) ? (str(f, "level", 20) as Level) : "open");
const readFormat = (f: FormData): Format => (str(f, "format", 20) in FORMAT_NAME ? (str(f, "format", 20) as Format) : "single_elim");
const clean = (s: string) => s.replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]/g, "").trim();

async function guard(path: string, fn: () => Promise<unknown>, anchor = "") {
  try {
    await fn();
  } catch (e) {
    if (e instanceof TournamentError) to(path, { error: e.message }, anchor);
    throw e;
  }
}

/** The tournament from the form, checked against the venue, with the caller's role. */
async function tournamentFor(formData: FormData, min: "staff" | "manager") {
  const venueId = str(formData, "venue_id", 60);
  const { user } = await requireVenueRole(venueId, min);
  const t = await tournamentById(str(formData, "tournament_id", 60));
  if (!t || t.venue_id !== venueId) redirect(`/venue/${venueId}?tab=tournaments`);
  return { user, venueId, t: t!, path: `/venue/${venueId}/tournament/${t!.id}` };
}
async function bracketFor(formData: FormData, min: "staff" | "manager") {
  const ctx = await tournamentFor(formData, min);
  const b = await bracketInVenue(str(formData, "bracket_id", 60), ctx.venueId);
  if (!b || b.tournament_id !== ctx.t.id) to(ctx.path, { error: "That bracket no longer exists." });
  return { ...ctx, b: b!, anchor: `#b-${b!.id}` };
}

export async function newTournament(formData: FormData) {
  const venueId = str(formData, "venue_id", 60);
  const { user } = await requireVenueRole(venueId, "manager");
  const path = `/venue/${venueId}?tab=tournaments`;
  const name = clean(str(formData, "name", 80));
  const date = str(formData, "date", 10);
  const sport = str(formData, "sport", 30);
  const teamSize = int(formData, "team_size", 2) === 1 ? 1 : 2;
  const notes = clean(str(formData, "notes", 1000)) || null;
  if (!name) to(path, { error: "Give the tournament a name." });
  if (!DATE.test(date)) to(path, { error: "Choose the tournament date." });
  if (!SPORTS.some((s) => s.id === sport)) to(path, { error: "Choose a sport." });
  let id = "";
  await guard(path, async () => { id = await createTournament(venueId, user.id, { name, date, sport, teamSize, notes }); });
  redirect(`/venue/${venueId}/tournament/${id}?ok=${encodeURIComponent("Tournament created. Add a bracket for each level, e.g. “Bracket A” for Intermediate.")}`);
}

export async function editTournament(formData: FormData) {
  const { user, t, path } = await tournamentFor(formData, "manager");
  const name = clean(str(formData, "name", 80));
  const date = str(formData, "date", 10);
  if (!name || !DATE.test(date)) to(path, { error: "Check the name and date." });
  await updateTournament(t.id, user.id, { name, date, notes: clean(str(formData, "notes", 1000)) || null, teamSize: int(formData, "team_size", 2) === 1 ? 1 : 2 });
  to(path, { ok: "Saved." });
}

export async function changeTournamentStatus(formData: FormData) {
  const { user, t, path } = await tournamentFor(formData, "manager");
  const status = str(formData, "status", 20);
  if (status !== "draft" && status !== "published" && status !== "done") to(path, { error: "Unknown status." });
  await setTournamentStatus(t.id, user.id, status as "draft" | "published" | "done");
  to(path, { ok: status === "published" ? "Published. Anyone with the link can now see the brackets." : status === "done" ? "Marked as finished. The results stay on the public page." : "Hidden from the public again." });
}

export async function removeTournament(formData: FormData) {
  const { user, venueId, t, path } = await tournamentFor(formData, "manager");
  if (str(formData, "confirm") !== "1") to(path, { error: "Tick the box to confirm deleting the tournament." });
  await deleteTournament(t.id, user.id, venueId);
  redirect(`/venue/${venueId}?tab=tournaments&ok=${encodeURIComponent(`Deleted “${t.name}”.`)}`);
}

export async function newBracket(formData: FormData) {
  const { user, t, path } = await tournamentFor(formData, "manager");
  const name = clean(str(formData, "name", 40));
  if (!name) to(path, { error: "Give the bracket a name, e.g. “Bracket A”." });
  await guard(path, () => addBracket(t.id, user.id, { name, level: readLevel(formData), format: readFormat(formData) }));
  to(path, { ok: `Added “${name}”. Now type the entries.` });
}

export async function editBracket(formData: FormData) {
  const { user, b, path, anchor } = await bracketFor(formData, "manager");
  const name = clean(str(formData, "name", 40));
  if (!name) to(path, { error: "The bracket needs a name." }, anchor);
  await guard(path, () => updateBracket(b.id, user.id, { name, level: readLevel(formData), format: readFormat(formData) }), anchor);
  to(path, { ok: "Bracket saved." }, anchor);
}

export async function removeBracket(formData: FormData) {
  const { user, b, path } = await bracketFor(formData, "manager");
  if (str(formData, "confirm") !== "1") to(path, { error: "Tick the box to confirm deleting the bracket." }, `#b-${b.id}`);
  await deleteBracket(b.id, user.id);
  to(path, { ok: `Deleted “${b.name}”.` });
}

export async function saveEntries(formData: FormData) {
  const { user, b, path, anchor } = await bracketFor(formData, "manager");
  const names = parseEntries(String(formData.get("entries") ?? "").slice(0, 8000));
  if (names.length > MAX_ENTRIES[b.format]) to(path, { error: `That's ${names.length} entries; this format takes up to ${MAX_ENTRIES[b.format]}.` }, anchor);
  await guard(path, () => setEntries(b.id, user.id, names), anchor);
  to(path, { ok: `${names.length} ${names.length === 1 ? "entry" : "entries"} saved.` }, anchor);
}

export async function makeMatches(formData: FormData) {
  const { user, b, path, anchor } = await bracketFor(formData, "manager");
  await guard(path, () => generateBracket(b.id, user.id, str(formData, "draw") === "1"), anchor);
  to(path, { ok: "Matches made. Enter scores as games finish." }, anchor);
}

export async function resetMatches(formData: FormData) {
  const { user, b, path, anchor } = await bracketFor(formData, "manager");
  if (str(formData, "confirm") !== "1") to(path, { error: "Tick the box to confirm. Resetting deletes every score in this bracket." }, anchor);
  await resetBracket(b.id, user.id);
  to(path, { ok: "Bracket reset. You can edit the entries again." }, anchor);
}

export async function saveScore(formData: FormData) {
  const { user, b, path } = await bracketFor(formData, "staff");
  const matchId = str(formData, "match_id", 60);
  const anchor = `#m-${matchId}`;
  const raw = (k: string) => String(formData.get(k) ?? "").trim();
  if (str(formData, "clear") === "1") {
    await guard(path, () => clearScore(b.id, matchId, user.id), anchor);
    to(path, { ok: "Score cleared." }, anchor);
  }
  if (!/^\d{1,2}$/.test(raw("score_a")) || !/^\d{1,2}$/.test(raw("score_b"))) to(path, { error: "Type both scores as numbers from 0 to 99." }, anchor);
  await guard(path, () => recordScore(b.id, matchId, user.id, Number(raw("score_a")), Number(raw("score_b")), clean(str(formData, "court", 40)) || null), anchor);
  to(path, { ok: "Score saved." }, anchor);
}
