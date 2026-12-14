# QA suite (end-to-end, against a running server)

Covers auth, role permissions, tenant isolation, privilege escalation (forged
server-action posts with tampered ids), booking workflows, validation and
phone-width layout. Every check asserts on database state and the server's
answer, not on what the UI hides.

1. Start the app on port 3100 with `.env.local` (dev database), logging to a file:
   `npm run build && npx next start -p 3100 > server.log 2>&1 &`
2. Seed two QA venues and one user per role (`*@playbook.test`):
   `node tests/qa/seed.js` (writes `seed.json`)
3. Run: `node tests/qa/quality.js` (hold limits, webhooks, headers), then `QA_SERVER_LOG=server.log node tests/qa/qa.js`
   (qa.js changes player2's password in its reset test, so run quality.js first or re-seed).
4. Clean up QA data afterwards: `node tests/qa/cleanup.js --confirm-dev` (only `@playbook.test` users and their venues, dev database only).
   Also run `node tests/qa/location.js` (locations: provinces, cities, search; needs no seed).
   Then `node tests/qa/model.js`, `node tests/qa/registration.js`, `node tests/qa/payments.js` (free play, groups, QR receipts,
   statements, credit) and `node tests/qa/messages.js` ("Ask the venue": bot answers, quick answers, conversations, isolation,
   blocking, limits) and `node tests/qa/tournament.js` (named brackets, knockout with byes, round robin, scores and
   corrections, public bracket page, permissions) and `node tests/qa/freecourt.js` (free court: no-sign-up queue, host
   and QR hand-off, Done with optional score, time-up, midnight wipe) and `node tests/qa/freecup.js` (quick cup from the free-court line: host only, idle courts,
   balanced pairs, players score their own match, rotation continues, end and midnight wipe). Re-seed before running a suite a second time: they assume fresh fixtures.

`PLATFORM_ADMIN_EMAILS` must include `admin-test@playbook.test`: the seed checks that an unconfirmed
form sign-up of a listed address does **not** become admin (T-AUTH-ADMIN-01), then promotes it directly.
Point `.env.local` at the Neon `dev` branch, never at `main` (production).
