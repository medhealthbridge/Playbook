# Going international: what it takes

Status: **not started.** Playbook is open to the whole Philippines (every province, any city or town).
The location model already has a country on every venue (`venue.country`, default `PH`) and the
venue form reads its country list from `COUNTRIES` in `src/lib/geo/places.ts`, where only the
Philippines is switched on. Switching a country on is the last step, not the first.

## Why a country can't just be added to the list

A venue's country decides four things that are fixed to the Philippines today.

| Area | Today | What a new country needs |
|---|---|---|
| **Time** | Booking times are a calendar date plus minutes after local midnight in a fixed `Asia/Manila` offset (UTC+8, no daylight saving). `src/lib/booking/time.ts` (19 call sites) and about 25 SQL snippets use `Asia/Manila` directly. | A time zone on each venue. Slot times, "is it in the past", hold expiry, cancellation windows, "today" counts and recurring bookings use the venue's zone. Countries with daylight saving also need gap and fold handling. Platform reports and weekly statements can stay on one platform zone. |
| **Money** | Pesos in cents. `formatPHP`, the platform cut (fixed and percent rules, minimums), plan prices and invoices are all PHP. | A currency on each venue. Prices and deposits in it. A decision on how the platform's cut is set and invoiced for a venue earning in another currency (convert, or invoice in that currency). |
| **Payments** | Each venue connects its own PayMongo account (GCash, Maya, cards), which works for Philippine businesses only. The platform collects its invoices through its own PayMongo. | A gateway that works in that country (for example Stripe where available). Until then, venues there could run "pay at the venue" only. |
| **Rules and rails** | Phone format `0917 123 4567`, business registration "DTI / SEC", Philippine Terms and Privacy Policy (RA 10173), PHP-only wording. | Local phone and registration fields, privacy and consumer terms for each country, and a tax view (VAT or sales tax, and what the platform must charge or report). |

## Options

**A. Neighbouring countries first.** Singapore, Malaysia, Hong Kong, Taiwan and Western Australia share the
Philippines' UTC+8 and have no daylight saving, so the time work disappears. Money and payments are still needed.
Smallest real step.

**B. Any country (full).** Time zone, currency and gateway per venue, daylight-saving handling, per-country
legal text. A multi-week project with real risk to booking and billing code, so it needs the full test pass
(concurrency, time boundaries, money) before launch.

**C. Listing only.** Venues abroad can be found and contacted, but bookings and prices stay off. It shows demand
cheaply, but it isn't the booking product.

## Recommendation

Do **A** when the first foreign venue is ready, and let that venue decide the country. Building the time and money
layers for one real venue is safer than building them for every country in advance. Nothing in the data model blocks
it: `venue.country` exists, places are stored as country, province and city, and the form already reads the
country list.

## When a country is ready to switch on

1. Venue time zone and currency columns, and every venue-specific time and money calculation using them.
2. A payment method that works there, or "pay at the venue" only with that stated on the venue page.
3. Platform cut and statements decided for that currency.
4. Local phone, registration and legal text.
5. The full QA suites plus new tests for that country's time zone (day boundaries) and currency (rounding).
6. Then set `enabled: true` for the country in `COUNTRIES` and give its province or state list (the venue
   form takes a free-typed province outside the Philippines).
