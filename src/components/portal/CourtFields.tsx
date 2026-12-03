"use client";
import { useState } from "react";
import { SPORTS } from "@/content/sports";

/**
 * One row of the "courts, tables and pitches" list. The first row is required; any other row is
 * optional until it has a name, and then it needs a sport and an hourly rate too, which the browser
 * checks before the form is sent. `values` refills the row after the server asks for a fix, and
 * `invalid` is the field the server's message is about.
 */
export function CourtFields({ i, required = false, values, invalid }: { i: number; required?: boolean; values?: Record<string, string>; invalid?: string }) {
  const [name, setName] = useState(values?.[`court_name_${i}`] ?? "");
  const filled = required || name.trim().length > 0;
  const f = (key: string) => `court_${key}_${i}`;
  const cls = (base: string, key: string) => `${base}${invalid === f(key) ? " is-invalid" : ""}`;
  const aria = (key: string) => (invalid === f(key) ? true : undefined);
  return (
    <div className="court-row">
      <input
        className={cls("input", "name")} aria-invalid={aria("name")} name={f("name")} placeholder={i === 0 ? "e.g. Pickleball Court 1" : "Name (optional)"}
        aria-label={`Court ${i + 1} name`} required={required} maxLength={60} value={name} onChange={(e) => setName(e.target.value)}
      />
      <select
        className={cls("select", "sport")} aria-invalid={aria("sport")} name={f("sport")} aria-label={`Court ${i + 1} sport`}
        defaultValue={values?.[f("sport")] ?? ""} required={filled}
      >
        <option value="" disabled>Sport</option>
        {SPORTS.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
      </select>
      <input
        className={cls("input", "rate")} aria-invalid={aria("rate")} name={f("rate")} inputMode="decimal" placeholder="₱ per hour"
        aria-label={`Court ${i + 1} hourly rate in pesos`} defaultValue={values?.[f("rate")] ?? ""} required={filled}
      />
      <select className="select" name={f("indoor")} aria-label={`Court ${i + 1} indoor or outdoor`} defaultValue={values?.[f("indoor")] ?? "indoor"}>
        <option value="indoor">Indoor</option>
        <option value="outdoor">Outdoor</option>
      </select>
    </div>
  );
}
