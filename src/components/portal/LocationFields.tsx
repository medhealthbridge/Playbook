"use client";
import { useId, useState } from "react";
import { PH_PLACES, PH_PROVINCES, enabledCountries } from "@/lib/geo/places";

/**
 * Country, province and city for a venue. For the Philippines the province is a list of all of them
 * and the city box suggests that province's cities and towns (any town can still be typed, except in
 * Metro Manila, which is a fixed list). The server checks everything again.
 */
export function LocationFields({ values, invalid }: { values?: Record<string, string>; invalid?: string }) {
  const countries = enabledCountries();
  const [province, setProvince] = useState(values?.province ?? "");
  const list = useId();
  const cities = PH_PLACES[province] ?? [];
  const metro = province === "Metro Manila";
  return (
    <>
      <div className="field-row">
        <div className="field">
          <label htmlFor="country">Country</label>
          <select id="country" name="country" className={`select${invalid === "country" ? " is-invalid" : ""}`} defaultValue={values?.country ?? countries[0]?.code} required>
            {countries.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
          </select>
        </div>
        <div className="field">
          <label htmlFor="province">Province</label>
          <select id="province" name="province" className={`select${invalid === "province" ? " is-invalid" : ""}`} aria-invalid={invalid === "province" || undefined} required value={province} onChange={(e) => setProvince(e.target.value)}>
            <option value="" disabled>Choose…</option>
            {PH_PROVINCES.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        </div>
      </div>
      <div className="field">
        <label htmlFor="area">City or town</label>
        {metro ? (
          <select id="area" name="area" className={`select${invalid === "area" ? " is-invalid" : ""}`} aria-invalid={invalid === "area" || undefined} required defaultValue={values?.area ?? ""}>
            <option value="" disabled>Choose…</option>
            {cities.map((c) => <option key={c}>{c}</option>)}
          </select>
        ) : (
          <>
            <input
              id="area" name="area" className={`input${invalid === "area" ? " is-invalid" : ""}`} aria-invalid={invalid === "area" || undefined} required minLength={2} maxLength={60} autoComplete="off"
              list={list} defaultValue={values?.area ?? ""} disabled={!province}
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
