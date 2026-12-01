// Removes the QA fixtures: every user whose email ends in @playbook.test, and the venues they created
// (bookings, courts, members and the rest go with the venue). Nothing else is touched.
//
//   node tests/qa/cleanup.js --confirm-dev
//
// Point .env.local at the Neon `dev` branch, never at `main` (production). The flag is there so this
// cannot be run by accident; the database endpoint is printed first so you can see where it will act.
const { db, pool, env } = require('./lib');

(async () => {
  const host = new URL(env.DATABASE_URL.replace(/^"|"$/g, '')).hostname.split('.')[0].replace('-pooler', '');
  console.log(`database endpoint: ${host}`);
  if (!process.argv.includes('--confirm-dev')) { console.log('Add --confirm-dev to run (dev database only).'); process.exit(2); }
  const users = await db(`SELECT id FROM "user" WHERE email LIKE '%@playbook.test'`);
  const ids = users.map((u) => u.id);
  if (!ids.length) { console.log('no QA users found, nothing to remove'); await pool.end(); return; }
  const venues = await db(`DELETE FROM venue WHERE created_by = ANY($1) RETURNING id`, [ids]);
  const gone = await db(`DELETE FROM "user" WHERE id = ANY($1) RETURNING id`, [ids]);
  console.log(`removed ${venues.length} venue(s) and ${gone.length} QA user(s)`);
  await pool.end();
})();
