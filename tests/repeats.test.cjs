// Repeating tasks: Skip (on to the next date without checking it off) and custom repeats (every N days, weeks on the
// days picked, months or years, or N after it's done), with what older copies of the app make of them.
// The date helpers are run in Node straight from index.html; the rest in the browser, the way the phone uses it.
// Usage: node --test tests/repeats.test.cjs   (PRE_RULES_REF picks the version before custom repeats)
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { serve, launch, phoneContext, seed, dump, ymd, addDays } = require('./lib.cjs');

const REPO = path.resolve(__dirname, '..');
const APP = path.resolve(process.env.NEW_DIR || REPO);
const SRC = fs.readFileSync(path.join(APP, 'index.html'), 'utf8');
// The website as it was before custom repeats (and the Skip button): another device may still run it on the same list.
const PRE_RULES_REF = process.env.PRE_RULES_REF || '15fe230';
const T = ymd(new Date());
const parse = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };

/* ---------- the helpers, in Node, straight from index.html ---------- */
// The date block and the repeat block, run on their own with `S.today` handed in.
function helpers(today) {
  const a = SRC.indexOf('  /* ---------- dates: stored as local YYYY-MM-DD ---------- */');
  const b = SRC.indexOf('  S.today = todayStr();', a);
  const c = SRC.indexOf('  // Repeating tasks: checking one off creates the next one');
  const d = SRC.indexOf('  /* ---------- smart add:', c);
  assert.ok(a > 0 && b > a && c > b && d > c, 'the date and repeat blocks are where this test looks for them');
  const names = ['cleanRepeat', 'cleanRule', 'ruleOf', 'ruleFor', 'plainOf', 'fallbackOf', 'storedRule', 'ruleKey', 'keyRule', 'repeatFields',
    'shownKey', 'rulePhrase', 'keyPhrase', 'anchorFor', 'stepRule', 'rruleOf', 'postponedFrom', 'nextOccurrence', 'seriesOf', 'nextDueOf', 'skipDueOf'];
  const body = `${SRC.slice(a, b)}\n${SRC.slice(c, d)}\nreturn { ${names.join(', ')} };`;
  return new Function('S', 'clean', body)({ today }, s => String(s || '').replace(/\s+/g, ' ').trim());
}
// A task as the page sees it (the parts the repeat helpers read).
const viewOf = (h, raw) => ({ due: raw.due, repeat: raw.due ? h.cleanRepeat(raw.repeat) : null, rule: raw.due ? h.ruleOf(raw) : null,
  repeatAnchor: Number.isInteger(raw.repeatAnchor) ? raw.repeatAnchor : null, seriesFrom: h.postponedFrom(raw) });

// The stepping the app did before custom repeats, word for word: plain repeats must come out the same.
const daysIn = (y, m) => new Date(y, m + 1, 0).getDate();
function oldAnchor(t) {
  if (!t.due || (t.repeat !== 'monthly' && t.repeat !== 'yearly')) return null;
  const d = parse(t.due);
  const a = Number(t.repeatAnchor);
  if (Number.isInteger(a) && a > d.getDate() && a <= 31 && d.getDate() === Math.min(a, daysIn(d.getFullYear(), d.getMonth()))) return a;
  return d.getDate() > 28 ? d.getDate() : null;
}
function oldStep(s, repeat, anchor) {
  const d = parse(s);
  if (repeat === 'daily') d.setDate(d.getDate() + 1);
  else if (repeat === 'weekdays') { do { d.setDate(d.getDate() + 1); } while (d.getDay() === 0 || d.getDay() === 6); }
  else if (repeat === 'weekly') d.setDate(d.getDate() + 7);
  else if (repeat === 'biweekly') d.setDate(d.getDate() + 14);
  else if (repeat === 'yearly') {
    const day = anchor || d.getDate(), month = d.getMonth(), year = d.getFullYear() + 1;
    d.setFullYear(year, month, 1);
    d.setDate(Math.min(day, daysIn(year, month)));
  } else if (repeat === 'monthly') {
    const day = anchor || d.getDate();
    d.setDate(1);
    d.setMonth(d.getMonth() + 1);
    d.setDate(Math.min(day, daysIn(d.getFullYear(), d.getMonth())));
  }
  return ymd(d);
}
// Every N weeks on some days, worked out the long way: the first later day that is one of them, in a week (Monday to
// Sunday) a multiple of N weeks from the week it starts in.
function weeksBrute(from, days, every) {
  const monday = s => addDays(s, -((parse(s).getDay() + 6) % 7));
  const w0 = parse(monday(from));
  for (let i = 1; i < 800; i++) {
    const s = addDays(from, i);
    const weeks = Math.round((parse(monday(s)) - w0) / (7 * 864e5));
    if (weeks % every === 0 && days.includes(parse(s).getDay())) return s;
  }
  return null;
}

