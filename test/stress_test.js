// Stress test check on a made-up book: each case against a full revaluation of holdings and balances, plus the rules
// for open deals, unlisted holdings, linked share classes, swaps and scenarios without a share price history.
var SFE = require('../src/engine.js');
var bad = 0;
function chk(label, a, b, tol) { var ok = Math.abs(a - b) <= (tol || 0.01); if (!ok) bad++; console.log((ok ? 'ok   ' : 'FAIL ') + label + ': ' + a.toFixed(4) + ' vs ' + b.toFixed(4)); }
var DEAL = 'DLA LN Equity', ORD = 'ORD ID Equity', ADR = 'ADR US Equity', PRV = 'XPV Equity';
var raw = {
  fund: { name: 'Test Fund', baseCcy: 'USD', inception: '2026-05-31', initialCapital: 10000000, initialUnits: 100000 },
  rates: { fallback: { USD: { pct: 3.6 }, GBP: { pct: 3.7 }, EUR: { pct: 2 } } }, book: {}, expenses: { items: [] }, marks: [],
  trades: [
    { _id: 't1', tradeDate: '2026-06-01', security: DEAL, instrument: 'swap', priceCcy: 'GBp', qty: 100000, price: 210 },
    { _id: 't2', tradeDate: '2026-06-01', security: ADR, priceCcy: 'USD', qty: 4000, price: 50 },
    { _id: 't3', tradeDate: '2026-06-01', security: ORD, instrument: 'swap', priceCcy: 'EUR', qty: -8000, price: 21 },
    { _id: 't4', tradeDate: '2026-06-01', security: PRV, instrument: 'private', priceCcy: 'GBP', qty: 300000, price: 1 }
  ],
  cash: [{ _id: 'c1', date: '2026-05-31', ccy: 'USD', amount: 10000000, type: 'subscription', units: 100000 }],
  statements: [{ date: '2026-06-01', cash: [{ ccy: 'USD', balance: 9400000 }], fx: { GBP: 1.3, EUR: 1.1 },
    positions: [{ security: DEAL, qty: 100000, price: 220, instrument: 'swap' }, { security: ADR, qty: 4000, price: 50 }, { security: ORD, qty: -8000, price: 21, instrument: 'swap' }] }]
};
var cfg = {
  scenarios: [
    { id: 'a', name: 'With history', eu: -0.3, fx: { GBP: -0.1, EUR: -0.05 }, f: { d: -0.5, o: -0.4 } },
    { id: 'b', name: 'Without history', eu: -0.2, fx: { GBP: -0.08, EUR: 0.02 } }],
  factors: { d: { label: 'D', beta: 2 }, o: { label: 'O', beta: 1.5 } },
  holdings: {}
};
cfg.holdings[DEAL] = { factor: 'd', deal: { status: 'open', offer: 230, breakPx: 150 } };
cfg.holdings[ORD] = { factor: 'o', riskCcy: 'EUR' };
cfg.holdings[ADR] = { factor: 'o', riskCcy: 'EUR', parity: { sec: ORD, ratio: 2 } };
var M = SFE.prepare(raw), V = SFE.valuation(M, SFE.dn('2026-06-01'), {}, false);
cfg.scenarios.forEach(function (sc) {
  ['hold', 'break', 'all'].forEach(function (kase) {
    var r = SFE.stress(M, V, cfg, sc, kase), nav = V.acc.total;
    function f(c) { return c === 'USD' ? 1 : 1 + sc.fx[c]; }
    Object.keys(V.pos).forEach(function (s) { var p = V.pos[s], m = M.meta[s]; nav += p.q * r.pos[s].px1 * m.k * p.fx * f(m.ccy); });
    Object.keys(V.bucket).forEach(function (k) { var b = V.bucket[k]; nav += b.amt * b.fx * f(b.ccy); });
    chk(sc.name + ', ' + kase + ': NAV after the scenario', r.nav1, nav);
  });
});
var A = cfg.scenarios[0], B = cfg.scenarios[1], px = V.pos[DEAL].px;
chk('open deal holds its price', SFE.stress(M, V, cfg, A, 'hold').pos[DEAL].px1, px, 1e-9);
chk('broken deal: break price, then the market move', SFE.stress(M, V, cfg, A, 'break').pos[DEAL].px1, 150 * 0.5, 1e-9);
chk('no history: compounded by the sensitivity', SFE.stressMove(cfg, B, 'd').r, Math.pow(0.8, 2) - 1, 1e-12);
chk('unlisted holding keeps its value until everything goes at once', SFE.stress(M, V, cfg, A, 'break').pos[PRV].px1, 1, 1e-12);
chk('unlisted holding with everything at once', SFE.stress(M, V, cfg, A, 'all').pos[PRV].px1, 0.7, 1e-12);
var all = SFE.stress(M, V, cfg, A, 'all');
chk('share classes meet', all.pos[ADR].px1, 2 * all.pos[ORD].px1 * 1.1 * 0.95, 1e-9);
chk('US line carries the euro move', SFE.stress(M, V, cfg, A, 'break').pos[ADR].px1, V.pos[ADR].px * 0.6 * 0.95, 1e-9);
if (SFE.stress(M, V, cfg, A, 'break').est) { bad++; console.log('FAIL history marked as estimated'); }
if (!SFE.stress(M, V, cfg, B, 'break').est) { bad++; console.log('FAIL estimate not marked'); }
console.log(bad ? 'check FAILED ' + bad : 'check PASS'); process.exit(bad ? 1 : 0);
