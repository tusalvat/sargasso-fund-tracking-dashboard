// Checks a day's import before it is written: node tools/check_import.js <database snapshot dir> <import output dir>
// Merges the import over the snapshot, values the fund and requires: positions and balances tie to Cantor,
// account value ties to Cantor's own figures, every period's PnL reconciles to the NAV change, attribution adds up.
var fs = require('fs'), path = require('path'), SFE = require(path.join(__dirname, '..', 'src', 'engine.js'));
var snap = process.argv[2], imp = process.argv[3];
function coll(dir, c) {
  var d = path.join(dir, c), o = {};
  if (!fs.existsSync(d)) return o;
  fs.readdirSync(d).filter(function (f) { return /\.json$/.test(f); }).forEach(function (f) {
    var x = JSON.parse(fs.readFileSync(path.join(d, f), 'utf8'));
    if (x && typeof x.data === 'object' && x.data && Object.keys(x).length <= 4) x = x.data;
    x._id = f.replace(/\.json$/, ''); o[x._id] = x;
  });
  return o;
}
var db = {};
['config', 'statements', 'trades', 'cash', 'marks'].forEach(function (c) { db[c] = coll(snap, c); var n = imp ? coll(imp, c) : {}; Object.keys(n).forEach(function (k) { db[c][k] = n[k]; }); });
var del = imp && fs.existsSync(path.join(imp, 'delete.json')) ? JSON.parse(fs.readFileSync(path.join(imp, 'delete.json'), 'utf8')) : [];
del.forEach(function (x) { if (db[x[0]]) delete db[x[0]][x[1]]; });
function vals(o) { return Object.keys(o).map(function (k) { return o[k]; }); }
var cfg = db.config;
var raw = { fund: cfg.fund, rates: cfg.rates, book: cfg.book, expenses: cfg.expenses, history: cfg.history, trades: vals(db.trades), cash: vals(db.cash), statements: vals(db.statements), marks: vals(db.marks) };
var M = SFE.prepare(raw), bad = [], S = M.statements[M.statements.length - 1];
var rep = SFE.report(M, {}, { vN: S.n, live: false });
var V = rep.V, R = rep.recon;
function f(x) { return Math.round(x).toLocaleString('en-US'); }
if (M.warnings.length) bad.push('Warnings: ' + M.warnings.join(' | '));
if (!R.ok) {
  R.pos.filter(function (p) { return !p.ok; }).forEach(function (p) { bad.push('Position ' + p.sec + ': Cantor ' + p.stmt + ', from the previous statement and trades ' + p.ledger); });
  R.cash.filter(function (c) { return !c.ok; }).forEach(function (c) { bad.push('Balance ' + c.key + ': Cantor ' + c.stmt.toFixed(2) + ', from activity ' + c.ledger.toFixed(2)); });
}
if (R.equityDiff !== null && Math.abs(R.equityDiff) > 1) bad.push('Account value differs from Cantor by ' + R.equityDiff.toFixed(2));
rep.periods.forEach(function (p) {
  if (!p.r) return;
  var s = 0; Object.keys(p.r.attr).forEach(function (k) { s += p.r.attr[k]; });
  if (Math.abs(p.r.residual) > 0.01) bad.push(p.label + ' PnL does not reconcile: ' + p.r.residual.toFixed(2));
  if (Math.abs(s - p.r.gross) > 0.01) bad.push(p.label + ' attribution does not add up');
  if (Math.abs(p.r.breaks) > 0.5) bad.push(p.label + ' differences against Cantor: ' + p.r.breaks.toFixed(2));
});
var P = {}; rep.periods.forEach(function (p) { P[p.key] = p.r; });
console.log(JSON.stringify({
  date: S.date, nav: Math.round(V.nav * 100) / 100, navPerUnit: V.navpu, cantorEquity: S.equity, dashboardCantorValue: Math.round(R.navEx * 100) / 100,
  day: P.day ? { gross: Math.round(P.day.gross), net: Math.round(P.day.net), netRet: P.day.netRet } : null,
  mtd: P.mtd ? { gross: Math.round(P.mtd.gross), net: Math.round(P.mtd.net), netRet: P.mtd.netRet } : null,
  itd: P.itd ? { gross: Math.round(P.itd.gross), net: Math.round(P.itd.net), netRet: P.itd.netRet } : null,
  problems: bad, result: bad.length ? 'FAIL' : 'PASS' }, null, 1));
process.exit(bad.length ? 1 : 0);
