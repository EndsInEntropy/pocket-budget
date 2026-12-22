import { esc, money, money0, segBar, hbars, stackedColumns, lineArea, planTimeline } from './charts.js';

/* ---------------- storage ---------------- */
const KEY = 'pocket-budget.v1';
const $ = s => document.querySelector(s);
const uid = () => Math.random().toString(36).slice(2, 10);
const clone = o => JSON.parse(JSON.stringify(o));

const DEFAULT_SETTINGS = { payday: 24, weekendRule: 'before', currency: 'GBP', split: { expense: 68, guilt: 15, save: 17 }, theme: 'auto' };
let S = null;
let undoSnap = null;

function load() {
  try { const raw = localStorage.getItem(KEY); return raw ? normalise(JSON.parse(raw)) : null; } catch { return null; }
}
function normalise(d) {
  if (!d || typeof d !== 'object' || !Array.isArray(d.items) || typeof d.months !== 'object') throw new Error('Not a Pocket Budget file');
  d.settings = { ...DEFAULT_SETTINGS, ...(d.settings || {}), split: { ...DEFAULT_SETTINGS.split, ...(d.settings?.split || {}) } };
  d.goals = (d.goals || []).map(g => typeof g === 'string' ? { id: uid(), text: g, done: false } : g);
  for (const m of Object.values(d.months)) { m.income ??= []; m.ov ??= {}; m.extras ??= []; m.moves ??= []; m.overpays ??= []; if (m.guilt === undefined) m.guilt = null; }
  d.events = Array.isArray(d.events) ? d.events : [];
  for (const it of d.items) it.pauses = Array.isArray(it.pauses) ? it.pauses : [];
  d.flags ??= {};
  d.floatAdds = Array.isArray(d.floatAdds) ? d.floatAdds : [];
  // Float pot starts counting leftovers from the pay cycle you were in when it arrived.
  d.settings.floatPot ??= { start: 0, since: currentKeyFor(d.settings) };
  // v2: everyone gets a Holiday Expenses pot to save into ahead of trips.
  if (!d.flags.holidayPot) {
    if (!d.items.some(i => i.kind === 'saving' && /holiday/i.test(i.name))) {
      d.items.push({ id: uid(), name: 'Holiday Expenses', kind: 'saving', category: 'Savings', amount: 0, from: currentKeyFor(d.settings), until: null, pauses: [], note: 'Spend from this on holiday instead of guilt-free' });
    }
    d.flags.holidayPot = true;
  }
  // v3: a pot that exists only to fund plans ends with its last plan, so it stops showing afterwards.
  if (!d.flags.planPotsEnd) {
    for (const it of d.items) {
      if (it.kind !== 'saving' || it.amount || it.balance || /holiday/i.test(it.name)) continue;
      const evs = d.events.filter(e => e.pay === 'pot' && e.potId === it.id);
      if (evs.length) { it.planPot = true; it.until = evs.map(e => e.month).sort().at(-1); }
    }
    d.flags.planPotsEnd = true;
  }
  // v4: the v3 clean-up skipped any pot with "holiday" in its name; only the permanent Holiday Expenses pot should be skipped.
  if (!d.flags.planPotsEnd2) {
    for (const it of d.items) {
      if (it.kind !== 'saving' || it.amount || it.balance || it.name === 'Holiday Expenses') continue;
      const evs = d.events.filter(e => e.pay === 'pot' && e.potId === it.id);
      if (evs.length) { it.planPot = true; it.until = evs.map(e => e.month).sort().at(-1); }
    }
    d.flags.planPotsEnd2 = true;
  }
  // v5: ISAs count as long-term savings; car lease and PCP are tracked as debts.
  if (!d.flags.v5) {
    for (const it of d.items) {
      if (it.kind === 'saving' && /\bj?isa\b/i.test(it.name)) it.longTerm = true;
      if (it.kind === 'expense' && /\bpcp\b/i.test(it.name)) { it.kind = 'debt'; it.debtType = 'pcp'; }
      else if (it.kind === 'expense' && /\blease\b/i.test(it.name)) { it.kind = 'debt'; it.debtType = 'lease'; }
    }
    d.flags.v5 = true;
  }
  if (!d.flags.v6) {
    for (const it of d.items) if (it.kind === 'debt' && !it.debtType && /\b(hmrc|tax)\b/i.test(it.name)) it.debtType = 'tax';
    d.flags.v6 = true;
  }
  d.version = 5;
  return d;
}
// currentKey() needs S.settings; during load S isn't set yet.
function currentKeyFor(settings) { const prev = S; S = { settings }; try { return currentKey(); } finally { S = prev; } }
function save() { localStorage.setItem(KEY, JSON.stringify(S)); }
function snapshot() { undoSnap = clone(S); }
function undo() { if (undoSnap) { S = undoSnap; undoSnap = null; save(); render(); toast('Undone'); } }

