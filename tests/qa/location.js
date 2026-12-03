// Locations: nationwide Philippines (province + city), server-side checks, search by place.
// Run against the app on :3100 and the dev database (see README.md). Needs no seed.
// Cleans up only the venues made by loc-qa@playbook.test.
const { chromium } = require('playwright');
const { B, db, login, signupApi, captureForm, replay, check, results } = require('./lib');

const EMAIL = 'loc-qa@playbook.test';
const NCR = ['Caloocan', 'Las Piñas', 'Makati', 'Malabon', 'Mandaluyong', 'Manila', 'Marikina', 'Muntinlupa', 'Navotas', 'Parañaque', 'Pasay', 'Pasig', 'Pateros', 'Quezon City', 'San Juan', 'Taguig', 'Valenzuela'];

const form = (over = {}) => ({
  name: 'LocQA Court', country: 'PH', province: 'Cebu', area: 'cebu city', address: '1 Test Street, Cebu', phone: '0917 123 4567',
  business_name: 'LocQA Inc.', business_reg_no: 'DTI-1234567', open_time: '07:00', close_time: '22:00', deposit_percent: '50', free_cancel_hours: '24',
  court_name_0: 'LocQA Court 1', court_sport_0: 'pickleball', court_rate_0: '500', court_indoor_0: 'indoor', agree: 'on', agree_privacy: 'on', ...over,
});

