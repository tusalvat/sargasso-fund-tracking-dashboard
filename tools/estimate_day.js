/* Estimates the fund's latest day, by position, from closing prices.
   usage: node tools/estimate_day.js <snapshot dir> [<prices.json>] [<output.json>]
   The snapshot holds the database documents (config, statements, trades, cash, marks), one JSON file each.
   prices.json holds one entry for each business day after the last statement, oldest first:
   { "2020-01-02": { "fx": { "GBP": 1.25 }, "prices": { "ABC LN Equity": 101.5, "XYZ ID Equity": 20.1 } } }
   Prices are in the security's own quotation (pence for London). A swap quoted in another currency than its
   settlement currency (nativeCcy on the statement) takes the price in its native currency and is converted here.
   Each day becomes a provisional statement: the last one with new prices, rates and any trades booked since.
   Forwards use a counterparty mark for the day if there is one, otherwise spot plus the latest forward points.
   Without prices.json the last day is the actual one. Nothing is written to the database. */
'use strict';
var fs = require('fs'), path = require('path'), SFE = require('../src/engine.js');
var dir = process.argv[2], pf = process.argv[3] && process.argv[3] !== '-' ? process.argv[3] : null, of = process.argv[4];
if (!dir) { console.error('usage: node tools/estimate_day.js <snapshot dir> [<prices.json>] [<output.json>]'); process.exit(2); }
function coll(c) {
  var p = path.join(dir, c);
  if (!fs.existsSync(p)) return [];
  return fs.readdirSync(p).filter(function (f) { return /\.json$/.test(f); }).sort().map(function (f) { var x = JSON.parse(fs.readFileSync(path.join(p, f), 'utf8')); x._id = f.replace(/\.json$/, ''); return x; });
}
var cfg = {}; coll('config').forEach(function (x) { cfg[x._id] = x; });
var raw = { fund: cfg.fund, rates: cfg.rates, book: cfg.book, expenses: cfg.expenses, history: cfg.history, trades: coll('trades'), cash: coll('cash'), statements: coll('statements'), marks: coll('marks') };
raw.statements.sort(function (a, b) { return a.date < b.date ? -1 : 1; });
var days = pf ? JSON.parse(fs.readFileSync(pf, 'utf8')) : {}, last = raw.statements[raw.statements.length - 1], problems = [], held = [];
var official = last.date;

Object.keys(days).sort().forEach(function (d) {
  if (d <= last.date) { problems.push(d + ' already has a statement; the prices given for it were not used.'); return; }
  var x = days[d], s = JSON.parse(JSON.stringify(last)); delete s._id;
  s.date = d; s.equity = null; s.source = 'Estimate from closing prices'; s.notes = ''; delete s.accruals;
  Object.keys(x.fx || {}).forEach(function (c) { s.fx[c] = x.fx[c]; });
  s.positions.forEach(function (p) {
    var px = (x.prices || {})[p.security];
    if (p.instrument === 'mmf' || !p.price) return;
    if (typeof px !== 'number' || !(px > 0)) {
      held.push({ date: d, security: p.security });
      if (!(p.nativeCcy && p.nativeCcy !== p.priceCcy && s.fx[p.nativeCcy] && last.fx[p.nativeCcy])) { delete p.mvBase; delete p.mvLocal; return; }
      px = p.price / last.fx[p.nativeCcy];
    }
    if (p.nativeCcy && p.nativeCcy !== p.priceCcy) px = px * (p.nativeCcy === 'USD' ? 1 : s.fx[p.nativeCcy]) / (p.priceCcy === 'USD' ? 1 : s.fx[p.priceCcy]);
    p.price = px; delete p.mvBase; delete p.mvLocal; delete p.mtmLocal;
  });
  raw.trades.filter(function (t) { var n = t.tradeDate || t.date; return n > last.date && n <= d; }).forEach(function (t) {
    problems.push('Trade ' + (t.security || '') + ' of ' + (t.tradeDate || t.date) + ' is booked after the last statement; check it is reflected below.');
  });
  raw.statements.push(s); last = s;
});