/* ---------------- pay cycles ---------------- */
// A cycle is keyed by the month it ENDS in: "2026-12" runs from payday in Nov to the day before payday in Dec.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const parseKey = k => { const [y, m] = k.split('-').map(Number); return { y, m: m - 1 }; };
const mkKey = (y, m) => { const d = new Date(y, m, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
const addMonths = (k, n) => { const { y, m } = parseKey(k); return mkKey(y, m + n); };
const keyLabel = k => { const { y, m } = parseKey(k); return `${LONG[m]} ${y}`; };
const keyShort = k => MONTHS[parseKey(k).m];

function paydayIn(y, m) {
  const dim = new Date(y, m + 1, 0).getDate();
  const d = new Date(y, m, Math.min(S.settings.payday, dim));
  if (S.settings.weekendRule === 'before') while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() - 1);
  if (S.settings.weekendRule === 'after') while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  return d;
}
function cycleRange(k) {
  const { y, m } = parseKey(k);
  const start = paydayIn(y, m - 1);
  const end = paydayIn(y, m); end.setDate(end.getDate() - 1);
  return { start, end };
}
const cycleLabel = k => { const r = cycleRange(k); return `${fmtShort(r.start)} to ${fmtShort(r.end)} ${r.end.getFullYear()}`; };
function currentKey(today = new Date()) {
  const t = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const k = mkKey(t.getFullYear(), t.getMonth());
  return t >= paydayIn(t.getFullYear(), t.getMonth()) ? addMonths(k, 1) : k;
}
const fmtDay = d => d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
const fmtShort = d => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

/* ---------------- model ---------------- */
const KINDS = { expense: 'Expense', debt: 'Debt payment', saving: 'Saving' };
const POTS = {
  expense: { name: 'Expenses', color: 'var(--pot-expense)' },
  guilt: { name: 'Guilt-free', color: 'var(--pot-guilt)' },
  save: { name: 'Savings', color: 'var(--pot-save)' },
};
const potOf = kind => kind === 'saving' ? 'save' : 'expense';
const CATEGORIES = ['Household', 'Bills', 'Car', 'Insurance', 'Subscriptions', 'Kids', 'Travel', 'Holiday', 'Gifts', 'Health & fitness', 'Home', 'Debt', 'Savings', 'Charity', 'Other'];
const EVENT_TYPES = {
  holiday: { label: 'Holiday', category: 'Holiday', pay: 'pot' },
  expense: { label: 'Big expense', category: 'Car', pay: 'month' },
  fund: { label: 'Savings goal', category: 'Gifts', pay: 'pot' },
  card: { label: 'Credit card', category: 'Other', pay: 'card' },
};
const round2 = v => Math.round(v * 100) / 100;

const activeIn = (it, k) => it.from <= k && (!it.until || k <= it.until);
const pauseAt = (it, k) => (it.pauses || []).find(p => p.from <= k && (!p.until || k <= p.until));
const getMonth = k => S.months[k];
function ensureMonth(k) { const m = S.months[k] ??= { income: [], ov: {}, extras: [], moves: [], guilt: null }; m.overpays ??= []; return m; }

function lastIncomeBefore(k) {
  const keys = Object.keys(S.months).filter(x => x < k && S.months[x].income.length).sort();
  return keys.length ? S.months[keys.at(-1)].income : [];
}
/** The salary used for months where nothing has been entered yet. */
function notionalIncome() {
  if (S.settings.notional != null && S.settings.notional !== '') return +S.settings.notional;
  const last = lastIncomeBefore('9999-12');
  return round2(last.reduce((s, i) => s + (+i.amount || 0), 0));
}
const savingPots = () => S.items.filter(i => i.kind === 'saving');
const DEBT_TYPES = { card: 'Credit card', loan: 'Loan', lease: 'Personal lease', pcp: 'PCP finance', tax: 'Tax owed (e.g. HMRC)' };
const isTax = it => it.kind === 'debt' && it.debtType === 'tax';
const isAgreement = it => it.kind === 'debt' && (it.debtType === 'lease' || it.debtType === 'pcp' || it.debtType === 'loan') && !!it.until;
// Debts still running that you can spend on (cards), not fixed agreements.
const cards = () => S.items.filter(i => i.kind === 'debt' && !isAgreement(i) && !['lease', 'pcp', 'tax'].includes(i.debtType) && (!i.until || i.until >= currentKey()));
/** One-off overpayments on a debt in month k (Budget tab → Overpay a debt). */
const overpaysAt = (id, k) => (S.months[k]?.overpays || []).filter(o => o.debtId === id);
const overpaid = (id, k) => round2(overpaysAt(id, k).reduce((s, o) => s + (+o.amount || 0), 0));
const overpayInstead = (id, k) => overpaysAt(id, k).some(o => o.mode === 'instead');
const canOverpay = it => it.kind === 'debt' && !['lease', 'pcp'].includes(it.debtType);
const OP_SOURCES = { float: 'Float', floatpot: 'Float pot', guilt: 'Guilt-free' };
const opSourceName = x => OP_SOURCES[x] || `${potName(x)} balance`;
/** Payments left on a fixed agreement after month k (k's own payment already made), plus any final payment. */
function agreementLeft(it, k) {
  if (!it.until || k >= it.until) return 0;
  const n = (parseKey(it.until).y - parseKey(k).y) * 12 + parseKey(it.until).m - parseKey(k).m;
  let extra = 0;
  for (const [mk, m] of Object.entries(S.months)) if (mk <= k && mk >= it.from) extra += (m.overpays || []).filter(o => o.debtId === it.id).reduce((s, o) => s + (+o.amount || 0) - (o.mode === 'instead' ? +it.amount || 0 : 0), 0);
  return round2(Math.max(0, n * (+it.amount || 0) + (+it.balloon || 0) - extra));
}
/** What's owed on a debt right now: entered balance for cards, payments left (this month included) for agreements. */
const debtNow = it => isTax(it) ? taxLeft(it, addMonths(currentKey(), -1)) : isAgreement(it) ? agreementLeft(it, addMonths(currentKey(), -1)) : (+it.balance || 0);
/**
 * Tax owed is self-managed: each month's payment is what's left divided by the months left to the
 * pay-off month, so a skipped or smaller month spreads over the rest automatically.
 * Returns { [month]: { pay, left } } where left is what's owed after that month.
 */
function taxSchedule(it) {
  const out = {};
  let left = +it.balance || 0;
  if (!it.until || !(left > 0)) return out;
  for (let k = it.from; k <= it.until; k = addMonths(k, 1)) {
    const ov = S.months[k]?.ov[it.id] || {};
    const monthsLeft = (parseKey(it.until).y - parseKey(k).y) * 12 + parseKey(it.until).m - parseKey(k).m + 1;
    const auto = Math.ceil(left / monthsLeft * 100) / 100;
    const regular = (ov.skip || pauseAt(it, k) || overpayInstead(it.id, k)) ? 0 : round2(Math.min(left, ov.amount ?? auto));
    const pay = round2(Math.min(left, regular + overpaid(it.id, k)));
    left = round2(Math.max(0, left - pay));
    out[k] = { pay, regular, auto, left };
  }
  return out;
}
/** Tax owed left after month k. */
function taxLeft(it, k) {
  if (!it.until) return +it.balance || 0;
  if (k < it.from) return +it.balance || 0;
  const s = taxSchedule(it);
  return s[k > it.until ? it.until : k]?.left ?? 0;
}

/**
 * Forecast a card's balance at the end of each month from now: today's balance, plus
 * planned spending on it, minus the monthly payment you've set (overrides included). No interest.
 */
function cardForecast(cardId, months = 24) {
  const card = S.items.find(i => i.id === cardId);
  const cur = currentKey();
  if (card && isTax(card)) return Array.from({ length: months }, (_, i) => { const k = addMonths(cur, i); return { k, spend: 0, pay: monthView(k).lines.find(l => l.id === card.id)?.effective || 0, bal: taxLeft(card, k) }; });
  if (card && isAgreement(card)) return Array.from({ length: months }, (_, i) => { const k = addMonths(cur, i); return { k, spend: 0, pay: k <= card.until ? card.amount : 0, bal: agreementLeft(card, k) }; });
  let bal = +(card?.balance) || 0;
  const out = [];
  for (let i = 0; i < months; i++) {
    const k = addMonths(cur, i);
    const spend = S.events.filter(e => e.pay === 'card' && e.cardId === cardId && e.month === k).reduce((s, e) => s + (+e.amount || 0), 0);
    const pay = (monthView(k).lines.find(l => l.id === cardId)?.effective || 0) + overpaid(cardId, k);
    bal = round2(Math.max(0, bal + spend - pay));
    out.push({ k, spend, pay, bal });
  }
  return out;
}
/** Month a card clears at the current payments after its last planned spend, or null if not within 10 years. */
function cardClears(cardId, fc) {
  const ag = S.items.find(i => i.id === cardId);
  if (ag && isTax(ag)) { const hit = fc.find(x => x.bal <= 0); return hit ? hit.k : (ag.until && taxLeft(ag, ag.until) > 0 ? null : ag.until); }
  if (ag && isAgreement(ag)) return ag.until;
  const lastSpend = S.events.filter(e => e.pay === 'card' && e.cardId === cardId).map(e => e.month).sort().at(-1) || currentKey();
  const hit = fc.find(x => x.k >= lastSpend && x.bal <= 0);
  if (hit) return hit.k;
  const last = fc.at(-1); const pay = S.items.find(i => i.id === cardId)?.amount || 0;
  if (pay <= 0) return null;
  const n = Math.ceil(last.bal / pay);
  return n > 120 ? null : addMonths(last.k, n);
}
const PAY_COLORS = { pot: 'var(--pot-save)', card: 'var(--pot-guilt)', month: 'var(--pot-expense)' };
/** Forecast balance of a plan's pot at the end of each month from now up to the plan's month. */
function potSeries(e) {
  const cur = currentKey();
  const pot = S.items.find(i => i.id === e.potId);
  let v = pot?.balance > 0 ? pot.balance : 0;
  const out = [];
  for (let k = cur; k <= e.month; k = addMonths(k, 1)) {
    if (k < e.month) v += monthView(k).lines.find(l => l.id === e.potId)?.effective || 0;
    // Earlier plans spend from the same pot in their month.
    v -= S.events.filter(o => o.id !== e.id && o.pay === 'pot' && o.potId === e.potId && o.month === k && o.month < e.month).reduce((s, o) => s + (+o.amount || 0), 0);
    out.push({ k, v: round2(Math.max(0, v)) });
  }
  return out;
}
const cardName = id => S.items.find(i => i.id === id)?.name || 'a card';
const potName = id => S.items.find(i => i.id === id)?.name || 'a savings pot';
const moveLabel = x => x === 'float' ? 'Float' : x === FP ? 'Float pot' : POTS[x] ? POTS[x].name : potName(x);

/* Float pot: each finished pay cycle's leftover (or shortfall) rolls in; moves can draw from it. */
const FP = 'floatpot';
const fpSettings = () => S.settings.floatPot || { start: 0, since: currentKey() };
/** Balance from finished months only (start + every finished month's float since the start month). */
function floatPotRolled() {
  const { start, since } = fpSettings();
  let bal = (+start || 0) + (S.floatAdds || []).reduce((s, a) => s + (+a.amount || 0), 0);
  for (let k = since; k < currentKey(); k = addMonths(k, 1)) { const v = monthView(k); if (v.incomeActual > 0) bal += v.float - (v.fpDraw || 0); bal -= v.fpOver || 0; }
  return round2(bal);
}
/** What's in the pot and not yet promised: rolled balance less draws in this and future months. */
function floatPotFree() {
  const cur = currentKey();
  const later = Object.entries(S.months).filter(([k]) => k >= cur).reduce((s, [, m]) => s + m.moves.filter(x => x.from === FP).reduce((a, x) => a + x.amount, 0) + (m.overpays || []).filter(x => x.from === FP).reduce((a, x) => a + +x.amount, 0), 0);
  return round2(floatPotRolled() - later);
}

function monthView(k) {
  const m = getMonth(k) || { income: [], ov: {}, extras: [], moves: [], guilt: null };
  const incomeActual = round2(m.income.reduce((s, i) => s + (+i.amount || 0), 0));
  const notional = incomeActual > 0 ? 0 : notionalIncome();
  const projected = incomeActual === 0 && notional > 0;
  const income = projected ? notional : incomeActual;
  const split = S.settings.split;
  const out = {}; const into = {};
  // Debts set to be paid from a savings pot take that money from the pot each month, not from the budget.
  const autoMoves = [];
  for (const it of S.items) {
    if (it.kind !== 'debt' || !it.payFrom || !activeIn(it, k) || pauseAt(it, k)) continue;
    const ov = m.ov[it.id] || {};
    const sch = isTax(it) && it.until ? taxSchedule(it)[k] : null;
    const amt = (ov.skip || overpayInstead(it.id, k)) ? 0 : sch ? sch.regular : (ov.amount ?? it.amount);
    const pot = S.items.find(i => i.id === it.payFrom);
    if (!(amt > 0) || !pot || !activeIn(pot, k) || pauseAt(pot, k)) continue;
    // Only what the pot actually gets that month can be used; any rest comes from the budget.
    const pov = m.ov[pot.id] || {};
    const potIn = pov.skip ? 0 : +(pov.amount ?? pot.amount) || 0;
    const used = autoMoves.filter(x => x.from === pot.id).reduce((s, x) => s + x.amount, 0) + m.moves.filter(x => x.from === pot.id).reduce((s, x) => s + x.amount, 0);
    const take = round2(Math.min(+amt, Math.max(0, potIn - used)));
    if (take > 0) autoMoves.push({ id: 'auto-' + it.id, from: pot.id, to: 'expense', amount: take, note: `Pays ${it.name}`, auto: true });
  }
  for (const mv of [...m.moves, ...autoMoves]) { out[mv.from] = (out[mv.from] || 0) + mv.amount; into[mv.to] = (into[mv.to] || 0) + mv.amount; }
  const lines = S.items.filter(it => activeIn(it, k)).map(it => {
    const ov = m.ov[it.id] || {};
    const sched = isTax(it) && it.until ? taxSchedule(it)[k] : null;
    const base = sched ? sched.auto : it.amount;
    const planned = sched ? (ov.amount ?? sched.auto) : (ov.amount ?? it.amount);
    const paused = !!pauseAt(it, k);
    const moved = out[it.id] || 0, added = into[it.id] || 0;
    const instead = it.kind === 'debt' && overpayInstead(it.id, k);
    const effective = sched ? sched.regular : (ov.skip || paused || instead) ? 0 : Math.max(0, round2(planned - moved + added));
    return { it, id: it.id, name: it.name, kind: it.kind, category: it.category, base, planned, moved, added, effective, paused, instead, overpay: it.kind === 'debt' ? overpaid(it.id, k) : 0, skip: !!ov.skip, paid: !!ov.paid, overridden: ov.amount != null && ov.amount !== base, pot: potOf(it.kind) };
  });
  const extras = m.extras.map(x => ({ ...x, extra: true, effective: +x.amount || 0, kind: x.pot === 'save' ? 'saving' : 'expense', paid: !!x.paid }));
  const events = S.events.filter(e => e.month === k);
  const eventLines = events.filter(e => e.pay === 'month').map(e => ({ id: e.id, name: e.name, category: e.category, effective: +e.amount || 0, pot: 'guilt', event: e, kind: 'expense' }));
  const sum = arr => round2(arr.reduce((s, l) => s + l.effective, 0));
  const fromFloat = out.float || 0, toFloat = into.float || 0;
  // Money from the float pot is extra on top of this month's pay, so it doesn't come out of the savings target.
  const fpTo = {}; for (const mv of m.moves) if (mv.from === FP) fpTo[mv.to] = (fpTo[mv.to] || 0) + mv.amount;
  const fpDraw = round2(out[FP] || 0);
  const allowance = {
    expense: round2(income * split.expense / 100 + (into.expense || 0)),
    guilt: round2(income * split.guilt / 100 + (into.guilt || 0)),
    save: round2(income * split.save / 100 - (into.expense || 0) - (into.guilt || 0) - toFloat + fromFloat + (fpTo.expense || 0) + (fpTo.guilt || 0) + (fpTo.float || 0)),
  };
  const guiltBase = m.guilt ?? Math.floor(income * split.guilt / 100);
  // Moves out of a pot into guilt-free top the guilt pot up; float moves change the float directly.
  const guiltFromMoves = into.guilt || 0;
  const big = sum(eventLines);
  // Overpayments: from the float (adds to what goes out), guilt-free (uses it up), the float pot or a pot's balance (outside this month's pay).
  const overpays = (m.overpays || []).map(o => ({ ...o, name: S.items.find(i => i.id === o.debtId)?.name || 'Debt' }));
  const opBy = src => round2(overpays.filter(o => o.from === src).reduce((s, o) => s + (+o.amount || 0), 0));
  const opFloat = opBy('float'), opGuilt = opBy('guilt'), fpOver = opBy(FP);
  const guiltUses = [...eventLines.map(l => ({ name: l.name, amount: l.effective })), ...overpays.filter(o => o.from === 'guilt').map(o => ({ name: `${o.name} overpayment`, amount: +o.amount }))];
  const guiltSpent = round2(big + opGuilt);
  const planned = {
    expense: sum([...lines.filter(l => l.pot === 'expense'), ...extras.filter(x => x.pot === 'expense')]),
    save: sum([...lines.filter(l => l.pot === 'save'), ...extras.filter(x => x.pot === 'save')]),
    // Plans paid from the month come out of guilt-free; only spending beyond it reduces the float.
    guilt: round2(Math.max(guiltBase + guiltFromMoves, guiltSpent)),
  };
  const guiltLeft = round2(guiltBase + guiltFromMoves - guiltSpent);
  // Money taken from savings to the float is already out of "save"; money from float into a pot is already in "save".
  const outTotal = round2(planned.expense + planned.save + planned.guilt + opFloat);
  const float = round2(income - outTotal + fpDraw);
  const all = [...lines, ...extras].filter(l => !l.skip && !l.paused && l.effective > 0);
  const paidCount = all.filter(l => l.paid).length;
  return { k, m, income, incomeActual, projected, lines, extras, events, eventLines, big, allowance, planned, out: outTotal, float, fpDraw, fpOver, overpays, opFloat, guiltUses, guiltBase, guiltLeft, moves: [...m.moves, ...autoMoves], paidCount, totalCount: all.length, exists: !!getMonth(k) };
}

function byCategory(v) {
  const map = {};
  for (const l of [...v.lines, ...v.extras, ...v.eventLines]) if (l.pot === 'expense' && l.effective > 0) map[l.category || 'Other'] = (map[l.category || 'Other'] || 0) + l.effective;
  return Object.entries(map).map(([label, value]) => ({ label, value: round2(value) })).sort((a, b) => b.value - a.value);
}

/** How a pot-funded plan is tracking: what the pot should hold by then vs. what's needed. */
function planStatus(e) {
  const cur = currentKey();
  if (e.pay !== 'pot') return null;
  const pot = S.items.find(i => i.id === e.potId);
  // Saving starts from the month chosen on the plan (default next pay cycle: this month's money is usually committed).
  const start = fundStartOf(e);
  const monthsLeft = Math.max(0, (parseKey(e.month).y - parseKey(start).y) * 12 + parseKey(e.month).m - parseKey(start).m);
  let have = pot?.balance > 0 ? pot.balance : 0;
  for (let k = cur; k < e.month; k = addMonths(k, 1)) {
    have += monthView(k).lines.find(l => l.id === e.potId)?.effective || 0;
  }
  // Earlier plans drawing on the same pot come off first.
  const earlier = S.events.filter(o => o.id !== e.id && o.pay === 'pot' && o.potId === e.potId && (o.month < e.month || (o.month === e.month && o.id < e.id)) && o.month >= cur);
  have -= earlier.reduce((s, o) => s + (+o.amount || 0), 0);
  have = round2(have);
  const short = round2(Math.max(0, e.amount - have));
  const startBal = pot?.balance > 0 ? pot.balance : 0;
  const perMonth = monthsLeft > 0 ? Math.ceil((e.amount - startBal + earlier.reduce((s, o) => s + (+o.amount || 0), 0)) / monthsLeft) : null;
  return { pot, have, short, monthsLeft, perMonth: perMonth != null ? Math.max(0, perMonth) : null, onTrack: short <= 0.5 };
}

/** A pot made for plans ends in the month of its last plan, so it drops out of the months after. */
function syncPlanPots() {
  for (const it of S.items) {
    if (!it.planPot) continue;
    const evs = S.events.filter(e => e.pay === 'pot' && e.potId === it.id);
    const months = evs.map(e => e.month).sort();
    if (months.length) it.until = months.at(-1);
    const starts = evs.filter(e => e.autoFund).map(fundStartOf).sort();
    if (starts.length && starts[0] > currentKey()) it.from = starts[0];
  }
}
/** First month a plan's monthly saving goes in: the plan's chosen start, never before next month. */
function fundStartOf(e) {
  const next = addMonths(currentKey(), 1);
  return e.fundStart && e.fundStart > next ? e.fundStart : next;
}
/** Remove a plan's monthly transfers. */
function clearFunding(e) {
  for (const m of Object.values(S.months)) m.moves = m.moves.filter(mv => mv.planId !== e.id);
}
/**
 * Set up monthly transfers into a plan's pot, from the float or another savings pot,
 * every pay cycle from next month until the month before the plan.
 * Returns how much short the plan still is (e.g. the source pot doesn't put in enough).
 */
function applyFunding(e) {
  clearFunding(e);
  if (e.pay !== 'pot' || !e.autoFund) return 0;
  const st = planStatus(e);
  if (!st || st.onTrack || !st.perMonth) return 0;
  let shortfall = 0;
  const pot = S.items.find(i => i.id === e.potId);
  for (let k = fundStartOf(e); k < e.month; k = addMonths(k, 1)) {
    if (pot && !activeIn(pot, k)) { if (pot.from > k) pot.from = k; else continue; }
    let amount = st.perMonth;
    if (e.fundFrom === FP) {
      const avail = Math.max(0, floatPotFree());
      shortfall += Math.max(0, amount - avail);
      amount = round2(Math.min(amount, avail));
    } else if (e.fundFrom && e.fundFrom !== 'float') {
      const src = monthView(k).lines.find(l => l.id === e.fundFrom);
      const avail = src && !src.skip && !src.paused ? src.effective : 0;
      shortfall += Math.max(0, amount - avail);
      amount = round2(Math.min(amount, avail));
    }
    if (amount > 0) ensureMonth(k).moves.push({ id: uid(), from: e.fundFrom || 'float', to: e.potId, amount, note: `For ${e.name}`, planId: e.id });
  }
  return round2(shortfall);
}
/** Monthly amount a plan's transfers are moving, for display. */
function fundingInfo(e) {
  const mv = Object.entries(S.months).flatMap(([k, m]) => m.moves.filter(x => x.planId === e.id).map(x => ({ k, ...x })));
  if (!mv.length) return null;
  return { perMonth: Math.max(...mv.map(x => x.amount)), from: mv[0].from, months: mv.length, last: mv.map(x => x.k).sort().at(-1) };
}

/* ---------------- ui state ---------------- */
const ui = { tab: 'home', month: null, planFilter: 'active', insightsSel: -1, aheadSel: 0, showTable: false };

/* ---------------- render ---------------- */
function render() {
  applyTheme();
  document.querySelectorAll('#tabbar button').forEach(b => b.dataset.tab === ui.tab ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  $('#tabbar').hidden = !S;
  const v = $('#view');
  if (!S) { v.innerHTML = welcome(); return; }
  ui.month ??= currentKey();
  v.innerHTML = { home: homeView, month: monthTab, plan: planView, ahead: aheadView, insights: insightsView }[ui.tab]();
}

function applyTheme() {
  const t = S?.settings.theme || 'auto';
  if (t === 'auto') document.documentElement.removeAttribute('data-theme'); else document.documentElement.dataset.theme = t;
}

function welcome() {
  return `<div class="welcome">
    <h1>Your money, month by month.</h1>
    <p>Pocket Budget keeps your budget on this phone only. Nothing is sent anywhere. Start with a budget file, or build one from scratch.</p>
    <div class="action-list">
      <button class="btn block" data-act="import">Import a budget file</button>
      <button class="btn secondary block" data-act="fresh">Start from scratch</button>
    </div>
  </div>`;
}

function cycleHeader(k, { pager = false } = {}) {
  const { start, end } = cycleRange(k);
  return `<div class="cycle-head">
    <div><h1>${keyLabel(k)}</h1><div class="dates">${fmtDay(start)} to ${fmtDay(end)}</div></div>
    ${pager ? `<div class="pager"><button data-act="prev" aria-label="Previous month">‹</button><button data-act="next" aria-label="Next month">›</button></div>` : ''}
  </div>`;
}

function incomeBanner(v) {
  if (v.incomeActual > 0 || v.k > currentKey()) return '';
  const last = lastIncomeBefore(v.k);
  const { start } = cycleRange(v.k);
  return `<div class="banner"><div class="main"><b>Add your actual salary</b><br><span class="muted small">${v.projected ? `Using a projected ${money0(v.income)} for now. ` : ''}Paid ${fmtDay(start)}${last.length ? `. Last time it was ${money(last.reduce((s, i) => s + +i.amount, 0))}` : ''}.</span></div>
    <button class="btn" data-act="income">Add</button></div>`;
}

function homeView() {
  const k = currentKey();
  const v = monthView(k);
  const { start, end } = cycleRange(k);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const next = new Date(end); next.setDate(next.getDate() + 1);
  const daysLeft = Math.round((next - today) / 864e5);
  const cats = byCategory(v);
  const parts = [
    { label: 'Expenses', value: v.planned.expense, color: POTS.expense.color },
    { label: 'Guilt-free', value: v.planned.guilt, color: POTS.guilt.color },
    { label: 'Savings', value: v.planned.save, color: POTS.save.color },
    { label: 'Float', value: Math.max(0, v.float), color: 'var(--pot-float)', cls: 'float' },
  ];
  return `${cycleHeader(k)}
  ${incomeBanner(v)}
  <div class="card">
    <div class="hero-label">Float this month${v.projected ? ' <span class="tag proj">Projected salary</span>' : ''}</div>
    <div class="hero ${v.float < 0 ? 'neg' : ''}">${money(v.float)}</div>
    <div class="muted small">${v.float < 0 ? 'You have planned more than comes in. Skip or move something to balance it.' : 'Left after everything planned for this pay cycle.'}</div>
    <div class="chips">
      <span class="chip ${v.projected ? 'proj' : ''}">In ${money0(v.income)}${v.projected ? ' (projected)' : ''}</span>
      <span class="chip">Out ${money0(v.out)}</span>
      <span class="chip">${daysLeft} day${daysLeft === 1 ? '' : 's'} to payday (${fmtShort(next)})</span>
    </div>
    ${v.income > 0 ? segBar(parts, 'How this month\'s income is split') : ''}
  </div>
  <div class="card">
    <h2>Pots</h2>
    <p class="sub">Your ${S.settings.split.expense} / ${S.settings.split.guilt} / ${S.settings.split.save} split against what's planned</p>
    ${['expense', 'guilt', 'save'].map(p => potMeter(p, v)).join('')}
  </div>
  ${floatPotCard()}
  <div class="card">
    <div class="row-between"><h2>Where it goes</h2><button class="btn ghost" data-act="tab" data-tab="month">See all</button></div>
    <p class="sub">Expenses by category this pay cycle</p>
    ${cats.length ? hbars(cats.slice(0, 7), 'var(--pot-expense)') : '<div class="empty">Nothing planned yet.</div>'}
  </div>
  ${upcomingCard()}
  <div class="card">
    <div class="row-between"><h2>Paid so far</h2><span class="muted small">${v.paidCount} of ${v.totalCount}</span></div>
    <div class="meter" role="img" aria-label="${v.paidCount} of ${v.totalCount} payments ticked off"><i style="width:${v.totalCount ? v.paidCount / v.totalCount * 100 : 0}%;background:var(--good)"></i></div>
    <p class="sub" style="margin:6px 0 0">Tick payments off on the Budget tab as they leave your account.</p>
  </div>`;
}

function floatPotCard() {
  const rolled = floatPotRolled(), free = floatPotFree(), promised = round2(rolled - free);
  const { since } = fpSettings();
  const added = round2(S.floatAdds.reduce((s, a) => s + (+a.amount || 0), 0));
  return `<div class="card">
    <div class="row-between"><h2>Float pot</h2><span><button class="btn ghost" data-act="fp-add">Add funds</button><button class="btn ghost" data-act="move" data-id="${FP}">Use it</button></span></div>
    <div class="hero ${free < 0 ? 'neg' : ''}" style="font-size:30px">${money(free)}</div>
    <p class="sub" style="margin:4px 0 0">Free to use${promised > 0 ? ` · ${money(promised)} already set aside for plans and moves` : ''}. Each pay cycle's leftover float lands here when it ends (a short month takes it out). Counting from ${keyLabel(since)}; change the start in Settings.${added ? ` Includes ${money(added)} you've added.` : ''}</p>
  </div>`;
}

function potMeter(p, v) {
  const a = v.allowance[p], pl = v.planned[p];
  const pct = a > 0 ? Math.min(100, pl / a * 100) : 0;
  const diff = round2(a - pl);
  const over = diff < 0;
  const mover = p === 'save' ? 'over target' : 'over';
  const status = p === 'save'
    ? (over ? `<span class="status ok">▲ ${money(-diff)} above target</span>` : `<span class="status ${diff > 0.5 ? 'bad' : 'ok'}">${diff > 0.5 ? '▼' : '✓'} ${diff > 0.5 ? money(diff) + ' below target' : 'On target'}</span>`)
    : (over ? `<span class="status bad">▲ ${money(-diff)} ${mover}</span>` : `<span class="status ok">✓ ${money(diff)} spare</span>`);
  return `<div class="pot">
    <div class="row-between"><span class="name"><i class="key" style="background:${POTS[p].color}"></i>${POTS[p].name}</span><span class="fig num">${money(pl)} <span class="muted">of ${money0(a)}</span></span></div>
    <div class="meter ${over && p !== 'save' ? 'over' : ''}" role="img" aria-label="${POTS[p].name}: ${money(pl)} planned of ${money(a)}"><i style="width:${pct}%;background:${POTS[p].color}"></i></div>
    ${status}
  </div>`;
}

const checkSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

function lineRow(l, { noCat = false } = {}) {
  const meta = [];
  if (l.extra) meta.push('<span class="tag blue">One-off</span>');
  else if (!noCat) meta.push(`<span>${esc(l.category || KINDS[l.kind])}</span>`);
  if (l.paused) meta.push('<span class="tag">Paused</span>');
  else if (l.skip) meta.push('<span class="tag">Skipped this month</span>');
  if (l.overridden && !l.skip) meta.push(`<span class="tag warn">Usually ${money(l.base)}</span>`);
  if (l.moved) meta.push(`<span class="tag warn">${money(l.moved)} moved out</span>`);
  if (l.added) meta.push(`<span class="tag good">+${money(l.added)} moved in</span>`);
  if (!l.extra && l.it.until) meta.push(`<span class="tag">Ends after ${keyShort(l.it.until)}</span>`);
  if (l.instead) meta.push('<span class="tag">Overpayment instead this month</span>');
  else if (l.overpay) meta.push(`<span class="tag good">+${money(l.overpay)} overpayment</span>`);
  if (l.kind === 'debt' && l.it.payFrom) meta.push(`<span class="tag good">From ${esc(potName(l.it.payFrom))}</span>`);
  if (l.kind === 'debt' && ui.month && ui.month >= currentKey() && (l.it.balance != null || S.events.some(e => e.cardId === l.id))) {
    const at = cardForecast(l.id, 36).find(x => x.k === ui.month);
    if (at) meta.push(`<span class="tag warn">Balance after ~${money0(at.bal)}</span>`);
  }
  const off = l.skip || l.paused;
  const showWas = (l.moved && !off);
  return `<div class="item ${off ? 'skipped' : ''}" style="padding-right:10px">
    <button class="check ${l.paid ? 'on' : ''}" data-act="paid" data-id="${l.id}" data-extra="${l.extra ? 1 : ''}" aria-pressed="${l.paid}" aria-label="Mark ${esc(l.name)} paid" ${off ? 'disabled style="opacity:.3"' : ''}>${l.paid ? checkSvg : ''}</button>
    <button class="main" style="background:none;border:0;padding:0;text-align:left" data-act="${l.extra ? 'extra' : 'line'}" data-id="${l.id}">
      <div class="title">${esc(l.name)}</div><div class="meta">${meta.join('')}</div>
    </button>
    <button class="amt" style="background:none;border:0;padding:0" data-act="${l.extra ? 'extra' : 'line'}" data-id="${l.id}">${money(off ? l.planned : l.effective)}${showWas ? `<s>${money(l.planned)}</s>` : ''}</button>
  </div>`;
}

/** Rows grouped under category headings, biggest category first, each with its subtotal. */
function grouped(list, amt, row) {
  const map = new Map();
  for (const l of list) { const c = l.category || 'Other'; if (!map.has(c)) map.set(c, []); map.get(c).push(l); }
  return [...map.entries()].map(([c, ls]) => ({ c, ls, t: ls.reduce((s, l) => s + amt(l), 0) }))
    .sort((a, b) => b.t - a.t || a.c.localeCompare(b.c))
    .map(g => `<div class="group-head"><span>${esc(g.c)}</span><span class="num">${money(g.t)}</span></div>${g.ls.map(row).join('')}`).join('');
}

function section(title, total, body, extra = '') {
  return `<div class="section-title"><h3>${title}</h3><span class="total">${total}</span></div>${extra}<div class="list">${body || '<div class="empty small">Nothing here this month.</div>'}</div>`;
}

function monthTab() {
  const k = ui.month;
  const v = monthView(k);
  // Lines with nothing in them this month (e.g. an empty pot) only add clutter.
  const shown = l => l.effective > 0 || l.planned > 0 || l.moved || l.added || l.overridden || l.skip || l.paused;
  const savings = v.lines.filter(l => l.pot === 'save' && shown(l));
  const debts = v.lines.filter(l => l.kind === 'debt' && (shown(l) || (l.it.balance > 0 && k >= currentKey()) || S.events.some(e => e.cardId === l.id && e.month <= k && k >= currentKey())));
  const exp = [...v.lines.filter(l => l.kind === 'expense' && shown(l)), ...v.extras.filter(x => x.pot === 'expense')]
    .sort((a, b) => ((a.skip || a.paused) - (b.skip || b.paused)) || (b.effective - a.effective));
  const tot = arr => money(arr.reduce((s, l) => s + l.effective, 0));
  const incomeRows = v.projected
    ? `<button class="item projected" data-act="income"><span class="dot proj-dot"></span><span class="main"><span class="title">Projected salary</span><span class="meta"><span class="tag proj">Projected</span><span>Not received yet · tap to enter actual</span></span></span><span class="amt">${money(v.income)}</span></button>`
    : v.m.income.map(i => `<button class="item" data-act="income"><span class="dot" style="background:var(--good)"></span><span class="main"><span class="title">${esc(i.name)}</span></span><span class="amt">${money(i.amount)}</span></button>`).join('');
  const moves = v.moves.map(mv => {
    const dot = POTS[mv.to] ? `var(--pot-${mv.to})` : mv.to === 'float' ? 'var(--pot-float)' : 'var(--pot-save)';
    if (mv.auto) return `<button class="item" data-act="edit-item" data-id="${mv.id.slice(5)}"><span class="dot" style="background:${dot}"></span><span class="main"><span class="title">${esc(moveLabel(mv.from))} → ${esc(mv.note.replace(/^Pays /, ''))}</span><span class="meta">Set on the debt · tap to change</span></span><span class="amt">${money(mv.amount)}</span></button>`;
    return `<button class="item" data-act="move-del" data-id="${mv.id}"><span class="dot" style="background:${dot}"></span><span class="main"><span class="title">${esc(moveLabel(mv.from))} → ${esc(moveLabel(mv.to))}</span><span class="meta">${esc(mv.note || 'Redistributed this month')} · tap to undo</span></span><span class="amt">${money(mv.amount)}</span></button>`;
  }).join('');
  return `${cycleHeader(k, { pager: true })}
  ${k !== currentKey() ? `<button class="btn ghost" data-act="today">Back to this month</button>` : ''}
  ${incomeBanner(v)}
  <div class="card" style="padding:14px 16px">
    <div class="row-between"><span class="muted small">Float</span><span class="num" style="font-weight:650;font-size:20px;${v.float < 0 ? 'color:var(--critical-ink)' : ''}">${money(v.float)}</span></div>
    <div class="row-between small" style="margin-top:6px"><span class="muted">In ${money0(v.income)} · Out ${money0(v.out)}</span><span class="muted">${v.paidCount}/${v.totalCount} paid</span></div>
  </div>
  ${section('Income', money(v.income), incomeRows || '', '')}
  ${v.events.length ? section('Planned for this month', money(v.events.reduce((s, e) => s + +e.amount, 0)), v.events.map(eventRow).join('')) : ''}
  ${section('Expenses', tot(exp), grouped(exp, l => l.effective, l => lineRow(l, { noCat: true })))}
  ${debts.length || v.overpays.length ? section('Debt payments', tot(debts), debts.map(l => lineRow(l)).join('') + v.overpays.map(o => `<button class="item" data-act="overpay" data-id="${o.id}"><span class="dot" style="background:var(--good)"></span><span class="main"><span class="title">${esc(o.name)} overpayment</span><span class="meta"><span>From ${esc(opSourceName(o.from))}</span><span class="tag">${o.mode === 'instead' ? 'Instead of the usual payment' : 'On top of the usual payment'}</span></span></span><span class="amt">${money(o.amount)}</span></button>`).join('')) : ''}
  ${section('Savings', tot(savings), savings.map(lineRow).join(''))}
  ${moves ? section('Redistributed', '', moves) : ''}
  ${section('Guilt-free', money(v.planned.guilt), `<button class="item" data-act="guilt"><span class="dot" style="background:var(--pot-guilt)"></span><span class="main"><span class="title">Guilt-free spending</span><span class="meta">${v.guiltUses.length ? `<span>${money0(v.guiltUses.reduce((s, u) => s + u.amount, 0))} on ${esc(v.guiltUses.map(u => u.name).join(', '))}</span>${v.guiltLeft >= 0 ? `<span>${money(v.guiltLeft)} left</span>` : `<span class="status bad">▼ ${money0(-v.guiltLeft)} over, taken from float</span>`}` : `Allowance ${money(v.allowance.guilt)}${v.m.guilt == null ? ' · set from your split' : ''}`}</span></span><span class="amt">${money(v.planned.guilt)}</span></button>`)}
  <div class="btn-row three" style="margin-top:16px">
    <button class="btn secondary" data-act="add-extra">+ One-off</button>
    <button class="btn secondary" data-act="move">Move money</button>
    <button class="btn secondary" data-act="overpay" ${S.items.some(i => canOverpay(i) && activeIn(i, k)) ? '' : 'disabled'}>Overpay debt</button>
  </div>
  <button class="fab" data-act="add-item" aria-label="Add a regular payment">+</button>`;
}

function planView() {
  const k = currentKey();
  const f = ui.planFilter;
  const items = S.items.filter(it => f === 'all' || (f === 'active' ? activeIn(it, k) || it.from > k : !(activeIn(it, k) || it.from > k)));
  const groups = [['expense', 'Expenses'], ['debt', 'Debts'], ['saving', 'Savings']];
  const subs = S.items.filter(it => it.category === 'Subscriptions' && activeIn(it, k) && !pauseAt(it, k));
  const pausedSubs = S.items.filter(it => it.category === 'Subscriptions' && activeIn(it, k) && pauseAt(it, k));
  const subTotal = subs.reduce((s, i) => s + i.amount, 0);
  const body = groups.map(([kind, title]) => {
    const list = items.filter(i => i.kind === kind).sort((a, b) => b.amount - a.amount);
    if (!list.length) return '';
    const row = (it, noCat) => {
      // A pot that's only filled by a plan shows the plan's saving and opens the plan.
      const plan = !it.amount && it.kind === 'saving' && S.events.filter(e => e.pay === 'pot' && e.potId === it.id && e.month >= k).sort((a, b) => a.month.localeCompare(b.month))[0];
      if (plan) {
        const fi = fundingInfo(plan);
        const meta = [`<span class="tag blue">Plan: ${esc(plan.name)}</span>`, fi ? `<span>Saving ${keyShort(fundStartOf(plan))} ${parseKey(fundStartOf(plan)).y} to ${keyShort(fi.last)} ${parseKey(fi.last).y}</span>` : `<span>For ${keyLabel(plan.month)}, no monthly saving set</span>`];
        if (fi && fi.from !== 'float') meta.push(`<span>from ${esc(moveLabel(fi.from))}</span>`);
        return `<button class="item" data-act="event" data-id="${plan.id}"><span class="main"><span class="title">${esc(it.name)}</span><span class="meta">${meta.join('')}</span></span><span class="amt">${fi ? money(fi.perMonth) + '<s style="text-decoration:none">a month</s>' : money(0)}</span></button>`;
      }
      const ended = it.until && it.until < k;
      const meta = noCat ? [] : [`<span>${esc(it.category || '')}</span>`];
      if (ended) meta.push(`<span class="tag">Ended ${keyShort(it.until)} ${parseKey(it.until).y}</span>`);
      else if (it.until) meta.push(`<span class="tag">Ends after ${keyShort(it.until)}</span>`);
      if (it.from > k) meta.push(`<span class="tag blue">Starts ${keyShort(it.from)}</span>`);
      const pz = pauseAt(it, k); if (pz) meta.push(`<span class="tag">Paused${pz.until ? ' to ' + keyShort(pz.until) : ''}</span>`);
      if (it.balance != null && it.kind !== 'expense') meta.push(`<span class="tag ${it.kind === 'debt' ? 'warn' : 'good'}">Balance ${money0(it.balance)}</span>`);
      return `<button class="item ${ended ? 'skipped' : ''}" data-act="edit-item" data-id="${it.id}"><span class="main"><span class="title">${esc(it.name)}</span><span class="meta">${meta.join('')}</span></span><span class="amt">${money(it.amount)}</span></button>`;
    };
    const live = i => f !== 'active' || activeIn(i, k) ? i.amount : 0;
    const body = kind === 'expense' ? grouped(list, live, it => row(it, true)) : list.map(it => row(it)).join('');
    return section(title, f === 'active' ? money(list.filter(i => activeIn(i, k)).reduce((s, i) => s + i.amount, 0)) + '/mo' : '', body);
  }).join('');
  return `<div class="cycle-head"><div><h1>Regular payments</h1><div class="dates">Standing orders, direct debits and savings</div></div></div>
    <div class="stat-grid" style="margin:12px 0">
      <div class="stat"><div class="l">Subscriptions</div><div class="v">${money0(subTotal)}<span class="muted small">/mo</span></div><div class="d">${money0(subTotal * 12)} a year · ${subs.length} active${pausedSubs.length ? `, ${pausedSubs.length} paused` : ''}</div></div>
      <div class="stat"><div class="l">Regulars total</div><div class="v">${money0(S.items.filter(i => activeIn(i, k)).reduce((s, i) => s + i.amount, 0))}<span class="muted small">/mo</span></div><div class="d">${S.items.filter(i => activeIn(i, k)).length} active</div></div>
    </div>
    <div class="filters" role="group" aria-label="Filter">${[['active', 'Active'], ['ended', 'Ended'], ['all', 'All']].map(([id, l]) => `<button data-act="plan-filter" data-f="${id}" aria-pressed="${f === id}">${l}</button>`).join('')}</div>
    ${body || '<div class="empty">Nothing here.</div>'}
    <button class="fab" data-act="add-item" aria-label="Add a regular payment">+</button>`;
}

function insightsView() {
  // End on this pay cycle, or on a later one you've already entered a salary for (budgeting ahead).
  const latestPaid = Object.keys(S.months).filter(k => S.months[k].income.some(i => +i.amount > 0)).sort().at(-1);
  const cur = latestPaid && latestPaid > currentKey() ? latestPaid : currentKey();
  // Calendar year, Jan to Dec. Defaults to the year of the latest pay cycle; months after it stay empty.
  const year = ui.insightsYear ?? parseKey(cur).y;
  const keys = Array.from({ length: 12 }, (_, i) => mkKey(year, i));
  const views = keys.map(k => (k <= cur ? monthView(k) : null));
  const lastIdx = Math.max(0, views.map(v => !!v).lastIndexOf(true));
  const sel = ui.insightsSel >= 0 && views[ui.insightsSel] ? ui.insightsSel : lastIdx;
  const sv = views[sel] || monthView(keys[sel]);
  const val = f => views.map(v => (v ? f(v) : 0));
  const series = [
    { name: 'Expenses', color: 'var(--pot-expense)', values: val(v => v.planned.expense) },
    { name: 'Guilt-free', color: 'var(--pot-guilt)', values: val(v => v.planned.guilt) },
    { name: 'Savings', color: 'var(--pot-save)', values: val(v => v.planned.save) },
  ];
  const line = { name: 'Income', color: 'var(--ink)', values: views.map(v => (v && v.income) || null), dashed: views.map(v => !!v && v.projected) };
  const shown = views.filter(Boolean);
  const years = [...new Set([...Object.keys(S.months).map(k => parseKey(k).y), parseKey(cur).y])].sort();
  const withIncome = shown.filter(v => v.incomeActual > 0);
  const avgOut = withIncome.length ? withIncome.reduce((s, v) => s + v.out, 0) / withIncome.length : 0;
  const saved = shown.reduce((s, v) => s + v.planned.save, 0);
  const floatTotal = withIncome.reduce((s, v) => s + v.float, 0);
  const debts = S.items.filter(i => i.kind === 'debt' && debtNow(i) > 0);
  const debtTotal = debts.reduce((s, d) => s + debtNow(d), 0);
  // Long-term savings (ISAs etc.): what went in during the months shown, and balances entered.
  const lt = S.items.filter(i => i.kind === 'saving' && i.longTerm);
  const ltIn = lt.map(i => ({ i, v: shown.reduce((s, v) => s + (v.lines.find(l => l.id === i.id)?.effective || 0), 0) })).filter(x => x.v > 0);
  const ltTotal = ltIn.reduce((s, x) => s + x.v, 0);
  // All-time contributions: every pay cycle on record up to now, from your budget not your provider's balance.
  const first = [...Object.keys(S.months), ...lt.map(i => i.from)].sort()[0] || cur;
  const allKeys = []; for (let k = first; k <= cur; k = addMonths(k, 1)) allKeys.push(k);
  const allViews = allKeys.map(monthView);
  const ltAll = lt.map(i => ({ i, v: allViews.reduce((s, v) => s + (v.lines.find(l => l.id === i.id)?.effective || 0), 0) })).filter(x => x.v > 0);
  const ltAllTotal = ltAll.reduce((s, x) => s + x.v, 0);
  const savingsBal = S.items.filter(i => i.kind === 'saving' && i.balance > 0);
  const table = `<table class="data"><thead><tr><th>Month</th><th>In</th><th>Exp.</th><th>G-free</th><th>Save</th><th>Float</th></tr></thead><tbody>${shown.map(v => `<tr><td>${keyShort(v.k)}</td><td class="num">${money0(v.income)}</td><td class="num">${money0(v.planned.expense)}</td><td class="num">${money0(v.planned.guilt)}</td><td class="num">${money0(v.planned.save)}</td><td class="num">${money0(v.float)}</td></tr>`).join('')}</tbody></table>`;
  const cats = byCategory(sv);
  return `<div class="cycle-head"><div><h1>Insights</h1><div class="dates">January to December ${year}</div></div>
    <div class="pager"><button data-act="ins-year" data-y="${year - 1}" aria-label="Previous year" ${years[0] >= year ? 'disabled style="opacity:.3"' : ''}>‹</button><button data-act="ins-year" data-y="${year + 1}" aria-label="Next year" ${year >= parseKey(cur).y ? 'disabled style="opacity:.3"' : ''}>›</button></div></div>
  <div class="stat-grid" style="margin:12px 0">
    <div class="stat"><div class="l">Average out per month</div><div class="v">${money0(avgOut)}</div><div class="d">across ${withIncome.length} months with salary entered</div></div>
    <div class="stat"><div class="l">Float in ${year}</div><div class="v" ${floatTotal < 0 ? 'style="color:var(--critical-ink)"' : ''}>${money0(floatTotal)}</div><div class="d">${withIncome.length ? `left over across ${withIncome.length} months · about ${money0(floatTotal / withIncome.length)} a month` : 'Enter a salary to see it'}</div></div>
    <div class="stat"><div class="l">Debt outstanding</div><div class="v">${money0(debtTotal)}</div><div class="d">cards plus payments left on finance</div></div>
    <div class="stat"><div class="l">ISA contributions to date</div><div class="v">${money0(ltAllTotal)}</div><div class="d">since ${keyLabel(first)}${ltAll.length ? ' · ' + ltAll.map(x => `${esc(x.i.name)} ${money0(x.v)}`).join(' · ') : ''}</div></div>
  </div>
  <div class="card">
    <div class="row-between"><h2>Month by month</h2><button class="btn ghost table-toggle" data-act="toggle-table">${ui.showTable ? 'Show chart' : 'Show table'}</button></div>
    <p class="sub">What went where each month of ${year}. Tap a month for its detail.</p>
    ${ui.showTable ? table : stackedColumns({ labels: keys.map(keyShort), series, line, selected: sel })}
    <div class="legend" style="margin-top:8px">${series.map(s => `<span><i class="key" style="background:${s.color}"></i>${s.name}</span>`).join('')}<span><i class="key line" style="background:var(--ink)"></i>Income</span></div>
  </div>
  ${categoryCard(keys, views, sel, year)}
  ${cardsAheadCard(Array.from({ length: 12 }, (_, i) => addMonths(cur, i))) || `<div class="card"><h2>Debts</h2><p class="sub">No debt balances entered. Add a balance to a card on the Regulars tab to see when it clears.</p></div>`}
  ${potsFillingCard()}
  ${savingsBal.length ? `<div class="card"><h2>Savings balances</h2><p class="sub">As last entered</p>${hbars(savingsBal.map(s => ({ label: s.name, value: s.balance, sub: s.amount ? `+${money0(s.amount)}/mo` : '' })), 'var(--pot-save)')}</div>` : ''}
  <div class="card">
    <div class="row-between"><h2>Goals</h2><button class="btn ghost" data-act="add-goal">Add</button></div>
    ${S.goals.length ? S.goals.map(g => `<div class="goal"><button class="check ${g.done ? 'on' : ''}" data-act="goal" data-id="${g.id}" aria-pressed="${g.done}" aria-label="${esc(g.text)}">${g.done ? checkSvg : ''}</button><span style="flex:1;${g.done ? 'text-decoration:line-through;color:var(--ink-2)' : ''}">${esc(g.text)}</span><button class="icon-btn" data-act="goal-del" data-id="${g.id}" aria-label="Remove goal">×</button></div>`).join('') : '<p class="sub">No goals yet.</p>'}
  </div>`;
}

/** Expenses by category: one month, the whole year, or a category × month table. */
function categoryCard(keys, views, sel, year) {
  const mode = ui.catView || 'month';
  const perMonth = views.map(v => (v ? Object.fromEntries(byCategory(v).map(c => [c.label, c.value])) : null));
  const totals = {};
  for (const m of perMonth) if (m) for (const [c, x] of Object.entries(m)) totals[c] = (totals[c] || 0) + x;
  const n = perMonth.filter(m => m && Object.keys(m).length).length || 1;
  const yearRows = Object.entries(totals).map(([label, value]) => ({ label, value: round2(value), sub: `~${money0(value / n)}/mo` })).sort((a, b) => b.value - a.value);
  const cats = byCategory(views[sel] || monthView(keys[sel]));
  const toggle = `<div class="filters" role="group" aria-label="Category view" style="margin:6px 0 4px">${[['month', keyShort(keys[sel])], ['year', `All ${year}`], ['table', 'Table']].map(([k, l]) => `<button data-act="cat-view" data-v="${k}" aria-pressed="${mode === k}">${l}</button>`).join('')}</div>`;
  let body;
  if (mode === 'year') body = yearRows.length ? hbars(yearRows, 'var(--pot-expense)') : '<div class="empty">No data yet.</div>';
  else if (mode === 'table') {
    const cols = keys.map((k, i) => ({ k, i })).filter(x => perMonth[x.i]);
    body = yearRows.length ? `<div class="table-scroll"><table class="data"><thead><tr><th>Category</th>${cols.map(x => `<th>${keyShort(x.k)}</th>`).join('')}<th>Total</th></tr></thead><tbody>${yearRows.map(r => `<tr><td>${esc(r.label)}</td>${cols.map(x => `<td class="num">${perMonth[x.i][r.label] ? money0(perMonth[x.i][r.label]) : '–'}</td>`).join('')}<td class="num"><b>${money0(r.value)}</b></td></tr>`).join('')}<tr><td><b>Total</b></td>${cols.map(x => `<td class="num"><b>${money0(Object.values(perMonth[x.i]).reduce((s, y) => s + y, 0))}</b></td>`).join('')}<td class="num"><b>${money0(yearRows.reduce((s, r) => s + r.value, 0))}</b></td></tr></tbody></table></div>` : '<div class="empty">No data yet.</div>';
  } else body = cats.length ? hbars(cats, 'var(--pot-expense)') : '<div class="empty">No data for this month.</div>';
  return `<div class="card">
    <h2>Expenses by category</h2>
    <p class="sub">${mode === 'month' ? `${keyLabel(keys[sel])}. Tap a month on the chart above to change it.` : mode === 'year' ? `January to December ${year}, with the monthly average.` : `Each month of ${year}. Scroll sideways for more months.`} Guilt-free and savings are not included.</p>
    ${toggle}${body}
  </div>`;
}

/* ---------------- year ahead ---------------- */
function eventMeta(e) {
  const t = EVENT_TYPES[e.type] || EVENT_TYPES.expense;
  const parts = [`<span class="tag blue">${t.label}</span>`];
  if (e.category !== t.label) parts.push(`<span>${esc(e.category)}</span>`);
  parts.push(e.pay === 'pot' ? `<span>From ${esc(potName(e.potId))}</span>` : e.pay === 'card' ? `<span>On ${esc(cardName(e.cardId))}</span>` : '<span>From that month\'s guilt-free</span>');
  return parts.join('');
}
function eventRow(e) {
  return `<button class="item" data-act="event" data-id="${e.id}"><span class="dot" style="background:var(--big)"></span><span class="main"><span class="title">${esc(e.name)}</span><span class="meta">${eventMeta(e)}</span></span><span class="amt">${money(e.amount)}</span></button>`;
}
function planCard(e) {
  const st = planStatus(e);
  let body = '';
  const fi = fundingInfo(e);
  if (st) {
    const pct = e.amount > 0 ? Math.min(100, Math.max(0, st.have / e.amount * 100)) : 0;
    body = `<div class="meter" role="img" aria-label="${money(st.have)} of ${money(e.amount)} saved by ${keyLabel(e.month)}"><i style="width:${pct}%;background:var(--pot-save)"></i></div>
      <div class="row-between small"><span class="status ${st.onTrack ? 'ok' : 'bad'}">${st.onTrack ? '✓ On track' : `▼ ${money0(st.short)} short`}</span><span class="muted">${money0(st.have)} of ${money0(e.amount)} by then</span></div>
      ${fi ? `<p class="small" style="margin:8px 0 0">↻ ${money0(fi.perMonth)}/month from ${esc(moveLabel(fi.from))} until ${keyLabel(fi.last)}</p>` : ''}
      ${!st.onTrack && fi ? `<p class="sub" style="margin:6px 0 0">${esc(moveLabel(fi.from))} doesn't cover all of it. Tap the plan to take the money from somewhere else.</p>` : ''}
      ${!st.onTrack && st.perMonth && !fi ? `<div class="row-between" style="margin-top:10px"><span class="small">Save <b>${money0(st.perMonth)}/month</b> into ${esc(st.pot?.name || 'the pot')} for ${st.monthsLeft} month${st.monthsLeft === 1 ? '' : 's'}</span><button class="btn secondary" style="min-height:36px;padding:8px 12px" data-act="event-fund" data-id="${e.id}">Set it up</button></div>` : ''}
      ${!st.onTrack && !st.perMonth ? '<p class="sub" style="margin:8px 0 0">This is due this month. Move money into the pot from the Budget tab.</p>' : ''}`;
  } else if (e.pay === 'card') {
    const fc = cardForecast(e.cardId);
    const at = fc.find(x => x.k === e.month);
    const card = S.items.find(i => i.id === e.cardId);
    const clears = cardClears(e.cardId, fc);
    body = `<p class="small" style="margin:4px 0 0">Balance after ${keyLabel(e.month).split(' ')[0]}: <b>${at ? money0(at.bal) : '–'}</b>${card?.balance == null ? ' <span class="muted">(add today\'s balance to the card for an exact figure)</span>' : ''}</p>
      <p class="small muted" style="margin:4px 0 0">${card?.amount ? `Paying ${money0(card.amount)}/month, ${clears ? `clear by ${keyLabel(clears)}` : 'it won\'t clear within 10 years'}.` : 'No monthly payment set yet. Add it on the card in Regulars once you know the minimum.'} Not counted in your monthly budget.</p>`;
  } else {
    body = `<p class="sub" style="margin:4px 0 0">Comes out of your guilt-free money in ${keyLabel(e.month)}.</p>`;
  }
  return `<div class="card plan"><button class="plan-head" data-act="event" data-id="${e.id}">
      <span><span class="tiny muted">${keyLabel(e.month)}</span><br><b>${esc(e.name)}</b></span><span class="num" style="font-weight:650">${money0(e.amount)}</span></button>
    <div class="meta" style="display:flex;gap:6px;flex-wrap:wrap;margin:4px 0 8px;font-size:12.5px;color:var(--ink-2)">${eventMeta(e)}</div>${body}</div>`;
}
function upcomingCard() {
  const cur = currentKey();
  const ev = S.events.filter(e => e.month >= cur).sort((a, b) => a.month.localeCompare(b.month)).slice(0, 3);
  return `<div class="card"><div class="row-between"><h2>Coming up</h2><button class="btn ghost" data-act="tab" data-tab="ahead">Year ahead</button></div>
    ${ev.length ? `<div class="list" style="box-shadow:none;margin-top:8px">${ev.map(e => {
      const st = planStatus(e);
      return `<button class="item" data-act="event" data-id="${e.id}"><span class="dot" style="background:var(--big)"></span><span class="main"><span class="title">${esc(e.name)}</span><span class="meta"><span>${keyLabel(e.month)}</span>${st ? `<span class="status ${st.onTrack ? 'ok' : 'bad'}">${st.onTrack ? '✓ On track' : `▼ ${money0(st.short)} short`}</span>` : ''}</span></span><span class="amt">${money0(e.amount)}</span></button>`;
    }).join('')}</div>` : `<p class="sub" style="margin:4px 0 0">Plan holidays and big costs so you can save for them in advance.</p><button class="btn secondary block" data-act="add-event">+ Plan something</button>`}
  </div>`;
}

/** Explain why a month's outgoings differ from a typical month. */
function monthReasons(v, typical) {
  const r = [];
  for (const e of v.events) r.push({ text: `${e.name}${e.pay === 'pot' ? ` (from ${potName(e.potId)})` : e.pay === 'card' ? ` (on ${cardName(e.cardId)}, not in budget)` : ' (from guilt-free)'}`, amount: 0, ev: e });
  for (const x of v.extras) r.push({ text: `${x.name} (one-off)`, amount: x.amount });
  for (const o of v.overpays) r.push({ text: `${o.name} overpayment (from ${opSourceName(o.from)})`, amount: o.from === 'float' ? +o.amount : 0 });
  for (const l of v.lines) {
    if (l.overridden && !l.skip && !l.paused) r.push({ text: l.kind === 'saving' ? `Saving ${money0(l.planned)} into ${l.name}` : `${l.name} changed to ${money0(l.planned)}`, amount: l.planned - l.base });
    if (l.paused && l.base) r.push({ text: `${l.name} paused`, amount: -l.base });
    if (l.added) r.push({ text: `${money0(l.added)} moved into ${l.name}`, amount: l.added });
    if (l.it.from === v.k && v.k !== currentKey()) r.push({ text: `${l.name} starts`, amount: l.effective });
  }
  for (const it of S.items) if (it.until && it.amount && !it.planPot && addMonths(it.until, 1) === v.k) r.push({ text: `${it.name} has ended`, amount: -it.amount });
  if (Math.abs(v.out - typical) > 1 && !r.length) r.push({ text: 'Mixed small changes', amount: v.out - typical });
  return r;
}

function aheadView() {
  const cur = currentKey();
  const keys = Array.from({ length: 12 }, (_, i) => addMonths(cur, i));
  const views = keys.map(monthView);
  const sel = ui.aheadSel >= 0 && ui.aheadSel < 12 ? ui.aheadSel : 0;
  const outs = views.map(v => v.out).slice().sort((a, b) => a - b);
  const typical = outs[Math.floor(outs.length / 2)];
  const upcoming = S.events.filter(e => e.month >= keys[0] && e.month <= keys[11]).sort((x, y2) => x.month.localeCompare(y2.month) || (+y2.amount - +x.amount));
  const bars = upcoming.map(e => {
    const i = keys.indexOf(e.month);
    const short = e.name.length > 11 ? e.name.slice(0, 10) + '…' : e.name;
    let tip = `<b>${esc(e.name)}</b> · ${money0(e.amount)}<br>${keyLabel(e.month)} · ${esc(e.category)}<br>`;
    let tail, ramp;
    if (e.pay === 'pot') {
      const st = planStatus(e);
      tip += `From ${esc(potName(e.potId))}<br>${st ? (st.onTrack ? '✓ On track, ' : `▼ ${money0(st.short)} short, `) + `${money0(st.have)} saved by then` : ''}`;
      // Build-up ramp: the pot's forecast balance in the months leading to the plan.
      const ser = potSeries(e).filter(x => x.k < e.month);
      const firstGrow = ser.findIndex((x, j) => j > 0 && x.v > ser[j - 1].v);
      ramp = ser.slice(Math.max(0, firstGrow - 1)).map(x => ({ i: keys.indexOf(x.k), v: Math.min(+e.amount, x.v) })).filter(x => x.i >= 0);
      tip += `<br>Saving from ${keyLabel(fundStartOf(e))}`;
    } else if (e.pay === 'card') {
      const fc = cardForecast(e.cardId, 120);
      const at = fc.find(x => x.k === e.month);
      const clears = cardClears(e.cardId, fc);
      tip += `On ${esc(cardName(e.cardId))}<br>Balance after ${money0(at?.bal || 0)}<br>${clears ? 'Clears by ' + keyLabel(clears) : 'No clear date at current payments'}`;
      tail = [];
      for (let j = i + 1; j < 12; j++) {
        // This purchase's share of what's left on the card, shrinking as payments come off.
        const balK = fc.find(x => x.k === keys[j])?.bal ?? 0;
        const v = at?.bal > 0 ? round2(+e.amount * Math.min(1, balK / at.bal)) : 0;
        tail.push({ i: j, v });
        if (v <= 0) break;
      }
      if (tail.length && tail.at(-1).v > 0) tail.push({ i: 12, v: tail.at(-1).v }); // carries on past the chart
    } else {
      tip += `From ${LONG[parseKey(e.month).m]}'s budget`;
    }
    return { i, amount: +e.amount, color: PAY_COLORS[e.pay], label: short, tip, tail, ramp };
  });
  const sv = views[sel];
  const reasons = monthReasons(sv, typical);
  const lowest = views.reduce((a, b) => (b.float < a.float ? b : a));
  const projIncome = views.reduce((s, v) => s + v.income, 0);
  const bigTotal = S.events.filter(e => e.month >= cur && e.month <= keys[11]).reduce((s, e) => s + +e.amount, 0);
  const plans = S.events.filter(e => e.month >= cur).sort((a, b) => a.month.localeCompare(b.month));
  const past = S.events.filter(e => e.month < cur);
  const table = `<table class="data"><thead><tr><th>Month</th><th>Plan</th><th>Cost</th><th>Paid</th></tr></thead><tbody>${upcoming.map(e => `<tr><td>${keyShort(e.month)}</td><td style="text-align:left">${esc(e.name)}</td><td class="num">${money0(e.amount)}</td><td>${e.pay === 'pot' ? 'Pot' : e.pay === 'card' ? 'Card' : 'Budget'}</td></tr>`).join('') || '<tr><td colspan="4">Nothing planned</td></tr>'}</tbody></table>`;
  return `<div class="cycle-head"><div><h1>Year ahead</h1><div class="dates">${keyLabel(keys[0])} to ${keyLabel(keys[11])}</div></div></div>
  <div class="card">
    <div class="row-between"><h2>Plan timeline</h2><button class="btn ghost table-toggle" data-act="toggle-table">${ui.showTable ? 'Show chart' : 'Show table'}</button></div>
    <p class="sub">Each plan in its month, sized by cost. Pots fill up towards their plan, and card spending trails off until it's paid. Tap a bar for details.</p>
    ${ui.showTable ? table : bars.length ? planTimeline({ labels: keys.map(keyShort), bars }) : '<div class="empty">Nothing planned in the next 12 months yet. Tap + to add a holiday, a big cost or a card purchase.</div>'}
    <div class="legend" style="margin-top:8px"><span><i class="key" style="background:${PAY_COLORS.pot}"></i>From a savings pot</span><span><i class="key" style="background:${PAY_COLORS.card}"></i>On a credit card</span><span><i class="key" style="background:${PAY_COLORS.month}"></i>From that month's guilt-free</span></div>
  </div>
  <div class="section-title"><h3>Your plans</h3><span class="total">${money0(plans.reduce((s, e) => s + +e.amount, 0))}</span></div>
  ${plans.length ? plans.map(planCard).join('') : '<div class="card empty">Nothing planned yet. Add a holiday, Christmas, a car bill or anything else big that you know is coming.</div>'}
  ${past.length ? `<div class="section-title"><h3>Past plans</h3><span></span></div><div class="list">${past.map(eventRow).join('')}</div>` : ''}
  <button class="fab" data-act="add-event" aria-label="Plan a big expense">+</button>`;
}

