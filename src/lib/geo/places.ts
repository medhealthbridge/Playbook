// Where venues are. Shared by the venue form (client) and the server checks, so both agree.
//
// A venue has a country (ISO 3166 two-letter code), a province or state, and a city or town.
// Today only the Philippines is open: it has every province and about 1,600 cities and towns as
// suggestions (src/lib/geo/ph-places.json, built by scripts/make_ph_places.py). Other countries need
// their own currency, time zone and payment method first, see docs/INTERNATIONAL.md.
import data from "./ph-places.json";

export const PH_PLACES = data as Record<string, string[]>;
export const PH_PROVINCES = Object.keys(PH_PLACES);

export interface Country {
  code: string;
  name: string;
  /** Open for new venues. A country is switched on only once its currency, time zone and payments work. */
  enabled: boolean;
}

export const COUNTRIES: Country[] = [{ code: "PH", name: "Philippines", enabled: true }];

export const enabledCountries = () => COUNTRIES.filter((c) => c.enabled);
export const countryName = (code: string) => COUNTRIES.find((c) => c.code === code)?.name ?? code;

/** Letters (any language), digits, spaces and . ' ’ ( ) - / only, starting with a letter or digit. */
const NAME_RE = /^[\p{L}\p{M}0-9][\p{L}\p{M}0-9 .'’()\-/]*$/u;

/** Trim and collapse spaces; fix an all-lower or all-UPPER entry; use the suggestion's own spelling when it matches. */
export function normalizeCity(input: string, province?: string): string {
  const s = input.replace(/\s+/g, " ").trim();
  const known = (province && PH_PLACES[province]) || [];
  const hit = known.find((c) => c.toLowerCase() === s.toLowerCase());
  if (hit) return hit;
  if (s === s.toLowerCase() || s === s.toUpperCase()) {
    return s.toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (_, sep: string, ch: string) => sep + ch.toUpperCase());
  }
  return s;
}

export interface LocationError {
  /** The form field the message is about. */
  field: "country" | "province" | "area";
  message: string;
}

/** What to fix about the place, or null when it is acceptable. `city` should already be normalized. */
export function checkLocation(country: string, province: string, city: string): LocationError | null {
  const c = COUNTRIES.find((x) => x.code === country);
  if (!c || !c.enabled) return { field: "country", message: "Choose a country from the list." };
  if (country === "PH") {
    if (!PH_PROVINCES.includes(province)) return { field: "province", message: "Choose the province." };
    // Metro Manila is a fixed set of cities: no free typing, so every venue there is filed the same way.
    if (province === "Metro Manila" && !PH_PLACES["Metro Manila"].includes(city)) return { field: "area", message: "Choose the city in Metro Manila." };
  } else if (province.length < 2 || province.length > 60 || !NAME_RE.test(province)) {
    return { field: "province", message: "Enter the province or state." };
  }
  if (city.length < 2 || city.length > 60 || !NAME_RE.test(city)) return { field: "area", message: "Enter the city or town." };
  return null;
}

/** "Pasig, Metro Manila". The database's generated `venue.place` column builds the same text. */
export const placeLabel = (city: string, province?: string | null) => (province ? `${city}, ${province}` : city);
