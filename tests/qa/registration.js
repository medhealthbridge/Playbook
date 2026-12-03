// Venue registration form: a failed submit keeps everything typed and points at the field to fix;
// prices are accepted the way people write them; the browser stops half-filled rows before sending.
// Run against the app on :3100 and the dev database (see README.md). Needs no seed.
// Cleans up only the venues made by reg-qa@playbook.test.
const { chromium } = require('playwright');
const { B, db, login, signupApi, captureForm, replay, check } = require('./lib');
const { results } = require('./lib');

const EMAIL = 'reg-qa@playbook.test';
const alertText = (body) => ((body.match(/role="alert">([^<]*)</) || [])[1] || '').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"');

(async () => {
  const b = await chromium.launch();
  const wipe = () => db(`DELETE FROM venue WHERE created_by IN (SELECT id FROM "user" WHERE email = $1)`, [EMAIL]);
  await signupApi((await b.newContext()).request, 'Reg QA', EMAIL);
  const u = await login(b, EMAIL);
  if (!u.ok) { console.log('FAIL cannot sign in', u.status); process.exit(1); }
  await wipe();
  const p = u.page;
  const count = async (name) => (await db(`SELECT count(*)::int AS n FROM venue WHERE name = $1`, [name]))[0].n;

  // fill the whole form in the browser; courts: [{name, sport, rate, indoor}]
  const fill = async (venueName, courts) => {
    await p.goto(`${B}/venue/new`, { waitUntil: 'networkidle' });
    await p.fill('#name', venueName);
    await p.selectOption('#province', 'Cebu');
    await p.fill('#area', 'Cebu City');
    await p.fill('#phone', '0917 123 4567');
    await p.fill('#address', '12 Mango Avenue, Cebu City');
    await p.fill('#description', 'Covered courts near the IT park');
    await p.fill('#business_name', 'Reg QA Sports Inc.');
    await p.fill('#business_reg_no', 'DTI-7654321');
    await p.fill('#open_time', '06:00');
    await p.fill('#close_time', '23:00');
    await p.fill('#deposit_percent', '40');
    await p.fill('#free_cancel_hours', '12');
    for (const [i, c] of courts.entries()) {
      await p.fill(`[name=court_name_${i}]`, c.name);
      await p.selectOption(`[name=court_sport_${i}]`, c.sport);
      await p.fill(`[name=court_rate_${i}]`, c.rate);
      await p.selectOption(`[name=court_indoor_${i}]`, c.indoor || 'indoor');
    }
    await p.check('[name=agree]');
    await p.check('[name=agree_privacy]');
  };
  const submit = () => p.click('button:has-text("Submit for review")');

  const NAME = 'RegQA Court Hub';
  await check('T-REG-01', 'A rejected price sends the form back with every field still filled in, the message names the court, and the cursor is on the rate', async () => {
    await fill(NAME, [{ name: 'Pickle One', sport: 'pickleball', rate: 'abc', indoor: 'outdoor' }, { name: 'Hoops Two', sport: 'basketball', rate: '800' }]);
    await submit();
    await p.waitForSelector('.alert-error', { timeout: 20000 });
    const msg = (await p.textContent('.alert-error')) || '';
    const got = await p.evaluate(() => {
      const v = (s) => document.querySelector(s)?.value;
      return { name: v('#name'), province: v('#province'), area: v('#area'), phone: v('#phone'), address: v('#address'), description: v('#description'), biz: v('#business_name'), reg: v('#business_reg_no'),
        open: v('#open_time'), close: v('#close_time'), deposit: v('#deposit_percent'), cancel: v('#free_cancel_hours'),
        c0: [v('[name=court_name_0]'), v('[name=court_sport_0]'), v('[name=court_rate_0]'), v('[name=court_indoor_0]')], c1: [v('[name=court_name_1]'), v('[name=court_sport_1]'), v('[name=court_rate_1]')],
        agree: document.querySelector('[name=agree]').checked, privacy: document.querySelector('[name=agree_privacy]').checked,
        focus: document.activeElement?.getAttribute('name'), invalid: document.querySelector('[name=court_rate_0]').getAttribute('aria-invalid') };
    });
    const ok = msg.includes('Pickle One') && msg.includes('hourly rate') && got.name === NAME && got.province === 'Cebu' && got.area === 'Cebu City' && got.phone === '0917 123 4567'
      && got.address === '12 Mango Avenue, Cebu City' && got.description === 'Covered courts near the IT park' && got.biz === 'Reg QA Sports Inc.' && got.reg === 'DTI-7654321'
      && got.open === '06:00' && got.close === '23:00' && got.deposit === '40' && got.cancel === '12'
      && got.c0.join('|') === 'Pickle One|pickleball|abc|outdoor' && got.c1.join('|') === 'Hoops Two|basketball|800' && got.agree && got.privacy
      && got.focus === 'court_rate_0' && got.invalid === 'true' && (await count(NAME)) === 0;
    return [ok, `msg="${msg}" focus=${got.focus} invalid=${got.invalid} c0=${got.c0.join('|')}`];
  });
  await check('T-REG-02', 'Fixing only the rate and submitting again works: one venue, rates stored as typed ("P500", "₱1,200.50", "500/hr")', async () => {
    await p.fill('[name=court_rate_0]', 'P500');
    await p.fill('[name=court_rate_1]', '₱1,200.50');
    await p.fill('[name=court_name_2]', 'Table Three');
    await p.selectOption('[name=court_sport_2]', 'billiards');
    await p.fill('[name=court_rate_2]', '500/hr');
    await Promise.all([p.waitForURL(/\/venue\/[0-9a-f-]{36}/, { timeout: 30000 }), submit()]);
    const rows = await db(`SELECT r.name, r.hourly_rate_cents FROM resource r JOIN venue v ON v.id = r.venue_id WHERE v.name = $1 ORDER BY r.sort`, [NAME]);
    const rates = rows.map((r) => `${r.name}=${r.hourly_rate_cents}`).join(', ');
    return [(await count(NAME)) === 1 && rates === 'Pickle One=50000, Hoops Two=120050, Table Three=50000', `venues ${await count(NAME)}; ${rates}`];
  });
  await check('T-REG-03', 'The browser stops a named row with no sport or rate before anything is sent', async () => {
    await p.goto(`${B}/venue/new`, { waitUntil: 'networkidle' });
    await p.fill('[name=court_name_1]', 'Half filled');
    const state = await p.evaluate(() => ({ sport: document.querySelector('[name=court_sport_1]').required, rate: document.querySelector('[name=court_rate_1]').required, row3: document.querySelector('[name=court_rate_2]').required }));
    await p.fill('[name=court_name_1]', '');
    const cleared = await p.evaluate(() => document.querySelector('[name=court_rate_1]').required);
    return [state.sport && state.rate && !state.row3 && !cleared, `named row required: sport=${state.sport} rate=${state.rate}; empty row required: ${state.row3}; after clearing the name: ${cleared}`];
  });

  // server side, past the browser's own checks
  await p.goto(`${B}/venue/new`);
  const fields = await captureForm(p, p.locator('form:has(#name)'));
  const good = { name: 'RegQA Server', country: 'PH', province: 'Cebu', area: 'Cebu City', address: '12 Mango Avenue, Cebu City', phone: '0917 123 4567', business_name: 'Reg QA Sports Inc.', business_reg_no: 'DTI-7654321',
    open_time: '07:00', close_time: '22:00', deposit_percent: '50', free_cancel_hours: '24', court_name_0: 'Court A', court_sport_0: 'pickleball', court_rate_0: '500', court_indoor_0: 'indoor', agree: 'on', agree_privacy: 'on' };
  const post = (over) => replay(p, `${B}/venue/new`, fields, { ...good, ...over });
  await check('T-REG-04', 'Server refuses rates "0", "-5", "abc" and a row with a sport or price but no name; the answer carries the typed values; nothing is saved', async () => {
    const cases = [['rate 0', { court_rate_0: '0' }, 'hourly rate'], ['rate -5', { court_rate_0: '-5' }, 'hourly rate'], ['rate abc', { court_rate_0: 'abc' }, 'hourly rate'],
      ['row 2 has a sport but no name', { court_sport_1: 'tennis' }, 'Row 2'], ['row 3 has a price but no name', { court_rate_2: '300' }, 'Row 3']];
    const out = []; let ok = true;
    for (const [label, over, expect] of cases) {
      const r = await post({ name: 'RegQA Server', ...over });
      const msg = alertText(r.body);
      const echoed = r.body.includes('Reg QA Sports Inc.') && r.body.includes('12 Mango Avenue');
      if (!msg.includes(expect) || !echoed || (await count('RegQA Server')) !== 0 || r.location.includes('/venue/')) ok = false;
      out.push(`${label}: "${msg.slice(0, 70)}" echoed=${echoed}`);
    }
    return [ok, out.join(' | ')];
  });
  await check('T-REG-05', 'Server accepts ordinary price spellings and saves the right amount', async () => {
    const cases = [['500', 50000], ['₱1,200.50', 120050], ['P 750', 75000], ['Php 600', 60000], ['1 500', 150000], ['500/hr', 50000], ['₱ 2,000 per hour', 200000]];
    const out = []; let ok = true;
    for (const [rate, cents] of cases) {
      const name = `RegQA Rate ${out.length}`;
      const r = await post({ name, court_rate_0: rate });
      const got = (await db(`SELECT r.hourly_rate_cents AS c FROM resource r JOIN venue v ON v.id = r.venue_id WHERE v.name = $1`, [name]))[0]?.c;
      if (!r.location.includes('/venue/') || got !== cents) ok = false;
      out.push(`"${rate}"->${got}`);
    }
    return [ok, out.join(' ')];
  });

  await wipe();
  await b.close();
  const pass = results.filter((r) => r.pass).length;
  console.log(`\nSUMMARY ${pass} pass / ${results.length}`);
  process.exit(pass === results.length ? 0 : 1);
})();