function potsFillingCard() {
  const cur = currentKey(); const end = addMonths(cur, 11);
  const potPlans = S.events.filter(e => e.pay === 'pot' && e.month >= cur && e.month <= end).sort((x, y2) => x.month.localeCompare(y2.month));
  return potPlans.length ? `<div class="card"><h2>Pots filling up</h2><p class="sub">Each pot's forecast balance up to the plan, against what you need.</p>${potPlans.map(e => {
    const s = potSeries(e);
    const st = planStatus(e);
    return `<div style="margin-top:12px"><div class="row-between"><b>${esc(e.name)}</b><span class="status ${st.onTrack ? 'ok' : 'bad'}">${st.onTrack ? '✓ On track' : `▼ ${money0(st.short)} short`}</span></div>
      <p class="small muted" style="margin:2px 0 4px">${esc(potName(e.potId))} · ${money0(st.have)} of ${money0(e.amount)} by ${keyLabel(e.month)}</p>
      ${lineArea({ labels: s.map(x => keyShort(x.k)), values: s.map(x => x.v), color: PAY_COLORS.pot, height: 110, tickEvery: s.length > 7 ? 2 : 1, target: +e.amount, targetLabel: 'Need ' + money0(e.amount) })}</div>`;
  }).join('')}</div>` : '';
}

