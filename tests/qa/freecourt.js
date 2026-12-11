// End-to-end checks for the free court: owner switch, no-sign-up queue run by players, host and QR, hand-off,
// "Done playing" with an optional score, who may end a game, limits, time-up and the midnight wipe.
// Run after seed.js, dev database only. Uses venue "Alpha Pickle"; opening hours are set to all day for the run.
const { chromium } = require('playwright');
const { B, db, pool, login, captureForm, replay, check, results, until } = require('./lib');

const done = (u) => /[?&](ok|error)=/.test(String(u));
(async () => {
  const b = await chromium.launch();
  const [A] = await db("SELECT id, slug, open_time, close_time FROM venue WHERE name='Alpha Pickle'");
  const courts = await db('SELECT id, name FROM resource WHERE venue_id=$1 AND active ORDER BY sort, created_at', [A.id]);
  await db("UPDATE venue SET open_time='00:00', close_time='00:00' WHERE id=$1", [A.id]);
  await db('UPDATE resource SET free_play=false WHERE venue_id=$1', [A.id]);
  await db('DELETE FROM open_play_session WHERE venue_id=$1 AND self_serve', [A.id]);
  const owner = await login(b, 'ownera-qa@playbook.test');
  const phone = async (w = 390) => { const ctx = await b.newContext({ viewport: { width: w, height: 844 } }); return { ctx, page: await ctx.newPage() }; };
  const P = {};
  for (const k of ['ana', 'ben', 'cy', 'dee', 'eli', 'fay']) P[k] = await phone();
  const URL = `${B}/free/${A.slug}`;
  const act = async (page, url, fn) => {
    const target = url || page.url().replace(/[?#].*$/, '');
    if (url || done(page.url())) await page.goto(target);
    await fn(page);
    await page.waitForURL(done, { timeout: 30000 });
    return decodeURIComponent(page.url());
  };
  const join = (who, name, skill = 'intermediate', stay = '60', friends = []) => act(P[who].page, URL, async (p) => {
    await p.fill('#fc-name', name); await p.selectOption('#fc-skill', skill); await p.selectOption('#fc-stay', stay);
    if (friends.length) { await p.locator('summary', { hasText: 'Add friends' }).click(); for (let i = 0; i < friends.length; i++) await p.fill(`#fc-f${i}`, friends[i]); }
    await p.click('form:has(#fc-name) button[type=submit]');
  });
  const S = async () => (await db('SELECT * FROM open_play_session WHERE venue_id=$1 AND self_serve', [A.id]))[0];
  const player = async (name) => (await db('SELECT p.* FROM open_play_player p JOIN open_play_session s ON s.id=p.session_id WHERE s.venue_id=$1 AND s.self_serve AND p.name=$2', [A.id, name]))[0];
  const live = async () => db("SELECT g.* FROM open_play_game g JOIN open_play_session s ON s.id=g.session_id WHERE s.venue_id=$1 AND s.self_serve AND g.status='playing'", [A.id]);

  await check('FC-01', 'Off by default; the owner makes Court 1 a free court; the venue page shows the free-court card and Court 1 can no longer be booked', async () => {
    const before = await (await P.ana.page.goto(URL)).text();
    const offMsg = /no free court here/.test(await P.ana.page.locator('main').innerText());
    const u = await act(owner.page, `${B}/venue/${A.id}?tab=courts`, async (p) => {
      await p.locator(`form:has(input[name=resource_id][value="${courts[0].id}"]) button`).click();
    });
    await P.ana.page.goto(`${B}/venues/${A.slug}`);
    const card = await P.ana.page.locator('a[href$="/free/' + A.slug + '"]').count();
    const bookable = await P.ana.page.locator(`a[href*="court=${courts[0].id}"]`).count();
    return [!!before && offMsg && /now a free court/.test(u) && card === 1 && bookable === 0, `off=${offMsg} toggle="${u.slice(-60)}" card=${card} court1InPicker=${bookable}`];
  });

  await check('FC-02', 'First player, no account: starts the free court, becomes host, and their phone shows the QR', async () => {
    await P.ana.page.goto(URL);
    const heading = await P.ana.page.locator('form:has(#fc-name) h2').textContent();
    const u = await join('ana', 'Ana Cruz');
    const s = await S();
    const ana = await player('Ana Cruz');
    const qr = await P.ana.page.locator('.fc-qr svg').count();
    const cookie = (await P.ana.ctx.cookies()).find((c) => c.name === 'pb_fc');
    return [/Start the free court/.test(heading) && /in the queue/.test(u) && s.host_player_id === ana.id && qr === 1 && ana.user_id === null && cookie?.httpOnly && ana.device_key && ana.device_key !== cookie.value,
      `heading="${heading}" host=${s.host_player_id === ana.id} qr=${qr} account=${ana.user_id} cookieHttpOnly=${cookie?.httpOnly} hashed=${ana.device_key !== cookie?.value}`];
  });

  await check('FC-03', 'Three more join from the link; with four waiting a game starts on its own, and each phone says which court', async () => {
    await join('ben', 'Ben Reyes', 'beginner');
    await join('cy', 'Cy Lim');
    const head = await P.dee.page.goto(URL).then(() => P.dee.page.locator('form:has(#fc-name) h2').textContent());
    await join('dee', 'Dee Uy', 'advanced', '0');
    const g = await until(async () => (await live())[0], 10000);
    await P.ben.page.goto(URL);
    const status = await P.ben.page.locator('.fc-status').innerText();
    const notHost = await P.ben.page.locator('.fc-qr').count();
    return [/Join the line/.test(head) && !!g && g.team_a.length === 2 && /on .*Court/.test(status) && notHost === 0, `joinHeading="${head}" game=${!!g} benStatus="${status}" benSeesQr=${notHost}`];
  });

  await check('FC-04', 'Someone waiting (not in the game, not host) sees no Done button, and a replayed Done is refused', async () => {
    await join('eli', 'Eli Go');
    await P.eli.page.goto(URL);
    const btn = await P.eli.page.locator('button:has-text("Done playing")').count();
    await P.ben.page.goto(URL);
    const f = await captureForm(P.ben.page, P.ben.page.locator('form:has(button:has-text("Done playing"))'));
    const r = await replay(P.eli.page, URL, f);
    const still = (await live()).length;
    return [btn === 0 && /Only the players in that game/.test(decodeURIComponent(r.location)) && still === 1, `eliButton=${btn} replay="${decodeURIComponent(r.location).slice(-70)}" gamesLive=${still}`];
  });

  await check('FC-05', 'A player in the game taps Done with a score; it is saved, the next four are called, and the finishers go to the back', async () => {
    await join('fay', 'Fay Sy');
    const g = (await live())[0];
    const u = await act(P.ben.page, URL, async (p) => { await p.fill(`#fa-${g.id}`, '11'); await p.fill(`#fb-${g.id}`, '8'); await p.click('button:has-text("Done playing")'); });
    const [old] = await db('SELECT score_a, score_b, winner, status FROM open_play_game WHERE id=$1', [g.id]);
    const next = (await live())[0];
    const eli = await player('Eli Go'), fay = await player('Fay Sy');
    return [/Game recorded/.test(u) && old.status === 'done' && old.score_a === 11 && old.winner === 'a' && next && [...next.team_a, ...next.team_b].includes(eli.id) && [...next.team_a, ...next.team_b].includes(fay.id),
      `msg="${u.slice(-40)}" saved=${JSON.stringify(old)} nextHasEliFay=${!!next && [...next.team_a, ...next.team_b].includes(eli.id) && [...next.team_a, ...next.team_b].includes(fay.id)}`];
  });

  await check('FC-06', 'Done without a score also works (score is optional)', async () => {
    const g = (await live())[0];
    const u = await act(P.eli.page, URL, async (p) => { await p.click('button:has-text("Done playing")'); });
    const [old] = await db('SELECT score_a, winner, status FROM open_play_game WHERE id=$1', [g.id]);
    return [/Game recorded/.test(u) && old.status === 'done' && old.score_a === null && old.winner === null, `msg="${u.slice(-40)}" saved=${JSON.stringify(old)}`];
  });

  await check('FC-07', 'The host can remove a name; a non-host replay of Remove is refused', async () => {
    await P.ana.page.goto(URL);
    const removeForms = await P.ana.page.locator('form:has(button:has-text("Remove"))').count();
    // Not-host attempt first, using the host's form.
    const target = await until(async () => (await db("SELECT p.id, p.name FROM open_play_player p JOIN open_play_session s ON s.id=p.session_id WHERE s.venue_id=$1 AND s.self_serve AND p.status='waiting' AND p.name <> 'Ana Cruz' ORDER BY p.queue_at LIMIT 1", [A.id]))[0]);
    await P.ana.page.goto(URL);
    const f = await captureForm(P.ana.page, P.ana.page.locator(`form:has(input[name=player_id][value="${target.id}"]):has(button:has-text("Remove"))`));
    const r = await replay(P.cy.page, URL, f);
    const afterNonHost = (await db('SELECT status FROM open_play_player WHERE id=$1', [target.id]))[0].status;
    const u = await act(P.ana.page, URL, async (p) => { await p.locator(`form:has(input[name=player_id][value="${target.id}"]):has(button:has-text("Remove")) button`).click(); });
    const after = (await db('SELECT status FROM open_play_player WHERE id=$1', [target.id]))[0].status;
    return [removeForms > 0 && /Only the host/.test(decodeURIComponent(r.location)) && afterNonHost === 'waiting' && /Removed/.test(u) && after === 'left',
      `hostSeesRemove=${removeForms} nonHost="${decodeURIComponent(r.location).slice(-40)}" statusAfterNonHost=${afterNonHost} host="${u.slice(-30)}" after=${after} (${target.name})`];
  });

  await check('FC-08', 'Host leaves and picks the next host; that player now sees the QR', async () => {
    const dee = await player('Dee Uy');
    const u = await act(P.ana.page, URL, async (p) => { await p.selectOption('#fc-next', dee.id); await p.click('button:has-text("leave")'); });
    const s = await S();
    await P.dee.page.goto(URL);
    const qr = await P.dee.page.locator('.fc-qr svg').count();
    const ana = await player('Ana Cruz');
    return [/left the queue/.test(u) && s.host_player_id === dee.id && qr === 1 && (ana.status === 'left' || ana.until_at), `host=${s.host_player_id === dee.id} deeQr=${qr} ana=${ana.status}`];
  });

  await check('FC-09', 'Host forgets to pass it on (their time runs out): the host role goes to whoever has been here longest', async () => {
    const dee = await player('Dee Uy');
    await db("UPDATE open_play_player SET until_at = now() - interval '1 minute', status = CASE WHEN status='playing' THEN status ELSE 'waiting' END WHERE id=$1", [dee.id]);
    // If Dee is mid-game, end that game first so the time-up applies.
    for (const g of await live()) if ([...g.team_a, ...g.team_b].includes(dee.id)) await act(P.dee.page, URL, async (p) => { await p.click('button:has-text("Done playing")'); });
    await P.cy.page.goto(URL);
    const s = await S();
    const expected = (await db("SELECT p.id, p.name FROM open_play_player p WHERE p.session_id=$1 AND p.status <> 'left' ORDER BY (p.device_key IS NULL), p.created_at LIMIT 1", [s.id]))[0];
    const deeNow = (await db('SELECT status FROM open_play_player WHERE id=$1', [dee.id]))[0].status;
    return [deeNow === 'left' && s.host_player_id === expected.id, `dee=${deeNow} newHost=${expected.name} matches=${s.host_player_id === expected.id}`];
  });

  await check('FC-10', 'One phone can only be in the line once; friends without a phone can be added (up to 3)', async () => {
    await P.cy.page.goto(URL);
    const formShown = await P.cy.page.locator('#fc-name').count();
    const g = await phone();
    const u = await act(g.page, URL, async (p) => {
      await p.fill('#fc-name', 'Gia Paz'); await p.locator('summary', { hasText: 'Add friends' }).click();
      await p.fill('#fc-f0', 'Hal Ong'); await p.fill('#fc-f1', 'Ivy Co'); await p.click('form:has(#fc-name) button[type=submit]');
    });
    const mine = await db("SELECT name FROM open_play_player WHERE device_key = (SELECT device_key FROM open_play_player WHERE name='Gia Paz') AND status <> 'left'");
    await g.ctx.close();
    return [formShown === 0 && /2 friends/.test(u) && mine.length === 3,
      `cyFormShown=${formShown} msg="${u.slice(-45)}" group=${mine.map((m) => m.name)}`];
  });

  await check('FC-11', 'A game left running past 20 minutes can be ended by anyone in the line', async () => {
    let g = (await live())[0];
    if (!g) return [false, 'no live game'];
    await db("UPDATE open_play_game SET started_at = now() - interval '25 minutes' WHERE id=$1", [g.id]);
    let who = null;
    for (const k of Object.keys(P)) {
      const mine = await db("SELECT id FROM open_play_player p WHERE p.session_id=$1 AND p.status='waiting' AND p.device_key IS NOT NULL", [g.session_id]);
      await P[k].page.goto(URL);
      if ((await P[k].page.locator('.fc-status').count()) && !(await P[k].page.locator('.fc-status', { hasText: 'on Court' }).count()) && mine.length) { who = k; break; }
    }
    if (!who) return [false, 'no waiting phone found'];
    const u = await act(P[who].page, URL, async (p) => { await p.click(`form:has(input[name=game_id][value="${g.id}"]) button:has-text("Done playing")`); });
    const [old] = await db('SELECT status FROM open_play_game WHERE id=$1', [g.id]);
    return [/Game recorded/.test(u) && old.status === 'done', `by=${who} msg="${u.slice(-40)}" status=${old.status}`];
  });

  await check('FC-12', 'Public names are first name + last initial; no horizontal scroll at phone width', async () => {
    await P.cy.page.goto(URL);
    const text = await P.cy.page.locator('main').innerText();
    const overflow = await P.cy.page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    return [/Cy Lim \(you\)/.test(text) && !/Ben Reyes|Eli Go/.test(text) && /Ben R\.|Eli G\./.test(text) && !overflow, `ownFull=${/Cy Lim \(you\)/.test(text)} othersFull=${/Ben Reyes|Eli Go/.test(text)} othersShort=${/Ben R\.|Eli G\./.test(text)} overflow=${overflow}`];
  });

  await check('FC-13', 'Midnight: yesterday’s list is gone (deleted, not hidden) and the next visitor starts fresh; the cron refuses without its secret', async () => {
    const s = await S();
    await db("UPDATE open_play_session SET date = date - 1 WHERE id=$1", [s.id]);
    await P.ben.page.goto(URL);
    const heading = await P.ben.page.locator('form:has(#fc-name) h2').textContent();
    const left = await db('SELECT (SELECT count(*) FROM open_play_session WHERE id=$1)::int AS s, (SELECT count(*) FROM open_play_player WHERE session_id=$1)::int AS p', [s.id]);
    const cron = (await P.ben.ctx.request.get(`${B}/api/cron/freecourt`)).status();
    return [/Start the free court/.test(heading) && left[0].s === 0 && left[0].p === 0 && cron === 401, `heading="${heading}" left=${JSON.stringify(left[0])} cronNoSecret=${cron}`];
  });

  await check('FC-14', 'Owner clears the queue and switches the court back: the free-court page closes and Court 1 is bookable again', async () => {
    await join('ana', 'Ana Again');
    const no = await act(owner.page, `${B}/venue/${A.id}?tab=courts`, async (p) => { await p.click('button:has-text("Clear the queue")'); });
    const yes = await act(owner.page, `${B}/venue/${A.id}?tab=courts`, async (p) => { await p.locator('form:has(button:has-text("Clear the queue")) input[name=confirm]').check(); await p.click('button:has-text("Clear the queue")'); });
    const gone = !(await S());
    const off = await act(owner.page, `${B}/venue/${A.id}?tab=courts`, async (p) => { await p.locator(`form:has(input[name=resource_id][value="${courts[0].id}"]) button`).click(); });
    await P.ana.page.goto(URL);
    const closed = /no free court here/.test(await P.ana.page.locator('main').innerText());
    return [/Tick the box/.test(no) && /cleared/.test(yes) && gone && /bookable again/.test(off) && closed, `no="${no.slice(-30)}" yes="${yes.slice(-25)}" gone=${gone} off="${off.slice(-30)}" closed=${closed}`];
  });

  await db('UPDATE venue SET open_time=$2, close_time=$3 WHERE id=$1', [A.id, A.open_time, A.close_time]);
  await db('UPDATE resource SET free_play=false WHERE venue_id=$1', [A.id]);
  await b.close();
  const pass = results.filter((r) => r.pass).length;
  console.log(`\n${pass}/${results.length} free court checks passed.`);
  await pool.end();
  process.exit(pass === results.length ? 0 : 1);
})().catch(async (e) => { console.error('FREECOURT CRASH', e.message.split('\n').slice(0, 4).join(' | ')); process.exit(1); });
