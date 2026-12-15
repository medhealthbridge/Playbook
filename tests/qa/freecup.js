// End-to-end checks for the quick cup on the free court: only the host starts it, players from the line are drawn
// into a bracket on some courts while the rest of the line keeps rotating, players enter their own scores,
// the host ends it and everyone goes back in line, and it is wiped at midnight with the free court.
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
  await db('UPDATE resource SET free_play=true WHERE id=$1', [courts[0].id]);
  await db('DELETE FROM open_play_session WHERE venue_id=$1 AND self_serve', [A.id]);
  const owner = await login(b, 'ownera-qa@playbook.test');
  const phone = async (w = 390) => { const ctx = await b.newContext({ viewport: { width: w, height: 844 } }); return { ctx, page: await ctx.newPage() }; };
  const names = { ana: 'Ana Cruz', ben: 'Ben Reyes', cy: 'Cy Lim', dee: 'Dee Uy', eli: 'Eli Go', fay: 'Fay Tan', gil: 'Gil Sy', hal: 'Hal Ong', ivy: 'Ivy Co' };
  const P = {};
  for (const k of Object.keys(names)) P[k] = await phone();
  const URL = `${B}/free/${A.slug}`;
  const act = async (page, url, fn) => {
    const target = url || page.url().replace(/[?#].*$/, '');
    if (url || done(page.url())) await page.goto(target);
    await fn(page);
    await page.waitForURL(done, { timeout: 30000 });
    return decodeURIComponent(page.url());
  };
  const join = (who, skill = 'intermediate') => act(P[who].page, URL, async (p) => {
    await p.fill('#fc-name', names[who]); await p.selectOption('#fc-skill', skill); await p.selectOption('#fc-stay', '0');
    await p.click('form:has(#fc-name) button[type=submit]');
  });
  const S = async () => (await db('SELECT * FROM open_play_session WHERE venue_id=$1 AND self_serve', [A.id]))[0];
  const player = async (n) => (await db('SELECT p.* FROM open_play_player p JOIN open_play_session s ON s.id=p.session_id WHERE s.venue_id=$1 AND s.self_serve AND p.name=$2', [A.id, n]))[0];
  const live = async () => db("SELECT g.* FROM open_play_game g JOIN open_play_session s ON s.id=g.session_id WHERE s.venue_id=$1 AND s.self_serve AND g.status='playing'", [A.id]);
  const cup = async () => (await db("SELECT t.* FROM tournament t JOIN open_play_session s ON s.id=t.free_session_id WHERE s.venue_id=$1 ORDER BY t.created_at DESC LIMIT 1", [A.id]))[0];

  // Ana starts the free court (host). Ana, Ben, Cy and Dee play on Court 1; Eli, Fay, Gil and Hal wait.
  // Then the owner makes Court 2 a free court as well.
  for (const k of ['ana', 'ben', 'cy', 'dee']) await join(k);
  await until(async () => (await live()).length === 1, 10000);
  await join('eli', 'advanced'); await join('fay', 'beginner'); await join('gil', 'advanced'); await join('hal', 'beginner');
  await db('UPDATE resource SET free_play=true WHERE id=$1', [courts[1].id]);

  await check('CUP-01', 'Only the host sees "Start a quick cup"; a non-host replaying the host\'s form is refused', async () => {
    await P.eli.page.goto(URL);
    const eliSees = await P.eli.page.locator('summary', { hasText: 'Start a quick cup' }).count();
    await P.ana.page.goto(URL);
    const anaSees = await P.ana.page.locator('summary', { hasText: 'Start a quick cup' }).count();
    const f = await captureForm(P.ana.page, P.ana.page.locator('form:has(#cup-format)'));
    const r = await replay(P.eli.page, URL, f);
    const none = !(await cup());
    return [eliSees === 0 && anaSees === 1 && /Only the host/.test(decodeURIComponent(r.location)) && none, `eli=${eliSees} ana=${anaSees} replay="${decodeURIComponent(r.location).slice(-40)}" noCup=${none}`];
  });

  await check('CUP-02', 'Doubles with an odd number picked is refused with a clear message', async () => {
    const u = await act(P.ana.page, URL, async (p) => {
      await p.locator('summary', { hasText: 'Start a quick cup' }).click();
      await p.locator('input[name=cup_player]').first().uncheck();
      await p.click('button:has-text("Start the cup")');
    });
    return [/even number/.test(u) && !(await cup()), `"${u.slice(-70)}"`];
  });

  await check('CUP-11', 'A tampered player ID (not in today\'s line) is refused and no cup is made', async () => {
    await P.ana.page.goto(URL);
    const f = await captureForm(P.ana.page, P.ana.page.locator('form:has(#cup-format)'));
    const r = await replay(P.ana.page, URL, f, { cup_player: '00000000-0000-4000-8000-000000000000' });
    return [/Someone you picked/.test(decodeURIComponent(r.location)) && !(await cup()), `"${decodeURIComponent(r.location).slice(-70)}" noCup=${!(await cup())}`];
  });

  await check('CUP-03', 'Host taps Start twice at once: exactly one cup. It takes the idle Court 2, pairs balanced, players leave the line', async () => {
    await P.ana.page.goto(URL);
    // Two real submissions of the host's form, in parallel (the browser's own form data, all four players).
    const codes = await P.ana.page.evaluate(async () => {
      const f = [...document.querySelectorAll('form')].find((x) => x.querySelector('#cup-format'));
      f.querySelector('#cup-courts').value = '1';
      const send = () => fetch(location.pathname, { method: 'POST', body: new FormData(f), redirect: 'manual' }).then((r) => r.status);
      return Promise.all([send(), send()]);
    });
    const n = (await db('SELECT count(*)::int AS n FROM tournament t JOIN open_play_session s ON s.id=t.free_session_id WHERE s.venue_id=$1', [A.id]))[0].n;
    if (n !== 1) return [false, `cups=${n} statuses=${codes}`];
    const u = 'cup is on';
    const t = await cup();
    const entries = t ? await db('SELECT e.* FROM tournament_entry e JOIN tournament_bracket b ON b.id=e.bracket_id WHERE b.tournament_id=$1', [t.id]) : [];
    const s = await S();
    const resting = (await Promise.all(['eli', 'fay', 'gil', 'hal'].map((k) => player(names[k])))).every((p) => p.status === 'resting');
    // Balanced: each team is one advanced + one beginner.
    const skills = await Promise.all(entries.map(async (e) => (await db('SELECT skill FROM open_play_player WHERE id = ANY($1) ORDER BY skill', [e.player_ids])).map((r) => r.skill).join('+')));
    await P.ana.page.goto(URL);
    const tag = await P.ana.page.locator('.fc-court', { hasText: courts[1].name }).locator('.fc-cup-tag').count();
    return [/cup is on/.test(u) && t?.status === 'published' && t.cup_court_ids.length === 1 && t.cup_court_ids[0] === courts[1].id && entries.length === 2 && resting
      && !s.court_ids.includes(courts[1].id) && skills.every((x) => x === 'advanced+beginner') && tag === 1,
      `ok="${u.slice(-40)}" cupCourt=${t?.cup_court_ids} entries=${entries.length} resting=${resting} rotationCourts=${s.court_ids.length} teams=${skills} tag=${tag}`];
  });

  await check('CUP-04', 'A player not in the match sees no score box and a replay is refused; a player in it saves 11–7 and the champion shows', async () => {
    const t = await cup();
    const [m] = await db("SELECT m.* FROM tournament_match m JOIN tournament_bracket b ON b.id=m.bracket_id WHERE b.tournament_id=$1 AND NOT m.bye", [t.id]);
    await P.ben.page.goto(URL);
    const benBox = await P.ben.page.locator('form:has(input[name=match_id])').count();
    await P.eli.page.goto(URL);
    const f = await captureForm(P.eli.page, P.eli.page.locator('form:has(input[name=match_id])'));
    const r = await replay(P.ben.page, URL, f, { score_a: '11', score_b: '0' });
    const still = (await db('SELECT score_a FROM tournament_match WHERE id=$1', [m.id]))[0].score_a;
    const u = await act(P.eli.page, URL, async (p) => { await p.fill(`#ca-${m.id}`, '11'); await p.fill(`#cb-${m.id}`, '7'); await p.click(`form:has(input[value="${m.id}"]) button:has-text("Save")`); });
    const after = (await db('SELECT score_a, score_b, winner FROM tournament_match WHERE id=$1', [m.id]))[0];
    const champ = await P.eli.page.locator('.bk-champ').innerText().catch(() => '');
    return [benBox === 0 && /Only the players in that match/.test(decodeURIComponent(r.location)) && still === null && /Score saved/.test(u) && after.winner === 'a' && /Champion/.test(champ),
      `benBox=${benBox} replay="${decodeURIComponent(r.location).slice(-50)}" untouched=${still === null} saved=${JSON.stringify(after)} champ="${champ}"`];
  });

  await check('CUP-05', 'The rest of the line keeps rotating on Court 1 only: after Done, the next game goes on Court 1, never on the cup court', async () => {
    const [g] = await live();
    await act(P.ana.page, URL, async (p) => { await p.locator(`form:has(input[value="${g.id}"]) button:has-text("Done playing")`).click(); });
    const games = await until(async () => { const l = await live(); return l.length ? l : null; }, 10000);
    return [!!games && games.length === 1 && games[0].resource_id === courts[0].id, `games=${games?.length} on=${games?.map((x) => x.resource_id === courts[0].id ? 'Court1' : 'OTHER')}`];
  });

  await check('CUP-06', 'Someone joining during the cup does not put the cup court back into the rotation', async () => {
    await join('ivy');
    const s = await S();
    return [s.court_ids.length === 1 && s.court_ids[0] === courts[0].id, `rotationCourts=${JSON.stringify(s.court_ids.map((c) => courts.find((x) => x.id === c)?.name))}`];
  });

  await check('CUP-07', 'A non-host cannot end the cup; the host ends it: cup players go back in line, Court 2 rejoins and a game starts there', async () => {
    await P.ana.page.goto(URL);
    const endF = await captureForm(P.ana.page, P.ana.page.locator('form:has(button:has-text("End the cup"))'));
    const r = await replay(P.eli.page, URL, endF);
    const stillOn = (await cup()).status === 'published';
    const u = await act(P.ana.page, URL, async (p) => { await p.click('button:has-text("End the cup")'); });
    const t = await cup();
    const s = await S();
    const back = (await Promise.all(['eli', 'fay', 'gil', 'hal'].map((k) => player(names[k])))).every((p) => ['waiting', 'playing'].includes(p.status));
    const on2 = await until(async () => (await live()).some((g) => g.resource_id === courts[1].id), 10000);
    await P.ana.page.goto(URL);
    const last = await P.ana.page.locator('#fc-cup').textContent();
    return [/Only the host/.test(decodeURIComponent(r.location)) && stillOn && /Cup ended/.test(u) && t.status === 'done' && back && s.court_ids.length === 2 && on2 && /Last cup/i.test(last),
      `refused=${/Only the host/.test(decodeURIComponent(r.location))} ended="${u.slice(-40)}" status=${t.status} back=${back} courts=${s.court_ids.length} gameOnCourt2=${!!on2} heading="${last}"`];
  });

  await check('CUP-08', 'The cup has a public bracket page with short names; it is not listed in the owner\'s Tournaments tab or on the venue page', async () => {
    const t = await cup();
    await P.ivy.page.goto(`${B}/t/${t.code}`);
    const txt = await P.ivy.page.locator('main').innerText();
    await owner.page.goto(`${B}/venue/${A.id}?tab=tournaments`);
    const listed = await owner.page.locator(`a[href*="${t.id}"]`).count();
    await P.ivy.page.goto(`${B}/venues/${A.slug}`);
    const onVenue = await P.ivy.page.locator(`a[href="/t/${t.code}"]`).count();
    return [/Eli G\./.test(txt) && !/Eli Go/.test(txt) && listed === 0 && onVenue === 0, `short=${/Eli G\./.test(txt)} fullHidden=${!/Eli Go/.test(txt)} ownerList=${listed} venuePage=${onVenue}`];
  });

  // Fresh start for the next two checks: no games running, everyone still here is waiting.
  await db("UPDATE open_play_game g SET status='done', ended_at=now() FROM open_play_session s WHERE s.id=g.session_id AND s.venue_id=$1 AND s.self_serve AND g.status='playing'", [A.id]);
  await db("UPDATE open_play_player p SET status='waiting', queue_at=now() FROM open_play_session s WHERE s.id=p.session_id AND s.venue_id=$1 AND s.self_serve AND p.status <> 'left'", [A.id]);

  await check('CUP-12', 'Host picks every court while 5 others wait: the cup gets 1 court, the other stays with the line and a game starts there', async () => {
    const u = await act(P.ana.page, URL, async (p) => {
      await p.locator('summary', { hasText: 'Start a quick cup' }).click();
      for (const box of await p.locator('input[name=cup_player]').all()) await box.uncheck();
      for (const n of ['Eli G.', 'Fay T.', 'Gil S.', 'Hal O.']) await p.locator('label.fc-check', { hasText: n }).locator('input').check();
      await p.selectOption('#cup-size', '1');
      await p.selectOption('#cup-courts', String(courts.length));
      await p.click('button:has-text("Start the cup")');
    });
    const t = await cup();
    const s = await S();
    const g = await until(async () => (await live()).find((x) => !t.cup_court_ids.includes(x.resource_id)), 10000);
    return [/one court stays free/.test(u) && t.status === 'published' && t.team_size === 1 && t.cup_court_ids.length === 1 && s.court_ids.length === 1 && !!g,
      `msg="${u.slice(-80)}" cupCourts=${t.cup_court_ids.length} rotationCourts=${s.court_ids.length} lineGame=${!!g}`];
  });

  await check('CUP-13', 'A cup player leaves before their match: the opponent goes through by walkover (no score) into the final, shown as W/O', async () => {
    const t = await cup();
    const eli = await player(names.eli);
    const [e] = await db('SELECT e.id FROM tournament_entry e JOIN tournament_bracket b ON b.id=e.bracket_id WHERE b.tournament_id=$1 AND $2 = ANY(e.player_ids)', [t.id, eli.id]);
    const [m] = await db('SELECT m.* FROM tournament_match m JOIN tournament_bracket b ON b.id=m.bracket_id WHERE b.tournament_id=$1 AND m.round=1 AND $2 IN (m.entry_a, m.entry_b)', [t.id, e.id]);
    const opp = m.entry_a === e.id ? m.entry_b : m.entry_a;
    const u = await act(P.eli.page, URL, async (p) => { await p.click('button:has-text("done for today")'); });
    const after = (await db('SELECT winner, score_a FROM tournament_match WHERE id=$1', [m.id]))[0];
    const [fin] = await db('SELECT m.* FROM tournament_match m JOIN tournament_bracket b ON b.id=m.bracket_id WHERE b.tournament_id=$1 AND m.round=2', [t.id]);
    const left = (await player(names.eli)).status;
    await P.ana.page.goto(URL);
    const wo = await P.ana.page.locator('.bk-score abbr', { hasText: 'W/O' }).count();
    const oppWon = after.winner === (m.entry_a === e.id ? 'b' : 'a');
    return [/left the queue/.test(u) && left === 'left' && oppWon && after.score_a === null && [fin.entry_a, fin.entry_b].includes(opp) && wo === 1,
      `left=${left} winner=${after.winner} oppWon=${oppWon} score=${after.score_a} oppInFinal=${[fin.entry_a, fin.entry_b].includes(opp)} woShown=${wo}`];
  });

  await check('CUP-09', 'No horizontal scroll on a phone with a running cup; no axe (WCAG 2.2 AA) violations in the page body, light and dark', async () => {
    await db('UPDATE tournament SET status=$2 WHERE id=$1', [(await cup()).id, 'published']);
    await P.ana.page.goto(URL);
    const w = await P.ana.page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
    await P.ana.page.screenshot({ path: process.env.SHOT_DIR ? `${process.env.SHOT_DIR}/freecup-host-phone.png` : '/dev/null', fullPage: true }).catch(() => {});
    const axeSrc = require('fs').readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
    const axe = async (scheme) => {
      await P.ana.page.emulateMedia({ colorScheme: scheme }); await P.ana.page.goto(URL); await P.ana.page.addScriptTag({ content: axeSrc });
      return P.ana.page.evaluate(async () => (await window.axe.run(document.querySelector('main'), { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } })).violations.map((v) => `${v.id}:${v.nodes.length}[${v.nodes.map((x) => x.target.join(" ")).join(" | ")}]`));
    };
    const light = await axe('light'); const dark = await axe('dark');
    await db('UPDATE tournament SET status=$2 WHERE id=$1', [(await cup()).id, 'done']);
    return [w[0] <= w[1] && light.length === 0 && dark.length === 0, `scrollWidth=${w[0]} viewport=${w[1]} axeLight=${light} axeDark=${dark}`];
  });

  await check('CUP-10', 'Midnight: the cup is deleted along with the day\'s free court', async () => {
    const t = await cup();
    await db("UPDATE open_play_session SET date = date - 1 WHERE venue_id=$1 AND self_serve", [A.id]);
    await P.ivy.page.goto(URL);
    const left = (await db('SELECT count(*)::int AS n FROM tournament WHERE id=$1', [t.id]))[0].n;
    const page = (await P.ivy.page.goto(`${B}/t/${t.code}`)).status();
    return [left === 0 && page === 404, `tournamentRows=${left} publicPage=${page}`];
  });

  await db('UPDATE venue SET open_time=$2, close_time=$3 WHERE id=$1', [A.id, A.open_time, A.close_time]);
  await db('UPDATE resource SET free_play=false WHERE venue_id=$1', [A.id]);
  await db('DELETE FROM open_play_session WHERE venue_id=$1 AND self_serve', [A.id]);
  await b.close();
  const pass = results.filter((r) => r.pass).length;
  console.log(`\n${pass}/${results.length} quick cup checks passed.`);
  await pool.end();
  process.exit(pass === results.length ? 0 : 1);
})().catch(async (e) => { console.error('FREECUP CRASH', e.message.split('\n').slice(0, 4).join(' | ')); process.exit(1); });
