# Evidence register

One entry per check. Times are Asia/Manila. Full output lives in `docs/quality/evidence/`.
Entries go stale when the code, schema, configuration or environment they cover changes.

## 2026-11-18 — quality pass on the 2026-11-17/18 changes (T3)

Candidate: working tree on `claude/intelligent-hypatia-31h4zi` after 4b0bec5, plus the fixes listed below.
Environment: local production build (`next build` + `next start -p 3100`), `.env.local` → Neon `dev` branch
(endpoint verified as `br-polished-dew-b3tjm0yu`, not production), no email provider (matches production).

| Check | Command / procedure | Result | State | Output |
|---|---|---|---|---|
| Lint + types | `npm run lint` (eslint + tsc) | exit 0; 0 errors, 1 known warning (Cinematic.tsx hook deps) | VERIFIED | evidence/2026-11-18-lint.log |
| Unit (engine) | `npm test` | 27/27 | VERIFIED | evidence/2026-11-18-unit.log |
| Dependency audit | `npm audit --omit=dev` | 0 vulnerabilities | VERIFIED | evidence/2026-11-18-audit.log |
| Secret scan | regex scan of this session's diff + tracked files | no secrets; 3 hits are input placeholders / key-prefix check | VERIFIED (pattern scan only) | evidence/2026-11-18-secrets.log |
| Seed + T-AUTH-ADMIN-01 | `node tests/qa/seed.js` | PASS: unconfirmed form sign-up of a listed admin email gets role "user" | VERIFIED | evidence/2026-11-18-seed.log |
| Holds, webhooks, headers | `node tests/qa/quality.js` | 9/9 | VERIFIED | evidence/2026-11-18-quality.log |
| Auth, permissions, isolation, escalation, workflows | `node tests/qa/qa.js` | 38/38 | VERIFIED | evidence/2026-11-18-qa.log, evidence/2026-11-18-qa-results.json |
| Business model (cut, statements, pause, open play) | `node tests/qa/model.js` | 19/19 | VERIFIED | evidence/2026-11-18-model.log |
| Accessibility (axe, WCAG 2.2 AA rules) | axe-core on /login, /signup, / (reduced motion), dark + light | 2 issues found on /, fixed; rerun 0 violations | VERIFIED (automated only) | evidence/2026-11-18-axe.log |
| Static cache privacy | Playwright: signed-in player, list `pb-static-v1` entries | 72 entries, all /assets or /_next/static; no pages or API responses | VERIFIED | (console output in session) |

### Findings and fixes