test('plain repeats step exactly as before, every day for three years, anchors and leap days too', () => {
  const h = helpers('2026-12-07');
  let n = 0;
  for (let s = '2024-01-01'; s < '2027-01-01'; s = addDays(s, 1)) {
    for (const repeat of ['daily', 'weekdays', 'weekly', 'biweekly', 'monthly', 'yearly']) {
      for (const repeatAnchor of [undefined, 29, 30, 31]) {
        const raw = { due: s, repeat, repeatAnchor };
        const v = viewOf(h, raw);
        assert.equal(h.anchorFor(v), oldAnchor(raw), `anchor ${s} ${repeat} ${repeatAnchor}`);
        assert.equal(h.stepRule(s, h.ruleFor(v), h.anchorFor(v)), oldStep(s, repeat, oldAnchor(raw)), `${s} ${repeat} ${repeatAnchor}`);
        n++;
      }
    }
  }
  assert.ok(n > 25000);
});

test('custom rules step by their pattern: every N days, the days picked every N weeks (weekends kept together), months and years on their day', () => {
  const h = helpers('2026-12-07');
  const step = (s, r, anchor = null) => h.stepRule(s, h.cleanRule(r), anchor);
  assert.equal(step('2026-12-07', { every: 3, unit: 'day' }), '2026-12-10');
  // Every 2 weeks on Monday and Thursday, against the long way round, from every day of a year.
  for (const [days, every] of [[[1, 4], 2], [[0, 6], 2], [[2], 3], [[1, 3, 5], 1], [[0], 1], [[5, 6, 0], 4]]) {
    for (let s = '2026-01-01'; s < '2027-01-01'; s = addDays(s, 1)) {
      assert.equal(step(s, { every, unit: 'week', days }), weeksBrute(s, days, every), `${s} every ${every} weeks on ${days}`);
    }
  }
  // Every other weekend: Sat, Sun, then the Saturday two weeks on.
  let s = '2026-12-12';
  const seen = [];
  for (let i = 0; i < 4; i++) { seen.push(s); s = step(s, { every: 2, unit: 'week', days: [0, 6] }); }
  assert.deepEqual(seen, ['2026-12-12', '2026-12-13', '2026-12-26', '2026-12-27']);
  // Every 2 months on the 31st: shorter months get their last day, and the 31st comes back.
  const v = viewOf(h, { due: '2026-01-31', repeat: 'monthly', repeatRule: { every: 2, unit: 'month', days: null, after: false, plain: 'monthly' } });
  const months = [];
  let m = v.due;
  for (let i = 0; i < 6; i++) { m = h.stepRule(m, h.ruleFor(v), h.anchorFor(v)); months.push(m); }
  assert.deepEqual(months, ['2026-03-31', '2026-05-31', '2026-07-31', '2026-09-30', '2026-11-30', '2027-01-31']);
  assert.equal(step('2024-02-29', { every: 2, unit: 'year' }), '2026-02-28');
});

test('what a repeat saves as: a plain one when it is one, else the nearest plain one with the rule beside it', () => {
  const h = helpers('2026-12-07');
  const mon = '2026-12-07';
  const f = k => h.repeatFields(k, mon);
  assert.deepEqual(f('every:1:week:1'), { repeat: 'weekly', repeatRule: null }, 'the due date’s own weekday is Weekly');
  assert.deepEqual(f('every:2:week:1'), { repeat: 'biweekly', repeatRule: null });
  assert.deepEqual(f('every:1:week:12345'), { repeat: 'weekdays', repeatRule: null });
  assert.deepEqual(f('every:1:week:0123456'), { repeat: 'daily', repeatRule: null });
  assert.deepEqual(f('every:1:day'), { repeat: 'daily', repeatRule: null });
  assert.deepEqual(f('every:1:month'), { repeat: 'monthly', repeatRule: null });
  assert.deepEqual(f('monthly'), { repeat: 'monthly', repeatRule: null });
  assert.deepEqual(f('every:3:day'), { repeat: 'daily', repeatRule: { every: 3, unit: 'day', days: null, after: false, plain: 'daily' } });
  assert.deepEqual(f('every:1:week:14'), { repeat: 'weekdays', repeatRule: { every: 1, unit: 'week', days: [1, 4], after: false, plain: 'weekdays' } });
  assert.deepEqual(f('every:1:week:06'), { repeat: 'daily', repeatRule: { every: 1, unit: 'week', days: [0, 6], after: false, plain: 'daily' } });
  assert.deepEqual(f('every:1:week:3'), { repeat: 'weekly', repeatRule: { every: 1, unit: 'week', days: [3], after: false, plain: 'weekly' } }, 'a Wednesday from a Monday');
  assert.deepEqual(f('every:2:week:14').repeat, 'weekly');
  assert.deepEqual(f('every:3:week').repeat, 'biweekly');
  assert.deepEqual(f('every:6:week').repeat, 'monthly');
  assert.deepEqual(f('every:3:month').repeat, 'monthly');
  assert.deepEqual(f('every:2:year').repeat, 'yearly');
  assert.deepEqual(f('after:2:week'), { repeat: 'biweekly', repeatRule: { every: 2, unit: 'week', days: null, after: true, plain: 'biweekly' } });
  assert.deepEqual(f('after:1:day').repeatRule.after, true, 'after it’s done is never a plain one');
  assert.deepEqual(h.repeatFields('every:3:day', null), { repeat: null, repeatRule: null }, 'no date, no repeat');
  for (const bad of ['', null, 'often', 'every:0:day', 'every:100:day', 'every:2:fortnight', 'every:1:week:7', 'after:2:week:14x']) {
    assert.deepEqual(f(bad), { repeat: null, repeatRule: null }, String(bad));
  }
  // A key and its rule go both ways.
  for (const k of ['every:3:day', 'every:2:week:14', 'after:3:week', 'every:2:year']) assert.equal(h.ruleKey(h.keyRule(k)), k);
});