function cardsAheadCard(keys) {
  const list = [...cards().filter(c => (c.balance > 0) || S.events.some(e => e.pay === 'card' && e.cardId === c.id && e.month >= keys[0])),
    ...S.items.filter(i => isAgreement(i) && i.until >= currentKey()),
    ...S.items.filter(i => isTax(i) && debtNow(i) > 0)];
  const missing = S.items.filter(i => i.kind === 'debt' && ['lease', 'pcp', 'loan'].includes(i.debtType) && !i.until);
  const note = missing.length ? `<p class="small" style="margin:10px 0 0">Add the contract end date for ${missing.map(i => `<button class="btn ghost" style="padding:0;min-height:0;font-size:inherit" data-act="edit-item" data-id="${i.id}">${esc(i.name)}</button>`).join(' and ')} to include ${missing.length === 1 ? 'it' : 'them'}.</p>` : '';
  if (!list.length) return missing.length ? `<div class="card"><h2>Debts</h2>${note}</div>` : '';
  const view = ui.debtView || 'all';
  const fcs = list.map(c => ({ c, fc: cardForecast(c.id, 12), clears: cardClears(c.id, cardForecast(c.id, 120)) }));
  const nowTotal = list.reduce((s, c) => s + debtNow(c), 0);
  const toggle = `<div class="filters" role="group" aria-label="Debt view" style="margin:6px 0 4px">${[['all', 'All debts'], ['each', 'Each debt']].map(([k, l]) => `<button data-act="debt-view" data-v="${k}" aria-pressed="${view === k}">${l}</button>`).join('')}</div>`;
  let body;
  if (view === 'all') {
    const total = fcs[0].fc.map((x, i) => ({ k: x.k, bal: round2(fcs.reduce((s, f) => s + f.fc[i].bal, 0)) }));
    const peak = total.reduce((a2, b2) => (b2.bal > a2.bal ? b2 : a2));
    const last = fcs.map(f => f.clears).every(Boolean) ? fcs.map(f => f.clears).sort().at(-1) : null;
    body = `<div class="row-between" style="margin-top:8px"><span class="hero-label">Total owed now</span><span class="num" style="font-size:22px;font-weight:650">${money0(nowTotal)}</span></div>
      <p class="small muted" style="margin:2px 0 6px">Peaks at ${money0(peak.bal)} in ${keyLabel(peak.k)} · ${last ? `all clear by ${keyLabel(last)}` : 'not all cleared at current payments'}</p>
      ${lineArea({ labels: total.map(x => keyShort(x.k)), values: total.map(x => x.bal), color: 'var(--debt)', height: 140, tickEvery: 2 })}
      <div style="margin-top:10px">${fcs.map(({ c, clears }) => `<div class="row-between small" style="padding:7px 0;border-top:1px solid var(--grid)"><span>${esc(c.name)}<br><span class="muted tiny">${isAgreement(c) || isTax(c) ? DEBT_TYPES[c.debtType].replace(/ \(.*\)/, '') + ' · ' : ''}${c.payFrom ? 'from ' + esc(potName(c.payFrom)) + ' · ' : ''}${c.amount ? money0(c.amount) + '/month' : 'no payment set'}${clears ? (isAgreement(c) ? ' · ends ' : ' · clear by ') + keyLabel(clears) : ''}${c.balloon ? ' · final ' + money0(c.balloon) : ''}</span></span><span class="num" style="font-weight:600">${isAgreement(c) || isTax(c) || c.balance != null ? money0(debtNow(c)) : '<span class="muted">not entered</span>'}</span></div>`).join('')}</div>`;
  } else {
    body = fcs.map(({ c, fc, clears }) => {
      const peak = fc.reduce((a2, b2) => (b2.bal > a2.bal ? b2 : a2));
      return `<div style="margin-top:14px"><div class="row-between"><b>${esc(c.name)}</b><span class="num" style="font-weight:650">${isAgreement(c) || isTax(c) || c.balance != null ? 'Now ' + money0(debtNow(c)) : '<span class="muted small">Balance not entered</span>'}</span></div>
        <p class="small muted" style="margin:2px 0 6px">${c.amount ? money0(c.amount) + '/month' : 'No payment set'} · peaks at ${money0(peak.bal)} in ${keyLabel(peak.k)} · ${clears ? `clear by ${keyLabel(clears)}` : c.amount ? 'won\'t clear within 10 years' : 'set a payment to see when it clears'}</p>
        ${lineArea({ labels: fc.map(x => keyShort(x.k)), values: fc.map(x => x.bal), color: 'var(--debt)', height: 130, tickEvery: 2 })}</div>`;
    }).join('');
  }
  return `<div class="card"><h2>Debts</h2><p class="sub">Next 12 months. Cards use today's balance, planned card spending and your payments (no interest). Leases and PCP use the payments left to the contract end; tax owed uses the total less what you've paid.</p>${toggle}${body}${note}</div>`;
}

