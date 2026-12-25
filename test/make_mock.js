// Mock database for the rendering check: made-up settings and the made-up book from engine_test.js.
var fs = require('fs'), SFE = require('../src/engine.js');
var seed = {
  fund: { name: 'Test Fund', baseCcy: 'USD', inception: '2026-05-31', initialCapital: 20000000, initialUnits: 200000, navPerUnitStart: 100 },
  rates: { spreads: { debitBp: 150, shortRebateBp: -100, creditBp: -70 }, swap: { GBP: { longBp: 120, shortBp: -80 } },
    benchmarks: { USD: { ticker: 'OBFR01 Index', name: 'OBFR' }, GBP: { ticker: 'SONIO/N Index', name: 'SONIA' }, EUR: { ticker: 'ESTRON Index', name: 'ESTR' } },
    fallback: { USD: { pct: 3.6, asOf: '2026-04-03' }, GBP: { pct: 3.7, asOf: '2026-04-01' }, EUR: { pct: 1.9, asOf: '2026-04-01' } },
    commission: { UK: { lowBp: 8, min: 20, minCcy: 'GBP' }, USA: { cps: 2, min: 20, minCcy: 'USD' }, Ireland: { lowBp: 9, min: 20, minCcy: 'EUR' } } },
  book: { securities: { 'XAA LN Equity': { group: 'XAA LN', strategy: 'Merger Arbitrage' }, 'XBB US Equity': { group: 'XBB US / XBB ID', strategy: 'Share Class Arbitrage' }, 'XBB ID Equity': { group: 'XBB US / XBB ID', strategy: 'Share Class Arbitrage' }, 'XCC LN Equity': { group: 'XCC LN', strategy: 'Special Situations' } } },
  expenses: { items: [{ category: 'admin_fee', basis: 'fixed', amount: 48000, ccy: 'USD', start: '2026-06-01', name: 'Administration' }] }
};
var trades = [
  { _id: 't1', tradeDate: '2026-06-10', security: 'XAA LN Equity', priceCcy: 'GBp', qty: 50000, price: 310, fx: 1.35 },
  { _id: 't2', tradeDate: '2026-06-19', security: 'XAA LN Equity', priceCcy: 'GBp', qty: -15000, price: 330, fx: 1.34, commission: 30 },
  { _id: 't3', tradeDate: '2026-08-26', security: 'XBB US Equity', priceCcy: 'USD', qty: 6000, price: 40, commission: 120 },
  { _id: 't4', tradeDate: '2026-08-26', security: 'XBB ID Equity', priceCcy: 'EUR', qty: -6000, price: 35.2, fx: 1.12 },
  { _id: 't5', tradeDate: '2026-09-21', security: 'XCC LN Equity', priceCcy: 'GBp', qty: 40000, price: 145, instrument: 'swap', fx: 1.33, commission: 30 }];
var cash = [{ _id: 'c1', date: '2026-10-02', ccy: 'USD', amount: 40000, type: 'credit_interest', period: '2026-09' },
  { _id: 'c2', date: '2026-09-15', ccy: 'GBP', amount: 1200, type: 'dividend', security: 'XAA LN Equity' }];
var raw = { fund: seed.fund, rates: seed.rates, book: seed.book, expenses: seed.expenses, trades: trades, cash: cash, statements: [] };
var pre = SFE.prepare(raw);
[['2026-08-31', { 'XAA LN Equity': 345, 'XBB US Equity': 39.2, 'XBB ID Equity': 34.6 }, { GBP: 1.34, EUR: 1.13 }],
 ['2026-09-30', { 'XAA LN Equity': 352, 'XBB US Equity': 37.8, 'XBB ID Equity': 33, 'XCC LN Equity': 149 }, { GBP: 1.335, EUR: 1.125 }],
 ['2026-10-15', { 'XAA LN Equity': 360, 'XBB US Equity': 36.9, 'XBB ID Equity': 32.1, 'XCC LN Equity': 152 }, { GBP: 1.3336, EUR: 1.125 }]].forEach(function (mk) {
  var st = SFE.stateAt(pre, SFE.dn(mk[0]), true), positions = [], c = [];
  Object.keys(st.q).forEach(function (sec) { if (!st.q[sec]) return; var m = pre.meta[sec]; var p = { security: sec, qty: st.q[sec], price: mk[1][sec], priceCcy: m.quote, instrument: m.instrument }; if (m.instrument === 'swap') p.costLocal = -(st.b['swap:' + m.ccy] || 0); positions.push(p); });
  Object.keys(st.b).forEach(function (k) { if (k.indexOf('cash:') === 0) c.push({ ccy: k.slice(5), balance: Math.round(st.b[k] * 100) / 100 }); });
  raw.statements.push({ _id: mk[0], date: mk[0], positions: positions, cash: c, fx: mk[2], capturedAt: '2026-10-16T07:40:00Z' });
});
var db = { config: [{ _id: 'fund', d: seed.fund }, { _id: 'rates', d: seed.rates }, { _id: 'book', d: seed.book }, { _id: 'expenses', d: seed.expenses }],
  trades: trades.map(function (t) { return { _id: t._id, d: t }; }), cash: cash.map(function (t) { return { _id: t._id, d: t }; }),
  statements: raw.statements.map(function (s) { return { _id: s._id, d: s }; }), sync: [{ _id: 'last', d: { runAt: '2026-10-16T07:42:00Z', status: 'ok', notes: 'Mock data for a layout check.' } }] };
fs.writeFileSync(__dirname + '/mock_db.json', JSON.stringify(db));
console.log('mock written');
