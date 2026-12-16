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

## 2026-12-10 — "Ask the venue": chat bot, quick answers, conversations, venue inbox (T3)

Candidate: fb68880 plus the follow-up commit with these notes (booking-message limit, admin-view audit, privacy text, tab roles,
bubble contrast). Environment: local production build against the Neon `dev` branch (migrated), QA fixtures cleaned and re-seeded.

| Check | Command / procedure | Result | State | Output |
|---|---|---|---|---|
| Lint + types + unit | `npm run lint`, `tsc --noEmit`, `npm test` | 0 errors (1 known warning); engine 29/29; chat 11/11 (28 real English/Tagalog/Taglish phrasings land on the expected topic) | VERIFIED | evidence/2026-12-10-chat-lint-unit.log |
| Full regression, clean seed | seed, quality, qa, model, location, registration, payments, messages | 9/9, 38/38, 19/19, 11/11, 5/5, 20/20, 17/17 | VERIFIED | evidence/2026-12-10-chat-*.log |
| Re-run after the last fixes | fresh build, clean + seed, quality, qa, messages | 9/9, 38/38, 17/17 | VERIFIED | evidence/2026-12-10-chat-final-*.log |
| Accessibility (axe, WCAG 2.x A/AA rules), 6 new screens, light + dark | scratchpad axe script | Before fixes 23; after 17, all in the shared site header (see open findings) | FAILED (site header, not new screens) | evidence/2026-12-10-chat-axe-before-fixes.log, evidence/2026-12-10-chat-axe.log |

What MSG-01..17 cover: signed-out Tagalog price question answered from the venue's own rates; suggested question at phone width with
no horizontal scroll; owner taps a ready answer and the bot uses it, switching it off stops it; owner's own question with keywords,
edit, remove; unanswered question → sign-in prompt for visitors, send to venue for players, venue inbox count; owner reply saved as a
quick answer, player unread badge, the bot then answers it; another player / another venue's owner / unknown id all get 404, signed
out goes to sign-in; facilitator reads but cannot reply (replayed reply refused); cross-venue replays of Quick answers and reply change
nothing; player replay of Quick answers refused; block stops replies and new conversations (bot still answers), unblock restores;
bot limit (20 per 10 min); conversation limit (5 per venue per day); HTML shown as text, control/bidi characters stripped, 1000-character
cap; staff can't message their own venue; a suspended venue's bot refuses and logs nothing (tampered venue id); unanswered questions
listed with counts; Done moves a conversation out of Active; cron deletes bot questions older than 90 days and refuses without the secret.

### Findings and fixes

