// End-to-end checks for the payments batch: free play (₱0 courts, free days, first-N-free open play),
// open-play groups with a check-in pass, pay-by-QR receipts, monthly statements that never bill twice,
// and pay-first credit. Run after seed.js (and after model.js if you run both), against the dev database only.
// Uses venue "Alpha Pickle" (owner/manager/facilitator from the seed) and new @playbook.test players.
const path = require('path');
const { chromium } = require('playwright');
const sharp = require(path.join('/home/user/Playbook', 'node_modules/sharp'));
const { B, db, pool, env, login, signupApi, captureForm, replay, check, results, until } = require('./lib');

const done = (u) => /[?&](ok|error)=/.test(String(u));
(async () => {
  const b = await chromium.launch();
  const [V] = await db("SELECT id, slug FROM venue WHERE name='Alpha Pickle'");
  const courts = await db('SELECT id, name FROM resource WHERE venue_id=$1 ORDER BY sort', [V.id]);
  const day = async (n) => (await db(`SELECT to_char((now() AT TIME ZONE 'Asia/Manila')::date + $1::int,'YYYY-MM-DD') d`, [n]))[0].d;
  const [today, D2, D3, D4] = [await day(0), await day(2), await day(3), await day(4)];
  const [{ t: T0 }] = await db("SELECT now()::text AS t");
  await db(`UPDATE platform_setting SET value='{"open_play":{"mode":"fixed","value":3000,"min_cents":0},"court":{"mode":"percent","value":20,"min_cents":0},"staff_bookings":true}' WHERE key='cut'`);
  await db(`UPDATE platform_setting SET value='{"manual_instructions":"GCash 0917 000 0000","due_days":7,"auto_pause":true,"period":"weekly","prepaid_after_late":0}' WHERE key='billing'`);
  await db("UPDATE venue SET billing_mode='standard', billing_mode_at=NULL, billing_mode_reason=NULL WHERE id=$1", [V.id]);
  await db("UPDATE invoice SET status='paid', paid_at=now(), paid_via='qa-reset' WHERE venue_id=$1 AND status='open'", [V.id]);

  const c0 = await b.newContext();
  const P = ['ana', 'ben', 'cy', 'dee', 'eve', 'fay'].map((k) => ({ key: k, name: `${k[0].toUpperCase()}${k.slice(1)} Pay`, email: `pay-${k}-qa@playbook.test` }));
  for (const p of P) { for (let t = 0; t < 6; t++) { const r = await signupApi(c0.request, p.name, p.email); if (r.status !== 429) break; await new Promise((z) => setTimeout(z, 4000)); } }
  const u = {};
  for (const p of P) u[p.key] = await login(b, p.email);
  const owner = await login(b, 'ownera-qa@playbook.test');
  const manager = await login(b, 'managera-qa@playbook.test');
  const staff = await login(b, 'staffa-qa@playbook.test');
  const admin = await login(b, 'admin-test@playbook.test');
  const act = async (page, url, fn) => { if (url) await page.goto(url); await fn(page); await page.waitForURL(done, { timeout: 30000 }); return decodeURIComponent(page.url()); };
  const hold = async (page, court, date) => {
    await page.goto(`${B}/venues/${V.slug}?court=${court}&date=${date}&sport=pickleball`);
    await page.click('.slot-btn >> nth=0'); await page.waitForURL(/\/bookings\//, { timeout: 30000 });
    return page.url().split('?')[0].split('/').pop();
  };
  const booking = async (id) => (await db('SELECT status, price_cents, paid_cents, payment_status, pay_method, platform_fee_cents, hold_expires_at, (hold_expires_at - now()) > interval \'60 minutes\' AS long_hold, (hold_expires_at - now()) < interval \'31 minutes\' AS short_hold FROM booking WHERE id=$1', [id]))[0];
  const qrPng = await sharp({ create: { width: 320, height: 320, channels: 3, background: '#ffffff' } }).composite([{ input: Buffer.from('<svg width="320" height="320"><rect x="20" y="20" width="90" height="90"/><rect x="210" y="20" width="90" height="90"/><rect x="20" y="210" width="90" height="90"/></svg>') }]).png().toBuffer();
  const receiptJpg = await sharp({ create: { width: 600, height: 1200, channels: 3, background: '#e8f5e9' } }).withMetadata({ exif: { IFD0: { Make: 'QA-Phone', Artist: 'secret-location' } } }).jpeg().toBuffer();
  const file = (name, mimeType, buffer) => ({ name, mimeType, buffer });

  // ---------------------------------------------------------------- free play
  await check('PAY-01', 'Free day: a booking on that day is ₱0, confirms without payment, and carries no Playbook cut', async () => {
    await act(owner.page, `${B}/venue/${V.id}?tab=courts`, async (p) => { await p.fill('#fd-date', D2); await p.fill('#fd-note', 'Free for today'); await p.check('form:has(#fd-date) input[name=courts] >> nth=0'); await p.click('button:has-text("Make it free")'); });
    const id = await hold(u.ana.page, courts[0].id, D2);
    const before = await booking(id);
    await u.ana.page.click('button:has-text("Confirm free booking")'); await u.ana.page.waitForURL(done);
    const bk = await booking(id);
    return [before.price_cents === 0 && bk.status === 'confirmed' && bk.pay_method === 'free' && bk.platform_fee_cents === 0 && bk.payment_status === 'paid', JSON.stringify({ price: before.price_cents, ...bk, hold_expires_at: undefined })];
  });
  await check('PAY-02', 'A court with a ₱0 rate is free to book and carries no cut; a priced court the same day is not free', async () => {
    await act(owner.page, `${B}/venue/${V.id}?tab=courts`, async (p) => { await p.fill(`input[aria-label="${courts[1].name} hourly rate"]`, '0'); await p.click(`form:has(input[aria-label="${courts[1].name} hourly rate"]) button`); });
    const id = await hold(u.ben.page, courts[1].id, D4);
    await u.ben.page.click('button:has-text("Confirm free booking")'); await u.ben.page.waitForURL(done);
    const bk = await booking(id);
    await act(owner.page, `${B}/venue/${V.id}?tab=courts`, async (p) => { await p.fill(`input[aria-label="${courts[1].name} hourly rate"]`, '500'); await p.click(`form:has(input[aria-label="${courts[1].name} hourly rate"]) button`); });
    const paid = await hold(u.fay.page, courts[0].id, D4);
    const pb = await booking(paid);
    await u.fay.page.click('button:has-text("Cancel booking")'); await u.fay.page.waitForURL(done).catch(() => {});
    return [bk.price_cents === 0 && bk.status === 'confirmed' && bk.platform_fee_cents === 0 && pb.price_cents > 0, `free court ${JSON.stringify({ price: bk.price_cents, fee: bk.platform_fee_cents, status: bk.status })}; priced court price=${pb.price_cents}`];
  });

  // ---------------------------------------------------------------- open play: first N free, groups, capacity
  const made = await act(owner.page, `${B}/venue/${V.id}?tab=openplay`, async (p) => {
    await p.fill('#op-title', 'Pay QA open play'); await p.fill('#op-date', D3); await p.fill('#op-fee', '250'); await p.fill('#op-max', '7');
    await p.check('input[name=free_first]'); await p.fill('#op-free', '2'); await p.click('button:has-text("Create session")');
  });
  const sid = made.split('?')[0].split('/').pop();
  const [S] = await db('SELECT id, code, free_slots, max_players FROM open_play_session WHERE id=$1', [sid]);
  const playUrl = `${B}/play/${S.code}`;
  const consoleUrl = `${B}/venue/${V.id}/openplay/${sid}`;
  const rows = async () => db('SELECT id, name, user_id, leader_id, fee_cents, status, paid_cents, pay_method, platform_fee_cents, checkin_code, checkin_token FROM open_play_player WHERE session_id=$1 ORDER BY created_at', [sid]);
  const join = async (pg, friends) => act(pg, playUrl, async (p) => {
    if (await p.locator('#skill').count()) await p.selectOption('#skill', 'intermediate');
    if (friends.length) { await p.click('summary:has-text("Bringing friends")'); for (let i = 0; i < friends.length; i++) await p.fill(`#fn-${i}`, friends[i]); }
    await p.check('input[name=consent]'); await p.click('button:has-text("Join the queue")');
  });

  await check('PAY-03', 'Group join: one account registers two friends; the first 2 players are free, the third pays; one check-in pass for the group', async () => {
    const m = await join(u.ana.page, ['Ana Fone', 'Ana Ftwo']);
    const r = await rows();
    const lead = r.find((x) => x.name === 'Ana Pay');
    const f1 = r.find((x) => x.name === 'Ana Fone'); const f2 = r.find((x) => x.name === 'Ana Ftwo');
    const pass = await u.ana.page.locator('.pass-qr svg').count();
    const ok = S.free_slots === 2 && lead && f1 && f2 && f1.leader_id === lead.id && f2.leader_id === lead.id && !f1.user_id
      && lead.fee_cents === 0 && f1.fee_cents === 0 && f2.fee_cents === 25000 && /^[A-Z2-9]{6}$/.test(lead.checkin_code || '') && (lead.checkin_token || '').length >= 20 && !f1.checkin_code && pass === 1;
    return [ok, `${/ok=/.test(m) ? 'joined' : m} fees=${[lead?.fee_cents, f1?.fee_cents, f2?.fee_cents]} code=${lead?.checkin_code} pass-svg=${pass}`];
  });
  await check('PAY-04', 'A group bigger than the spots left is refused whole (nothing saved); a smaller one fits', async () => {
    const big = await join(u.ben.page, ['Ben Fa', 'Ben Fb', 'Ben Fc', 'Ben Fd', 'Ben Fe']);
    const n1 = (await rows()).filter((x) => x.name.startsWith('Ben')).length;
    const small = await join(u.ben.page, ['Ben Fa']);
    const n2 = (await rows()).filter((x) => x.name.startsWith('Ben')).length;
    return [/Only 4 spots left/.test(big) && n1 === 0 && /ok=/.test(small) && n2 === 2, `big: "${(big.split('error=')[1] || big).slice(0, 60)}" rows=${n1}; small rows=${n2}`];
  });
  await check('PAY-05', 'Race: three players grab the last spot at the same moment; exactly one gets it, never over the limit', async () => {
    // 5 of 7 used. Fill one more normally so one spot is left, then race three joins.
    await join(u.cy.page, []);
    await u.dee.page.goto(playUrl);
    const fields = await captureForm(u.dee.page, u.dee.page.locator('form:has(button:has-text("Join the queue"))'));
    const fx = fields.map(([k, v]) => [k, k === 'skill' ? 'intermediate' : v]).concat([['consent', 'on']]);
    await u.eve.page.goto(playUrl); await u.fay.page.goto(playUrl);
    await Promise.all([u.dee, u.eve, u.fay].map((x) => replay(x.page, playUrl, fx)));
    const active = (await rows()).filter((x) => x.status !== 'left');
    const racers = active.filter((x) => ['Dee Pay', 'Eve Pay', 'Fay Pay'].includes(x.name)).length;
    return [active.length === S.max_players && racers === 1, `active=${active.length}/${S.max_players}, racers in=${racers}`];
  });

  // ---------------------------------------------------------------- check-in pass
  const r0 = await rows();
  const ana = r0.find((x) => x.name === 'Ana Pay'); const ben = r0.find((x) => x.name === 'Ben Pay');
  await check('PAY-06', 'The pass page is for venue staff only: another player and another venue\'s owner get 404', async () => {
    const a = await u.ben.page.goto(`${B}/checkin/${ana.checkin_token}`);
    const o = await (await login(b, 'ownerb-qa@playbook.test')).page.goto(`${B}/checkin/${ana.checkin_token}`);
    const s = await staff.page.goto(`${B}/checkin/${ana.checkin_token}`);
    const names = await staff.page.locator('.group-row').count();
    return [a.status() === 404 && o.status() === 404 && s.status() === 200 && names === 3, `player ${a.status()}, other owner ${o.status()}, facilitator ${s.status()} rows=${names}`];
  });
  await check('PAY-07', 'Facilitator checks in the whole group from the pass: short cash refused; full cash puts all 3 in the queue; cut only on the paying player', async () => {
    const short = await act(staff.page, `${B}/checkin/${ana.checkin_token}`, async (p) => { await p.fill('#paid', '100'); await p.click('button:has-text("Check in and add")'); });
    const mid = (await rows()).filter((x) => x.leader_id === ana.id || x.id === ana.id);
    const ok1 = /error=/.test(short) && mid.every((x) => x.status === 'registered');
    await act(staff.page, `${B}/checkin/${ana.checkin_token}`, async (p) => { await p.fill('#paid', '250'); await p.click('button:has-text("Check in and add")'); });
    const g = (await rows()).filter((x) => x.leader_id === ana.id || x.id === ana.id);
    const fees = g.map((x) => x.platform_fee_cents).sort((a, z) => a - z).join(',');
    const methods = g.map((x) => x.pay_method).sort().join(',');
    return [ok1 && g.every((x) => x.status === 'waiting') && fees === '0,0,3000' && methods === 'cash,free,free', `short refused=${ok1}; statuses=${g.map((x) => x.status)} cuts=${fees} methods=${methods}`];
  });
  await check('PAY-08', 'Facilitator types the 6-letter code on the console and lands on that group\'s pass', async () => {
    await staff.page.goto(consoleUrl); await staff.page.fill('#pass_code', ben.checkin_code.toLowerCase()); await staff.page.click('button:has-text("Open pass")');
    await staff.page.waitForURL(/\/checkin\//, { timeout: 15000 });
    return [staff.page.url().includes(ben.checkin_token), staff.page.url().replace(B, '').slice(0, 60)];
  });
  await check('PAY-09', 'The leader puts a friend on a break; another player replaying the same button cannot move that friend', async () => {
    const f2 = (await rows()).find((x) => x.name === 'Ana Ftwo');
    await act(u.ana.page, playUrl, async (p) => { await p.click('li.group-row:has-text("Ana Ftwo") button:has-text("Break")'); }).catch(() => {});
    await until(async () => (await rows()).find((x) => x.id === f2.id).status === 'resting', 8000);
    const s1 = (await rows()).find((x) => x.id === f2.id).status;
    await u.ana.page.goto(playUrl);
    const fields = await captureForm(u.ana.page, u.ana.page.locator('li.group-row:has-text("Ana Ftwo") form:has(button:has-text("Back in"))'));
    await u.cy.page.goto(playUrl);
    await replay(u.cy.page, playUrl, fields);
    const s2 = (await rows()).find((x) => x.id === f2.id).status;
    return [s1 === 'resting' && s2 === 'resting', `after leader: ${s1}; after another player's replay of "Back in": ${s2}`];
  });

  // ---------------------------------------------------------------- pay by QR
  await check('PAY-10', 'Manager uploads the venue QR (re-encoded as PNG) and turns QR payments on; the QR is served publicly while on', async () => {
    await act(manager.page, `${B}/venue/${V.id}?tab=payments`, async (p) => {
      await p.setInputFiles('#qr', file('qr.png', 'image/png', qrPng)); await p.fill('#qr-label', 'GCash · Olive A. · 0917 ••• 4567'); await p.check('input[name=enabled]'); await p.click('button:has-text("Save QR payments")');
    });
    const anon = await c0.request.get(`${B}/api/venue/${V.id}/qr`);
    const body = await anon.body();
    const [v] = await db('SELECT qr_pay_enabled, qr_pay_mime, length(qr_pay_image) AS n FROM venue WHERE id=$1', [V.id]);
    return [v.qr_pay_enabled && v.qr_pay_mime === 'image/png' && anon.status() === 200 && body.subarray(1, 4).toString() === 'PNG', `enabled=${v.qr_pay_enabled} stored=${v.n}B public=${anon.status()} ${anon.headers()['content-type']}`];
  });
  let qrBooking;
  await check('PAY-11', 'A fake image (text renamed .png) is refused; a real receipt is accepted, the hold is stretched, and EXIF is stripped', async () => {
    qrBooking = await hold(u.cy.page, courts[0].id, D3);
    const send = (buf, name, mime) => act(u.cy.page, `${B}/bookings/${qrBooking}`, async (p) => {
      await p.click('summary:has-text("venue\'s QR")'); await p.fill('#amount', '500'); await p.fill('#reference', 'QA-REF-1');
      await p.setInputFiles('#receipt', file(name, mime, buf)); await p.click('button:has-text("Send receipt")');
    });
    const fake = await send(Buffer.from('this is not an image at all, just text pretending'), 'receipt.png', 'image/png');
    const real = await send(receiptJpg, 'receipt.jpg', 'image/jpeg');
    const [r] = await db('SELECT id, status, amount_cents, mime, image FROM payment_receipt WHERE booking_id=$1', [qrBooking]);
    const meta = r ? await sharp(r.image).metadata() : {};
    const bk = await booking(qrBooking);
    return [/JPG, PNG or WebP|couldn.t be read/.test(fake) && /ok=/.test(real) && r?.status === 'pending' && !meta.exif && bk.status === 'held' && bk.long_hold,
      `fake: "${(fake.split('error=')[1] || 'accepted?').slice(0, 50)}"; real: ${r?.status} ${r?.amount_cents} exif=${!!meta.exif}; hold>60min=${bk.long_hold}`];
  });
  await check('PAY-12', 'Receipt screenshot is private: uploader and venue owner see it; another player and a signed-out visitor get 404', async () => {
    const [r] = await db('SELECT id FROM payment_receipt WHERE booking_id=$1', [qrBooking]);
    const st = async (ctx) => (await ctx.request.get(`${B}/api/receipt/${r.id}`)).status();
    const s = [await st(u.cy.page.context()), await st(owner.page.context()), await st(u.ben.page.context()), await st(c0)];
    return [s.join(',') === '200,200,404,404', `uploader,owner,other player,anonymous = ${s}`];
  });
  await check('PAY-13', 'A facilitator cannot approve a receipt (even by replaying the form); the manager approves and the booking is confirmed by QR with the normal cut', async () => {
    await manager.page.goto(`${B}/venue/${V.id}?tab=payments`);
    const [r] = await db('SELECT id FROM payment_receipt WHERE booking_id=$1', [qrBooking]);
    const fields = await captureForm(manager.page, manager.page.locator(`form:has(input[name=id][value="${r.id}"]):has(button:has-text("Approve"))`));
    await staff.page.goto(`${B}/venue/${V.id}`);
    await replay(staff.page, `${B}/venue/${V.id}?tab=payments`, fields);
    const after = (await db('SELECT status FROM payment_receipt WHERE id=$1', [r.id]))[0].status;
    await act(manager.page, `${B}/venue/${V.id}?tab=payments`, async (p) => { await p.click(`tr:has-text("Cy Pay") button:has-text("Approve")`); });
    const bk = await booking(qrBooking);
    return [after === 'pending' && bk.status === 'confirmed' && bk.pay_method === 'qr' && bk.paid_cents === 50000 && bk.platform_fee_cents === Math.round(bk.price_cents * 0.2),
      `after facilitator replay: ${after}; booking ${bk.status} ${bk.pay_method} paid=${bk.paid_cents} price=${bk.price_cents} cut=${bk.platform_fee_cents}`];
  });
  await check('PAY-14', 'Rejecting a receipt needs a reason; the player sees it and gets 30 more minutes to pay another way', async () => {
    const id = await hold(u.dee.page, courts[1].id, D3);
    await act(u.dee.page, `${B}/bookings/${id}`, async (p) => { await p.click('summary:has-text("venue\'s QR")'); await p.fill('#amount', '400'); await p.setInputFiles('#receipt', file('r.jpg', 'image/jpeg', receiptJpg)); await p.click('button:has-text("Send receipt")'); });
    const noReason = await act(owner.page, `${B}/venue/${V.id}?tab=payments`, async (p) => { await p.click(`tr:has-text("Dee Pay") button:has-text("Reject")`); });
    await act(owner.page, `${B}/venue/${V.id}?tab=payments`, async (p) => { await p.fill(`tr:has-text("Dee Pay") input[name=reason]`, 'Amount does not match'); await p.click(`tr:has-text("Dee Pay") button:has-text("Reject")`); });
    const [r] = await db('SELECT status, reason FROM payment_receipt WHERE booking_id=$1', [id]);
    const bk = await booking(id);
    await u.dee.page.goto(`${B}/bookings/${id}`);
    const shown = await u.dee.page.locator('.alert-error:has-text("Amount does not match")').count();
    return [/error=/.test(noReason) && r.status === 'rejected' && bk.status === 'held' && bk.short_hold && shown === 1, `no reason refused=${/error=/.test(noReason)}; ${r.status} "${r.reason}"; booking ${bk.status} short hold=${bk.short_hold}; shown=${shown}`];
  });
  await check('PAY-15', 'Open play by QR: the group leader uploads one receipt for the group; on approval every friend who owed is paid by QR', async () => {
    await act(u.ben.page, playUrl, async (p) => { await p.click('summary:has-text("venue\'s QR")'); await p.setInputFiles('#receipt', file('r.jpg', 'image/jpeg', receiptJpg)); await p.click('button:has-text("Send receipt")'); });
    await act(owner.page, `${B}/venue/${V.id}?tab=payments`, async (p) => { await p.click(`tr:has-text("Ben Pay") button:has-text("Approve")`); });
    const g = (await rows()).filter((x) => x.id === ben.id || x.leader_id === ben.id);
    await staff.page.goto(`${B}/checkin/${ben.checkin_token}`);
    const badge = await staff.page.locator('.badge:has-text("Paid by QR")').count();
    return [g.length === 2 && g.every((x) => x.pay_method === 'qr' && x.paid_cents === 25000) && badge === 2, `${g.map((x) => `${x.name}:${x.pay_method}:${x.paid_cents}`)}; pass page badges=${badge}`];
  });

  // ---------------------------------------------------------------- statements: monthly, never twice
  const stInvariant = async () => (await db(
    `SELECT (SELECT coalesce(sum(total_cents),0)::int FROM invoice WHERE venue_id=$1 AND number LIKE 'ST-%' AND created_at > $2::timestamptz) AS billed,
            (SELECT coalesce(sum(b.platform_fee_cents),0)::int FROM booking b JOIN invoice i ON i.id=b.invoice_id WHERE b.venue_id=$1 AND i.created_at > $2::timestamptz)
          + (SELECT coalesce(sum(p.platform_fee_cents),0)::int FROM open_play_player p JOIN invoice i ON i.id=p.invoice_id WHERE i.venue_id=$1 AND i.created_at > $2::timestamptz) AS marked`, [V.id, T0]))[0];
  await check('PAY-16', 'Admin switches statements to monthly; running it twice for this month bills each check-in once; every billed row points at its statement', async () => {
    await act(admin.page, `${B}/admin?tab=settings`, async (p) => { await p.selectOption('#period', 'monthly'); await p.fill('#prepaid_after_late', '1'); await p.click('button:has-text("Save statement settings")'); });
    const [s] = await db("SELECT value FROM platform_setting WHERE key='billing'");
    const run = () => act(admin.page, `${B}/admin?tab=billing`, async (p) => { await p.fill('#date', today); await p.click('button:has-text("Create statements")'); });
    const m1 = await run(); const m2 = await run();
    const inv = await db("SELECT number, period_start, total_cents, open_play_fee_cents FROM invoice WHERE venue_id=$1 AND number LIKE 'ST-%' AND created_at > $2::timestamptz", [V.id, T0]);
    const inv2 = await stInvariant();
    return [s.value.period === 'monthly' && inv.length === 1 && inv[0].open_play_fee_cents >= 3000 && inv2.billed === inv2.marked && /created/.test(m1) && /0 statement/.test(m2),
      `period=${s.value.period}; statements=${inv.length} total=${inv[0]?.total_cents} billed=${inv2.billed} marked=${inv2.marked}; 2nd run: "${(m2.split('ok=')[1] || m2).slice(0, 50)}"`];
  });
  await check('PAY-17', 'Daily job: refuses without the cron secret; with it, catches up every closed month and stops before the current one', async () => {
    const no = await c0.request.get(`${B}/api/cron/invoices`);
    await db("UPDATE venue SET billed_through = (date_trunc('month', now() AT TIME ZONE 'Asia/Manila') - interval '2 months' + interval '14 days')::date WHERE id=$1", [V.id]);
    const yes = await c0.request.get(`${B}/api/cron/invoices`, { headers: { authorization: `Bearer ${env.CRON_SECRET}` } });
    const j = await yes.json().catch(() => ({}));
    const [v] = await db("SELECT to_char(billed_through,'YYYY-MM-DD') AS bt, to_char((date_trunc('month', now() AT TIME ZONE 'Asia/Manila') - interval '1 day')::date,'YYYY-MM-DD') AS last_month_end FROM venue WHERE id=$1", [V.id]);
    const inv = await stInvariant();
    return [no.status() === 401 && yes.status() === 200 && v.bt === v.last_month_end && inv.billed === inv.marked, `no secret ${no.status()}; with secret ${yes.status()} ${JSON.stringify(j)}; billed_through=${v.bt} (expected ${v.last_month_end}); billed=${inv.billed} marked=${inv.marked}`];
  });

  // ---------------------------------------------------------------- pay-first credit
  await check('PAY-18', 'A late statement moves the venue to pay-first (setting = 1); while it owes, new holds are refused', async () => {
    await db("UPDATE venue SET billed_through=(now() AT TIME ZONE 'Asia/Manila')::date - 1 WHERE id=$1", [V.id]);
    await db("UPDATE invoice SET due_date=(now() AT TIME ZONE 'Asia/Manila')::date - 1 WHERE venue_id=$1 AND status='open'", [V.id]);
    await c0.request.get(`${B}/api/cron/invoices`, { headers: { authorization: `Bearer ${env.CRON_SECRET}` } });
    const [v] = await db('SELECT billing_mode, billing_mode_reason FROM venue WHERE id=$1', [V.id]);
    const before = (await db('SELECT count(*)::int n FROM booking WHERE venue_id=$1', [V.id]))[0].n;
    await u.eve.page.goto(`${B}/venues/${V.slug}?court=${courts[0].id}&date=${D4}&sport=pickleball`); await u.eve.page.click('.slot-btn >> nth=0');
    await u.eve.page.waitForURL((x) => /\/bookings\/|error=/.test(String(x)), { timeout: 20000 });
    const after = (await db('SELECT count(*)::int n FROM booking WHERE venue_id=$1', [V.id]))[0].n;
    return [v.billing_mode === 'prepaid' && /Automatic/.test(v.billing_mode_reason || '') && after === before, `mode=${v.billing_mode} (${v.billing_mode_reason}); bookings ${before}→${after}`];
  });
  await check('PAY-19', 'Admin records a GCash top-up: the open statement is paid from credit, bookings resume; the same reference twice is refused', async () => {
    const [open] = await db("SELECT coalesce(sum(total_cents),0)::int AS n FROM invoice WHERE venue_id=$1 AND status='open'", [V.id]);
    const amount = String(Math.ceil(open.n / 100) + 2000);
    const add = () => act(admin.page, `${B}/admin?tab=billing`, async (p) => { await p.fill('tr:has-text("Alpha Pickle") input[name=amount]', amount); await p.fill('tr:has-text("Alpha Pickle") input[name=ref]', 'GC-QA-7788'); await p.click('tr:has-text("Alpha Pickle") button:has-text("Add credit")'); });
    const m1 = await add(); const m2 = await add();
    const [left] = await db("SELECT count(*)::int AS n FROM invoice WHERE venue_id=$1 AND status='open'", [V.id]);
    const [bal] = await db('SELECT coalesce(sum(cents),0)::int AS n FROM venue_credit WHERE venue_id=$1', [V.id]);
    const id = await hold(u.eve.page, courts[0].id, D4).catch(() => null);
    return [/ok=/.test(m1) && /already recorded/.test(m2) && left.n === 0 && bal.n > 0 && !!id, `open before=₱${open.n / 100}; topped ₱${amount}; open now=${left.n}; balance=₱${bal.n / 100}; second add: ${/already/.test(m2) ? 'refused' : m2.slice(-40)}; hold after=${!!id}`];
  });
  await check('PAY-20', 'Owner sees the pay-first balance on Statements; admin moves the venue back to standard', async () => {
    await owner.page.goto(`${B}/venue/${V.id}?tab=billing`);
    const seen = await owner.page.locator('h2:has-text("Pay-first credit")').count();
    await act(admin.page, `${B}/admin?tab=billing`, async (p) => { await p.fill('tr:has-text("Alpha Pickle") input[name=reason]', 'QA reset'); await p.click('tr:has-text("Alpha Pickle") button:has-text("Back to standard")'); });
    const [v] = await db('SELECT billing_mode FROM venue WHERE id=$1', [V.id]);
    return [seen === 1 && v.billing_mode === 'standard', `owner sees credit card=${seen}; mode now ${v.billing_mode}`];
  });

  // Leave settings as the other suites expect.
  await db(`UPDATE platform_setting SET value='{"manual_instructions":"GCash 0917 000 0000","due_days":7,"auto_pause":true,"period":"weekly","prepaid_after_late":0}' WHERE key='billing'`);
  await db("UPDATE venue SET qr_pay_enabled=false WHERE id=$1", [V.id]);
  await b.close();
  const pass = results.filter((r) => r.pass).length;
  console.log(`\n${pass}/${results.length} payments checks passed.`);
  await pool.end();
  process.exit(pass === results.length ? 0 : 1);
})().catch(async (e) => { console.error('PAYMENTS CRASH', e.message.split('\n').slice(0, 4).join(' | ')); process.exit(1); });