test('a stored rule counts only beside its own plain repeat; anything else in it is ignored', () => {
  const h = helpers('2026-12-07');
  const rule = { every: 3, unit: 'day', days: null, after: false, plain: 'daily' };
  assert.deepEqual(h.ruleOf({ repeat: 'daily', repeatRule: rule }), { every: 3, unit: 'day', days: null, after: false });
  assert.equal(h.ruleOf({ repeat: 'monthly', repeatRule: rule }), null, 'an older copy changed the repeat: the rule is out of date');
  assert.equal(h.ruleOf({ repeat: null, repeatRule: rule }), null);
  assert.equal(h.ruleOf({ repeat: 'daily', repeatRule: { ...rule, every: 0 } }), null);
  assert.equal(h.ruleOf({ repeat: 'daily', repeatRule: { ...rule, unit: 'hour' } }), null);
  assert.equal(h.ruleOf({ repeat: 'daily', repeatRule: 'every:3:day' }), null);
  assert.deepEqual(h.ruleOf({ repeat: 'weekly', repeatRule: { every: 1, unit: 'week', days: [4, 1, 1, 9], after: false, plain: 'weekly' } }).days, [1, 4]);
  assert.equal(h.ruleOf({ repeat: 'weekly', repeatRule: { every: 2, unit: 'week', days: [1], after: true, plain: 'weekly' } }).days, null, 'after it’s done has no days');
});

