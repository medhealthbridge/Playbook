// End-to-end checks for "Ask the venue": the chat bot (auto answers, owner quick answers, own questions),
// sending a question to the venue, the venue inbox and replies, permissions and tenant isolation, blocking,
// limits, and text safety. Run after seed.js, against the dev database only.
// Uses venues "Alpha Pickle" (owner/manager/facilitator) and "Bravo Pickle" (another owner), and new @playbook.test players.
const { chromium } = require('playwright');
const { B, db, pool, env, login, signupApi, captureForm, replay, check, results, until } = require('./lib');

const done = (u) => /[?&](ok|error)=/.test(String(u));
(async () => {
  const b = await chromium.launch();
  const [A] = await db("SELECT id, slug FROM venue WHERE name='Alpha Pickle'");
  const [Bv] = await db("SELECT id, slug FROM venue WHERE name='Bravo Pickle'");
  const [{ t: T0 }] = await db('SELECT now()::text AS t');
  // Start from a clean slate for these two venues' chat data (QA venues only).
  await db('DELETE FROM venue_faq WHERE venue_id = ANY($1)', [[A.id, Bv.id]]);
  await db('DELETE FROM venue_inquiry WHERE venue_id = ANY($1)', [[A.id, Bv.id]]);
  await db('DELETE FROM venue_ask WHERE venue_id = ANY($1)', [[A.id, Bv.id]]);
  await db('DELETE FROM venue_message_block WHERE venue_id = ANY($1)', [[A.id, Bv.id]]);

  const c0 = await b.newContext();
  const P = ['gia', 'hal', 'ivy'].map((k) => ({ key: k, name: `${k[0].toUpperCase()}${k.slice(1)} Msg`, email: `msg-${k}-qa@playbook.test` }));
  for (const p of P) { for (let t = 0; t < 6; t++) { const r = await signupApi(c0.request, p.name, p.email); if (r.status !== 429) break; await new Promise((z) => setTimeout(z, 4000)); } }
  const u = {};
  for (const p of P) u[p.key] = await login(b, p.email);
  const [gia] = await db(`SELECT id FROM "user" WHERE email='msg-gia-qa@playbook.test'`);
  const owner = await login(b, 'ownera-qa@playbook.test');
  const staff = await login(b, 'staffa-qa@playbook.test');
  const ownerB = await login(b, 'ownerb-qa@playbook.test');
  const anon = await b.newContext().then(async (ctx) => ({ ctx, page: await ctx.newPage() }));
  const phone = await b.newContext({ viewport: { width: 390, height: 844 } }).then(async (ctx) => ({ ctx, page: await ctx.newPage() }));
  const act = async (page, url, fn) => { if (url) await page.goto(url); await fn(page); await page.waitForURL(done, { timeout: 30000 }); return decodeURIComponent(page.url()); };

  /** Ask the bot on a venue page and return the newest answer bubble's text. */
  const ask = async (page, question, slug = A.slug) => {
    if (!page.url().includes(`/venues/${slug}`)) await page.goto(`${B}/venues/${slug}`);
    const before = await page.locator('.ask-bot').count();
    await page.fill('#ask-q', question);
    await page.click('.ask-form button[type=submit]');
    await until(async () => (await page.locator('.ask-bot').count()) > before, 20000);
    return (await page.locator('.ask-bot').last().innerText()).trim();
  };

  // ---------------------------------------------------------------- the bot
  await check('MSG-01', 'Signed out, a visitor asks in Tagalog and gets the price from the venue’s own court rates', async () => {
    const a = await ask(anon.page, 'Magkano po per hour?');
    const row = await until(async () => (await db("SELECT topic, user_id FROM venue_ask WHERE venue_id=$1 AND question='Magkano po per hour?'", [A.id]))[0]);
    return [/Pickleball: ₱500 per hour/.test(a) && row?.topic === 'prices' && row.user_id === null, `answer="${a.slice(0, 90)}" logged=${JSON.stringify(row)}`];
  });
  await check('MSG-02', 'Tapping a suggested question answers it (opening hours), and works at phone width', async () => {
    await phone.page.goto(`${B}/venues/${A.slug}`);
    const chip = phone.page.locator('.ask-chips button', { hasText: 'opening hours' });
    await chip.click();
    await until(async () => (await phone.page.locator('.ask-bot').count()) > 0, 20000);
    const a = (await phone.page.locator('.ask-bot').last().innerText()).trim();
    const overflow = await phone.page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    return [/We're open daily, \d/.test(a) && !overflow, `answer="${a}" horizontalScroll=${overflow}`];
  });
  await check('MSG-03', 'Unanswered until the owner answers: owner taps a ready answer for parking, then the bot gives it; switching it off stops it', async () => {
    const before = await ask(anon.page, 'may parking ba?');
    await act(owner.page, `${B}/venue/${A.id}?tab=answers`, async (p) => {
      const f = p.locator('form#q-parking');
      await f.locator('.qa-choice', { hasText: 'Free parking for players.' }).click();
      await f.locator('button[type=submit]').click();
    });
    const after = await ask(anon.page, 'may parking ba kayo?');
    await act(owner.page, `${B}/venue/${A.id}?tab=answers`, async (p) => { const f = p.locator('form#q-parking'); await f.locator('input[name=enabled]').uncheck(); await f.locator('button[type=submit]').click(); });
    const off = await ask(anon.page, 'parking?');
    await act(owner.page, `${B}/venue/${A.id}?tab=answers`, async (p) => { const f = p.locator('form#q-parking'); await f.locator('input[name=enabled]').check(); await f.locator('button[type=submit]').click(); });
    return [/not sure/.test(before) && /Free parking for players\./.test(after) && /not sure/.test(off), `before="${before.slice(0, 40)}" after="${after}" off="${off.slice(0, 40)}"`];
  });
  await check('MSG-04', 'Owner adds their own question with keywords; the bot answers it; edits show up; removing it stops it', async () => {
    await act(owner.page, `${B}/venue/${A.id}?tab=answers`, async (p) => { await p.fill('#oq-new', 'Do you have a sauna?'); await p.fill('#ok-new', 'sauna, steam room'); await p.fill('#oa-new', 'Yes, free for players.'); await p.click('form:has(#oq-new) button[type=submit]'); });
    const a1 = await ask(anon.page, 'pwede ba mag steam room after?');
    const [row] = await db('SELECT id, keywords FROM venue_faq WHERE venue_id=$1 AND topic_key IS NULL', [A.id]);
    await act(owner.page, `${B}/venue/${A.id}?tab=answers`, async (p) => { await p.fill(`#oa-${row.id}`, 'Yes, open 7 AM to 9 PM.'); await p.click(`form:has(#oa-${row.id}) button:has-text("Save")`); });
    const a2 = await ask(anon.page, 'sauna?');
    await act(owner.page, `${B}/venue/${A.id}?tab=answers`, async (p) => { await p.click(`form:has(input[name=id][value="${row.id}"]) button:has-text("Remove")`); });
    const a3 = await ask(anon.page, 'sauna??');
    return [/free for players/.test(a1) && /7 AM to 9 PM/.test(a2) && /not sure/.test(a3) && row.keywords.join() === 'sauna,steam room', `a1="${a1}" a2="${a2}" a3="${a3.slice(0, 30)}" kw=${row.keywords}`];
  });

  // ---------------------------------------------------------------- sending to the venue, inbox, replies
  let inqId;
  await check('MSG-05', 'Unanswered question: signed out sees "Sign in to send"; a signed-in player sends it and a conversation opens for the venue', async () => {
    const a = await ask(anon.page, 'Can I bring my drone to film our game?');
    const signIn = await anon.page.locator('.ask-bot').last().locator('a', { hasText: 'Sign in to send' }).count();
    await ask(u.gia.page, 'Can I bring my drone to film our game?');
    await u.gia.page.locator('.ask-bot').last().locator('button', { hasText: 'Send to the venue' }).click();
    const prefilled = await u.gia.page.inputValue('#ask-body');
    await u.gia.page.click('.ask-send button[type=submit]');
    await u.gia.page.waitForURL(/\/messages\/[0-9a-f-]{36}/, { timeout: 30000 });
    inqId = u.gia.page.url().split('?')[0].split('/').pop();
    const [i] = await db('SELECT status, venue_unread, subject, (SELECT count(*)::int FROM venue_inquiry_message WHERE inquiry_id=$1) AS n FROM venue_inquiry WHERE id=$1', [inqId]);
    await owner.page.goto(`${B}/venue/${A.id}?tab=messages`);
    const tab = await owner.page.locator('nav a', { hasText: /Messages \(1\)/ }).count() + await owner.page.locator('a', { hasText: /^Messages \(1\)$/ }).count();
    const listed = await owner.page.locator(`a[href="/messages/${inqId}"]`).count();
    return [/not sure/.test(a) && signIn === 1 && prefilled.includes('drone') && i.status === 'open' && i.venue_unread && i.n === 1 && tab > 0 && listed === 1,
      `signIn=${signIn} prefilled=${!!prefilled} inquiry=${JSON.stringify(i)} tabCount=${tab} listed=${listed}`];
  });
  await check('MSG-06', 'Owner replies and saves it as a quick answer: the player sees the reply (unread badge), and the bot now answers that question', async () => {
    await act(owner.page, `${B}/messages/${inqId}`, async (p) => { await p.fill('#reply', 'Drones are fine outside playing hours. Ask the desk first.'); await p.check('input[name=save_faq]'); await p.click('form:has(#reply) button[type=submit]'); });
    const [i] = await db('SELECT status, player_unread, venue_unread FROM venue_inquiry WHERE id=$1', [inqId]);
    await u.gia.page.goto(`${B}/messages`);
    const badge = await u.gia.page.locator('.badge', { hasText: 'new reply' }).count();
    await u.gia.page.goto(`${B}/messages/${inqId}`);
    const shown = await u.gia.page.locator('.msg-theirs p', { hasText: 'Drones are fine' }).count();
    const [r2] = await db('SELECT player_unread FROM venue_inquiry WHERE id=$1', [inqId]);
    const bot = await ask(u.hal.page, 'is a drone allowed?');
    return [i.status === 'answered' && i.player_unread && !i.venue_unread && badge === 1 && shown === 1 && r2.player_unread === false && /Drones are fine/.test(bot),
      `after reply=${JSON.stringify(i)} badge=${badge} shown=${shown} readAfterOpen=${!r2.player_unread} bot="${bot.slice(0, 50)}"`];
  });
  await check('MSG-07', 'Isolation: another player and another venue’s owner get "not found" for the conversation; signed out goes to sign-in', async () => {
    const s1 = (await u.hal.page.goto(`${B}/messages/${inqId}`)).status();
    const s2 = (await ownerB.page.goto(`${B}/messages/${inqId}`)).status();
    const s3 = (await ownerB.page.goto(`${B}/messages/00000000-0000-0000-0000-000000000000`)).status();
    await anon.page.goto(`${B}/messages/${inqId}`);
    const toLogin = /\/login\?next=/.test(anon.page.url());
    const leak = (await ownerB.page.content()).includes('drone');
    await ownerB.page.goto(`${B}/venue/${Bv.id}?tab=messages`);
    const inB = await ownerB.page.locator(`a[href="/messages/${inqId}"]`).count();
    return [s1 === 404 && s2 === 404 && s3 === 404 && toLogin && !leak && inB === 0, `otherPlayer=${s1} otherOwner=${s2} unknownId=${s3} signedOut→login=${toLogin} listedAtB=${inB}`];
  });
  await check('MSG-08', 'Facilitator reads the conversation but has no reply form, and a replayed reply from them is refused', async () => {
    await staff.page.goto(`${B}/messages/${inqId}`);
    const reads = await staff.page.locator('.msg p', { hasText: 'drone' }).count();
    const form = await staff.page.locator('#reply').count();
    await owner.page.goto(`${B}/messages/${inqId}`);
    const fields = await captureForm(owner.page, owner.page.locator('form:has(#reply)'));
    const r = await replay(staff.page, `${B}/messages/${inqId}`, fields, { body: 'staff sneaking a reply' });
    const [n] = await db("SELECT count(*)::int AS n FROM venue_inquiry_message WHERE inquiry_id=$1 AND body LIKE 'staff sneaking%'", [inqId]);
    return [reads > 0 && form === 0 && n.n === 0, `reads=${reads} replyForm=${form} replay=${r.status} inserted=${n.n}`];
  });
  await check('MSG-09', 'Cross-venue: Bravo’s owner replaying Quick answers and reply actions against Alpha changes nothing', async () => {
    await ownerB.page.goto(`${B}/venue/${Bv.id}?tab=answers`);
    const qf = await captureForm(ownerB.page, ownerB.page.locator('form#q-parking'));
    await replay(ownerB.page, `${B}/venue/${Bv.id}?tab=answers`, qf, { venue_id: A.id, answer: 'HIJACKED', enabled: '1' });
    const [faq] = await db("SELECT answer FROM venue_faq WHERE venue_id=$1 AND topic_key='parking'", [A.id]);
    await owner.page.goto(`${B}/messages/${inqId}`);
    const rf = await captureForm(owner.page, owner.page.locator('form:has(#reply)'));
    await replay(ownerB.page, `${B}/messages/${inqId}`, rf, { body: 'bravo reply' });
    const [n] = await db("SELECT count(*)::int AS n FROM venue_inquiry_message WHERE inquiry_id=$1 AND body='bravo reply'", [inqId]);
    const ownStart = await db("SELECT count(*)::int AS n FROM venue_faq WHERE answer='HIJACKED'");
    return [faq.answer !== 'HIJACKED' && n.n === 0 && ownStart[0].n === 0, `alpha parking="${faq.answer}" bravoReplyInserted=${n.n}`];
  });
  await check('MSG-10', 'A player replaying the owner’s Quick answers form is refused', async () => {
    await owner.page.goto(`${B}/venue/${A.id}?tab=answers`);
    const qf = await captureForm(owner.page, owner.page.locator('form#q-wifi'));
    const r = await replay(u.hal.page, `${B}/venue/${A.id}?tab=answers`, qf, { answer: 'player wrote this', enabled: '1' });
    const rows = await db("SELECT count(*)::int AS n FROM venue_faq WHERE venue_id=$1 AND answer='player wrote this'", [A.id]);
    return [rows[0].n === 0, `replay=${r.status} ${r.location.slice(0, 40)} saved=${rows[0].n}`];
  });

  // ---------------------------------------------------------------- blocking, limits, safety
  await check('MSG-11', 'Block: the player can’t reply or start a new conversation with this venue (the bot still answers); unblock restores it', async () => {
    await act(owner.page, `${B}/messages/${inqId}`, async (p) => { await p.fill('#block-reason', 'QA test'); await p.click('button:has-text("Block this player")'); });
    await u.gia.page.goto(`${B}/messages/${inqId}`);
    const noForm = (await u.gia.page.locator('#reply').count()) === 0;
    await owner.page.goto(`${B}/messages/${inqId}`);
    const rf = await captureForm(owner.page, owner.page.locator('form:has(#reply)'));
    await replay(u.gia.page, `${B}/messages/${inqId}`, rf, { body: 'blocked but trying' });
    const [n] = await db("SELECT count(*)::int AS n FROM venue_inquiry_message WHERE inquiry_id=$1 AND body='blocked but trying'", [inqId]);
    await ask(u.gia.page, 'Can I bring a speaker?');
    const botOk = /not sure/.test(await u.gia.page.locator('.ask-bot').last().innerText());
    await u.gia.page.locator('.ask-bot').last().locator('button', { hasText: 'Send to the venue' }).click();
    const url = await act(u.gia.page, null, async (p) => p.click('.ask-send button[type=submit]'));
    const refused = /error=This venue isn't accepting messages/.test(url);
    await act(owner.page, `${B}/venue/${A.id}?tab=answers`, async (p) => p.click(`form:has(input[name=user_id][value="${gia.id}"]) button:has-text("Unblock")`));
    await u.gia.page.goto(`${B}/messages/${inqId}`);
    const back = (await u.gia.page.locator('#reply').count()) === 1;
    return [noForm && n.n === 0 && botOk && refused && back, `replyFormHidden=${noForm} replayInserted=${n.n} botStillAnswers=${botOk} newConversationRefused=${refused} afterUnblock=${back}`];
  });
  await check('MSG-12', 'Bot limit: after 20 questions in 10 minutes from one account, the next is refused with a friendly message', async () => {
    await db("INSERT INTO venue_ask (venue_id, user_id, client_key, question) SELECT $1, id, 'qa-flood', 'flood' FROM \"user\", generate_series(1,20) WHERE email='msg-ivy-qa@playbook.test'", [A.id]);
    const a = await ask(u.ivy.page, 'Magkano?');
    await db("DELETE FROM venue_ask WHERE client_key='qa-flood'");
    const after = await ask(u.ivy.page, 'Magkano?');
    return [/a lot of questions/.test(a) && /₱500/.test(after), `limited="${a.slice(0, 60)}" afterReset="${after.slice(0, 40)}"`];
  });
  await check('MSG-13', 'Conversation limit: a 6th new conversation with one venue in a day is refused; nothing is created', async () => {
    const [ivy] = await db(`SELECT id FROM "user" WHERE email='msg-ivy-qa@playbook.test'`);
    await db("INSERT INTO venue_inquiry (venue_id, user_id, subject) SELECT $1, $2, 'qa limit '||g FROM generate_series(1,5) g", [A.id, ivy.id]);
    await ask(u.ivy.page, 'Can I bring a cooler?');
    await u.ivy.page.locator('.ask-bot').last().locator('button', { hasText: 'Send to the venue' }).click();
    const url = await act(u.ivy.page, null, async (p) => p.click('.ask-send button[type=submit]'));
    const [n] = await db('SELECT count(*)::int AS n FROM venue_inquiry WHERE user_id=$1', [ivy.id]);
    await db("DELETE FROM venue_inquiry WHERE user_id=$1 AND subject LIKE 'qa limit %'", [ivy.id]);
    return [/error=You've started a lot of conversations today/.test(url) && n.n === 5, `url=${url.split('?')[1]?.slice(0, 60)} conversations=${n.n}`];
  });
  await check('MSG-14', 'Text safety: HTML shows as text (no element created), control characters are stripped, and long messages are cut to 1000', async () => {
    await act(u.gia.page, `${B}/messages/${inqId}`, async (p) => { await p.fill('#reply', '<img src=x onerror="window.__xss=1">'); await p.click('form:has(#reply) button[type=submit]'); });
    const literal = await until(async () => u.gia.page.locator('.msg p', { hasText: '<img src=x' }).count());
    const injected = await u.gia.page.locator('.thread img').count();
    const xss = await u.gia.page.evaluate(() => window.__xss === 1);
    await owner.page.goto(`${B}/messages/${inqId}`);
    const rf = await captureForm(owner.page, owner.page.locator('form:has(#reply)'));
    await replay(u.gia.page, `${B}/messages/${inqId}`, rf, { body: `ctrl\u0007‮chars ${'y'.repeat(1500)}` });
    const [m] = await db("SELECT body, length(body) AS len FROM venue_inquiry_message WHERE inquiry_id=$1 AND body LIKE 'ctrl%' ORDER BY id DESC LIMIT 1", [inqId]);
    return [literal === 1 && injected === 0 && !xss && m && m.len === 1000 && m.body.startsWith('ctrlchars '), `literal=${literal} imgElements=${injected} scriptRan=${xss} storedLen=${m?.len} start="${m?.body.slice(0, 12)}"`];
  });
  await check('MSG-15', 'Venue staff can’t open a conversation with their own venue; a suspended venue’s bot logs nothing', async () => {
    await ask(staff.page, 'Do you sell grip tape?');
    await staff.page.locator('.ask-bot').last().locator('button', { hasText: /Send to the venue/ }).click().catch(() => {});
    const url = await act(staff.page, null, async (p) => p.click('.ask-send button[type=submit]'));
    await db("UPDATE venue SET status='suspended' WHERE id=$1", [Bv.id]);
    await anon.page.goto(`${B}/venues/${A.slug}`);
    await anon.page.fill('#ask-q', 'magkano?');
    // Tamper with the venue id after typing (React restores the field on each keystroke).
    await anon.page.evaluate((id) => { document.querySelector('.ask-form input[name=venue_id]').value = id; }, Bv.id);
    const before = await anon.page.locator('.ask-bot').count();
    await anon.page.click('.ask-form button[type=submit]');
    await until(async () => (await anon.page.locator('.ask-bot').count()) > before, 20000);
    const msg = (await anon.page.locator('.ask-bot').last().innerText()).trim();
    await db("UPDATE venue SET status='active' WHERE id=$1", [Bv.id]);
    const [n] = await db('SELECT count(*)::int AS n FROM venue_ask WHERE venue_id=$1', [Bv.id]);
    return [/error=You're on this venue's team/.test(url) && /isn't taking questions/.test(msg) && n.n === 0, `staff=${url.split('?')[1]?.slice(0, 50)} suspended="${msg}" logged=${n.n}`];
  });
  await check('MSG-16', 'Owner sees "Questions the bot couldn’t answer" with counts, and Done moves a conversation out of Active', async () => {
    await owner.page.goto(`${B}/venue/${A.id}?tab=answers`);
    const listed = await owner.page.locator('li', { hasText: 'Can I bring my drone to film our game?' }).count();
    await act(owner.page, `${B}/messages/${inqId}`, async (p) => p.click('button:has-text("Mark as done")'));
    await owner.page.goto(`${B}/venue/${A.id}?tab=messages`);
    const active = await owner.page.locator(`a[href="/messages/${inqId}"]`).count();
    await owner.page.goto(`${B}/venue/${A.id}?tab=messages&view=done`);
    const doneList = await owner.page.locator(`a[href="/messages/${inqId}"]`).count();
    return [listed >= 1 && active === 0 && doneList === 1, `unansweredListed=${listed} inActive=${active} inDone=${doneList}`];
  });
  await check('MSG-17', 'Cron deletes bot questions older than 90 days and keeps recent ones', async () => {
    await db("INSERT INTO venue_ask (venue_id, client_key, question, created_at) VALUES ($1,'qa-old','old question', now() - interval '91 days'), ($1,'qa-old','recent question', now() - interval '89 days')", [A.id]);
    const r = await anon.ctx.request.get(`${B}/api/cron/invoices`, { headers: { authorization: `Bearer ${env.CRON_SECRET}` } });
    const left = await db("SELECT question FROM venue_ask WHERE client_key='qa-old'");
    const noAuth = (await anon.ctx.request.get(`${B}/api/cron/invoices`)).status();
    await db("DELETE FROM venue_ask WHERE client_key='qa-old'");
    return [r.status() === 200 && left.length === 1 && left[0].question === 'recent question' && noAuth === 401, `cron=${r.status()} kept=${JSON.stringify(left)} withoutSecret=${noAuth}`];
  });
  const errs = await db("SELECT count(*)::int AS n FROM audit_log WHERE action LIKE 'inquiry.%' AND created_at >= $1", [T0]);
  console.log(`  (audit entries for inquiry actions this run: ${errs[0].n})`);

  await b.close();
  const pass = results.filter((r) => r.pass).length;
  console.log(`\n${pass}/${results.length} messages checks passed.`);
  await pool.end();
  process.exit(pass === results.length ? 0 : 1);
})().catch(async (e) => { console.error('MESSAGES CRASH', e.message.split('\n').slice(0, 4).join(' | ')); process.exit(1); });
