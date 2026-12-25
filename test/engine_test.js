// Engine check on a made-up book: the PnL lines must add up to the NAV change in every period.
var SFE = require('../src/engine.js');

var raw = {
  fund: { name: 'Test Fund', baseCcy: 'USD', inception: '2026-05-31', initialCapital: 20000000, initialUnits: 200000 },
  rates: { spreads: { debitBp: 150, shortRebateBp: -100, creditBp: -70 }, swap: { GBP: { longBp: 120, shortBp: -80 } },
    fallback: { USD: { pct: 3.6, asOf: '2026-04-03' }, GBP: { pct: 3.7, asOf: '2026-04-01' }, EUR: { pct: 1.9 }, NOK: { pct: 4.0 } },
    commission: { UK: { lowBp: 8, min: 20 }, USA: { cps: 2, min: 20 }, Ireland: { lowBp: 9, min: 20 }, Norway: { lowBp: 9, min: 150 }, Italy: { lowBp: 9, min: 20 } } },
  book: { securities: { 'XAA LN Equity': { group: 'XAA LN', strategy: 'Merger Arbitrage' }, 'XBB US Equity': { group: 'XBB US / XBB ID', strategy: 'Share Class Arbitrage' }, 'XBB ID Equity': { group: 'XBB US / XBB ID', strategy: 'Share Class Arbitrage' } } },
  expenses: { items: [{ category: 'admin_fee', basis: 'fixed', amount: 48000, ccy: 'USD', start: '2026-06-01' }] },
  trades: [
    { _id: 't1', tradeDate: '2026-06-10', security: 'XAA LN Equity', priceCcy: 'GBp', qty: 50000, price: 310, fx: 1.35 },
    { _id: 't2', tradeDate: '2026-06-19', security: 'XAA LN Equity', priceCcy: 'GBp', qty: -15000, price: 330, fx: 1.34, commission: 30, fees: 0 },
    { _id: 't3', tradeDate: '2026-08-26', security: 'XBB US Equity', priceCcy: 'USD', qty: 6000, price: 40, commission: 120 },
    { _id: 't4', tradeDate: '2026-08-26', security: 'XBB ID Equity', priceCcy: 'EUR', qty: -6000, price: 35.2, fx: 1.12 },
    { _id: 't5', tradeDate: '2026-09-21', security: 'XCC LN Equity', priceCcy: 'GBp', qty: 40000, price: 145, instrument: 'swap', fx: 1.33, commission: 30 }
  ],
  cash: [
    { _id: 'c1', date: '2026-10-02', ccy: 'USD', amount: 40000, type: 'credit_interest', period: '2026-09' },
    { _id: 'c2', date: '2026-10-02', ccy: 'GBP', amount: -700, type: 'debit_interest', period: '2026-09' },
    { _id: 'c3', date: '2026-09-15', ccy: 'GBP', amount: 1200, type: 'dividend', security: 'XAA LN Equity' },
    { _id: 'c4', date: '2026-10-05', ccy: 'USD', amount: -12000, type: 'admin_fee' },
    { _id: 'c5', date: '2026-07-01', ccy: 'USD', amount: 1000000, type: 'subscription' }
  ],
  statements: []
};
// month-end statements built from the ledger with marks, as Cantor would show them
var marks = {
  '2026-06-30': { 'XAA LN Equity': 322, fx: { GBP: 1.36, EUR: 1.15 } },
  '2026-07-31': { 'XAA LN Equity': 335, fx: { GBP: 1.33, EUR: 1.14 } },
  '2026-08-31': { 'XAA LN Equity': 345, 'XBB US Equity': 39.2, 'XBB ID Equity': 34.6, fx: { GBP: 1.34, EUR: 1.13 } },
  '2026-09-30': { 'XAA LN Equity': 352, 'XBB US Equity': 37.8, 'XBB ID Equity': 33, 'XCC LN Equity': 149, fx: { GBP: 1.335, EUR: 1.125 } },
  '2026-10-15': { 'XAA LN Equity': 360, 'XBB US Equity': 36.9, 'XBB ID Equity': 32.1, 'XCC LN Equity': 152, fx: { GBP: 1.3336, EUR: 1.125 } }
};
var pre = SFE.prepare(raw);
Object.keys(marks).forEach(function (d) {
  var st = SFE.stateAt(pre, SFE.dn(d), true), mk = marks[d], positions = [], cash = [];
  Object.keys(st.q).forEach(function (sec) {
    if (!st.q[sec]) return;
    var m = pre.meta[sec], p = { security: sec, qty: st.q[sec], price: mk[sec], priceCcy: m.quote, instrument: m.instrument };
    if (m.instrument === 'swap') p.costLocal = -(st.b['swap:' + m.ccy] || 0);
    positions.push(p);
  });
  Object.keys(st.b).forEach(function (k) { if (k.indexOf('cash:') === 0) cash.push({ ccy: k.slice(5), balance: Math.round(st.b[k] * 100) / 100 }); });
  raw.statements.push({ date: d, positions: positions, cash: cash, fx: mk.fx });
});

