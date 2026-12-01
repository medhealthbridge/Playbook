"use client";
import { useId, useState } from "react";
import { PH_PLACES, PH_PROVINCES, enabledCountries } from "@/lib/geo/places";

/**
 * Country, province and city for a venue. For the Philippines the province is a list of all of them
 * and the city box suggests that province's cities and towns (any town can still be typed, except in
 * Metro Manila, which is a fixed list). The server checks everything again.
 */
export function LocationFields() {
  const countries = enabledCountries();
  const [province, setProvince] = useState("");
  const list = useId();
  const cities = PH_PLACES[province] ?? [];
  const metro = province === "Metro Manila";
  return (
    <>
      <div className="field-row">
        <div className="field">
          <label htmlFor="country">Country</label>
          <select id="country" name="country" className="select" defaultValue={countries[0]?.code} required>
            {countries.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor="province">Province</label>
          <select id="province" name="province" className="select" required value={province} onChange={(e) => setProvince(e.target.value)}>
            <option value="" disabled>Choose…</option>
            {PH_PROVINCES.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        </div>
      </div>
      <div className="field">
        <label htmlFor="area">City or town</label>
        {metro ? (
          <select id="area" name="area" className="select" required defaultValue="">
            <option value="" disabled>Choose…</option>
            {cities.map((c) => <option key={c}>{c}</option>)}
          </select>
        ) : (
          <>
            <input
              id="area" name="area" className="input" required minLength={2} maxLength={60} autoComplete="off"
              list={list} disabled={!province}
              placeholder={province ? "Start typing…" : "Choose the province first"}
            />
            <datalist id={list}>{cities.map((c) => <option key={c} value={c} />)}</datalist>
            {province && <span className="hint">Not on the list? Type the name of your city or town.</span>}
          </>
        )}
      </div>
    </>
  );
}