| ID | Severity | Finding | Fix | Regression check |
|---|---|---|---|---|
| F-2026-12-10-7 | Medium (own code, found in review) | `viewerOf` was exported from a "use server" file, so it was a public endpoint: anyone could ask whether any user is on any venue's team. | Moved to the server-only chat module; not callable from the browser. | code review; MSG-07..10 |
| F-2026-12-10-8 | Medium | Saving a quick answer redirected to `…#q-parking&ok=Saved`: the message landed in the anchor, so the owner never saw "Saved". | Flash message goes in the query, before the anchor. Only these new actions used anchors (checked). | MSG-03, MSG-04 |
| F-2026-12-10-9 | Medium | Keywords taken from a reply were too general ("bring", "game"): after one saved answer, every "Can I bring…?" got the drone answer. | Words found in most questions are skipped; a unit test pins it. | chat unit test, MSG-11, MSG-13 |
| F-2026-12-10-10 | Medium (bot quality) | "Bukas ba kayo sa Pasko?" was answered with opening hours; "is open play beginner friendly" with the open-play schedule. | Strong keywords (`!pasko`, `!beginner`…) settle the topic. | chat unit test (28 phrasings) |
| F-2026-12-10-11 | Low (pre-existing) | Booking messages had no rate limit (one account could flood a venue's inbox and email). | Same limit as conversations: 30 per hour per account; index added. | qa.js 38/38 (booking messages still work); limit itself not exercised |
| F-2026-12-10-12 | Low | A platform admin reading another venue's conversation was not logged. | Audited (`inquiry.admin_view`, `inquiry.admin_reply`). | not exercised |
| F-2026-12-10-13 | Serious (a11y) | Dashboard section links used `role="tab"` with no tab list (screen readers announce broken tabs); own-message timestamps 2.75:1 in dark mode. | Links use `aria-current`; timestamps take the bubble's text colour. | axe re-run: both gone |
| F-2026-12-10-14 | Low (test only) | model.js M14 timed out once in the first full run (then M18 failed as a consequence); the step passed by hand and 19/19 on the clean re-run. | None (intermittent; kept as evidence). | evidence/2026-12-10-chat-model-FAILED-first-run.log |

Open findings (pre-existing, site header on every page, not part of this change): the header's links and Sign in fall to 1.5–3.3:1
contrast in light mode on short pages (see-through header over a light page); the PLAYBOOK logo link's accessible name doesn't contain
its visible text. Both need a header design decision.

Not verified: emails (dev logs them, nothing is sent); the visitor rate limit behind Vercel uses `x-real-ip` (set by Vercel), locally all
visitors share one key; screen-reader walkthrough of the chat (automated checks only); the booking-message limit and admin-view audit
have no automated test.

## 2026-12-10 — tournaments: named brackets, visual knockout and round robin, public live page (T3)

Candidate: 59d52d1. Environment: local production build against the Neon `dev` branch (migrated: tables `tournament`,
`tournament_bracket`, `tournament_entry`, `tournament_match`), QA fixtures cleaned and re-seeded before each suite.

| Check | Command / procedure | Result | State | Output |
|---|---|---|---|---|
| Lint + types + unit | `npm run lint`, `npm test` | 0 errors (1 known warning); engine 29/29, chat 11/11, tournament 14/14 | VERIFIED | — |
| Tournament browser suite | `node tests/qa/tournament.js` | 12/12 (first run 3/12, then 9/12; all failures were test bugs, listed below) | VERIFIED | evidence/2026-12-10-tournament-regress-tournament.log |
| Regression, clean seed each | quality, qa, messages, payments | 9/9, 38/38, 17/17, 20/20 | VERIFIED | evidence/2026-12-10-tournament-regress-*.log |
| Accessibility (axe, WCAG 2.x A/AA), 3 screens, light + dark | scratchpad axe script | 1 new issue (faded "Bye" text too faint) fixed; what's left is only the shared site header (already open) | FAILED (site header only) | console output, not saved |
| Visual | screenshots at desktop and phone width, light and dark | Bracket lines line up; on a phone the bracket scrolls sideways inside its card, with no sideways scroll for the page | VERIFIED | evidence/2026-12-10-tournament-*.png |

What TRN-01..12 cover:
- A tournament starts as a draft, and its public link gives 404 until it is published.
- Brackets get default names ("Bracket A", "Bracket B") and a level. A duplicate name is refused, case-insensitively.
- Six teams make an 8-slot knockout with two byes; seeds 1 and 2 go straight to the semifinals.
- Rounds are labelled Quarterfinals / Semifinals / Final.
- Staff can enter scores; the winner moves on.
- Refused: a tied knockout score; a letter in a score (blocked in the browser, and refused by the server when the request is replayed).
- Correcting a score moves the new winner on. The earlier score locks once the next match has a score.
- Champion banner.
- Round robin: 6 matches, standings, draws allowed.
- Entries lock once matches exist (a replayed save is refused). Reset needs the confirm box.
- Refused, and nothing changes: staff creating a bracket; another venue's owner, with or without a tampered venue id; a signed-out visitor.
- Public page:
  - names shortened to first name and last initial
  - no forms
  - noindex
  - no horizontal scroll at phone width
- The venue page lists published tournaments. Hiding one returns 404 again.
- Deleting needs the confirm box. Deleting removes everything, and the link then returns 404.

### Findings and fixes

| ID | Severity | Finding | Fix | Regression check |
|---|---|---|---|---|
| F-2026-12-10-12 | Low | The public page title sat under the fixed site header. | Top padding of the header height. | screenshot |
| F-2026-12-10-13 | Low (a11y) | Bracket title parts had no spaces between them ("Bracket AIntermediate" for screen readers). | Spaces added. | TRN-02 |
| F-2026-12-10-14 | Low (a11y) | The faded "Bye" box made its text fall below 4.5:1 contrast. | Dashed border only, no fade. | axe re-run |
| F-2026-12-10-15 | Low | On a phone the bracket columns were about 180 px wide, so names wrapped badly. | Each round 74vw wide, plus a "swipe" hint. | screenshot |

Test bugs fixed along the way (not app bugs):
- A wait ended early when the address already had `?ok=`.
- A form was read after a client-side navigation, where React leaves out the hidden action id. This caused the 500 "Failed to find Server Action".
- Headings are uppercased by CSS, so exact text matches missed.

Not verified: printing a bracket (print CSS added but not checked), and brackets above 16 entries in a browser (unit tests cover up to 64).

## 2026-12-11 — free court: players run the queue, no sign-up (T3)

Candidate: e201799 plus the button-contrast fix in this commit. Environment: local production build against the Neon `dev`
branch (migrated: `resource.free_play`, `open_play_session.self_serve` / `host_player_id`, `open_play_player.device_key` /
`client_key` / `until_at`, one free-court queue per venue per day). QA fixtures cleaned and re-seeded before each suite.

| Check | Command / procedure | Result | State | Output |
|---|---|---|---|---|
| Lint + types + unit | `npm run lint`, `npm test` | 0 errors (1 known warning); all unit tests pass | VERIFIED | — |
| Free court browser suite | `node tests/qa/freecourt.js` | 14/14 (first run 10/14: 1 real finding, 3 test bugs) | VERIFIED | evidence/2026-12-11-freecourt-final-freecourt.log |
| Regression, clean seed each | quality, qa, messages, tournament, payments, model | 9/9, 38/38, 17/17, 12/12, 20/20, 19/19 | VERIFIED | evidence/2026-12-11-freecourt-regress-*.log |
| Visual (phone) | host and player views | Host sees the QR, the hand-off choice, and Done with an optional score; the line shows short names | VERIFIED | evidence/2026-12-11-freecourt-*-phone.png |

What FC-01..14 cover:
- **Owner switch.** The free court is off by default. When the owner switches it on, the court card appears on the venue page and that court leaves the booking picker. Booking it is also refused on the server.
- **No-account start.** The first phone starts the queue with no account and becomes host, with a QR. Its cookie is httpOnly and only a hash of it is stored.
- **Automatic games.** Four waiting players start a game automatically.
- **Ending a game.** Someone who is waiting but not in the game sees no Done button, and a replayed Done is refused. A player in the game ends it: the score is saved and the next four are called. Done also works without a score. A game running past 20 minutes can be ended by anyone in the line.
- **Removing names.** The host can remove a name. A non-host's replayed Remove is refused.
- **Host hand-off.** A host who leaves can pick the next host, who then sees the QR. A host whose time runs out hands over automatically to whoever has been here longest.
- **One entry per phone.** A phone can join once. Friends without a phone can be added.
- **Privacy on screen.** Others' names show as first name + last initial. No horizontal scroll at phone width.
- **Midnight.** At midnight the day's queue is deleted (not just hidden), and the next visitor starts fresh. The cron refuses requests without its secret.
- **Owner clear.** The owner can clear the queue (the confirm box is required). Switching the court off closes the page, and the court is bookable again.

### Findings and fixes

| ID | Severity | Finding | Fix | Regression check |
|---|---|---|---|---|
| F-2026-12-11-1 | High (would break real use) | Join limits were per internet connection (6 groups an hour, 12 names). A whole venue on one Wi-Fi network, or on a mobile carrier that shares addresses, would be locked out after 6 groups. | Limits loosened to 30 groups an hour and 40 names: enough to stop floods, not normal play. The main control is one entry per phone. | FC-10, FC-11 |
| F-2026-12-11-2 | Medium (a11y) | On the public pages (free court and brackets) the secondary buttons ("Make host", "Remove", "Hide") used dark-background colours, so they were almost invisible. | Public pages marked as light surfaces. | screenshot; suites re-run |

Known limits: anyone with the link can join from anywhere (venues have no map coordinates yet to check presence). The host or the
owner removes unknown names. Not tested in a real browser across midnight; the wipe was simulated by moving the day back.
Not verified: the new cron schedule on Vercel (16:02 UTC = 00:02 Manila).

## 2026-12-14 — production release: payments, Ask the venue, tournaments, free court

Approved by the owner ("yes" to adding the new tables to the live database and deploying all four features).

| Step | What was done | Result | State |
|---|---|---|---|
| Backup | Neon branch `backup-before-release-2026-12-11` (br-shy-salad-b3wi022f) from production, made right before the migration | Created | VERIFIED |
| Pre-check | Read-only: none of the 12 new tables existed; 1 venue, 1 booking, 0 open-play players, 0 invoices | As expected | VERIFIED |
| Migration | db/schema.sql from the payments section to the end: 64 statements in one transaction on production | All succeeded | VERIFIED |
| Schema check | 12 new tables present; `resource.free_play`, `open_play_session.self_serve` / `host_player_id` present; both billing markers set; venue and booking counts unchanged | Matches | VERIFIED |
| Deploy | Vercel production from commit 8476926 (`dpl_4Ltoc2MPoPhVXkVZvdEtgnPquDxp`) | READY, aliased to playbook.databridgesol.space | VERIFIED |
| Cron secret | `CRON_SECRET` set for production | Present | VERIFIED |
| Live checks (no data created) | `/` 200, `/venues` 200, a venue page 200, `/free/<slug>` shows "no free court here right now", `/t/ZZZZZZ` 404, `/messages` → login, `/api/cron/freecourt` 401 without the secret, privacy page lists Tournaments and Free courts | All as expected | VERIFIED |

Rollback: point production back at the backup branch's data or redeploy the previous build. Not verified: the cron runs at 00:02 Manila on Vercel.

## 2026-12-14 — quick cup from the free-court line

The free-court host starts a mini tournament from players waiting in the line: singles or doubles, balanced (strong + newer
player) or random partners, knockout (up to 32) or round robin (up to 8), on 1..N courts. Idle courts are taken first.
Players not in the cup keep rotating on the other courts. Players in a match (or the host) enter its score; a knockout
winner moves on by itself. The host ends the cup; its players go back to the end of the line and the courts rejoin the
rotation. The cup has a public bracket page (short names) and is deleted at midnight with the free court.

| Check | Command / procedure | Result | State |
|---|---|---|---|
| Lint + types | `npm run lint`, `npx tsc --noEmit` | 0 errors (1 known warning) | VERIFIED |
| Unit | `npm test` (adds a pairing test) | tournament 15/15, all others pass | VERIFIED |
| Quick cup browser suite | `node tests/qa/freecup.js` | 11/11 (first full run 10/11: 1 real contrast finding) | VERIFIED — evidence/2026-12-14-freecup-final.log |
| Visual + a11y (phone) | host view at 390px with a running cup; axe-core WCAG 2.2 AA on the page body, light and dark | no horizontal scroll; 0 violations after the fix | VERIFIED |
| Regression, clean seed each | quality, qa, messages, tournament, payments, freecourt, model | 9/9, 38/38, 17/17, 12/12, 20/20, 14/14, 19/19 | VERIFIED — evidence/2026-12-14-regress-*.log |

Added after the first run (wave check): CUP-11 a tampered player ID (not in today's line) is refused; CUP-03 now submits
the host's real form twice in parallel and exactly one cup is made (session lock + one-live-cup unique index); CUP-09
runs axe-core in light and dark.

What CUP-01..10 cover: only the host sees or can replay "start" and "end"; odd doubles refused; balanced pairs; the cup
takes the idle court and leaves the rotation; a player outside a match can't score it (UI or replay); the in-match player's
score crowns the champion; the rotation continues on the other court; a new join doesn't return the cup court; ending puts
everyone back in line and refills the court; the public bracket shows short names; the cup isn't listed in the owner's
Tournaments tab or on the venue page; midnight deletes it.

### Findings and fixes

| ID | Severity | Finding | Fix | Regression check |
|---|---|---|---|---|
| F-2026-12-14-2 | Medium (a11y) | The "cup" label on court cards was light-green text on white (axe color-contrast, WCAG 1.4.3). | Now a badge with dark text on lime, fixed colours so dark mode keeps contrast. | CUP-09 (axe light and dark) |
| F-2026-12-14-3 | Low (test harness) | model.js M14 booked a slot "today"; after closing time (run at 22:36 Manila) there are none, and M18 depended on it. | M14 books tomorrow. | model 19/19 |
| F-2026-12-14-1 | Low (test harness) | The QA seed's "confirm booking" click could land before the page was ready, leaving the booking on hold; T-W5 then saw no booking fee. | Seed now checks the booking is confirmed and clicks again if not. | qa.js T-W5 |

Known limits (fixed 2026-12-15, below): a cup player who left stayed in the bracket; a cup on all courts paused the line.

### 2026-12-15 — fixes for those limits

| Change | Check | Result | State |
|---|---|---|---|
| Walkover: an entry whose players have all left loses its undecided matches with no score; in a knockout the opponent moves on (repeats down the bracket). Shown as W/O; counted in round-robin standings and the champion. A decided next match (score or walkover) blocks earlier corrections. | CUP-13; unit test "walkovers" | pass | VERIFIED |
| A cup can't take every court while 4 or more people outside it are waiting (it gets N−1, and the host is told why). Starting a cup refills the courts left to the line. | CUP-12 | pass | VERIFIED |
| Regression on the changed code | `npm test`; freecup, tournament, freecourt suites, clean seed each | tournament unit 16/16; 13/13, 12/12, 14/14 | VERIFIED — evidence/2026-12-15-freecup-walkover.log |

Still a limit: the "leave a court" rule is checked when the cup starts. If the cup took every court (fewer than 4 others
were waiting, or the venue has one free court) and the line grows later, the line waits until the cup ends.

## 2026-12-16 — production release: quick cup

Approved by the owner ("Deploy quick cup").

| Step | What was done | Result | State |
|---|---|---|---|
| Backup | Neon branch `backup-before-quick-cup-2026-12-15` (br-polished-recipe-b32b32gh) from production, right before the migration | Created | VERIFIED |
| Pre-check | Read-only: none of the cup columns or index existed; 1 venue, 1 booking, 0 tournaments | As expected | VERIFIED |
| Migration | The 4 quick-cup statements of db/schema.sql (2 columns on `tournament`, 1 on `tournament_entry`, unique index `tournament_one_live_cup`), one transaction | All succeeded | VERIFIED |
| Schema check | 3 columns and the index present; venue and booking counts unchanged | Matches | VERIFIED |
| Deploy | Vercel production from commit 666a0f1 (`dpl_G3ywNfZmsg73KfWq8ZfYVCk27Qdx`) | READY, aliased to playbook.databridgesol.space | VERIFIED |
| Live checks (no data created) | `/`, `/venues`, a venue page, `/free/<slug>` ("no free court here right now"), `/privacy` (mentions the quick cup) all 200; `/t/ZZZZZZ` 404; `/messages` → login; `/api/cron/freecourt` 401 without the secret | All as expected | VERIFIED |
| Midnight cron ran | Vercel runtime logs | Hobby plan keeps 1 hour of logs; could not check. The page also wipes old days on each visit. | NOT VERIFIED |

Not verified live: starting a cup on production (no free court is switched on there, and live checks create no data).
