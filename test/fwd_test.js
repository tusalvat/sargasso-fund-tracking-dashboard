// FX forward check on a made-up book: value at contract against spot plus forward points, counterparty marks,
// a partial close realising its amount, and PnL that reconciles to the NAV change with the move shown as currency.
var SFE = require('../src/engine.js');
var bad = 0;
function chk(label, a, b, tol) { var ok = Math.abs(a - b) <= (tol || 0.01); if (!ok) bad++; console.log((ok ? 'ok   ' : 'FAIL ') + label + ': ' + a.toFixed(4) + ' vs ' + b.toFixed(4)); }
var FWD = 'GBPUSD FWD Curncy';
var raw = {
  fund: { name: 'Test Fund', baseCcy: 'USD', inception: '2026-05-31', initialCapital: 10000000, initialUnits: 100000 },
  rates: { fallback: { USD: { pct: 3.6 }, GBP: { pct: 3.7 } } },
  book: {}, expenses: { items: [] },
  trades: [
    { _id: 'p1', tradeDate: '2026-06-01', security: 'XPV Equity', instrument: 'private', priceCcy: 'GBP', qty: 750000, price: 1, group: 'XPV', strategy: 'Private Equity' },
    { _id: 'f1', tradeDate: '2026-06-02', security: FWD, instrument: 'fxfwd', priceCcy: 'USD', qty: -600000, price: 1.30, group: 'XPV', strategy: 'Private Equity',
      fwd: { ccy: 'GBP', valueDate: '2027-06-04', spot: 1.3020 } },
    { _id: 'f2', tradeDate: '2026-07-01', security: FWD, instrument: 'fxfwd', priceCcy: 'USD', qty: 200000, price: 1.32 }
  ],
  cash: [{ _id: 'c1', date: '2026-05-31', ccy: 'USD', amount: 10000000, type: 'subscription', units: 100000 }],
  marks: [{ _id: 'm1', date: '2026-07-15', security: FWD, mtm: -12000, spot: 1.3290, source: 'Velocity statement' }],
  statements: []
};
// Cantor statements: the cash after the GBP purchase, with the day's GBP rate
[['2026-06-01', 1.30], ['2026-06-02', 1.301], ['2026-06-30', 1.31], ['2026-07-01', 1.315], ['2026-07-15', 1.33], ['2026-07-31', 1.34]].forEach(function (d) {
  raw.statements.push({ date: d[0], positions: [], cash: [{ ccy: 'USD', balance: 10000000 }], fx: { GBP: d[1] } });
});
var M = SFE.prepare(raw);
if (M.warnings.length) { bad++; console.log('FAIL warnings', M.warnings); }
var B = {};
var n2 = SFE.dn('2026-06-02'), vd = SFE.dn('2027-06-04');
// trade day: spot 1.301 plus the confirmation's points (1.30 - 1.302 = -0.002) at full size
var p = SFE.priceAt(M, FWD, n2, B, false);
chk('trade day forward rate', p.px, 1.301 - 0.002, 1e-9);
var V = SFE.valuation(M, n2, B, false);
chk('trade day value', V.fwdMV, -600000 * (1.301 - 0.002 - 1.30), 1e-6);
// 30 Jun: points shrink with the days left to the value date
var n3 = SFE.dn('2026-06-30'), pts = -0.002 * (vd - n3) / (vd - n2);
chk('30 Jun forward rate', SFE.priceAt(M, FWD, n3, B, false).px, 1.31 + pts, 1e-9);
// 1 Jul: 200,000 bought back at 1.32 realises 200,000 x (1.30 - 1.32) = -4,000, owed at the value date
var V1 = SFE.valuation(M, SFE.dn('2026-07-01'), B, false);
chk('realised on the partial close', V1.fundBal - (-750000 * 1.315), -4000, 1e-6);
chk('open amount after the close', V1.pos[FWD].q, -400000, 1e-9);
// 15 Jul: the counterparty mark (value -12,000 on -400,000 GBP) gives the rate 1.30 + 0.03 = 1.33
var m15 = SFE.priceAt(M, FWD, SFE.dn('2026-07-15'), B, false);
chk('mark day forward rate', m15.px, 1.33, 1e-9);
if (m15.src !== 'velocity') { bad++; console.log('FAIL mark source', m15.src); }
// 31 Jul: spot plus the mark's points (1.33 - 1.329), shrinking from the mark date
var n31 = SFE.dn('2026-07-31'), n15 = SFE.dn('2026-07-15');
chk('after the mark', SFE.priceAt(M, FWD, n31, B, false).px, 1.34 + 0.001 * (vd - n31) / (vd - n15), 1e-9);
// every period reconciles, attribution adds up, the forward is all currency effect, and it is not on the Cantor reconciliation
var rep = SFE.report(M, B, { vN: n31, live: false, now: Date.UTC(2026, 6, 31, 18) });
rep.periods.forEach(function (q) {
  if (!q.r) return;
  var r = q.r, s = 0; Object.keys(r.attr).forEach(function (k) { s += r.attr[k]; });
  chk(q.label + ' residual', r.residual, 0, 0.01);
  chk(q.label + ' breaks', r.breaks, 0, 0.5);
  chk(q.label + ' attribution', s, r.gross, 0.01);
  var fp = r.pos[FWD];
  if (fp) chk(q.label + ' forward price effect', fp.price, 0, 1e-9);
});
if (!rep.recon.ok) { bad++; console.log('FAIL recon', JSON.stringify(rep.recon.pos), JSON.stringify(rep.recon.cash)); } else console.log('ok   recon leaves the forward out');
chk('Cantor value excludes the forward', rep.recon.navEx, 10000000, 1e-6);
console.log('check', bad === 0 ? 'PASS' : 'FAIL ' + bad);
