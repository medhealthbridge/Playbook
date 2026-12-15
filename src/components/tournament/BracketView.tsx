import type { ReactNode } from "react";
import { LEVEL_NAME, champion, publicTeam, roundName, standings, type Format, type Level } from "@/lib/tournament/bracket";

type B = { id: string; name: string; level: Level; format: Format; generated_at: string | null };
type E = { id: string; name: string; seed: number };
type M = { id: string; round: number; slot: number; entry_a: string | null; entry_b: string | null; bye: boolean; score_a: number | null; score_b: number | null; winner: "a" | "b" | null; court: string | null };

/**
 * The visual bracket. Knockouts draw as columns of rounds joined by lines; round robins as a table plus
 * the match list. `scoreForm` (staff pages only) renders the score inputs for a playable match.
 * `publicView` shortens names to first name + last initial.
 */
export function BracketView({ bracket, entries, matches, publicView, scoreForm }: {
  bracket: B; entries: E[]; matches: M[]; publicView?: boolean; scoreForm?: (m: M, nameA: string, nameB: string) => ReactNode;
}) {
  const byId = new Map(entries.map((e) => [e.id, e]));
  const label = (id: string | null) => {
    const e = id ? byId.get(id) : null;
    return e ? (publicView ? publicTeam(e.name) : e.name) : null;
  };
  const ids = entries.map((e) => e.id);
  const champ = champion(bracket.format, ids, matches.map((m) => ({ ...m })));
  const rounds = matches.reduce((n, m) => Math.max(n, m.round), 0);

  if (!bracket.generated_at) {
    return entries.length === 0
      ? <p className="hint">No entries yet.</p>
      : <p className="hint">{entries.length} {entries.length === 1 ? "entry" : "entries"} so far. The {bracket.format === "single_elim" ? "bracket" : "schedule"} appears once the matches are made.</p>;
  }

  const card = (m: M, final = false) => {
    const a = label(m.entry_a), b = label(m.entry_b);
    const side = (who: "a" | "b") => {
      const name = who === "a" ? a : b;
      const score = who === "a" ? m.score_a : m.score_b;
      const won = m.winner === who;
      const lost = m.winner && m.winner !== who;
      const seed = (who === "a" ? m.entry_a : m.entry_b) ? byId.get((who === "a" ? m.entry_a : m.entry_b)!)?.seed : null;
      return (
        <div className={`bk-team${won ? " won" : ""}${lost ? " lost" : ""}`}>
          {seed && bracket.format === "single_elim" ? <span className="bk-seed" aria-label={`seed ${seed}`}>{seed}</span> : <span className="bk-seed" aria-hidden="true" />}
          <span className="bk-name">{name ?? (m.bye ? "Bye" : <span className="hint">To be decided</span>)}</span>
          <span className="bk-score">{m.bye ? "" : score ?? (won && m.score_a == null ? <abbr title="Walkover: the other side left">W/O</abbr> : "")}</span>
        </div>
      );
    };
    const status = m.bye ? "bye" : m.winner || (m.score_a != null && m.score_a === m.score_b) ? "done" : m.entry_a && m.entry_b ? "ready" : "waiting";
    return (
      <div key={m.id} id={`m-${m.id}`} className={`bk-match bk-${status}${final ? " bk-final" : ""}`}>
        {side("a")}
        {side("b")}
        {m.court && !m.bye && <p className="bk-court">{m.court}</p>}
        {scoreForm && !m.bye && m.entry_a && m.entry_b && scoreForm(m, a!, b!)}
      </div>
    );
  };

  return (
    <div className="bk-wrap">
      {champ && (
        <p className="bk-champ" role="status"><span aria-hidden="true">🏆</span> Champion: <strong>{label(champ)}</strong></p>
      )}
      {bracket.format === "single_elim" && rounds > 1 && <p className="hint bk-swipe">Swipe sideways to see the later rounds.</p>}
      {bracket.format === "single_elim" ? (
        <div className="bk" role="group" aria-label={`${bracket.name} bracket`} style={{ ["--rounds" as string]: rounds }}>
          {Array.from({ length: rounds }, (_, i) => i + 1).map((r) => {
            const list = matches.filter((m) => m.round === r).sort((x, y) => x.slot - y.slot);
            const pairs: M[][] = [];
            for (let i = 0; i < list.length; i += 2) pairs.push(list.slice(i, i + 2));
            return (
              <section key={r} className="bk-round" aria-label={roundName(r, rounds, "single_elim")}>
                <h4 className="bk-round-name">{roundName(r, rounds, "single_elim")}</h4>
                <div className="bk-col">
                  {r === rounds
                    ? <div className="bk-pair bk-solo">{list.map((m) => card(m, true))}</div>
                    : pairs.map((p, i) => <div key={i} className="bk-pair">{p.map((m) => card(m))}</div>)}
                </div>
              </section>
            );
          })}
        </div>
      ) : (
        <RoundRobin entries={entries} matches={matches} label={label} card={card} rounds={rounds} />
      )}
    </div>
  );
}

function RoundRobin({ entries, matches, label, card, rounds }: {
  entries: E[]; matches: M[]; label: (id: string | null) => string | null; card: (m: M) => ReactNode; rounds: number;
}) {
  const table = standings(entries.map((e) => e.id), matches.map((m) => ({ ...m })));
  return (
    <>
      <div className="table-wrap">
        <table className="data-table bk-table">
          <caption className="sr-only">Standings</caption>
          <thead><tr><th scope="col">#</th><th scope="col">Entry</th><th scope="col">Played</th><th scope="col">Won</th><th scope="col">Lost</th><th scope="col">Points +/-</th></tr></thead>
          <tbody>
            {table.map((s, i) => (
              <tr key={s.id}>
                <td>{i + 1}</td>
                <td><strong>{label(s.id)}</strong></td>
                <td>{s.played}</td>
                <td>{s.won}</td>
                <td>{s.lost}{s.drawn ? <span className="hint"> ({s.drawn} drawn)</span> : null}</td>
                <td>{s.diff > 0 ? `+${s.diff}` : s.diff}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {Array.from({ length: rounds }, (_, i) => i + 1).map((r) => (
        <section key={r} className="bk-rr-round" aria-label={`Round ${r}`}>
          <h4 className="bk-round-name">Round {r}</h4>
          <div className="bk-rr-grid">{matches.filter((m) => m.round === r).map((m) => card(m))}</div>
        </section>
      ))}
    </>
  );
}

export function BracketTitle({ name, level, format }: { name: string; level: Level; format: Format }) {
  return (
    <>
      <span>{name}</span>{" "}
      {level !== "open" && <><span className={`bk-level bk-level-${level}`}>{LEVEL_NAME[level]}</span>{" "}</>}
      <span className="hint bk-format">{format === "single_elim" ? "Knockout" : "Round robin"}</span>
    </>
  );
}
