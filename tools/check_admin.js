// Sets an administrator (Opus) NAV against the dashboard's Cantor-based NAV for the same day:
// node tools/check_admin.js <database snapshot dir> <admin document json> [<Cantor import dir>]
// The part explained by launch costs (when the administrator amortises them and the dashboard expenses them in full)
// is separated from other differences, which are flagged when material.
var fs = require('fs'), path = require('path'), SFE = require(path.join(__dirname, '..', 'src', 'engine.js'));
var snap = process.argv[2], adminFile = process.argv[3], imp = process.argv[4];
function coll(dir, c) {
  var o = {};
  if (!dir) return o;
  var d = path.join(dir, c);
  if (!fs.existsSync(d)) return o;
  fs.readdirSync(d).filter(function (f) { return /\.json$/.test(f); }).forEach(function (f) {
    var x = JSON.parse(fs.readFileSync(path.join(d, f), 'utf8'));
    if (x && typeof x.data === 'object' && x.data && Object.keys(x).length <= 4) x = x.data;
    x._id = f.replace(/\.json$/, ''); o[x._id] = x;
  });
  return o;
}
var db = {};
['config', 'statements', 'trades', 'cash', 'marks', 'admin'].forEach(function (c) { db[c] = coll(snap, c); var n = coll(imp, c); Object.keys(n).forEach(function (k) { db[c][k] = n[k]; }); });
var a = JSON.parse(fs.readFileSync(adminFile, 'utf8'));
if (a && typeof a.data === 'object' && a.data) a = a.data;
db.admin[a.date] = a;
function vals(o) { return Object.keys(o).map(function (k) { return o[k]; }); }
var cfg = db.config;
var M = SFE.prepare({ fund: cfg.fund, rates: cfg.rates, book: cfg.book, expenses: cfg.expenses, history: cfg.history, trades: vals(db.trades), cash: vals(db.cash), statements: vals(db.statements), marks: vals(db.marks), admin: vals(db.admin) });
var n = SFE.dn(a.date), last = M.statements.length ? M.statements[M.statements.length - 1].n : null;
SFE.report(M, {}, { vN: Math.max(n, last || n), live: false });
var b = SFE.adminBreaks(M, {}, undefined).filter(function (x) { return x.n === n; })[0];
var out = b ? {
  date: a.date, opusNav: b.admin.nav, cantorNav: Math.round(b.cantorNav * 100) / 100, difference: Math.round(b.diff * 100) / 100,
  launchCostsNotYetAmortised: Math.round(b.explained * 100) / 100, explainedFrom: b.reported ? 'Opus prepaid balance' : b.expensed ? 'none: Opus expenses the launch costs in full' : 'estimate, amortised from launch',
  otherDifferences: Math.round(b.other * 100) / 100, threshold: Math.round(b.threshold), material: b.material,
  cantorStatementOnDate: M.statements.some(function (s) { return s.n === n; })
} : { date: a.date, error: 'No comparison: the NAV date is before the Cantor book start or not a valid date' };
console.log(JSON.stringify(out, null, 1));
console.log(out.error ? 'RESULT: NO COMPARISON' : out.material ? 'RESULT: MATERIAL BREAK' : 'RESULT: EXPLAINED');
