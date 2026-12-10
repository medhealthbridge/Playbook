// End-to-end checks for tournaments: named brackets per level, knockout with byes, round robin, score entry
// and correction, the public live page, permissions and tenant isolation. Run after seed.js, dev database only.
// Uses venues "Alpha Pickle" (owner / staff) and "Bravo Pickle" (another owner).
const { chromium } = require('playwright');
const { B, db, pool, login, captureForm, replay, check, results, until } = require('./lib');

const done = (u) => /[?&](ok|error)=/.test(String(u));
(async () => {
  const b = await chromium.launch();
  const [A] = await db("SELECT id, slug FROM venue WHERE name='Alpha Pickle'");
  const [Bv] = await db("SELECT id FROM venue WHERE name='Bravo Pickle'");
  await db('DELETE FROM tournament WHERE venue_id = ANY($1)', [[A.id, Bv.id]]);
  const owner = await login(b, 'ownera-qa@playbook.test');
  const staff = await login(b, 'staffa-qa@playbook.test');
  const ownerB = await login(b, 'ownerb-qa@playbook.test');
  const anon = await b.newContext().then(async (ctx) => ({ ctx, page: await ctx.newPage() }));
  const phone = await b.newContext({ viewport: { width: 390, height: 844 } }).then(async (ctx) => ({ ctx, page: await ctx.newPage() }));
  // Start from an address without ?ok= / ?error=, so the wait below only ends on this action's answer.
  const act = async (page, url, fn) => {
    const target = url || page.url().replace(/[?#].*$/, '');
    if (url || done(page.url())) await page.goto(target);
    await fn(page);
    await page.waitForURL(done, { timeout: 30000 });
    return decodeURIComponent(page.url());
  };
  const T = async () => (await db('SELECT * FROM tournament WHERE venue_id=$1 ORDER BY created_at DESC LIMIT 1', [A.id]))[0];
  const bracket = async (name) => (await db('SELECT b.* FROM tournament_bracket b JOIN tournament t ON t.id=b.tournament_id WHERE t.venue_id=$1 AND b.name=$2', [A.id, name]))[0];
  const matches = (bid) => db(`SELECT m.*, ea.name AS a, eb.name AS b FROM tournament_match m LEFT JOIN tournament_entry ea ON ea.id=m.entry_a LEFT JOIN tournament_entry eb ON eb.id=m.entry_b WHERE m.bracket_id=$1 ORDER BY round, slot`, [bid]);
  const score = async (who, bid, matchId, a, bb) => act(who.page, null, async (p) => {
    const f = p.locator(`#m-${matchId} form.bk-form`);
    await f.locator('input[name=score_a]').fill(String(a));
    await f.locator('input[name=score_b]').fill(String(bb));
    await f.locator('button:has-text("Save")').click();
  });
  let page; // management page URL
  const TEAMS = ['Ana Cruz & Ben Reyes', 'Carl Diaz & Dina Uy', 'Eli Go & Fe Sy', 'Gus Lim & Hana Ong', 'Ivan Tan & Joy Co', 'Kim Ang & Lou Chua'];

  await check('TRN-01', 'Owner creates a tournament from the dashboard tab; it starts as a draft the public cannot see', async () => {
    const u = await act(owner.page, `${B}/venue/${A.id}?tab=tournaments`, async (p) => {
      await p.fill('#tn-name', 'QA December Cup');
      await p.fill('#tn-date', '2030-12-20');
      await p.fill('#tn-notes', 'Games to 11, win by 2.');
      await p.click('form:has(#tn-name) button[type=submit]');
    });
    const t = await T();
    page = `${B}/venue/${A.id}/tournament/${t.id}`;
    const pub = await anon.page.goto(`${B}/t/${t.code}`);
    return [/Tournament created/.test(u) && t.status === 'draft' && /^[A-Z2-9]{6}$/.test(t.code) && pub.status() === 404, `url=${u.slice(-70)} status=${t.status} code=${t.code} public=${pub.status()}`];
  });

  await check('TRN-02', 'Named brackets per level: “Bracket A” Intermediate knockout and “Bracket B” Beginner round robin; a duplicate name is refused', async () => {
    await owner.page.goto(page);
    const n1 = await owner.page.inputValue('#nb-name');
    await act(owner.page, null, async (p) => { await p.selectOption('#nb-level', 'intermediate'); await p.click('form:has(#nb-name) button[type=submit]'); });
    const n2 = await owner.page.inputValue('#nb-name');
    await act(owner.page, null, async (p) => { await p.selectOption('#nb-level', 'beginner'); await p.selectOption('#nb-format', 'round_robin'); await p.click('form:has(#nb-name) button[type=submit]'); });
    const dup = await act(owner.page, null, async (p) => { await p.fill('#nb-name', 'bracket a'); await p.click('form:has(#nb-name) button[type=submit]'); });
    const rows = await db('SELECT name, level, format FROM tournament_bracket WHERE tournament_id=$1 ORDER BY sort', [(await T()).id]);
    await owner.page.goto(page);
    const heads = await owner.page.locator('section[id^="b-"] h2').allTextContents();
    return [n1 === 'Bracket A' && n2 === 'Bracket B' && rows.length === 2 && rows[0].level === 'intermediate' && rows[1].format === 'round_robin' && /already a bracket/.test(dup)
      && /Bracket A Intermediate/.test(heads[0]) && /Bracket B Beginner/.test(heads[1]),
      `heads=${JSON.stringify(heads)} dup="${dup.slice(-50)}" defaults=${n1},${n2} rows=${JSON.stringify(rows)}`];
  });

  await check('TRN-03', 'Six teams in Bracket A make a knockout of 8 with two byes: seeds 1 and 2 go straight to the semifinals; columns are named', async () => {
    const A1 = await bracket('Bracket A');
    await act(owner.page, page, async (p) => { await p.fill(`#en-${A1.id}`, TEAMS.join('\n') + '\n\nana cruz & ben reyes'); await p.click(`form:has(#en-${A1.id}) button[type=submit]`); });
    const saved = await db('SELECT name, seed FROM tournament_entry WHERE bracket_id=$1 ORDER BY seed', [A1.id]);
    await act(owner.page, null, async (p) => { await p.click(`#b-${A1.id} button:has-text("Make the bracket")`); });
    const m = await matches(A1.id);
    const byes = m.filter((x) => x.bye);
    const semis = m.filter((x) => x.round === 2);
    const cols = await owner.page.locator(`#b-${A1.id} .bk-round-name`).allInnerTexts();
    return [saved.length === 6 && m.length === 7 && byes.length === 2 && semis[0].a === TEAMS[0] && semis[1].a === TEAMS[1] && cols.join('|').toLowerCase() === 'quarterfinals|semifinals|final',
      `entries=${saved.length} matches=${m.length} byes=${byes.length} semis=${semis.map((x) => `${x.a}|${x.b}`)} cols=${cols}`];
  });

  await check('TRN-04', 'Staff enter a quarterfinal score; the winner moves into the semifinal. A tie and a non-number are refused', async () => {
    const A1 = await bracket('Bracket A');
    const qf = (await matches(A1.id)).filter((x) => x.round === 1 && !x.bye);
    await staff.page.goto(page);
    const tie = await score(staff, A1.id, qf[0].id, 9, 9);
    // The browser blocks letters (pattern attribute); replay the post to prove the server refuses them too.
    await staff.page.goto(page);
    const sf0 = await captureForm(staff.page, staff.page.locator(`#m-${qf[0].id} form.bk-form`));
    const jr = await replay(staff.page, page, sf0, { score_a: 'x', score_b: '3' });
    const junk = decodeURIComponent(jr.location);
    const ok = await score(staff, A1.id, qf[0].id, 11, 7);
    const after = await matches(A1.id);
    const sf = after.find((x) => x.round === 2 && (x.a === qf[0].a || x.b === qf[0].a));
    const [audit] = await db("SELECT count(*)::int AS n FROM audit_log WHERE action='tournament.score' AND target_id=$1", [qf[0].id]);
    return [/needs a winner/.test(tie) && /numbers from 0 to 99/.test(junk) && /Score saved/.test(ok) && !!sf && audit.n === 1,
      `tie="${tie.slice(-50)}" junk="${junk.slice(-45)}" ok=${/Score saved/.test(ok)} moved=${sf ? `${sf.a} vs ${sf.b}` : 'no'} audit=${audit.n}`];
  });

  await check('TRN-05', 'Correcting a score moves the new winner on; once the next match has a score, the earlier score is locked', async () => {
    const A1 = await bracket('Bracket A');
    const qf = (await matches(A1.id)).filter((x) => x.round === 1 && !x.bye);
    await score(staff, A1.id, qf[0].id, 5, 11); // the other side wins now
    let m = await matches(A1.id);
    const sf = m.find((x) => x.round === 2 && (x.entry_a === qf[0].entry_b || x.entry_b === qf[0].entry_b));
    const firstGone = !m.some((x) => x.round === 2 && (x.entry_a === qf[0].entry_a || x.entry_b === qf[0].entry_a));
    await score(staff, A1.id, qf[1].id, 11, 2);
    m = await matches(A1.id);
    const sfReady = m.find((x) => x.id === sf.id);
    await score(staff, A1.id, sf.id, 11, 6);
    const locked = await score(staff, A1.id, qf[0].id, 11, 5);
    return [!!sf && firstGone && sfReady.entry_a && sfReady.entry_b && /already has a score/.test(locked), `newWinnerIn=${!!sf} oldRemoved=${firstGone} locked="${locked.slice(-60)}"`];
  });

  await check('TRN-06', 'Playing on to the final shows the champion on the bracket', async () => {
    const A1 = await bracket('Bracket A');
    let m = await matches(A1.id);
    for (const x of m.filter((y) => y.round === 2 && y.score_a == null)) {
      await staff.page.goto(page);
      if (x.entry_a && x.entry_b) await score(staff, A1.id, x.id, 11, 9);
    }
    m = await matches(A1.id);
    const fin = m.find((x) => x.round === 3);
    await staff.page.goto(page);
    await score(staff, A1.id, fin.id, 8, 11);
    const champ = await staff.page.locator(`#b-${A1.id} .bk-champ`).innerText();
    const exp = (await matches(A1.id)).find((x) => x.round === 3).b;
    return [champ.includes(exp), `champion="${champ}" expected="${exp}"`];
  });

  await check('TRN-07', 'Round robin of four: six matches, standings by wins then point difference, draws allowed', async () => {
    const B1 = await bracket('Bracket B');
    await act(owner.page, page, async (p) => { await p.fill(`#en-${B1.id}`, 'Mia Paz\nNoel Ramos\nOla Santos\nPaul Tiu'); await p.click(`form:has(#en-${B1.id}) button[type=submit]`); });
    await act(owner.page, null, async (p) => { await p.click(`#b-${B1.id} button:has-text("Make the schedule")`); });
    const m = await matches(B1.id);
    await staff.page.goto(page);
    await score(staff, B1.id, m[0].id, 11, 3);
    await score(staff, B1.id, m[1].id, 7, 7);
    await staff.page.goto(page);
    const rows = await staff.page.locator(`#b-${B1.id} .bk-table tbody tr`).allInnerTexts();
    const first = m[0].a;
    return [m.length === 6 && rows.length === 4 && rows[0].includes(first) && rows.some((r) => /1 drawn/.test(r)), `matches=${m.length} table=${JSON.stringify(rows.map((r) => r.replace(/\s+/g, ' ')))}`];
  });

  await check('TRN-08', 'Entries are locked once matches exist (a replayed save is refused); reset needs the confirm box', async () => {
    const A1 = await bracket('Bracket A');
    // Capture the entries form from a not-yet-generated bracket, then point it at Bracket A.
    await act(owner.page, page, async (p) => { await p.fill('#nb-name', 'Bracket C'); await p.click('form:has(#nb-name) button[type=submit]'); });
    const C = await bracket('Bracket C');
    await owner.page.goto(page); // a full load: after a client-side navigation React leaves out the hidden action id
    const fields = await captureForm(owner.page, owner.page.locator(`form:has(#en-${C.id})`));
    const r = await replay(owner.page, page, fields, { bracket_id: A1.id, entries: 'Intruder Team' });
    const kept = await db('SELECT count(*)::int AS n FROM tournament_entry WHERE bracket_id=$1', [A1.id]);
    const noConfirm = await act(owner.page, page, async (p) => { await p.locator(`#b-${A1.id} summary`).click(); await p.click(`#b-${A1.id} button:has-text("Reset bracket")`); });
    const still = await db('SELECT count(*)::int AS n FROM tournament_match WHERE bracket_id=$1', [A1.id]);
    return [/already made/.test(decodeURIComponent(r.location + r.body)) && kept[0].n === 6 && /Tick the box/.test(noConfirm) && still[0].n === 7,
      `replay=${r.status} ${decodeURIComponent(r.location).slice(-60)} body=${r.body.slice(0, 120).replace(/\s+/g, ' ')} entries=${kept[0].n} reset="${noConfirm.slice(-40)}" matches=${still[0].n}`];
  });

  await check('TRN-09', 'Staff cannot create brackets or tournaments; another venue’s owner cannot score or change this tournament', async () => {
    const t = await T();
    const A1 = await bracket('Bracket A');
    await owner.page.goto(page);
    const addF = await captureForm(owner.page, owner.page.locator('form:has(#nb-name)'));
    const r1 = await replay(staff.page, page, addF, { name: 'Staff Bracket' });
    const m = (await matches(A1.id)).find((x) => x.round === 3);
    const scoreF = await captureForm(owner.page, owner.page.locator(`#m-${m.id} form.bk-form`));
    const r2 = await replay(ownerB.page, page, scoreF, { score_a: '0', score_b: '11' });
    const r3 = await replay(ownerB.page, page, scoreF, { venue_id: Bv.id, score_a: '0', score_b: '11' });
    const r4 = await replay(anon.page, page, scoreF, { score_a: '0', score_b: '11' });
    const staffView = await staff.page.goto(page).then(async () => ({ add: await staff.page.locator('#nb-name').count(), del: await staff.page.locator('text=Delete tournament').count() }));
    const after = (await matches(A1.id)).find((x) => x.round === 3);
    const sb = await db("SELECT count(*)::int AS n FROM tournament_bracket WHERE tournament_id=$1 AND name='Staff Bracket'", [t.id]);
    return [sb[0].n === 0 && after.score_a === m.score_a && after.score_b === m.score_b && staffView.add === 0 && staffView.del === 0,
      `staffAdd=${r1.status}→${r1.location.slice(0, 50)} ownerB=${r2.status}→${r2.location.slice(0, 50)} / ${r3.status}→${r3.location.slice(0, 50)} anon=${r4.status}→${r4.location.slice(0, 40)} bracketsMade=${sb[0].n} final=${after.score_a}-${after.score_b} (was ${m.score_a}-${m.score_b}) staffSeesForms=${JSON.stringify(staffView)}`];
  });

  await check('TRN-10', 'Published: the public page shows both brackets, short names only, the champion, and no horizontal scroll on a phone', async () => {
    const pubMsg = await act(owner.page, page, async (p) => { await p.click('button:has-text("Publish")'); });
    const t = await T();
    await phone.page.goto(`${B}/t/${t.code}`);
    const text = await phone.page.locator('main').textContent(); // textContent: headings are uppercased by CSS
    const overflow = await phone.page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    const robots = await phone.page.locator('meta[name=robots]').getAttribute('content');
    const forms = await phone.page.locator('form').count();
    return [/Published/.test(pubMsg) && /Bracket A/.test(text) && /Bracket B/.test(text) && /Ana C\. & Ben R\./.test(text) && !/Ana Cruz/.test(text) && /Champion/.test(text) && !overflow && /noindex/.test(robots) && forms === 0,
      `msg="${pubMsg.slice(-50)}" A=${/Bracket A/.test(text)} B=${/Bracket B/.test(text)} champ=${/Champion/.test(text)} short=${/Ana C\. & Ben R\./.test(text)} fullName=${/Ana Cruz/.test(text)} overflow=${overflow} robots=${robots} forms=${forms}`];
  });

  await check('TRN-11', 'The venue page lists the published tournament; hiding it makes the public page 404 again', async () => {
    const t = await T();
    await anon.page.goto(`${B}/venues/${A.slug}`);
    const listed = await anon.page.locator(`a[href="/t/${t.code}"]`).count();
    await act(owner.page, page, async (p) => { await p.click('button:has-text("Hide from public")'); });
    const hidden = (await anon.page.goto(`${B}/t/${t.code}`)).status();
    await act(owner.page, page, async (p) => { await p.click('button:has-text("Publish")'); });
    return [listed === 1 && hidden === 404, `listed=${listed} afterHide=${hidden}`];
  });

  await check('TRN-12', 'Deleting needs the confirm box; with it, the tournament, brackets and matches are gone and the link 404s', async () => {
    const t = await T();
    const no = await act(owner.page, page, async (p) => { await p.locator('summary:has-text("Tournament settings")').click(); await p.click('button:has-text("Delete tournament")'); });
    const yes = await act(owner.page, page, async (p) => { await p.locator('summary:has-text("Tournament settings")').click(); await p.locator('form:has(button:has-text("Delete tournament")) input[name=confirm]').check(); await p.click('button:has-text("Delete tournament")'); });
    const left = await db('SELECT (SELECT count(*) FROM tournament WHERE id=$1)::int AS t, (SELECT count(*) FROM tournament_bracket WHERE tournament_id=$1)::int AS b', [t.id]);
    const pub = (await anon.page.goto(`${B}/t/${t.code}`)).status();
    return [/Tick the box/.test(no) && /Deleted/.test(yes) && left[0].t === 0 && left[0].b === 0 && pub === 404, `no="${no.slice(-40)}" yes="${yes.slice(-40)}" left=${JSON.stringify(left[0])} public=${pub}`];
  });

  await b.close();
  const pass = results.filter((r) => r.pass).length;
  console.log(`\n${pass}/${results.length} tournament checks passed.`);
  await pool.end();
  process.exit(pass === results.length ? 0 : 1);
})().catch(async (e) => { console.error('TOURNAMENT CRASH', e.message.split('\n').slice(0, 4).join(' | ')); process.exit(1); });