var M = SFE.prepare(raw);
var B = { live: { 'XAA LN Equity': 362, 'XBB US Equity': 37.2, 'XBB ID Equity': 32, 'XCC LN Equity': 153 }, liveFx: { GBP: 1.334, EUR: 1.126 } };
var vN = SFE.dn('2026-10-16');
var rep = SFE.report(M, B, { vN: vN, live: true, now: Date.UTC(2026, 9, 16, 14) });
rep.periods.forEach(function (p) { if (!p.r) return; var A = p.r.attr, s = A.price + A.fxPos + A.div + A.fxBal + A.credit + A.rebate; if (Math.abs(s - p.r.gross) > 0.01) { console.log("ATTR MISMATCH", p.label, s, p.r.gross); } else console.log("attr ok", p.label, JSON.stringify(Object.keys(A).reduce(function (o, k) { o[k] = Math.round(A[k]); return o; }, {}))); });
function f(x) { return x === null || x === undefined ? 'null' : Math.round(x).toLocaleString('en-US'); }
console.log('warnings', M.warnings);
console.log('NAV live', f(rep.V.nav), 'units', rep.V.units.toFixed(2), 'navpu', rep.V.navpu.toFixed(4), 'missing', rep.V.missing);
var bad = 0;
rep.periods.forEach(function (p) {
  if (!p.r) return console.log(p.label, 'n/a');
  var r = p.r;
  console.log(p.label, SFE.iso(p.a), 'gross', f(r.gross), 'costs', f(r.totalCosts), 'net', f(r.net), 'capital', f(r.capital), 'breaks', f(r.breaks), 'dNav', f(r.dNav), 'resid', r.residual.toFixed(4),
    'netRet', (r.netRet * 100).toFixed(3) + '%', 'grossRet', (r.grossRet * 100).toFixed(3) + '%', 'est', f(r.estimated));
  if (Math.abs(r.residual) > 0.01 || Math.abs(r.breaks) > 0.5) bad++;
  console.log('   costs', JSON.stringify(Object.keys(r.costs).reduce(function (o, k) { o[k] = Math.round(r.costs[k]); return o; }, {})), 'income', JSON.stringify(Object.keys(r.income).reduce(function (o, k) { o[k] = Math.round(r.income[k]); return o; }, {})));
});
console.log('series points', rep.series.length, 'last', rep.series[rep.series.length - 1]);
console.log('recon ok', rep.recon && rep.recon.ok, 'equityDiff', rep.recon && rep.recon.equityDiff);
console.log('cols', rep.cols.map(function (c) { return c.label + ' ' + SFE.iso(c.n) + ' ' + f(c.V.nav); }).join(' | '));
// non-live past day with no statement
var rep2 = SFE.report(M, B, { vN: SFE.dn('2026-09-10'), live: false, now: Date.UTC(2026, 9, 16) });
rep2.periods.forEach(function (p) { if (p.r && Math.abs(p.r.residual) > 0.01) bad++; });
console.log('check', bad === 0 ? 'PASS' : 'FAIL ' + bad);