var M = SFE.prepare(raw), n = M.statements.length;
if (n < 2) { console.error('Two statements are needed.'); process.exit(2); }
var A = SFE.report(M, {}, { vN: M.statements[n - 2].n, live: false }).V, rep = SFE.report(M, {}, { vN: M.statements[n - 1].n, live: false }), B = rep.V;
var P = {}; rep.periods.forEach(function (p) { P[p.key] = p.r; });
var day = P.day, out = { date: M.statements[n - 1].date, previous: M.statements[n - 2].date, lastStatement: official, estimate: M.statements[n - 1].date !== official,
  nav: B.nav, previousNav: A.nav, gross: day.gross, net: day.net, netRet: day.netRet,
  mtd: P.mtd ? { net: P.mtd.net, netRet: P.mtd.netRet } : null, ytd: P.ytd ? { net: P.ytd.net, netRet: P.ytd.netRet } : null, itd: P.itd ? { net: P.itd.net, netRet: P.itd.netRet } : null,
  attribution: day.attr || null, positions: [], held: held, problems: problems.concat(M.warnings) };
var S0 = M.statements[n - 2], S1 = M.statements[n - 1];
function at(S, sec) { var r = null; S.positions.forEach(function (p) { if (p.sec === sec) r = p; }); return r; }
function fx(S, c) { return !c || c === 'USD' ? 1 : S.fx[c]; }
Object.keys(B.pos).forEach(function (k) {
  var b = B.pos[k], a = A.pos[k] || { mv: 0 }, m = M.meta[k] || {}, p0 = at(S0, k), p1 = at(S1, k);
  var row = { security: k, name: m.name || null, group: m.group || null, strategy: m.strategy || null, instrument: m.instrument || 'equity', ccy: m.ccy, qty: p1 ? p1.qty : (b.q !== undefined ? b.q : b.qty), price: p1 ? p1.price : null, previousPrice: p0 ? p0.price : null, value: b.mv, change: b.mv - a.mv };
  // a swap's funding leg is in the same currency as the shares, so only the price move makes or loses money
  if (p1 && p1.instrument === 'swap' && p0) row.change = (p1.qty * (p1.price - p0.price) * (m.k || 1)) * fx(S1, m.ccy);
  out.positions.push(row);
});
var seen = out.positions.reduce(function (t, r) { return t + r.change; }, 0);
out.costs = B.accCost - A.accCost;
var at1 = day.attr || {};
out.income = (at1.credit || 0) + (at1.rebate || 0) + (at1.mmf || 0);
out.fxBalances = out.net - seen - out.costs - out.income;   // cash held in other currencies, and currency on swap balances
// net exposure to each currency: shares, private holdings, cash and swap balances, less forwards sold; a swap counts only
// when the shares trade in another currency than the swap settles in, because its funding leg offsets the rest
var E = {}, unit = function (c) { return c === 'GBp' ? 'GBP' : c; };
function add(c, x) { if (c && c !== 'USD' && x) E[c] = (E[c] || 0) + x; }
last.positions.forEach(function (p) {
  var c = unit(p.priceCcy), k = p.priceCcy === 'GBp' ? 0.01 : 1;
  if (p.instrument === 'swap') { add(c, p.mtmLocal || 0); if (p.nativeCcy && p.nativeCcy !== c) add(p.nativeCcy, p.qty * p.price * k * fx(S1, c) / fx(S1, p.nativeCcy)); }
  else if (p.instrument !== 'mmf') add(c, p.qty * p.price * k);
});
out.positions.forEach(function (r) {
  if (r.instrument === 'private') add(r.ccy, r.value / fx(S1, r.ccy));
  if (r.instrument === 'fxfwd') add(r.security.slice(0, 3), r.qty);
});
(last.cash || []).concat(last.swapCash || []).forEach(function (b) { add(unit(b.ccy), b.balance); });
out.currencies = Object.keys(S1.fx).map(function (c) { return { ccy: c, rate: S1.fx[c], previous: S0.fx[c], exposure: E[c] || 0, usd: (E[c] || 0) * S1.fx[c] }; });
// a private holding hedged with a forward in the same trade group: what is held, sold forward and left unhedged
out.hedges = [];
out.positions.filter(function (f) { return f.instrument === 'fxfwd'; }).forEach(function (f) {
  var c = f.security.slice(0, 3), held = 0;
  out.positions.forEach(function (r) { if (r.group === f.group && r.instrument === 'private' && r.ccy === c) held += r.value / fx(S1, c); });
  if (held) out.hedges.push({ group: f.group, ccy: c, held: held, forward: f.qty, net: held + f.qty, usd: (held + f.qty) * fx(S1, c) });
});
console.log(JSON.stringify(out, function (k, v) { return typeof v === 'number' ? Math.round(v * 1e6) / 1e6 : v; }, 1));
if (of) fs.writeFileSync(of, JSON.stringify(out));