test('how they read: in sentences, and as a calendar’s RRULE (the plain ones as before)', () => {
  const h = helpers('2026-12-07');
  const say = k => h.keyPhrase(k, '2026-12-07');
  assert.equal(say('every:3:day'), 'every 3 days');
  assert.equal(say('every:1:week:14'), 'every Monday and Thursday');
  assert.equal(say('every:1:week:135'), 'every Mon, Wed and Fri');
  assert.equal(say('every:2:week:14'), 'every 2 weeks on Monday and Thursday');
  assert.equal(say('every:3:week:2'), 'every 3 weeks on Tuesday');
  assert.equal(say('every:1:week:06'), 'on weekends');
  assert.equal(say('every:2:week:06'), 'every 2 weeks on weekends');
  assert.equal(say('every:3:month'), 'every 3 months');
  assert.equal(say('after:1:day'), 'a day after it’s done');
  assert.equal(say('after:3:week'), '3 weeks after it’s done');
  assert.equal(say('weekdays'), 'on weekdays');
  assert.equal(say('every:1:week:1'), 'weekly');
  const rr = k => h.rruleOf(k, '2026-12-07');
  assert.deepEqual(['daily', 'weekdays', 'weekly', 'biweekly', 'monthly', 'yearly'].map(rr),
    ['FREQ=DAILY', 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', 'FREQ=WEEKLY', 'FREQ=WEEKLY;INTERVAL=2', 'FREQ=MONTHLY', 'FREQ=YEARLY']);
  assert.equal(rr('every:3:day'), 'FREQ=DAILY;INTERVAL=3');
  assert.equal(rr('every:2:week:14'), 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH;WKST=MO');
  assert.equal(rr('every:1:week:06'), 'FREQ=WEEKLY;BYDAY=SU,SA');
  assert.equal(rr('every:3:month'), 'FREQ=MONTHLY;INTERVAL=3');
  assert.equal(rr('after:2:week'), '', 'after it’s done depends on the day it’s done');
  assert.equal(rr(null), '');
});

test('the next date: finished today, and skipped (never before today, never the day it’s on)', () => {
  const today = '2026-12-09'; // a Wednesday
  const h = helpers(today);
  const v = raw => viewOf(h, raw);
  const skip = raw => h.skipDueOf(v(raw));
  const next = raw => h.nextDueOf(v(raw));
  assert.equal(skip({ due: '2026-12-07', repeat: 'daily' }), today, 'missed on Monday: back today');
  assert.equal(skip({ due: today, repeat: 'daily' }), '2026-12-10', 'due today: tomorrow');
  assert.equal(skip({ due: '2026-12-11', repeat: 'daily' }), '2026-12-12', 'not due yet: the one after');
  assert.equal(skip({ due: '2026-12-04', repeat: 'weekdays' }), today, 'missed last Friday: today, a weekday');
  assert.equal(skip({ due: '2026-12-11', repeat: 'weekdays' }), '2026-12-14', 'Friday’s skipped: Monday');
  assert.equal(skip({ due: '2026-12-02', repeat: 'weekly' }), today, 'a week late, and today is its day: today');
  assert.equal(skip({ due: '2026-12-01', repeat: 'weekly' }), '2026-12-15', 'a week late, its day gone by: next week');
  assert.equal(skip({ due: today, repeat: 'weekly', postponed: { from: '2026-12-07', to: today } }), '2026-12-14', 'put off from Monday: next Monday');
  assert.equal(skip({ due: '2026-12-10', repeat: 'daily', postponed: { from: '2026-12-08', to: '2026-12-10' } }), '2026-12-11', 'never the day it’s on');
  assert.equal(skip({ due: '2026-10-31', repeat: 'monthly' }), '2026-12-31', 'its own day of the month');
  assert.equal(skip({ due: '2026-11-30', repeat: 'monthly', repeatAnchor: 31 }), '2026-12-31', 'the anchor holds');
  const every3 = { every: 3, unit: 'day', days: null, after: false, plain: 'daily' };
  assert.equal(skip({ due: '2026-12-08', repeat: 'daily', repeatRule: every3 }), '2026-12-11');
  assert.equal(next({ due: '2026-12-08', repeat: 'daily', repeatRule: every3 }), '2026-12-11', 'finished today: on its pattern');
  const after = { every: 2, unit: 'week', days: null, after: true, plain: 'biweekly' };
  assert.equal(next({ due: '2026-11-20', repeat: 'biweekly', repeatRule: after }), '2026-12-23', 'after it’s done: two weeks from today');
  assert.equal(skip({ due: '2026-11-20', repeat: 'biweekly', repeatRule: after }), '2026-12-23');
  assert.equal(skip({ due: '2026-12-20', repeat: 'biweekly', repeatRule: after }), '2027-01-03', 'not due yet: two weeks after its date');
  const monThu = { every: 1, unit: 'week', days: [1, 4], after: false, plain: 'weekdays' };
  assert.equal(skip({ due: '2026-12-07', repeat: 'weekdays', repeatRule: monThu }), '2026-12-10', 'Monday missed: Thursday');
  assert.equal(next({ due: '2026-12-10', repeat: 'weekdays', repeatRule: monThu }), '2026-12-14', 'Thursday done early: Monday');
});

/* ---------- in the browser ---------- */
let srv, browser;
test.before(async () => { srv = await serve(APP); browser = await launch(); });
test.after(async () => { await browser.close(); await srv.close(); });

// A phone with these tasks on it, opened on Tasks (or the tab given).
async function phone(docs, o = {}) {
  const ctx = await phoneContext(browser, o);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  const fx = {
    docs: { 'lists/l_work': { name: 'Work', color: 2, order: 1 }, ...docs },
    blobs: {},
    local: { 'todo.welcomed': '1', 'todo.swipeTip2': '1', 'todo.summarySeen': T, 'todo.tab': 'tasks', ...(o.local || {}) },
  };
  await seed(page, o.url || srv.url, fx);
  await page.goto((o.url || srv.url) + '/index.html');
  await page.waitForSelector('#board .task, #heroOpen:not([disabled])', { timeout: 20000 });
  await page.waitForTimeout(400);
  return { ctx, page, errors };
}
const now = Date.now();
const task = (title, f = {}) => ({ title, note: '', priority: 0, done: false, due: T, time: null, repeat: null, list: 'l_work', checklist: [],
  createdAt: now - 1e6, doneAt: null, ...f });
const tap = (page, sel) => page.evaluate(s => document.querySelector(s).click(), sel);
const tasksOf = d => Object.entries(d.docs).filter(([k]) => k.startsWith('tasks/')).map(([k, v]) => ({ id: k.slice(6), ...v }));
const openCopies = (d, title) => tasksOf(d).filter(t => t.title === title && !t.done);
// The app's own words for a day in a sentence: "today", "tomorrow", "Mon, Dec 14".
function dayWords(day) {
  if (day === T) return 'today';
  if (day === addDays(T, 1)) return 'tomorrow';
  if (day === addDays(T, -1)) return 'yesterday';
  const d = parse(day);
  return d.toLocaleDateString('en-US', d.getFullYear() === parse(T).getFullYear()
    ? { weekday: 'short', month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' });
}
// Null and missing mean the same to the app.
const solid = o => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined));
// A finger on a row (as in daily.test.cjs): swiped left, its choices show.
async function swipe(page, id, dx) {
  await page.evaluate(({ id, dx }) => {
    const inner = document.querySelector(`.task[data-id="${id}"] .task-inner`);
    const r = inner.getBoundingClientRect();
    const x0 = r.left + r.width / 2, y = r.top + r.height / 2;
    const ev = (name, x) => inner.dispatchEvent(new PointerEvent(name, { bubbles: true, cancelable: true, pointerId: 7, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y, button: 0 }));
    ev('pointerdown', x0);
    for (let i = 1; i <= 12; i++) ev('pointermove', x0 + (dx * i) / 12);
    ev('pointerup', x0 + dx);
  }, { id, dx });
  await page.waitForTimeout(500);
}
async function openTask(page, id) {
  await tap(page, `.task[data-id="${id}"] .task-body, #hero[data-id="${id}"] #heroOpen`);
  await page.waitForSelector('#taskSheet.open');
  await page.waitForTimeout(200);
}
const checkOff = async (page, id) => { await tap(page, `.task[data-id="${id}"] .ring, #hero[data-id="${id}"] #heroDone`); await page.waitForTimeout(400); };

test('Skip: a daily task missed comes back today, a weekly one goes a week on; never marked done, nothing in history, and Undo puts it back', async () => {
  const { ctx, page, errors } = await phone({
    'tasks/t_week': task('Timesheet', { repeat: 'weekly', pinned: true }), // Up next
    'tasks/t_daily': task('Check the walk-in', { due: addDays(T, -2), repeat: 'daily',
      checklist: [{ id: 'a', text: 'Temperatures', done: true }, { id: 'b', text: 'Door seals', done: false }] }),
    'tasks/t_once': task('Call the vendor', { due: addDays(T, -1) }),
  });
  const before = await dump(page);
  // Swiped, the daily one missed two days ago offers Skip; it comes back today, its checklist started over.
  await swipe(page, 't_daily', -120);
  assert.ok(await page.isVisible('.task[data-id="t_daily"] [data-snooze="skip"]'));
  const choices = await page.$$eval('.task[data-id="t_daily"] .snooze-btn', bs => bs.filter(b => !b.hidden)
    .map(b => ({ k: b.dataset.snooze, fits: b.scrollWidth <= b.clientWidth })));
  assert.deepEqual(choices.map(c => c.k), ['pick', 'skip', 'tomorrow', 'today'], 'Skip takes Next week’s place: four choices, as before');
  assert.ok(choices.every(c => c.fits), 'every label fits');
  await page.click('.task[data-id="t_daily"] [data-snooze="skip"]');
  await page.waitForTimeout(500);
  assert.equal(await page.textContent('#toastMsg'), 'Skipped. The next one is due today.');
  let d = await dump(page);
  assert.equal(d.docs['tasks/t_daily'].due, T);
  assert.equal(d.docs['tasks/t_daily'].done, false);
  assert.deepEqual(d.docs['tasks/t_daily'].checklist.map(i => i.done), [false, false]);
  assert.equal(await page.$eval('.task[data-id="t_daily"]', li => li.closest('.sec').dataset.sec), 'today');
  // Undo: as it was.
  await page.click('#toastUndo');
  await page.waitForTimeout(500);
  d = await dump(page);
  assert.deepEqual(solid(d.docs['tasks/t_daily']), solid(before.docs['tasks/t_daily']));
  // Up next: the weekly one, due today, skips to the same day next week.
  assert.equal(await page.getAttribute('#hero', 'data-id'), 't_week');
  assert.equal(await page.getAttribute('#heroSkip', 'aria-label'), `Skip to ${dayWords(addDays(T, 7))}`);
  await page.click('#heroSkip');
  await page.waitForTimeout(500);
  assert.equal(await page.textContent('#toastMsg'), `Skipped. The next one is due ${dayWords(addDays(T, 7))}.`);
  d = await dump(page);
  assert.equal(d.docs['tasks/t_week'].due, addDays(T, 7));
  assert.equal(d.docs['tasks/t_week'].done, false);
  // Nothing was checked off: no history, and no next copies.
  assert.deepEqual(Object.keys(d.docs).filter(k => k.startsWith('history/')), []);
  assert.equal(tasksOf(d).length, 3);
  // A task that doesn't repeat has no Skip.
  await swipe(page, 't_once', -120);
  assert.ok(await page.isVisible('.task[data-id="t_once"] [data-snooze="today"]'));
  assert.ok(await page.isHidden('.task[data-id="t_once"] [data-snooze="skip"]'));
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('Skip in the task sheet keeps the sheet’s other changes, and Undo takes back only the skip; the review offers Skip for a late repeating task', async () => {
  const { ctx, page, errors } = await phone({
    'tasks/t_order': task('Order gloves', { repeat: 'weekly', pinned: true }),
    'tasks/t_late': task('Check the PO', { due: addDays(T, -3), repeat: 'daily' }),
    'tasks/t_plain': task('Sign the quote', { due: addDays(T, -1) }),
  }, { local: { 'todo.calMode': 'week' } });
  await openTask(page, 't_order');
  assert.equal(await page.textContent('#sheetSkip'), `Skip to ${dayWords(addDays(T, 7))}`);
  await page.fill('#taskNote', 'Box of large, nitrile');
  await page.click('#sheetSkip');
  await page.waitForTimeout(600);
  assert.ok(await page.isHidden('#taskSheet'));
  assert.equal(await page.textContent('#toastMsg'), `Skipped. The next one is due ${dayWords(addDays(T, 7))}.`);
  let d = await dump(page);
  assert.equal(d.docs['tasks/t_order'].due, addDays(T, 7));
  assert.equal(d.docs['tasks/t_order'].note, 'Box of large, nitrile');
  await page.click('#toastUndo');
  await page.waitForTimeout(500);
  d = await dump(page);
  assert.equal(d.docs['tasks/t_order'].due, T, 'the skip is taken back');
  assert.equal(d.docs['tasks/t_order'].note, 'Box of large, nitrile', 'the note stays');
  // A task that doesn't repeat: no Skip in its sheet.
  await openTask(page, 't_plain');
  assert.ok(await page.isHidden('#sheetSkip'));
  await page.click('#sheetCancel');
  await page.waitForTimeout(400);
  // The review: Skip for the late daily one (today), none for the one that doesn't repeat.
  await page.click('#dockWeek');
  await page.waitForSelector('#weekView:not([hidden])');
  await page.click('#reviewBtn');
  await page.waitForSelector('#reviewSheet.open');
  assert.equal(await page.textContent('#reviewTask'), 'Check the PO');
  assert.ok(await page.isVisible('#reviewCard [data-review="skip"]'));
  await page.click('#reviewCard [data-review="skip"]');
  await page.waitForTimeout(300);
  assert.equal(await page.textContent('#reviewTask'), 'Sign the quote');
  assert.ok(await page.isHidden('#reviewCard [data-review="skip"]'));
  await page.click('[data-review="keep"]');
  await page.waitForTimeout(300);
  assert.equal(await page.textContent('#reviewSum'), '1 skipped, 1 kept as it was.');
  await page.waitForTimeout(500);
  d = await dump(page);
  assert.equal(d.docs['tasks/t_late'].due, T);
  assert.equal(d.docs['tasks/t_late'].done, false);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('a custom repeat made in the task sheet: every 2 weeks on two days; the days picked move the date onto them; saved beside the nearest plain repeat; checked off, the next one follows it', async () => {
  const { ctx, page, errors } = await phone({ 'tasks/t_hood': task('Clean the hood vents', { pinned: true }) });
  await openTask(page, 't_hood');
  await page.click('#repeatCustomChip');
  assert.ok(await page.isVisible('#repeatCustom'));
  assert.equal(await page.getAttribute('#repeatCustomChip', 'aria-pressed'), 'true');
  assert.equal(await page.getAttribute('[data-repeat="weekly"]', 'aria-pressed'), 'false');
  const wd = parse(T).getDay();
  assert.equal(await page.getAttribute(`[data-rc-day="${wd}"]`, 'aria-pressed'), 'true', 'it starts on the task’s own day');
  assert.equal(await page.textContent('#rcSum'), `Repeats weekly. Next: ${dayWords(addDays(T, 7))}, then ${dayWords(addDays(T, 14))}.`);
  await page.click('#rcMore');
  assert.equal(await page.inputValue('#rcEvery'), '2');
  assert.equal(await page.textContent('[data-rc-unit="week"]'), 'Weeks');
  // Two other days, then the task's own day off: the task moves on to the first of them.
  const a = (wd + 1) % 7, b = (wd + 3) % 7;
  await page.click(`[data-rc-day="${a}"]`);
  await page.click(`[data-rc-day="${b}"]`);
  await page.click(`[data-rc-day="${wd}"]`);
  assert.equal(await page.getAttribute('[data-due="tomorrow"]', 'aria-pressed'), 'true', 'moved to the first day picked');
  const names = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const [d1, d2] = [a, b].sort((x, y) => x - y);
  const said = `every 2 weeks on ${names[d1]} and ${names[d2]}`;
  assert.match(await page.textContent('#rcSum'), new RegExp(`^Repeats ${said}\\. Next: `));
  const href = decodeURIComponent(await page.getAttribute('#calGoogle', 'href'));
  assert.ok(href.includes(`RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=${[d1, d2].map(x => ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'][x]).join(',')};WKST=MO`), href);
  await page.click('#sheetSubmit');
  await page.waitForTimeout(600);
  let d = await dump(page);
  const t = d.docs['tasks/t_hood'];
  assert.equal(t.due, addDays(T, 1));
  assert.equal(t.repeat, 'weekly', 'older copies see Weekly');
  assert.deepEqual(t.repeatRule, { every: 2, unit: 'week', days: [d1, d2], after: false, plain: 'weekly' });
  assert.equal(await page.textContent('#heroWhen'), `Due tomorrow, repeats ${said}`);
  // Checked off: the next one is the next day of the pattern, and carries the pattern on.
  await checkOff(page, 't_hood');
  await page.waitForTimeout(1200);
  d = await dump(page);
  const [nx] = openCopies(d, 'Clean the hood vents');
  assert.equal(nx.due, weeksBrute(addDays(T, 1), [a, b], 2));
  assert.deepEqual(nx.repeatRule, t.repeatRule);
  assert.equal(nx.repeat, 'weekly');
  // Opened again, the sheet shows it as Custom, with its days.
  await openTask(page, nx.id);
  assert.ok(await page.isVisible('#repeatCustom'));
  assert.equal(await page.getAttribute(`[data-rc-day="${a}"]`, 'aria-pressed'), 'true');
  assert.equal(await page.getAttribute(`[data-rc-day="${wd}"]`, 'aria-pressed'), 'false');
  // Picking a plain repeat puts the custom one away (and saves no rule).
  await page.click('[data-repeat="monthly"]');
  assert.ok(await page.isHidden('#repeatCustom'));
  await page.click('#sheetSubmit');
  await page.waitForTimeout(600);
  d = await dump(page);
  assert.equal(d.docs['tasks/' + nx.id].repeat, 'monthly');
  assert.equal(d.docs['tasks/' + nx.id].repeatRule, null);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('every 3 days, every 2 months on the 31st, and 2 weeks after it’s done: what the rows say, and the next one each makes', async () => {
  const rule = (every, unit, plain, after = false) => ({ every, unit, days: null, after, plain });
  const { ctx, page, errors } = await phone({
    'tasks/t_water': task('Water the plants', { due: addDays(T, -1), repeat: 'daily', repeatRule: rule(3, 'day', 'daily') }),
    'tasks/t_rent': task('Pay the storage unit', { due: '2026-01-31', repeat: 'monthly', repeatRule: rule(2, 'month', 'monthly') }),
    'tasks/t_oil': task('Change the fryer oil', { due: addDays(T, -4), repeat: 'biweekly', repeatRule: rule(2, 'week', 'biweekly', true) }),
  });
  const meta = id => page.$eval(`.task[data-id="${id}"] .task-meta, #hero[data-id="${id}"] #heroWhen`, e => e.textContent);
  assert.match(await meta('t_water'), /repeats every 3 days/i);
  assert.match(await meta('t_rent'), /repeats every 2 months/i);
  assert.match(await meta('t_oil'), /repeats 2 weeks after it’s done/i);
  for (const id of ['t_water', 't_rent', 't_oil']) await checkOff(page, id);
  await page.waitForTimeout(1200);
  const d = await dump(page);
  assert.equal(openCopies(d, 'Water the plants')[0].due, addDays(T, 2), 'on its pattern: three days from the day it was due');
  let m = '2026-01-31';
  while (m <= T) { const x = parse(m); const y = x.getFullYear(), mo = x.getMonth() + 2; m = ymd(new Date(y, mo, Math.min(31, new Date(y, mo + 1, 0).getDate()))); }
  assert.equal(openCopies(d, 'Pay the storage unit')[0].due, m, 'every other month, back on the 31st when there is one');
  assert.equal(openCopies(d, 'Pay the storage unit')[0].repeatAnchor, 31);
  assert.equal(openCopies(d, 'Change the fryer oil')[0].due, addDays(T, 14), 'two weeks from the day it was done, not from its date');
  for (const title of ['Water the plants', 'Pay the storage unit', 'Change the fryer oil']) assert.ok(openCopies(d, title)[0].repeatRule, `${title}: the pattern goes on`);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('smart add reads custom repeats: every 3 days, every mon and thu (dated on the first of them), every other month, quarterly', async () => {
  const { ctx, page, errors } = await phone({ 'tasks/t_x': task('Something else', { due: addDays(T, 3) }) });
  const quick = async text => { await page.fill('#quickInput', text); await page.press('#quickInput', 'Enter'); await page.waitForTimeout(400); };
  await page.fill('#quickInput', 'Water the plants every 3 days');
  await page.waitForTimeout(300);
  assert.match(await page.textContent('#quickHint'), /Repeats every 3 days/);
  await page.press('#quickInput', 'Enter');
  await page.waitForTimeout(400);
  await quick('Gym every mon and thu');
  await quick('Haircut every other month');
  await quick('Pay estimated taxes quarterly');
  await page.waitForTimeout(500);
  const d = await dump(page);
  const by = title => tasksOf(d).find(t => t.title === title);
  assert.deepEqual([by('Water the plants').repeat, by('Water the plants').repeatRule], ['daily', { every: 3, unit: 'day', days: null, after: false, plain: 'daily' }]);
  const gym = by('Gym');
  assert.deepEqual(gym.repeatRule, { every: 1, unit: 'week', days: [1, 4], after: false, plain: 'weekdays' });
  const first = [1, 4].map(x => { let s = T; while (parse(s).getDay() !== x) s = addDays(s, 1); return s; }).sort()[0];
  assert.equal(gym.due, first, 'dated on the first Monday or Thursday from today');
  assert.deepEqual(by('Haircut').repeatRule, { every: 2, unit: 'month', days: null, after: false, plain: 'monthly' });
  assert.deepEqual(by('Pay estimated taxes').repeatRule, { every: 3, unit: 'month', days: null, after: false, plain: 'monthly' });
  assert.deepEqual(errors, []);
  await ctx.close();
});

// The version before: checked out with git, served at the same address so it opens the same storage.
function checkout(ref) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'todo-old-'));
  const tar = execFileSync('git', ['-C', REPO, 'archive', ref], { maxBuffer: 1 << 28 });
  execFileSync('tar', ['-x', '-C', dir], { input: tar });
  return dir;
}

test('an older version on the same list shows a custom repeat as its nearest plain one, checks it off on that and leaves the rule alone; this version then ignores a rule whose repeat the older one changed', { timeout: 120000 }, async () => {
  const oldDir = checkout(PRE_RULES_REF);
  const two = await serve(oldDir);
  try {
    const monThu = { every: 1, unit: 'week', days: [1, 4], after: false, plain: 'weekdays' };
    const { ctx, page, errors } = await phone({
      'tasks/t_water': task('Water the plants', { due: addDays(T, -1), repeat: 'daily', repeatRule: { every: 3, unit: 'day', days: null, after: false, plain: 'daily' } }),
      'tasks/t_gym': task('Gym', { due: addDays(T, 5), repeat: 'weekdays', repeatRule: monThu }),
    }, { url: two.url });
    // The older version: the rows say its plain repeat, and checking one off makes the next one on that.
    assert.match(await page.$eval('.task[data-id="t_water"] .task-meta, #hero[data-id="t_water"] #heroWhen', e => e.textContent), /repeats daily/i);
    await checkOff(page, 't_water');
    await page.waitForTimeout(1200);
    let d = await dump(page);
    assert.deepEqual(d.docs['tasks/t_water'].repeatRule, { every: 3, unit: 'day', days: null, after: false, plain: 'daily' }, 'the rule is left alone');
    const [nx] = openCopies(d, 'Water the plants');
    assert.equal(nx.repeat, 'daily');
    assert.equal(nx.repeatRule, undefined, 'the older version doesn’t know the rule, so its copy is plain daily');
    // In the older version, Gym's repeat is changed to Monthly in its sheet.
    await openTask(page, 't_gym');
    await page.click('[data-repeat="monthly"]');
    await page.click('#sheetSubmit');
    await page.waitForTimeout(600);
    d = await dump(page);
    assert.equal(d.docs['tasks/t_gym'].repeat, 'monthly');
    assert.deepEqual(d.docs['tasks/t_gym'].repeatRule, monThu, 'the older version leaves the rule in the record');
    // The same phone opens this version: Gym is monthly now, as the older one left it.
    two.state.root = APP;
    await page.goto(two.url + '/index.html');
    await page.waitForSelector('#board .task, #heroOpen:not([disabled])', { timeout: 20000 });
    await page.waitForTimeout(500);
    assert.match(await page.$eval('.task[data-id="t_gym"] .task-meta', e => e.textContent), /repeats monthly/i);
    await openTask(page, 't_gym');
    assert.equal(await page.getAttribute('[data-repeat="monthly"]', 'aria-pressed'), 'true');
    assert.ok(await page.isHidden('#repeatCustom'));
    await page.click('#sheetCancel');
    assert.deepEqual(errors, []);
    await ctx.close();
  } finally {
    await two.close();
  }
});