| ID | Severity | Finding | Fix | Regression check |
|---|---|---|---|---|
| F-2026-11-18-1 | Critical | Production has no email provider, so form sign-ups are unconfirmed. Any address in PLATFORM_ADMIN_EMAILS that is not yet registered (the owner's is not) could be claimed through the sign-up form and become platform admin. | Admin by email only when proven: provider-verified (Google/Apple) or form sign-up with email confirmation on (`src/lib/server/auth.ts`). | T-AUTH-ADMIN-01 in `tests/qa/seed.js` |
| F-2026-11-18-2 | High (open) | Production holds test accounts created on request, including `admin@playbook.test` with platform-admin rights; its password was shared in chat. | Needs the owner's decision: delete the test accounts or change their passwords. | — |
| F-2026-11-18-3 | Low | Service-worker cache would grow without bound across deploys (hashed build files). | Cap at 250 entries, oldest evicted (`public/sw.js`). | — |
| F-2026-11-18-4 | Medium | Homepage example cards: avatar row and chip groups carried aria-label on plain divs; "taken" chips failed contrast. | role="img"/role="group"; taken chips 0.6 opacity + dashed outline. | axe rerun |
| F-2026-11-18-5 | Low | QA seed wrote seed.json to the current folder; suites read it from tests/qa. | Seed writes beside itself. | qa.js run |

Reviewed and not a finding: Google/Apple account linking cannot attach to an unconfirmed local account
(Better Auth `requireLocalEmailVerified` defaults to true; the redirect error becomes `account_not_linked`,
which the sign-in page explains). `/assets` holds only build-time files, so the static cache never stores user data.

Not verified this pass: real Google/Facebook/Apple sign-in (no provider keys yet); 3D frame rate on real low-end
phones (software rendering only here); screen-reader walkthrough; load test of booking endpoints (unchanged since
the last pass). QA data (`@playbook.test`) left on the `dev` branch for re-runs.

### Deployed

Commit 9395a00 deployed to production (playbook.databridgesol.space), deployment dpl_CqkDX6DtpeEpQHsHWp1Uhre88yYb.
Observed live: new service worker served; `/`, `/login` 200; `/signup` loaded 4/4 in a real browser at human pace
with the consent box present. Rapid scripted curl bursts from the cloud container were intermittently answered
403 with `x-vercel-mitigated: deny` (Vercel's default platform protection; the project has no custom firewall rules).
Not exercised live: the admin rule itself (testing it would mean registering the owner's address).


## 2026-12-01 — locations: the whole Philippines (T3)

Candidate: working tree on `claude/intelligent-hypatia-31h4zi` after 06864f9. Environment: local production build against
the Neon `dev` branch (endpoint ep-rapid-queen-b3zi6t9u), QA data cleaned with `tests/qa/cleanup.js --confirm-dev` and re-seeded.

| Check | Command / procedure | Result | State | Output |
|---|---|---|---|---|
| Lint + types | `npm run lint` | exit 0; 0 errors, 1 known warning | VERIFIED | evidence/2026-12-01-lint.log |
| Unit (engine) | `npm test` | 27/27 | VERIFIED | evidence/2026-12-01-unit.log |
| Seed + T-AUTH-ADMIN-01 | `node tests/qa/seed.js` | PASS (venue form via province + city fields) | VERIFIED | evidence/2026-12-01-seed.log |
| Holds, webhooks, headers | `node tests/qa/quality.js` | 9/9 | VERIFIED | evidence/2026-12-01-quality.log |
| Auth, permissions, isolation, workflows | `node tests/qa/qa.js` | 38/38 | VERIFIED | evidence/2026-12-01-qa.log |
| Business model | `node tests/qa/model.js` | 19/19 | VERIFIED | evidence/2026-12-01-model.log |
| Locations (new) | `node tests/qa/location.js` | 11/11 (T-LOC-01..11) | VERIFIED | evidence/2026-12-01-location.log |
| Accessibility (axe, WCAG 2.2 AA rules) | `/venues?where=`, `/venue/new` (both Metro Manila and other province), dark + light | 0 violations | VERIFIED (automated only) | evidence/2026-12-01-axe.log |
| Migration on dev | `scripts/migrate.mjs` | columns `country`, `province`, generated `place` present; both existing venues backfilled to Metro Manila | VERIFIED | (query output in session) |

### Findings and fixes

| ID | Severity | Finding | Fix | Regression check |
|---|---|---|---|---|
| F-2026-12-01-1 | Low | An over-long city name was accepted and silently cut to 60 letters, because the form reader truncated the value before the length check (same pattern as the country field, fixed earlier in this change). | Read up to 120 characters so the check sees the real length and refuses. | T-LOC-04 |
| F-2026-12-01-2 | Low | The "no venues" heading was rendered as several text pieces. | One string. | T-LOC-06 |

Not verified: production migration and live behaviour (see "Deployed" below once done); venues outside the Philippines
(deliberately not open, see docs/INTERNATIONAL.md); screen reader.

### Deployed (locations, 2026-12-01)

Production database (Neon `main`): snapshot `pre-locations-2026-12-01` taken first (expires 2026-12-15), then the additive
migration ran in one transaction: columns `country`, `province`, generated `place`, index `venue_place_idx`; the one existing
venue ("Test Pickle Club", Pasig) was filed under Metro Manila ("Pasig, Metro Manila"). Nothing else changed.
Commit f88dd7f deployed (dpl_4ua2bSWkXW9WZ8HkTAHGQZEuh9XX). Observed live: `/`, `/venues`, `/login`, `/signup` 200;
`/api/venues/public` returns area, province and place; `/venues?where=pasig` lists the venue; `/venues?where=cebu` shows the
empty state; copy says "across the Philippines"; signed in as a test account, the venue form loaded with 83 provinces,
17 Metro Manila cities, 53 Cebu suggestions, one country (Philippines), no page errors. No venue was created on production.
Rollback: the migration is additive, so the previous deployment still runs against the new schema; the snapshot restores the data.


## 2026-12-03 — venue registration keeps what was typed (T3)

Reported by the owner: submitting the registration form with a problem ("Enter an hourly rate for each court.") sent them back
to a blank form and everything typed was lost. Candidate: working tree on `claude/intelligent-hypatia-31h4zi` after f88dd7f.
Environment: local production build against the Neon `dev` branch, QA fixtures cleaned (`tests/qa/cleanup.js --confirm-dev`) and re-seeded.

| Check | Command / procedure | Result | State | Output |
|---|---|---|---|---|
| Lint + types | `npm run lint` | exit 0; 0 errors, 1 known warning | VERIFIED | evidence/2026-12-03-reg-lint.log |
| Unit (engine) | `npm test` | 27/27 | VERIFIED | evidence/2026-12-03-reg-unit.log |
| Seed + T-AUTH-ADMIN-01 | `node tests/qa/seed.js` (drives the new form in a browser) | PASS | VERIFIED | evidence/2026-12-03-reg-seed.log |
| Holds, webhooks, headers | `node tests/qa/quality.js` | 9/9 | VERIFIED | evidence/2026-12-03-reg-quality.log |
| Auth, permissions, isolation, workflows | `node tests/qa/qa.js` | 38/38 (after two test fixes below) | VERIFIED | evidence/2026-12-03-reg-qa.log |
| Business model | `node tests/qa/model.js` | 19/19 | VERIFIED | evidence/2026-12-03-reg-model.log |
| Locations | `node tests/qa/location.js` | 11/11 | VERIFIED | evidence/2026-12-03-reg-location.log |
| Registration form (new) | `node tests/qa/registration.js`, run 3 times | 5/5 each time (T-REG-01..05) | VERIFIED | evidence/2026-12-03-reg-registration.log |
| Accessibility (axe, WCAG 2.2 AA rules) | `/venue/new` after a server error, dark + light | 0 violations | VERIFIED (automated only) | evidence/2026-12-03-reg-axe.log |

### Findings and fixes

| ID | Severity | Finding | Fix | Regression check |
|---|---|---|---|---|
| F-2026-12-03-1 | Medium (owner-reported) | Any server-side error on the registration form redirected to a blank copy of it; everything typed was lost, and the error scrolled the person to the top without saying which field. | The form is now a client form on `useActionState`: the server returns the error, the field it is about and every typed value; the form refills itself, outlines and focuses that field, and brings the message into view. | T-REG-01 |
| F-2026-12-03-2 | Low | "Enter an hourly rate for each court" did not say which court, and a price written as "P500", "Php 500" or "500/hr" was refused. | Message names the court; `pesoToCents` accepts ordinary spellings (first number found; no number or a minus sign is still refused). | T-REG-04, T-REG-05 |
| F-2026-12-03-3 | Low | A court row with a sport or price but no name was silently dropped. | It is now an error naming the row. | T-REG-04 |
| F-2026-12-03-4 | Low | A database failure while saving would have shown a generic error page and lost the input. | Caught: the form comes back filled in with a retry message; audit-log failure no longer blocks the save. | not exercised (no safe way to fail the database on demand) |
| F-2026-12-03-5 | Low (test only) | T-A8 (ban / unban) passed or failed by timing: it treated Next.js changing the page address after load as "the click finished", so it sometimes signed in before the ban was saved. The first full run failed on it. | The test waits for the ban and unban to be saved in the database (`until` helper in `tests/qa/lib.js`); assertions unchanged. | T-A8, reproduced in a 4-round loop first |
| F-2026-12-03-6 | Low (test only) | T-V1 predated provinces: it sent no province, so it was refused for that, not for the missing business details it names. It also read the old redirect address. | Sends a valid Metro Manila location and checks the message names the business details. | T-V1 |

The failing run is kept: evidence/2026-12-03-reg-qa-FAILED-before-test-fixes.log (36/38; T-A8 and T-V1).

Not verified: a real database failure during save (F-2026-12-03-4); other long forms (venue settings) still reload on error, but none has more than a few fields.

### Deployed (registration form, 2026-12-03)

Commit c6ebfff deployed (dpl_2PoDnbMyecWExYgTBPRHp4y1iVBD); no database change. Observed live: signed in as a test account, the venue form
submitted with a bad price ("abc") was refused with "Enter an hourly rate for “Court One” as a number above zero, for example 500."; every
field kept its value (name, province, city, address, description, business name, court, rate, ticked agreements), the cursor was on the rate
field, no page errors. Production still has one venue (Test Pickle Club): the check created nothing.
Rollback: redeploy the previous deployment; nothing in the database depends on this change.

## 2026-12-10 — payments batch: free play, open-play groups and check-in pass, QR receipts, monthly statements, pay-first credit (T3)

Candidate: 6a09903 on `claude/intelligent-hypatia-31h4zi`. Environment: local production build against the Neon `dev` branch
(migrated with `scripts/migrate.mjs`, run twice to prove it is idempotent), QA fixtures cleaned (`tests/qa/cleanup.js --confirm-dev`) and re-seeded.

| Check | Command / procedure | Result | State | Output |
|---|---|---|---|---|
| Lint + types + unit (engine) | `npm run lint`, `npm test` | 0 errors, 1 known warning; 29/29 (adds free-means-no-cut and monthly period) | VERIFIED | evidence/2026-12-10-pay-lint-unit.log |
| Seed | `node tests/qa/seed.js` | PASS | VERIFIED | evidence/2026-12-10-pay-seed.log |
| Holds, webhooks, headers | `node tests/qa/quality.js` | 9/9 | VERIFIED | evidence/2026-12-10-pay-quality.log |
| Auth, permissions, isolation, workflows | `node tests/qa/qa.js` | 38/38 | VERIFIED | evidence/2026-12-10-pay-qa.log, evidence/2026-12-10-pay-qa-results.json |
| Business model | `node tests/qa/model.js` | 19/19 | VERIFIED | evidence/2026-12-10-pay-model.log |
| Locations | `node tests/qa/location.js` | 11/11 | VERIFIED | evidence/2026-12-10-pay-location.log |
| Registration form | `node tests/qa/registration.js` | 5/5 (T-REG-04/05 updated: ₱0 is now a valid rate) | VERIFIED | evidence/2026-12-10-pay-registration.log |
| Payments (new, PAY-01..20) | `node tests/qa/payments.js` | 20/20 | VERIFIED | evidence/2026-12-10-pay-payments.log |
| Re-run after the two review fixes below | fresh build, clean + seed, `quality.js`, `payments.js` | 9/9, 20/20 | VERIFIED | evidence/2026-12-10-pay-rerun-*.log |

What PAY-01..20 cover: a free day and a ₱0 court confirm without payment and carry no cut; first-N-free open play hands out free
slots in join order; a group of a leader plus friends joins, pays once and gets one pass (QR + 6-character code); staff check the whole
group in by code; the pass page is staff-only; a player leaving/breaking/rejoining within a group; QR receipt upload stretches the hold,
one pending receipt at a time, approve marks it paid, reject needs a reason and gives a 30-minute hold; a facilitator cannot approve;
the receipt image is refused to strangers; monthly statements never bill a day twice; a late statement moves a venue to pay-first,
holds are refused while it owes, an admin top-up pays the statement from credit and the same reference twice is refused.

### Findings and fixes

| ID | Severity | Finding | Fix | Regression check |
|---|---|---|---|---|
| F-2026-12-10-1 | High | Two players joining the last open-play spot at the same moment could both get in (capacity read without a lock). | Joining locks the session row and counts seats inside the lock; free slots are handed out in the same step. | PAY-03, PAY-04 |
| F-2026-12-10-2 | High (found in self-review) | A venue's PayMongo webhook could mark an open-play player of another venue paid if given that player's id. | The webhook only accepts players in that venue's own sessions. | none automated (code review); the normal webhook path still passes quality.js and PAY suites |
| F-2026-12-10-3 | Medium (found in self-review) | The receipt review card (Approve / Reject) showed to facilitators, who cannot approve. | Shown to owner and manager only; the action already refused staff. | none automated for the card itself; the server-side refusal is checked in the payments suite |
| F-2026-12-10-4 | Medium | Statements could bill the same booking twice when an admin ran a statement mid-week and the cron ran later. | Each billed booking / check-in now points at its statement (`invoice_id`); billing runs under a venue lock. | PAY-16, PAY-17 |
| F-2026-12-10-5 | Low | The join form showed only 3 friend rows although a group can be 8. | All 7 friend rows shown. | PAY-04 |
| F-2026-12-10-6 | Low (test only) | PAY-09 locator matched two forms; PAY-16 counted a statement made by qa.js. | Narrower locator; counts from the suite's own start time. | PAY-09, PAY-16 |

The suites are not re-runnable without a fresh seed: a second run on the same data failed Q2 (the player already had 4 unpaid
bookings) and PAY-18/19 (the venue still had credit from the first run, so booking was correctly allowed). Kept for reference
in the scratchpad only; the clean re-run above is the result.

Not verified: a real PayMongo top-up end to end (the platform webhook path is covered by quality.js signature checks, the credit
logic by PAY-19 through the admin form); a phone camera scanning the QR (the QR encodes the same `/checkin/<token>` link the tests open);
the 60-day receipt image purge (cron, date-based).