(async () => {
  const b = await chromium.launch();
  const wipe = () => db(`DELETE FROM venue WHERE created_by IN (SELECT id FROM "user" WHERE email = $1)`, [EMAIL]);
  await signupApi((await b.newContext()).request, 'Loc QA', EMAIL);
  const u = await login(b, EMAIL);
  if (!u.ok) { console.log('FAIL cannot sign in', u.status); process.exit(1); }
  await wipe();
  await u.page.goto(`${B}/venue/new`);
  const fields = await captureForm(u.page, u.page.locator('form:has(#name)'));
  const post = (over) => replay(u.page, `${B}/venue/new`, fields, form(over));
  const venue = async (name) => (await db(`SELECT area, province, country, place, status FROM venue WHERE name = $1`, [name]))[0];
  // the form answers an error with the page itself, the message in its alert
  const errorOf = (r) => ((r.body.match(/role="alert">([^<]*)</) || [])[1] || '').replace(/&#x27;|&#39;/g, "'");

  await check('T-LOC-01', 'Cebu venue: city typed in lower case is stored in its proper spelling, with a place label', async () => {
    const r = await post({ name: 'LocQA Cebu Court' });
    const v = await venue('LocQA Cebu Court');
    return [r.location.includes('/venue/') && v?.area === 'Cebu City' && v.province === 'Cebu' && v.country === 'PH' && v.place === 'Cebu City, Cebu', `${r.status} ${r.location.slice(0, 40)} -> ${JSON.stringify(v)}`];
  });
  await check('T-LOC-02', 'A town that is not on the suggestion list can still be typed', async () => {
    const r = await post({ name: 'LocQA Town Court', area: 'Poblacion Newtown' });
    const v = await venue('LocQA Town Court');
    return [r.location.includes('/venue/') && v?.place === 'Poblacion Newtown, Cebu', JSON.stringify(v)];
  });
  await check('T-LOC-03', 'Metro Manila is a fixed list: Pasig accepted (any case), a Cebu city under Metro Manila refused', async () => {
    const bad = await post({ name: 'LocQA NCR Bad', province: 'Metro Manila', area: 'Cebu City' });
    const good = await post({ name: 'LocQA Pasig Court', province: 'Metro Manila', area: 'pasig' });
    const v = await venue('LocQA Pasig Court');
    return [!!errorOf(bad) && !(await venue('LocQA NCR Bad')) && v?.place === 'Pasig, Metro Manila', `bad="${errorOf(bad)}" good=${JSON.stringify(v)}`];
  });
  await check('T-LOC-04', 'Server refuses a bad province, country, empty or script-like city, too-short and too-long city; nothing is saved', async () => {
    const cases = [
      ['province Atlantis', { province: 'Atlantis' }],
      ['country US (not open)', { country: 'US' }],
      ['country empty falls back to PH but province empty is refused', { province: '' }],
      ['script city', { area: '<script>alert(1)</script>' }],
      ['one-letter city', { area: 'A' }],
      ['61-letter city', { area: 'x'.repeat(61) }],
    ];
    const out = [];
    let ok = true;
    for (const [label, over] of cases) {
      const name = `LocQA reject ${out.length}`;
      const r = await post({ name, ...over });
      const saved = !!(await venue(name));
      if (!errorOf(r) || saved) ok = false;
      out.push(`${label}: ${errorOf(r) || 'NO ERROR'}${saved ? ' SAVED!' : ''}`);
    }
    return [ok, out.join(' | ')];
  });
  await check('T-LOC-05', 'Every Metro Manila city and a spread of provinces round-trip through the data file', async () => {
    const fs = require('fs'); const places = JSON.parse(fs.readFileSync('/home/user/Playbook/src/lib/geo/ph-places.json', 'utf8'));
    const names = Object.keys(places);
    const ok = names.length === 83 && JSON.stringify(places['Metro Manila']) === JSON.stringify(NCR) && places['Cebu'].includes('Cebu City') && places['Cebu'].includes('Lapu-Lapu City') && places['Davao del Sur'].includes('Davao City') && places['Benguet'].includes('Baguio City');
    return [ok, `${names.length} provinces, ${Object.values(places).reduce((n, c) => n + c.length, 0)} cities; Cebu has Cebu City and Lapu-Lapu City, Davao del Sur has Davao City`];
  });

  // publish the accepted venues so the public pages list them
  await db(`UPDATE venue SET status='active', approved_at=now() WHERE created_by IN (SELECT id FROM "user" WHERE email=$1)`, [EMAIL]);
  const html = async (q) => (await (await u.ctx.request.get(`${B}/venues?${q}`)).text());
  await check('T-LOC-06', 'Search by place on /venues: by city, by province, by venue name; wildcards are literal; unknown place shows a clear empty state', async () => {
    const cebu = await html('where=cebu'), pasig = await html('where=Pasig'), named = await html('where=LocQA'), wild = await html('where=%25'), none = await html('where=zzzzqq');
    const has = (h, n) => h.includes(n);
    const ok = has(cebu, 'LocQA Cebu Court') && has(cebu, 'LocQA Town Court') && !has(cebu, 'LocQA Pasig Court')
      && has(pasig, 'LocQA Pasig Court') && !has(pasig, 'LocQA Cebu Court')
      && has(named, 'LocQA Cebu Court') && has(named, 'LocQA Pasig Court')
      && !has(wild, 'LocQA') && has(none, 'No venues in zzzzqq');
    return [ok, `cebu:${has(cebu, 'LocQA Cebu Court')}/${has(cebu, 'LocQA Pasig Court')} pasig:${has(pasig, 'LocQA Pasig Court')} named:${has(named, 'LocQA Pasig Court')} %:${has(wild, 'LocQA')} none:${has(none, 'No venues in zzzzqq')}`];
  });
  await check('T-LOC-07', 'Public venues API carries area, province and the place label', async () => {
    const j = await (await u.ctx.request.get(`${B}/api/venues/public`)).json();
    const v = j.venues.find((x) => x.name === 'LocQA Cebu Court');
    return [v?.area === 'Cebu City' && v.province === 'Cebu' && v.place === 'Cebu City, Cebu', JSON.stringify(v && { area: v.area, province: v.province, place: v.place })];
  });
  await check('T-LOC-08', 'No venue is left without a province or place after the migration', async () => {
    const r = await db(`SELECT count(*)::int AS n FROM venue WHERE province IS NULL OR place IS NULL`);
    return [r[0].n === 0, `${r[0].n} venue(s) missing a province or place`];
  });

  // the real form in a browser
  await check('T-LOC-09', 'Venue form: province list, Metro Manila becomes a city list, other provinces suggest their cities', async () => {
    await u.page.goto(`${B}/venue/new`);
    const provinces = await u.page.locator('#province option').count();
    await u.page.selectOption('#province', 'Metro Manila');
    const ncr = await u.page.locator('select#area option').allTextContents();
    await u.page.selectOption('#province', 'Benguet');
    const sug = await u.page.locator('datalist option').evaluateAll((o) => o.map((x) => x.value));
    const enabled = await u.page.locator('#area').isEnabled();
    return [provinces === 84 && ncr.length === 18 && sug.includes('Baguio City') && enabled, `provinces ${provinces - 1}, Metro Manila options ${ncr.length - 1}, Benguet suggestions ${sug.length} (Baguio City: ${sug.includes('Baguio City')})`];
  });
  await check('T-LOC-10', 'Homepage search passes "Where" to the venues page', async () => {
    await u.page.goto(`${B}/`);
    await u.page.fill('#hs-where', 'Cebu');
    await Promise.all([u.page.waitForURL(/\/venues\?/), u.page.click('.search-card button[type=submit]')]);
    const url = new URL(u.page.url());
    return [url.pathname === '/venues' && url.searchParams.get('where') === 'Cebu', url.pathname + url.search];
  });
  await check('T-LOC-11', 'Pages no longer say Metro Manila only', async () => {
    const home = await (await u.ctx.request.get(`${B}/`)).text();
    return [!/across Metro Manila|in Metro Manila\./.test(home) && /Philippines/.test(home), `mentions Philippines: ${/Philippines/.test(home)}`];
  });

  await wipe();
  await b.close();
  const pass = results.filter((r) => r.pass).length;
  console.log(`\nSUMMARY ${pass} pass / ${results.length}`);
  process.exit(pass === results.length ? 0 : 1);
})();
