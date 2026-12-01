"""Build src/lib/geo/ph-places.json: every Philippine province with its cities and municipalities.

    python3 -I scripts/make_ph_places.py [path/to/source.json]

Source: the Philippine Standard Geographic Code (PSA, 2019 edition) as republished by
flores-jacob/philippine-regions-provinces-cities-municipalities-barangays on GitHub. With no
argument the script downloads it. Only names are kept (no barangays), cleaned for display:

  * "CITY OF LIGAO" -> "Ligao City", former names in brackets are dropped, ALL CAPS -> Title Case
    ("San Jose del Monte City", "Lapu-Lapu City", "T'boli")
  * Metro Manila's five statistical "districts" become one "Metro Manila" with the 17 cities and
    municipality the site already used (the dataset splits Manila into its districts)
  * Provinces renamed or split since 2019 are brought up to date: Compostela Valley -> Davao de Oro,
    Maguindanao -> Maguindanao del Norte and del Sur (their towns are left for the owner to type, because
    this edition cannot say which town belongs to which half)

The city list is a suggestion list, not a whitelist: owners can type a town that is not listed
(new municipalities appear, and the 2019 data predates a few).
"""
import json
import re
import sys
import urllib.request
from pathlib import Path

URL = ("https://raw.githubusercontent.com/flores-jacob/philippine-regions-provinces-cities-"
       "municipalities-barangays/master/philippine_provinces_cities_municipalities_and_barangays_2019v2.json")
OUT = Path(__file__).resolve().parent.parent / "src" / "lib" / "geo" / "ph-places.json"

METRO_MANILA = ["Caloocan", "Las Piñas", "Makati", "Malabon", "Mandaluyong", "Manila", "Marikina", "Muntinlupa",
                "Navotas", "Parañaque", "Pasay", "Pasig", "Pateros", "Quezon City", "San Juan", "Taguig", "Valenzuela"]

PROVINCE_NAMES = {
    "SAMAR (WESTERN SAMAR)": "Samar",
    "COTABATO (NORTH COT.)": "Cotabato",
    "DAVAO (DAVAO DEL NORTE)": "Davao del Norte",
    "COMPOSTELA VALLEY": "Davao de Oro",
}
LOWER = {"DEL", "DE", "NG", "SA"}


def title(s: str) -> str:
    """ALL CAPS -> Title Case, keeping particles lower-case and not capitalising after an apostrophe."""
    out = []
    for i, word in enumerate(s.split()):
        parts = []
        for j, p in enumerate(word.split("-")):
            low = p.lower()
            if (i > 0 and p in LOWER) or (j > 0 and p == "Y"):
                parts.append(low)
            else:
                parts.append(low[:1].upper() + low[1:])
        out.append("-".join(parts))
    return " ".join(out)


def clean_city(raw: str) -> str:
    s = raw.replace("`", "'")
    s = re.sub(r"\s*\(.*?\)\s*", " ", s).strip()
    m = re.match(r"^CITY OF (.+)$", s)
    if m:
        s = m.group(1) + " CITY"
    return title(s)


def main():
    if len(sys.argv) > 1:
        data = json.load(open(sys.argv[1], encoding="utf-8"))
    else:
        with urllib.request.urlopen(URL, timeout=60) as r:
            data = json.load(r)

    places: dict[str, list[str]] = {}
    for region_key, region in data.items():
        if region_key == "NCR":
            continue
        for prov, pv in region["province_list"].items():
            name = PROVINCE_NAMES.get(prov) or title(prov)
            cities = sorted({clean_city(m) for m in pv["municipality_list"]})
            if name == "Maguindanao":
                places["Maguindanao del Norte"] = []
                places["Maguindanao del Sur"] = []
            else:
                places[name] = cities
    out = {"Metro Manila": METRO_MANILA, **dict(sorted(places.items()))}
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    n = sum(len(v) for v in out.values())
    print(f"wrote {OUT} - {len(out)} provinces (incl. Metro Manila), {n} cities and municipalities, {OUT.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()
