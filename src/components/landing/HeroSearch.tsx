"use client";
import { useState, type FormEvent } from "react";
import { SPORTS } from "@/content/sports";
import type { SportId } from "@/lib/booking/types";
import { useBooking } from "@/lib/ui/BookingLauncher";
import { useLiveVenues } from "@/lib/ui/useLiveVenues";

export function HeroSearch() {
  const { open } = useBooking();
  const [sport, setSport] = useState<SportId | "">("pickleball");
  const [where, setWhere] = useState("");
  const live = useLiveVenues();
  const places = [...new Set((live ?? []).flatMap((v) => [v.province, v.area]).filter((x): x is string => !!x))];

  const submit = (e: FormEvent) => {
    e.preventDefault();
    open({ sportId: sport || undefined, where });
  };

  return (
    <form className="search-card glass" onSubmit={submit} aria-label="Find a slot" noValidate>
      <h2>Find a slot</h2>
      <div className="field">
        <label htmlFor="hs-sport">Sport</label>
        <select id="hs-sport" className="select" value={sport} onChange={(e) => setSport(e.target.value as SportId | "")}>
          <option value="">Any sport</option>
          {SPORTS.map((s) => (
            <option key={s.id} value={s.id}>{s.name}</option>
          ))}
        </select>
      </div>
      <div className="field">
        <label htmlFor="hs-where">Where (optional)</label>
        <input id="hs-where" className="input" list="hs-places" value={where} onChange={(e) => setWhere(e.target.value)} maxLength={60} autoComplete="off" placeholder="City or province, for example Cebu" />
        <datalist id="hs-places">{places.map((x) => <option key={x} value={x} />)}</datalist>
      </div>
      <button type="submit" className="btn">Book a slot</button>
      <span className="hint">Venues across the Philippines. Pick your date and time on the venue page.</span>
    </form>
  );
}
