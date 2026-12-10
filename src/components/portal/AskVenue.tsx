"use client";
import { useActionState, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { askVenue, sendToVenue, type AskState } from "@/app/messages/actions";

type Line = { who: "you" | "bot"; text: string; unanswered?: boolean; question?: string };

/**
 * "Ask the venue": players tap a suggested question or type their own; the venue's quick answers reply instantly.
 * Anything the bot can't answer can be sent to the venue as a message (signed-in players).
 * The chat itself is not saved; only conversations sent to the venue are.
 */
export function AskVenue({ venueId, venueName, slug, suggestions, signedIn }: { venueId: string; venueName: string; slug: string; suggestions: string[]; signedIn: boolean }) {
  const [state, action, pending] = useActionState<AskState, FormData>(askVenue, { n: 0 });
  const [lines, setLines] = useState<Line[]>([]);
  const [text, setText] = useState("");
  const [compose, setCompose] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const seen = useRef(0);

  useEffect(() => {
    if (state.n === seen.current) return;
    seen.current = state.n;
    const q = state.question ?? "";
    const reply: Line = state.error
      ? { who: "bot", text: state.error }
      : state.reply?.matched
        ? { who: "bot", text: state.reply.answer }
        : { who: "bot", text: `I'm not sure about that one. Want to send it to ${venueName}? They'll reply in your Playbook messages.`, unanswered: true, question: q };
    setLines((l) => [...l, { who: "you" as const, text: q }, reply].slice(-30));
    setText("");
  }, [state, venueName]);

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [lines]);

  const askChip = (q: string) => {
    setText(q);
    // Let React put the text in the field, then submit the same form a typed question would.
    requestAnimationFrame(() => formRef.current?.requestSubmit());
  };

  return (
    <section className="app-card ask" id="ask" aria-labelledby="ask-h">
      <h3 id="ask-h">Ask {venueName}</h3>
      <div className="ask-log" ref={logRef} role="log" aria-live="polite" aria-label="Answers">
        {lines.length === 0 && <p className="hint">Questions about prices, hours, parking, open play…? Ask here and get an answer right away.</p>}
        {lines.map((l, i) => (
          <div key={i} className={`ask-line ask-${l.who}`}>
            <span className="sr-only">{l.who === "you" ? "You asked:" : "Answer:"}</span>
            <p>{l.text}</p>
            {l.unanswered && (
              signedIn
                ? <button type="button" className="btn btn-xs" onClick={() => setCompose(l.question ?? "")}>Send to the venue</button>
                : <Link className="btn btn-xs" href={`/login?next=${encodeURIComponent(`/venues/${slug}#ask`)}`}>Sign in to send it to the venue</Link>
            )}
          </div>
        ))}
        {pending && <p className="hint" aria-hidden="true">…</p>}
      </div>
      {suggestions.length > 0 && (
        <div className="chip-row ask-chips" aria-label="Common questions">
          {suggestions.map((s) => <button key={s} type="button" className="btn btn-xs btn-outline" onClick={() => askChip(s)} disabled={pending}>{s}</button>)}
        </div>
      )}
      <form ref={formRef} action={action} className="ask-form">
        <input type="hidden" name="venue_id" value={venueId} />
        <label htmlFor="ask-q" className="sr-only">Your question</label>
        <input id="ask-q" name="question" className="input" maxLength={300} autoComplete="off" placeholder="Type your question (English or Tagalog)" value={text} onChange={(e) => setText(e.target.value)} required />
        <button className="btn" type="submit" disabled={pending}>Ask</button>
      </form>
      {compose !== null ? (
        <form action={sendToVenue} className="form-grid ask-send">
          <input type="hidden" name="venue_id" value={venueId} />
          <input type="hidden" name="slug" value={slug} />
          <label htmlFor="ask-body">Message to {venueName}</label>
          <textarea id="ask-body" name="body" className="input textarea" maxLength={1000} defaultValue={compose} required autoFocus />
          <div className="inline-form">
            <button className="btn" type="submit">Send</button>
            <button className="btn btn-ghost" type="button" onClick={() => setCompose(null)}>Cancel</button>
          </div>
        </form>
      ) : (
        <p className="hint">
          {signedIn
            ? <button type="button" className="link-btn" onClick={() => setCompose("")}>Message the venue directly</button>
            : <Link href={`/login?next=${encodeURIComponent(`/venues/${slug}#ask`)}`}>Sign in</Link>}
          {signedIn ? " · " : " to message the venue directly · "}<Link href="/messages">Your messages</Link>
        </p>
      )}
    </section>
  );
}