function eventSheet(id, month, { fundNow = false } = {}) {
  const cur = currentKey();
  const e = id ? S.events.find(x => x.id === id) : { type: 'holiday', name: '', month: month || addMonths(cur, 3), amount: '', category: 'Holiday', pay: 'pot', potId: savingPots().find(p => /holiday/i.test(p.name))?.id };
  if (!e) return;
  const months = Array.from({ length: 24 }, (_, i) => addMonths(cur, i));
  if (!months.includes(e.month)) months.unshift(e.month);
  const pots = savingPots().filter(p => !p.until || p.until >= cur);
  openSheet(`<h2>${id ? 'Edit plan' : 'Plan ahead'}</h2>
    <p class="sub">Something big you know is coming. Pay for it from that month's guilt-free money, or save into a pot beforehand.</p>
    <form data-form="event" data-id="${id || ''}">
      <div class="seg-choice" role="group" aria-label="Type">${Object.entries(EVENT_TYPES).map(([k, t]) => `<button type="button" data-act="event-type" data-type="${k}" aria-pressed="${e.type === k}">${t.label}</button>`).join('')}</div>
      <input type="hidden" name="type" value="${e.type}">
      <label class="field"><span>What is it</span><input name="name" required value="${esc(e.name)}" placeholder="${{ holiday: 'e.g. Spain in August', fund: 'e.g. Christmas presents', card: 'e.g. New tyres on Barclays' }[e.type] || 'e.g. Car service'}" autocomplete="off"></label>
      <label class="field"><span>When</span><select name="month">${months.map(k => `<option value="${k}" ${k === e.month ? 'selected' : ''}>${keyLabel(k)}</option>`).join('')}</select></label>
      ${moneyField('amount', 'Roughly how much', e.amount, 'required')}
      <label class="field"><span>Category</span><select name="category">${CATEGORIES.map(c => `<option ${c === e.category ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
      <label class="field"><span>How will you pay</span><select name="pay">
        <option value="pot" ${e.pay === 'pot' ? 'selected' : ''}>From a savings pot I'll build up first</option>
        <option value="month" ${e.pay === 'month' ? 'selected' : ''}>From that month's guilt-free</option>
        <option value="card" ${e.pay === 'card' ? 'selected' : ''}>On a credit card</option></select></label>
      <label class="field card-field" ${e.pay === 'card' ? '' : 'hidden'}><span>Which card</span><select name="cardId">
        ${cards().map(c => `<option value="${c.id}" ${c.id === e.cardId ? 'selected' : ''}>${esc(c.name)}${c.balance != null ? ` (balance ${money0(c.balance)})` : ''}</option>`).join('')}
        <option value="__new" ${!cards().length ? 'selected' : ''}>A new card…</option></select></label>
      <label class="field newcard-field" ${e.pay === 'card' && !cards().length ? '' : 'hidden'}><span>Card name</span><input name="newCard" placeholder="e.g. Amex"></label>
      <p class="small muted card-note" ${e.pay === 'card' ? '' : 'hidden'} style="margin:-4px 0 8px">Adds to the card's balance from that month. Monthly payments stay as you set them on the card.</p>
      <label class="field pot-field" ${e.pay === 'pot' ? '' : 'hidden'}><span>Which pot</span><select name="potId">
        ${pots.map(p => `<option value="${p.id}" ${p.id === e.potId ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}
        <option value="__new" ${!e.potId ? 'selected' : ''}>A new pot…</option></select></label>
      <label class="field newpot-field" ${e.pay === 'pot' && !e.potId ? '' : 'hidden'}><span>New pot name</span><input name="newPot" placeholder="e.g. Christmas fund"></label>
      <div class="fund-fields" ${e.pay === 'pot' ? '' : 'hidden'}>
        <label class="toggle"><input type="checkbox" name="autoFund" ${(id ? e.autoFund || fundNow : true) ? 'checked' : ''}><span><b>Start saving for it now</b><br><span class="muted small">Moves the amount needed into the pot every pay cycle, from the month you choose until the month before.</span></span></label>
        <label class="field fundstart-field"><span>Start saving from</span><select name="fundStart">${Array.from({ length: 23 }, (_, i) => addMonths(cur, i + 1)).map(k => `<option value="${k}" ${k === fundStartOf(e) ? 'selected' : ''}>${keyLabel(k)}</option>`).join('')}</select></label>
        <label class="field fundfrom-field"><span>Take the money from</span><select name="fundFrom">
          <option value="float" ${(e.fundFrom || 'float') === 'float' ? 'selected' : ''}>My float (spare money each month)</option>
          <option value="${FP}" ${e.fundFrom === FP ? 'selected' : ''}>Float pot (${money0(floatPotFree())} free)</option>
          ${pots.map(p => `<option value="${p.id}" ${p.id === e.fundFrom ? 'selected' : ''}>${esc(p.name)}${p.amount ? ` (${money0(p.amount)}/month)` : ''}</option>`).join('')}
        </select></label>
        <p class="small fund-preview" style="margin:-4px 0 8px"></p>
      </div>
      <label class="field"><span>Note</span><input name="note" value="${esc(e.note || '')}" autocomplete="off"></label>
      <button class="btn block" type="submit">${id ? 'Save plan' : 'Add plan'}</button>
    </form>
    ${id ? `<div class="action-list"><button class="btn danger" data-act="event-del" data-id="${id}">Remove plan</button></div>` : ''}`);
  syncEventForm($('#sheet form'));
}

/* ---------------- sheets ---------------- */
function openSheet(html) {
  const sh = $('#sheet');
  sh.innerHTML = `<div class="grab"></div>${html}`;
  sh.hidden = false; $('#scrim').hidden = false;
  const first = sh.querySelector('input:not([type=hidden]),select');
  if (first && !first.dataset.nofocus) setTimeout(() => first.focus(), 50);
}
function closeSheet() { $('#sheet').hidden = true; $('#scrim').hidden = true; $('#sheet').innerHTML = ''; }
const moneyField = (name, label, value, extra = '') => `<label class="field"><span>${label}</span><div class="money-input"><input name="${name}" type="number" inputmode="decimal" step="0.01" min="0" value="${value ?? ''}" ${extra}></div></label>`;
const num = v => round2(parseFloat(String(v).replace(/[£,]/g, '')) || 0);

function lineSheet(id) {
  const v = monthView(ui.month);
  const l = v.lines.find(x => x.id === id); if (!l) return;
  const it = l.it;
  openSheet(`<h2>${esc(it.name)}</h2>
    <p class="sub">${esc(KINDS[it.kind])} · ${esc(it.category || '')} · usually ${money(it.amount)} a month${it.balance != null ? ` · balance ${money(it.balance)}` : ''}</p>
    <form data-form="line" data-id="${id}">
      ${moneyField('amount', `Amount for ${keyLabel(ui.month)} only`, l.planned)}
      <div class="btn-row"><button class="btn" type="submit">Save for this month</button>${l.overridden ? `<button class="btn secondary" type="button" data-act="line-reset" data-id="${id}">Use usual</button>` : ''}</div>
    </form>
    <div class="action-list">
      ${l.paused ? `<button class="btn" data-act="resume" data-id="${id}">Resume from ${keyLabel(ui.month)}</button>`
        : `<button class="btn secondary" data-act="line-skip" data-id="${id}">${l.skip ? 'Include it this month again' : 'Skip this month only'}</button>
      <button class="btn secondary" data-act="pause" data-id="${id}">Pause from ${keyLabel(ui.month)} until I resume</button>`}
      ${it.kind === 'saving' && !l.skip && !l.paused ? `<button class="btn secondary" data-act="move" data-id="${id}">Move money in or out of this pot</button>` : ''}
      <button class="btn secondary" data-act="edit-item" data-id="${id}">Edit the regular payment</button>
      <button class="btn secondary" data-act="stop" data-id="${id}">Stop it after ${keyLabel(addMonths(ui.month, -1)).split(' ')[0]} (cancel from this month)</button>
      <button class="btn danger" data-act="delete-item" data-id="${id}">Delete from every month</button>
    </div>`);
}

function itemSheet(id) {
  const it = id ? S.items.find(i => i.id === id) : { kind: 'expense', category: 'Bills', amount: '', from: ui.tab === 'month' ? ui.month : currentKey(), until: null };
  if (!it) return;
  const monthOpts = sel => { const c = currentKey(); const ks = Array.from({ length: 96 }, (_, i) => addMonths(c, i - 24)); if (sel && !ks.includes(sel)) ks.unshift(sel); return ks.map(k => `<option value="${k}" ${k === sel ? 'selected' : ''}>${keyLabel(k)}</option>`).join(''); };
  openSheet(`<h2>${id ? 'Edit regular payment' : 'New regular payment'}</h2>
    <p class="sub">${id ? 'Changes apply to every month that hasn\'t been changed by hand.' : 'Something that goes out every pay cycle.'}</p>
    <form data-form="item" data-id="${id || ''}">
      <label class="field"><span>Name</span><input name="name" required value="${esc(it.name || '')}" placeholder="e.g. Netflix" autocomplete="off"></label>
      <label class="field"><span>Type</span><select name="kind">${Object.entries(KINDS).map(([k, l]) => `<option value="${k}" ${k === it.kind ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <div class="amount-field">${moneyField('amount', 'Monthly amount', it.amount, 'required')}</div>
      <label class="field"><span>Category</span><select name="category">${CATEGORIES.map(c => `<option ${c === it.category ? 'selected' : ''}>${c}</option>`).join('')}${!CATEGORIES.includes(it.category) && it.category ? `<option selected>${esc(it.category)}</option>` : ''}</select></label>
      <label class="field debt-only" ${it.kind === 'debt' ? '' : 'hidden'}><span>Kind of debt</span><select name="debtType">${Object.entries(DEBT_TYPES).map(([k, l]) => `<option value="${k}" ${k === (it.debtType || 'card') ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="toggle saving-only" ${it.kind === 'saving' ? '' : 'hidden'}><input type="checkbox" name="longTerm" ${it.longTerm ? 'checked' : ''}><span><b>Long-term saving</b><br><span class="muted small">Counts towards your ISA totals on Insights.</span></span></label>
      <div class="balance-field">${moneyField('balance', 'Balance today (optional)', it.balance ?? '', 'min="-1000000"')}</div>
      <label class="field payfrom-field" ${it.kind === 'debt' ? '' : 'hidden'}><span>Pay it from</span><select name="payFrom">
        <option value="">My monthly budget (Expenses)</option>
        ${savingPots().filter(s => !s.until || s.until >= currentKey()).map(s => `<option value="${s.id}" ${s.id === it.payFrom ? 'selected' : ''}>${esc(s.name)} (savings pot)</option>`).join('')}
      </select></label>
      <p class="small tax-hint" style="margin:-4px 0 8px" hidden></p>
      <div class="balloon-field" ${it.kind === 'debt' && it.debtType === 'pcp' ? '' : 'hidden'}>${moneyField('balloon', 'Final (balloon) payment, if you plan to pay it', it.balloon ?? '')}</div>
      <label class="field"><span class="from-label">Starts in</span><select name="from">${monthOpts(it.from)}</select></label>
      <label class="field"><span class="until-label">${['lease', 'pcp', 'loan'].includes(it.debtType) && it.kind === 'debt' ? 'Contract end (last payment)' : 'Last month'}</span><select name="until"><option value="">Keeps going</option>${monthOpts(it.until)}</select></label>
      <label class="field"><span>Note</span><input name="note" value="${esc(it.note || '')}" autocomplete="off"></label>
      <button class="btn block" type="submit">${id ? 'Save changes' : 'Add payment'}</button>
    </form>
    ${id ? `<div class="action-list"><button class="btn danger" data-act="delete-item" data-id="${id}">Delete from every month</button></div>` : ''}`);
  syncItemForm($('#sheet form'));
}
function syncItemForm(f) {
  const F = f.elements; const debt = F.kind.value === 'debt'; const ag = debt && ['lease', 'pcp', 'loan'].includes(F.debtType.value);
  f.querySelector('.debt-only').hidden = !debt;
  f.querySelector('.saving-only').hidden = F.kind.value !== 'saving';
  f.querySelector('.balance-field').hidden = ag || F.kind.value === 'expense';
  f.querySelector('.balloon-field').hidden = !(debt && F.debtType.value === 'pcp');
  const tax = debt && F.debtType.value === 'tax';
  f.querySelector('.payfrom-field').hidden = !debt;
  f.querySelector('.until-label').textContent = tax ? 'Pay off by (last payment)' : ag ? 'Contract end (last payment)' : 'Last month';
  f.querySelector('.from-label').textContent = tax ? 'Start paying in' : 'Starts in';
  f.querySelector('.balance-field span').textContent = tax ? 'Total owed' : 'Balance today (optional)';
  // For tax owed, suggest the monthly payment that clears it by the pay-off month.
  f.querySelector('.amount-field').hidden = tax;
  F.amount.required = !tax;
  const hint = f.querySelector('.tax-hint');
  const total = num(F.balance.value), from = F.from.value, until = F.until.value;
  if (tax && total > 0 && until && until >= from) {
    const n = (parseKey(until).y - parseKey(from).y) * 12 + parseKey(until).m - parseKey(from).m + 1;
    const per = Math.ceil(total / n * 100) / 100;
    hint.hidden = false;
    hint.innerHTML = `Paid automatically: <b>${money(per)}</b> a month for ${n} month${n === 1 ? '' : 's'}, clearing it by ${keyLabel(until)}. If you skip or change a month on the Budget tab, the rest is spread over the months left.`;
  } else if (tax) { hint.hidden = false; hint.textContent = 'Enter the total owed and a pay-off month, and the monthly payments are worked out for you.'; }
  else hint.hidden = true;
}

function incomeSheet() {
  const k = ui.tab === 'home' ? currentKey() : ui.month;
  const m = getMonth(k);
  const rows = (m?.income.length ? m.income : lastIncomeBefore(k).map(i => ({ ...i, id: uid() }))).map(i => ({ ...i }));
  if (!rows.length) rows.push({ id: uid(), name: 'Salary', amount: '' });
  const { start } = cycleRange(k);
  openSheet(`<h2>Income for ${keyLabel(k)}</h2>
    <p class="sub">Pay day ${fmtDay(start)}. ${m?.income.length ? '' : 'Filled in from last month, change it to what actually landed.'}</p>
    <form data-form="income" data-k="${k}">
      ${rows.map((r, i) => `<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
        <label class="field"><span>Source</span><input name="n${i}" value="${esc(r.name)}"></label>
        ${moneyField('a' + i, 'Amount', r.amount)}</div>`).join('')}
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
        <label class="field"><span>Other income</span><input name="n${rows.length}" placeholder="e.g. Bonus" data-nofocus="1"></label>
        ${moneyField('a' + rows.length, 'Amount', '', 'data-nofocus="1"')}</div>
      <input type="hidden" name="count" value="${rows.length + 1}">
      <button class="btn block" type="submit">Save income</button>
    </form>`);
}

function guiltSheet() {
  const v = monthView(ui.month);
  openSheet(`<h2>Guilt-free spending</h2>
    <p class="sub">Your ${S.settings.split.guilt}% allowance for ${keyLabel(ui.month)} is ${money(v.allowance.guilt)}.</p>
    <form data-form="guilt">${moneyField('amount', 'Amount to set aside', v.guiltBase)}
    <div class="btn-row"><button class="btn" type="submit">Save</button><button class="btn secondary" type="button" data-act="guilt-reset">Use allowance</button></div></form>`);
}

function moveSheet(potId) {
  const v = monthView(ui.month);
  const pots = v.lines.filter(l => l.pot === 'save' && !l.skip && !l.paused);
  const sources = pots.filter(l => l.effective > 0);
  const pot = pots.find(l => l.id === potId);
  // Opening from an empty pot (like Holiday Expenses) means "move money in"; otherwise default to moving out of it.
  const defFrom = potId === FP ? FP : pot && pot.effective > 0 ? pot.id : 'float';
  const defTo = pot && pot.effective <= 0 ? pot.id : 'expense';
  const opt = (val, label, sel) => `<option value="${val}" ${val === sel ? 'selected' : ''}>${esc(label)}</option>`;
  openSheet(`<h2>Move money</h2>
    <p class="sub">Redistribute between savings pots, your float and your spending for ${keyLabel(ui.month)}. Only this month changes.</p>
    <form data-form="move">
      <label class="field"><span>From</span><select name="from">
        ${opt('float', `Float (${money(v.float)} spare)`, defFrom)}
        ${opt(FP, `Float pot (${money(floatPotFree())} free)`, defFrom)}
        ${sources.map(l => opt(l.id, `${l.name} (${money(l.effective)} going in)`, defFrom)).join('')}
      </select></label>
      ${moneyField('amount', 'How much', '', 'required')}
      <label class="field"><span>Into</span><select name="to">
        ${opt('expense', 'Expenses', defTo)}${opt('guilt', 'Guilt-free', defTo)}${opt('float', 'Float (keep it spare)', defTo)}
        <optgroup label="Savings pots">${pots.map(l => opt(l.id, l.name, defTo)).join('')}</optgroup>
      </select></label>
      <label class="field"><span>Reason (optional)</span><input name="note" placeholder="e.g. Saving for Spain"></label>
      <button class="btn block" type="submit">Move it</button>
    </form>`);
}

function floatAddSheet() {
  const list = [...S.floatAdds].sort((a, b) => b.date.localeCompare(a.date));
  openSheet(`<h2>Add to float pot</h2>
    <p class="sub">Put money in by hand, for example spare cash or a refund. Leftover float still lands here at the end of each pay cycle.</p>
    <form data-form="fp-add">
      ${moneyField('amount', 'How much', '', 'required')}
      <label class="field"><span>Note (optional)</span><input name="note" placeholder="e.g. Birthday money" autocomplete="off"></label>
      <button class="btn block" type="submit">Add funds</button>
    </form>
    ${list.length ? `<h3 style="margin:18px 0 6px;font-size:14px">Added so far</h3><div class="list">${list.map(a => `<div class="item"><span class="main"><span class="title">${esc(a.note || 'Added by hand')}</span><span class="meta"><span>${fmtShort(new Date(a.date))}</span></span></span><span class="amt">${money(a.amount)}</span><button class="icon-btn" data-act="fp-add-del" data-id="${a.id}" aria-label="Remove">×</button></div>`).join('')}</div>` : ''}`);
}

function overpaySheet(id) {
  const k = ui.month, v = monthView(k);
  const o = id ? (S.months[k]?.overpays || []).find(x => x.id === id) : null;
  const debts = S.items.filter(i => canOverpay(i) && (activeIn(i, k) || i.id === o?.debtId));
  if (!debts.length) return toast('No debts to overpay this month');
  const own = o ? +o.amount : 0;
  const pots = savingPots().filter(p => p.balance > 0 || p.id === o?.from);
  const opt = (val, label, sel) => `<option value="${val}" ${val === sel ? 'selected' : ''}>${esc(label)}</option>`;
  const from = o?.from || 'guilt';
  openSheet(`<h2>${o ? 'Overpayment' : 'Overpay a debt'}</h2>
    <p class="sub">A one-off payment in ${keyLabel(k)}. The debt's balance and payoff date update from this month.</p>
    <form data-form="overpay" data-id="${id || ''}">
      <label class="field"><span>Debt</span><select name="debtId">${debts.map(d => opt(d.id, `${d.name}${debtNow(d) ? ` (${money0(debtNow(d))} owed)` : ''}`, o?.debtId)).join('')}</select></label>
      ${moneyField('amount', 'How much', o?.amount ?? '', 'required')}
      <label class="field"><span>Pay it from</span><select name="from">
        ${opt('guilt', `Guilt-free (${money(Math.max(0, v.guiltLeft + (from === 'guilt' ? own : 0)))} left)`, from)}
        ${opt(FP, `Float pot (${money(floatPotFree() + (from === FP ? own : 0))} free)`, from)}
        ${opt('float', `This month's float (${money(v.float + (from === 'float' ? own : 0))} spare)`, from)}
        ${pots.length ? `<optgroup label="Savings pot balance">${pots.map(p => opt(p.id, `${p.name} (${money0(+p.balance + (from === p.id ? own : 0))})`, from)).join('')}</optgroup>` : ''}
      </select></label>
      <div class="seg-choice" role="radiogroup" aria-label="With the usual payment">
        <label class="toggle" style="margin:0"><input type="radio" name="mode" value="extra" ${o?.mode !== 'instead' ? 'checked' : ''}><span><b>On top</b><br><span class="muted small">Usual payment still goes out</span></span></label>
        <label class="toggle" style="margin:0"><input type="radio" name="mode" value="instead" ${o?.mode === 'instead' ? 'checked' : ''}><span><b>Instead</b><br><span class="muted small">Skip the usual payment</span></span></label>
      </div>
      <p class="small muted">Taking it from a savings pot lowers that pot's balance by the same amount.</p>
      <button class="btn block" type="submit">${o ? 'Save' : 'Add overpayment'}</button>
      ${o ? '<button class="btn ghost block" type="button" data-act="overpay-del" data-id="' + o.id + '">Remove overpayment</button>' : ''}
    </form>`);
}

function extraSheet(id) {
  const m = ensureMonth(ui.month);
  const x = id ? m.extras.find(e => e.id === id) : { name: '', amount: '', pot: 'expense', category: 'Other' };
  openSheet(`<h2>${id ? 'One-off payment' : 'Add a one-off'}</h2>
    <p class="sub">Only in ${keyLabel(ui.month)}.</p>
    <form data-form="extra" data-id="${id || ''}">
      <label class="field"><span>Name</span><input name="name" required value="${esc(x.name)}" placeholder="e.g. Birthday present"></label>
      ${moneyField('amount', 'Amount', x.amount, 'required')}
      <label class="field"><span>Pot</span><select name="pot"><option value="expense" ${x.pot === 'expense' ? 'selected' : ''}>Expenses</option><option value="save" ${x.pot === 'save' ? 'selected' : ''}>Savings</option></select></label>
      <label class="field"><span>Category</span><select name="category">${CATEGORIES.map(c => `<option ${c === x.category ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
      <button class="btn block" type="submit">Save</button>
    </form>
    ${id ? `<div class="action-list"><button class="btn danger" data-act="extra-del" data-id="${id}">Remove</button></div>` : ''}`);
}

function settingsSheet() {
  const s = S?.settings || DEFAULT_SETTINGS;
  openSheet(`<h2>Settings</h2>
    <form data-form="settings">
      <label class="field"><span>Pay day (day of the month)</span><input name="payday" type="number" min="1" max="31" inputmode="numeric" value="${s.payday}" data-nofocus="1"></label>
      <label class="field"><span>If pay day falls on a weekend</span><select name="weekendRule">
        <option value="before" ${s.weekendRule === 'before' ? 'selected' : ''}>Paid the Friday before</option>
        <option value="after" ${s.weekendRule === 'after' ? 'selected' : ''}>Paid the Monday after</option>
        <option value="none" ${s.weekendRule === 'none' ? 'selected' : ''}>Paid on the day</option></select></label>
      ${moneyField('notional', `Projected monthly salary (used until the real one is entered${S && S.settings.notional == null ? `, currently your last salary ${money(notionalIncome())}` : ''})`, s.notional ?? '', 'data-nofocus="1" placeholder="Use my last salary"')}
      ${moneyField('fpStart', 'Float pot starting balance (spare money already in your account)', S ? fpSettings().start || '' : '', 'data-nofocus="1" placeholder="0"')}
      ${S ? `<label class="field"><span>Float pot counts leftovers from</span><select name="fpSince">${Array.from({ length: 25 }, (_, i) => addMonths(currentKey(), i - 12)).map(k => `<option value="${k}" ${k === fpSettings().since ? 'selected' : ''}>${keyLabel(k)}</option>`).join('')}</select></label>` : ''}
      <span class="muted small">Income split (%)</span>
      <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px">
        <label class="field"><span>Expenses</span><input name="se" type="number" min="0" max="100" inputmode="numeric" value="${s.split.expense}"></label>
        <label class="field"><span>Guilt-free</span><input name="sg" type="number" min="0" max="100" inputmode="numeric" value="${s.split.guilt}"></label>
        <label class="field"><span>Savings</span><input name="ss" type="number" min="0" max="100" inputmode="numeric" value="${s.split.save}"></label>
      </div>
      <label class="field"><span>Appearance</span><select name="theme">
        <option value="auto" ${s.theme === 'auto' ? 'selected' : ''}>Match phone</option>
        <option value="light" ${s.theme === 'light' ? 'selected' : ''}>Light</option>
        <option value="dark" ${s.theme === 'dark' ? 'selected' : ''}>Dark</option></select></label>
      <button class="btn block" type="submit">Save settings</button>
    </form>
    <hr class="sep">
    <p class="tiny muted">App version ${APP_VERSION}</p>
    <p class="sub">Your budget is stored only on this phone. Export a backup now and then, and keep it somewhere safe.</p>
    <div class="action-list">
      <button class="btn secondary" data-act="export">Export backup file</button>
      <button class="btn secondary" data-act="import">Import a backup file</button>
      ${S && Object.keys(S.months).some(k => k < clearDefault()) ? '<button class="btn secondary" data-act="clear-old">Clear old months</button>' : ''}
      <button class="btn danger" data-act="reset">Erase everything on this phone</button>
    </div>`);
}

/* ---------------- actions ---------------- */
function setOv(k, id, patch) {
  const m = ensureMonth(k);
  const ov = { ...(m.ov[id] || {}), ...patch };
  for (const key of Object.keys(ov)) if (ov[key] === undefined || ov[key] === false) delete ov[key];
  if (Object.keys(ov).length) m.ov[id] = ov; else delete m.ov[id];
}

function toast(msg, withUndo = false) {
  const t = $('#toast');
  t.innerHTML = `<span>${esc(msg)}</span>${withUndo ? '<button data-act="undo">Undo</button>' : ''}`;
  t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), withUndo ? 6000 : 2500);
}

function commit(msg, withUndo) { save(); closeSheet(); render(); if (msg) toast(msg, withUndo); }

function exportFile() {
  const blob = new Blob([JSON.stringify({ ...S, app: 'pocket-budget', exportedAt: new Date().toISOString() }, null, 1)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `pocket-budget-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function importFile() {
  const inp = document.createElement('input');
  inp.type = 'file'; inp.accept = 'application/json,.json';
  inp.onchange = async () => {
    try {
      const data = normalise(JSON.parse(await inp.files[0].text()));
      if (S) snapshot();
      S = data; ui.month = null; commit(`Imported ${S.items.length} regular payments`, !!undoSnap);
    } catch (e) { toast('That file couldn\'t be read: ' + e.message); }
  };
  inp.click();
}

/** Default cut-off: keep the latest pay cycle with a salary in it (budgeting ahead), or this one. */
function clearDefault() {
  const next = addMonths(currentKey(), 1);
  return S.months[next]?.income.some(i => +i.amount > 0) ? next : currentKey();
}
function clearOldSheet() {
  const def = clearDefault();
  const keys = Object.keys(S.months).sort();
  const opts = []; for (let k = addMonths(keys[0], 1); k <= addMonths(currentKey(), 1); k = addMonths(k, 1)) opts.push(k);
  openSheet(`<h2>Clear old months</h2>
    <p class="sub">Removes the salary, ticks, one-offs, changes and moves you entered for earlier pay cycles, plus plans dated before then. Regular payments, savings and debt balances, HMRC still owed and your float pot balance stay as they are now.</p>
    <form data-form="clear-old">
      <label class="field"><span>Keep from this pay cycle onwards</span><select name="keep">${opts.map(k => `<option value="${k}" ${k === def ? 'selected' : ''}>${esc(cycleLabel(k))}</option>`).join('')}</select></label>
      <p class="small muted">Export a backup first if you might want the old months back. You can also tap Undo straight after.</p>
      <button class="btn danger block" type="submit">Clear older months</button>
    </form>`);
}
/** Remove months before `keep`, folding anything they fed into (tax owed, loan overpayments, float pot) into today's figures. */
function clearBefore(keep) {
  const prev = addMonths(keep, -1);
  // Float pot: what cleared months put in becomes part of the starting balance.
  const fp = fpSettings();
  if (fp.since < keep) {
    let bal = +fp.start || 0;
    for (let k = fp.since; k < keep && k < currentKey(); k = addMonths(k, 1)) { const v = monthView(k); if (v.incomeActual > 0) bal += v.float - (v.fpDraw || 0); bal -= v.fpOver || 0; }
    S.settings.floatPot = { start: round2(bal), since: keep };
  }
  // Tax owed: start again from what's left.
  for (const it of S.items.filter(i => isTax(i) && i.until && i.from < keep)) {
    if (it.until < keep) { it.balance = taxLeft(it, it.until); continue; }
    it.balance = taxLeft(it, prev); it.from = keep;
  }
  // Loans: keep overpayments already made.
  for (const it of S.items.filter(i => isAgreement(i) && i.debtType === 'loan')) {
    let extra = 0;
    for (const [mk, m] of Object.entries(S.months)) if (mk < keep && mk >= it.from) extra += (m.overpays || []).filter(o => o.debtId === it.id).reduce((s, o) => s + (+o.amount || 0) - (o.mode === 'instead' ? +it.amount || 0 : 0), 0);
    if (extra) it.balloon = round2((+it.balloon || 0) - extra);
  }
  const gone = Object.keys(S.months).filter(k => k < keep);
  for (const k of gone) delete S.months[k];
  S.events = S.events.filter(e => e.month >= keep);
  return gone.length;
}

let resetArmed = false;
const handlers = {
  tab: el => { ui.tab = el.dataset.tab; render(); scrollTo(0, 0); },
  fresh: () => { S = normalise({ items: [], months: {}, goals: [] }); commit('Fresh budget ready. Add your salary to begin.'); },
  import: importFile,
  export: () => { exportFile(); toast('Backup saved to your downloads'); },
  reset: el => {
    if (!resetArmed) { resetArmed = true; el.textContent = 'Tap again to erase everything'; return; }
    resetArmed = false; snapshot(); S = null; localStorage.removeItem(KEY); closeSheet(); render(); toast('Erased', false);
  },
  undo,
  prev: () => { ui.month = addMonths(ui.month, -1); render(); },
  next: () => { ui.month = addMonths(ui.month, 1); render(); },
  today: () => { ui.month = currentKey(); render(); },
  income: incomeSheet,
  guilt: guiltSheet,
  'guilt-reset': () => { ensureMonth(ui.month).guilt = null; commit('Guilt-free set from your split'); },
  line: el => lineSheet(el.dataset.id),
  'line-reset': el => { setOv(ui.month, el.dataset.id, { amount: undefined }); commit('Back to the usual amount'); },
  pause: el => {
    const it = S.items.find(i => i.id === el.dataset.id);
    snapshot(); it.pauses = (it.pauses || []).filter(p => p.from < ui.month && (!p.until || p.until < ui.month));
    it.pauses.push({ from: ui.month, until: null });
    commit(`${it.name} paused from ${keyLabel(ui.month)}`, true);
  },
  resume: el => {
    const it = S.items.find(i => i.id === el.dataset.id);
    const pz = pauseAt(it, ui.month); if (!pz) return;
    snapshot();
    if (pz.from >= ui.month) it.pauses = it.pauses.filter(p => p !== pz); else pz.until = addMonths(ui.month, -1);
    commit(`${it.name} resumes in ${keyLabel(ui.month)}`, true);
  },
  'add-event': el => eventSheet(null, el.dataset.month),
  event: el => eventSheet(el.dataset.id),
  'event-del': el => { snapshot(); const e = S.events.find(x => x.id === el.dataset.id); clearFunding(e); S.events = S.events.filter(x => x !== e); syncPlanPots();
    const pot = S.items.find(i => i.id === e.potId);
    if (pot?.planPot && !S.events.some(x => x.potId === pot.id) && !pot.amount && !pot.balance) S.items = S.items.filter(i => i !== pot);
    commit('Plan and its monthly transfers removed', true); },
  'event-type': el => {
    const f = el.closest('form'); const t = EVENT_TYPES[el.dataset.type];
    const F = f.elements;
    F.type.value = el.dataset.type;
    f.querySelectorAll('[data-act=event-type]').forEach(b => b.setAttribute('aria-pressed', b === el));
    F.category.value = t.category; F.pay.value = t.pay;
    F.name.placeholder = { holiday: 'e.g. Spain in August', fund: 'e.g. Christmas presents', expense: 'e.g. Car service', card: 'e.g. New tyres on Barclays' }[el.dataset.type];
    if (el.dataset.type === 'holiday') { const h = savingPots().find(p => /holiday/i.test(p.name)); if (h) F.potId.value = h.id; }
    if (el.dataset.type === 'fund') F.potId.value = '__new';
    syncEventForm(f);
  },
  'event-fund': el => {
    // Re-open the plan so the person can choose where the money comes from.
    const e = S.events.find(x => x.id === el.dataset.id); if (!e) return;
    eventSheet(e.id, null, { fundNow: true });
  },
  'ins-year': el => { ui.insightsYear = +el.dataset.y; ui.insightsSel = -1; render(); },
  'use-amount': el => { const f = el.closest('form'); f.elements.amount.value = el.dataset.v; },
  'debt-view': el => { ui.debtView = el.dataset.v; render(); },
  'cat-view': el => { ui.catView = el.dataset.v; render(); },
  'goto-month': el => { ui.tab = 'month'; ui.month = el.dataset.k; render(); scrollTo(0, 0); },
  'line-skip': el => {
    const v = monthView(ui.month); const l = v.lines.find(x => x.id === el.dataset.id);
    snapshot(); setOv(ui.month, l.id, { skip: !l.skip, paid: undefined });
    commit(l.skip ? `${l.name} included again` : `${l.name} skipped for ${keyLabel(ui.month)}`, true);
  },
  paid: el => {
    const k = ui.month || currentKey();
    if (el.dataset.extra) { const x = ensureMonth(k).extras.find(e => e.id === el.dataset.id); x.paid = !x.paid; }
    else { const cur = getMonth(k)?.ov[el.dataset.id]?.paid; setOv(k, el.dataset.id, { paid: !cur }); }
    save(); render();
  },
  'add-item': () => itemSheet(null),
  'edit-item': el => itemSheet(el.dataset.id),
  'delete-item': el => {
    const it = S.items.find(i => i.id === el.dataset.id);
    snapshot();
    S.items = S.items.filter(i => i.id !== it.id);
    for (const m of Object.values(S.months)) { delete m.ov[it.id]; m.moves = m.moves.filter(mv => mv.from !== it.id); }
    commit(`${it.name} deleted`, true);
  },
  stop: el => {
    const it = S.items.find(i => i.id === el.dataset.id);
    snapshot(); it.until = addMonths(ui.month, -1);
    if (it.until < it.from) it.until = it.from;
    commit(`${it.name} stops from ${keyLabel(ui.month)}`, true);
  },
  move: el => moveSheet(el.dataset.id),
  'move-del': el => { const m = ensureMonth(ui.month); snapshot(); m.moves = m.moves.filter(mv => mv.id !== el.dataset.id); commit('Move undone, savings restored', true); },
  overpay: el => overpaySheet(el.dataset.id),
  'fp-add': () => floatAddSheet(),
  'clear-old': () => clearOldSheet(),
  'fp-add-del': el => { snapshot(); S.floatAdds = S.floatAdds.filter(a => a.id !== el.dataset.id); commit('Removed from float pot', true); },
  'overpay-del': el => {
    const m = ensureMonth(ui.month); const o = m.overpays.find(x => x.id === el.dataset.id); if (!o) return;
    snapshot(); const pot = S.items.find(i => i.id === o.from); if (pot && pot.balance != null) pot.balance = round2(+pot.balance + +o.amount);
    m.overpays = m.overpays.filter(x => x.id !== o.id); commit('Overpayment removed', true);
  },
  'add-extra': () => extraSheet(null),
  extra: el => extraSheet(el.dataset.id),
  'extra-del': el => { const m = ensureMonth(ui.month); snapshot(); m.extras = m.extras.filter(x => x.id !== el.dataset.id); commit('One-off removed', true); },
  'plan-filter': el => { ui.planFilter = el.dataset.f; render(); },
  'toggle-table': () => { ui.showTable = !ui.showTable; render(); },
  goal: el => { const g = S.goals.find(x => x.id === el.dataset.id); g.done = !g.done; save(); render(); },
  'goal-del': el => { snapshot(); S.goals = S.goals.filter(x => x.id !== el.dataset.id); commit('Goal removed', true); },
  'add-goal': () => openSheet(`<h2>New goal</h2><form data-form="goal"><label class="field"><span>Goal</span><input name="text" required placeholder="e.g. Clear the Barclays card"></label><button class="btn block" type="submit">Add goal</button></form>`),
};

const forms = {
  line: (f, fd) => { setOv(ui.month, f.dataset.id, { amount: num(fd.get('amount')) }); commit('Saved for this month'); },
  item: (f, fd) => {
    const id = f.dataset.id;
    const data = { name: fd.get('name').trim(), kind: fd.get('kind'), amount: num(fd.get('amount')), category: fd.get('category'), from: fd.get('from'), until: fd.get('until') || null, note: fd.get('note').trim() || undefined };
    const bal = String(fd.get('balance') ?? '').trim();
    data.balance = bal === '' ? undefined : round2(parseFloat(bal));
    data.debtType = data.kind === 'debt' ? fd.get('debtType') : undefined;
    data.payFrom = data.kind === 'debt' && fd.get('payFrom') ? fd.get('payFrom') : undefined;
    if (data.debtType === 'tax') {
      if (!(data.balance > 0) || !data.until) return toast('Enter the total owed and a pay-off month');
      const n = (parseKey(data.until).y - parseKey(data.from).y) * 12 + parseKey(data.until).m - parseKey(data.from).m + 1;
      data.amount = Math.ceil(data.balance / n * 100) / 100;
    }
    data.longTerm = data.kind === 'saving' && fd.get('longTerm') === 'on' ? true : undefined;
    const bl = String(fd.get('balloon') ?? '').trim();
    data.balloon = data.debtType === 'pcp' && bl !== '' ? num(bl) : undefined;
    if (data.until && data.until < data.from) { toast('The last month is before the start month'); return; }
    snapshot();
    if (id) Object.assign(S.items.find(i => i.id === id), data); else S.items.push({ id: uid(), ...data });
    commit(id ? 'Saved' : `${data.name} added`, true);
  },
  income: (f, fd) => {
    const k = f.dataset.k; const n = +fd.get('count'); const rows = [];
    for (let i = 0; i < n; i++) { const a = num(fd.get('a' + i)); if (a > 0) rows.push({ id: uid(), name: (fd.get('n' + i) || 'Income').trim(), amount: a }); }
    ensureMonth(k).income = rows; commit('Income saved');
  },
  guilt: (f, fd) => { ensureMonth(ui.month).guilt = num(fd.get('amount')); commit('Saved'); },
  move: (f, fd) => {
    const v = monthView(ui.month); const from = fd.get('from'); const to = fd.get('to'); const amount = num(fd.get('amount'));
    if (!(amount > 0)) return toast('Enter an amount');
    if (from === to) return toast('Pick two different places');
    if (from === FP) {
      if (to === 'float') return toast('Pick where the float pot money should go');
      const free = floatPotFree();
      if (amount > free) return toast(`Only ${money(free)} is free in your float pot`);
    } else if (from !== 'float') {
      const l = v.lines.find(x => x.id === from);
      if (amount > l.effective) return toast(`Only ${money(l.effective)} is going into ${l.name} this month`);
    }
    snapshot(); ensureMonth(ui.month).moves.push({ id: uid(), from, to, amount, note: fd.get('note').trim() });
    commit(`${money(amount)} moved from ${moveLabel(from)} to ${moveLabel(to)}`, true);
  },
  'clear-old': (f, fd) => {
    const keep = fd.get('keep'); snapshot(); const n = clearBefore(keep);
    ui.month = null; ui.insightsYear = null; commit(`Cleared ${n} month${n === 1 ? '' : 's'} before ${keyLabel(keep)}`, true);
  },
  'fp-add': (f, fd) => {
    const amount = num(fd.get('amount')); if (!(amount > 0)) return toast('Enter an amount');
    snapshot(); S.floatAdds.push({ id: uid(), date: new Date().toISOString(), amount, note: fd.get('note').trim() });
    commit(`${money(amount)} added to your float pot`, true);
  },
  overpay: (f, fd) => {
    const m = ensureMonth(ui.month); const old = f.dataset.id ? m.overpays.find(x => x.id === f.dataset.id) : null;
    const data = { debtId: fd.get('debtId'), amount: num(fd.get('amount')), from: fd.get('from'), mode: fd.get('mode') || 'extra' };
    if (!(data.amount > 0)) return toast('Enter an amount');
    const own = src => (old && old.from === src ? +old.amount : 0);
    const v = monthView(ui.month);
    if (data.from === FP && data.amount > floatPotFree() + own(FP)) return toast(`Only ${money(floatPotFree() + own(FP))} is free in your float pot`);
    const pot = S.items.find(i => i.id === data.from);
    if (pot && data.amount > +pot.balance + own(pot.id)) return toast(`${pot.name} only has ${money(+pot.balance + own(pot.id))}`);
    snapshot();
    if (old) { const op = S.items.find(i => i.id === old.from); if (op && op.balance != null) op.balance = round2(+op.balance + +old.amount); Object.assign(old, data); }
    else m.overpays.push({ id: uid(), ...data });
    if (pot) pot.balance = round2(+pot.balance - data.amount);
    const warn = data.from === 'guilt' && data.amount > v.guiltLeft + own('guilt') ? `, ${money0(data.amount - v.guiltLeft - own('guilt'))} more than your guilt-free so it comes from the float` : '';
    commit(`${money(data.amount)} overpayment added${warn}`, true);
  },
  extra: (f, fd) => {
    const m = ensureMonth(ui.month); const data = { name: fd.get('name').trim(), amount: num(fd.get('amount')), pot: fd.get('pot'), category: fd.get('category') };
    if (f.dataset.id) Object.assign(m.extras.find(x => x.id === f.dataset.id), data); else m.extras.push({ id: uid(), ...data });
    commit('Saved');
  },
  event: (f, fd) => {
    const id = f.dataset.id; const pay = fd.get('pay');
    const data = { type: fd.get('type'), name: fd.get('name').trim(), month: fd.get('month'), amount: num(fd.get('amount')), category: fd.get('category'), pay, note: fd.get('note').trim() || undefined };
    if (!(data.amount > 0)) return toast('Enter roughly how much');
    snapshot();
    if (pay === 'card') {
      let cardId = fd.get('cardId');
      if (cardId === '__new' || !cardId) {
        cardId = uid();
        S.items.push({ id: cardId, name: (fd.get('newCard') || '').trim() || 'Credit card', kind: 'debt', category: 'Debt', amount: 0, from: currentKey(), until: null, pauses: [] });
      }
      data.cardId = cardId;
    }
    if (pay === 'pot') {
      let potId = fd.get('potId');
      if (potId === '__new' || !potId) {
        const name = (fd.get('newPot') || '').trim() || `${data.name} fund`;
        potId = uid();
        S.items.push({ id: potId, name, kind: 'saving', category: 'Savings', amount: 0, from: currentKey(), until: data.month, pauses: [], planPot: true });
      }
      data.potId = potId;
    }
    data.autoFund = pay === 'pot' && fd.get('autoFund') === 'on';
    data.fundFrom = fd.get('fundFrom') || 'float';
    data.fundStart = fd.get('fundStart') || undefined;
    if (data.autoFund && data.fundFrom === data.potId) return toast('Pick a different pot to take the money from');
    let e;
    if (id) { e = S.events.find(x => x.id === id); Object.assign(e, data); } else { e = { id: uid(), ...data }; S.events.push(e); }
    syncPlanPots();
    const shortfall = applyFunding(e);
    const fi = fundingInfo(e); const st = planStatus(e);
    let msg = id ? 'Plan saved' : 'Plan added';
    if (pay === 'card') { const at = cardForecast(e.cardId).find(x => x.k === e.month); if (at) msg += `. ${cardName(e.cardId)} goes to about ${money0(at.bal)}`; }
    if (fi) msg += `. ${money0(fi.perMonth)}/month from ${moveLabel(fi.from)}`;
    if (shortfall > 0) msg += `, but ${moveLabel(data.fundFrom)} only covers part of it`;
    else if (!fi && st && !st.onTrack && st.perMonth) msg += `. Save ${money0(st.perMonth)}/month to be ready`;
    commit(msg, true);
  },
  goal: (f, fd) => { S.goals.push({ id: uid(), text: fd.get('text').trim(), done: false }); commit('Goal added'); },
  settings: (f, fd) => {
    const split = { expense: +fd.get('se') || 0, guilt: +fd.get('sg') || 0, save: +fd.get('ss') || 0 };
    if (split.expense + split.guilt + split.save !== 100) return toast(`Your split adds up to ${split.expense + split.guilt + split.save}%, it needs to be 100%`);
    const payday = Math.min(31, Math.max(1, parseInt(fd.get('payday')) || 24));
    if (!S) S = normalise({ items: [], months: {}, goals: [] });
    const nv = String(fd.get('notional')).trim();
    Object.assign(S.settings, { payday, weekendRule: fd.get('weekendRule'), split, theme: fd.get('theme'), notional: nv === '' ? null : num(nv) });
    if (fd.get('fpSince')) S.settings.floatPot = { start: num(fd.get('fpStart') || 0), since: fd.get('fpSince') };
    ui.month = null; commit('Settings saved');
  },
};

document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]');
  if (el) { e.preventDefault(); handlers[el.dataset.act]?.(el); return; }
  const tab = e.target.closest('#tabbar button');
  if (tab) { ui.tab = tab.dataset.tab; if (ui.tab === 'month') ui.month = ui.month || currentKey(); render(); scrollTo(0, 0); return; }
  const ac = e.target.closest('[data-ahead]');
  if (ac) { ui.aheadSel = +ac.dataset.ahead; render(); return; }
  const col = e.target.closest('[data-col]');
  if (col) { ui.insightsSel = +col.dataset.col; render(); }
});
document.addEventListener('submit', e => {
  const f = e.target.closest('form[data-form]'); if (!f) return;
  e.preventDefault(); forms[f.dataset.form]?.(f, new FormData(f));
});
$('#scrim').addEventListener('click', closeSheet);
function syncEventForm(f) {
  const pot = f.elements.pay.value === 'pot';
  f.querySelector('.pot-field').hidden = !pot;
  f.querySelector('.newpot-field').hidden = !(pot && f.elements.potId.value === '__new');
  const F = f.elements;
  const card = F.pay.value === 'card';
  f.querySelector('.card-field').hidden = !card;
  f.querySelector('.card-note').hidden = !card;
  f.querySelector('.newcard-field').hidden = !(card && F.cardId.value === '__new');
  f.querySelector('.fund-fields').hidden = !pot;
  f.querySelector('.fundfrom-field').hidden = !F.autoFund.checked;
  [...F.fundFrom.options].forEach(o => { o.hidden = o.value === F.potId.value; });
  if (F.fundFrom.value === F.potId.value) F.fundFrom.value = 'float';
  // Live preview of the monthly amount needed.
  const prev = f.querySelector('.fund-preview');
  const amount = num(F.amount.value), month = F.month.value;
  const start = F.fundStart.value || addMonths(currentKey(), 1);
  // Keep the start-month choices before the plan's month.
  [...F.fundStart.options].forEach(o => { o.hidden = o.value >= month; });
  if (F.fundStart.value >= month) F.fundStart.value = addMonths(currentKey(), 1);
  f.querySelector('.fundstart-field').hidden = !F.autoFund.checked;
  const n = (parseKey(month).y - parseKey(start).y) * 12 + parseKey(month).m - parseKey(start).m;
  if (!pot || !F.autoFund.checked || !(amount > 0)) { prev.textContent = ''; return; }
  if (n <= 0) { prev.textContent = 'This is too soon to save for month by month. Move money in from the Budget tab instead.'; return; }
  const per = Math.ceil(amount / n);
  const src = S.items.find(i => i.id === F.fundFrom.value);
  prev.innerHTML = `About <b>${money0(per)}/month</b> for ${n} month${n === 1 ? '' : 's'}` + (src && src.amount < per ? `. ${esc(src.name)} only puts in ${money0(src.amount)}/month, so the rest won't be covered.` : '.') + (F.potId.value !== '__new' ? ' Anything already in the pot or planned for it counts.' : '');
}
document.addEventListener('change', e => { const f = e.target.closest('form[data-form=event]'); if (f) syncEventForm(f); const g = e.target.closest('form[data-form=item]'); if (g) syncItemForm(g); });
document.addEventListener('input', e => { const g = e.target.closest('form[data-form=item]'); if (g) syncItemForm(g); });
document.addEventListener('input', e => { const f = e.target.closest('form[data-form=event]'); if (f) syncEventForm(f); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#sheet').hidden) closeSheet(); });
$('#settingsBtn').addEventListener('click', settingsSheet);

/* tooltips: hover on desktop, tap/press on touch */
const tip = $('#tooltip');
function showTip(el, x, y) {
  tip.innerHTML = el.dataset.tip; tip.hidden = false;
  const r = tip.getBoundingClientRect();
  tip.style.left = Math.max(8, Math.min(innerWidth - r.width - 8, x - r.width / 2)) + 'px';
  tip.style.top = Math.max(8, y - r.height - 14) + 'px';
}
document.addEventListener('pointerover', e => { const el = e.target.closest('[data-tip]'); if (el) showTip(el, e.clientX, e.clientY); });
document.addEventListener('pointermove', e => { const el = e.target.closest('[data-tip]'); if (el) showTip(el, e.clientX, e.clientY); else tip.hidden = true; });
document.addEventListener('pointerdown', e => { const el = e.target.closest('[data-tip]'); if (el) showTip(el, e.clientX, e.clientY); else tip.hidden = true; });
document.addEventListener('focusin', e => { const el = e.target.closest('[data-tip]'); if (el) { const r = el.getBoundingClientRect(); showTip(el, r.left + r.width / 2, r.top); } });
addEventListener('scroll', () => (tip.hidden = true), { passive: true });

/* offline + install */
const APP_VERSION = '24 (22 Dec 2026)';
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(r => r.update()).catch(() => {});
  // When a new version takes over, reload once so the new code runs straight away.
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloaded && navigator.serviceWorker.controller) { reloaded = true; location.reload(); } });
}
navigator.storage?.persist?.();

S = load();
if (S) { syncPlanPots(); save(); }
// exposed for tests
window.__budget = { monthView, currentKey, cycleRange, get state() { return S; } };
render();
