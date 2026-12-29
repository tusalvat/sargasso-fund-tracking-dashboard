/* Sargasso Fund valuation engine.
   Pure functions over the Cantor book: statements (positions, marks, cash, FX), trades and cash activity,
   plus fund settings. Bloomberg prices are passed in at run time (B) and are never stored.
   Unlisted holdings outside Cantor (instrument 'private') are carried from the ledger at cost, plus any accrued
   dividend set by their terms (accrual: rate, start, 365-day year, annual compounding).
   FX forwards outside Cantor (instrument 'fxfwd') are held at their mark-to-market: quantity is the amount of the foreign
   currency bought (positive) or sold (negative), price the contract rate in the settlement currency, valued at the
   counterparty's mark for the day (marks collection) or, between marks, at the day's spot rate plus the latest forward
   points, which shrink in a straight line to the value date (an estimate).
   Money is in the base currency (USD) unless a name says local. Day numbers are UTC days since 1970. */
var SFE = (function () {
  'use strict';

  // ---------- dates
  var DAY = 86400000;
  function dn(s) {
    if (typeof s !== 'string') return null;
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
    return m ? Math.round(Date.UTC(+m[1], +m[2] - 1, +m[3]) / DAY) : null;
  }
  function iso(n) { return new Date(n * DAY).toISOString().slice(0, 10); }
  function parts(n) { var d = new Date(n * DAY); return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), w: d.getUTCDay() }; }
  function isBiz(n) { var w = parts(n).w; return w !== 0 && w !== 6; }
  function prevBiz(n) { n--; while (!isBiz(n)) n--; return n; }
  function bizOnOrBefore(n) { while (!isBiz(n)) n--; return n; }
  function monthEndBefore(n) { var p = parts(n); return Math.round(Date.UTC(p.y, p.m - 1, 1) / DAY) - 1; }
  function quarterEndBefore(n) { var p = parts(n); return Math.round(Date.UTC(p.y, Math.floor((p.m - 1) / 3) * 3, 1) / DAY) - 1; }
  function yearEndBefore(n) { var p = parts(n); return Math.round(Date.UTC(p.y, 0, 1) / DAY) - 1; }
  function monthKey(n) { var p = parts(n); return p.y + '-' + (p.m < 10 ? '0' : '') + p.m; }
  function monthStart(mk) { return dn(mk + '-01'); }
  function daysInMonth(mk) { var y = +mk.slice(0, 4), m = +mk.slice(5, 7); return new Date(Date.UTC(y, m, 0)).getUTCDate(); }
  function todayN(now) { var d = now ? new Date(now) : new Date(); return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY); }

  function num(v) { if (typeof v === 'number') return isFinite(v) ? v : null; if (typeof v === 'string' && v.trim() !== '') { var x = Number(v.replace(/[,\s]/g, '')); return isFinite(x) ? x : null; } return null; }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }

  // ---------- currencies: quote units such as GBp are a fraction of the settlement currency
  var SUB = { GBp: ['GBP', 0.01], GBX: ['GBP', 0.01], ZAc: ['ZAR', 0.01], ZAr: ['ZAR', 0.01], ILs: ['ILS', 0.01], ILa: ['ILS', 0.01] };
  function unit(c) {
    if (!c) return { ccy: 'USD', k: 1 };
    c = String(c).trim();
    if (SUB[c]) return { ccy: SUB[c][0], k: SUB[c][1] };
    return { ccy: c.toUpperCase(), k: 1 };
  }
  var DIRECT = { GBP: 1, EUR: 1, AUD: 1, NZD: 1 };
  function fxTicker(ccy) { return ccy === 'USD' ? null : (DIRECT[ccy] ? ccy + 'USD Curncy' : 'USD' + ccy + ' Curncy'); }
  function fxFromQuote(ccy, px) { if (!isNum(px) || px <= 0) return null; return DIRECT[ccy] ? px : 1 / px; }
  var BASIS365 = { GBP: 1, CAD: 1, AUD: 1, NZD: 1, HKD: 1, SGD: 1, ZAR: 1, NOK: 1, ILS: 1 };

  // ---------- markets, for estimating a commission Cantor has not reported
  var EXCH = { LN: 'UK', US: 'USA', UN: 'USA', UW: 'USA', UQ: 'USA', UA: 'USA', UR: 'USA', UP: 'USA', CN: 'Canada', CT: 'Canada',
    ID: 'Ireland', IM: 'Italy', FP: 'France', GY: 'Germany', GR: 'Germany', NA: 'Netherlands', BB: 'Belgium', SM: 'Spain',
    PL: 'Portugal', AV: 'Austria', FH: 'Finland', GA: 'Greece', DC: 'Denmark', NO: 'Norway', SS: 'Sweden', SW: 'Switzerland',
    SE: 'Switzerland', VX: 'Switzerland', PW: 'Poland', SJ: 'South Africa', AU: 'Australia', AT: 'Australia', HK: 'Hong Kong',
    JP: 'Japan', JT: 'Japan', NZ: 'New Zealand', SP: 'Singapore', KS: 'South Korea', TT: 'Taiwan' };

  // ---------- activity types
  var TYPE_ALIASES = { interest_debit: 'debit_interest', debit: 'debit_interest', interest_credit: 'credit_interest', credit: 'credit_interest',
    rebate: 'short_rebate', short_credit_rebate: 'short_rebate', stock_loan_fee: 'borrow_fee', borrow: 'borrow_fee', mgmt_fee: 'management_fee',
    administration: 'admin_fee', administration_fee: 'admin_fee', custodian_fee: 'custody_fee', fx: 'fx_conversion', wht: 'withholding_tax',
    manufactured_dividend: 'dividend', swap_reset: 'swap_settlement', deposit: 'subscription', withdrawal: 'redemption',
    money_market_income: 'mmf_income', mmf: 'mmf_income', mmf_dividend: 'mmf_income', taxable_bond_interest: 'mmf_income' };
  var KNOWN = { subscription: 1, redemption: 1, dividend: 1, withholding_tax: 1, credit_interest: 1, short_rebate: 1, debit_interest: 1,
    swap_financing: 1, borrow_fee: 1, mmf_income: 1, management_fee: 1, admin_fee: 1, audit_fee: 1, legal_fee: 1, custody_fee: 1, other_fee: 1,
    fx_conversion: 1, swap_settlement: 1, transfer: 1, opening: 1, other: 1 };
  var FIN_CATS = ['credit_interest', 'short_rebate', 'debit_interest', 'swap_financing'];
  var EXP_CATS = ['management_fee', 'admin_fee', 'audit_fee', 'legal_fee', 'custody_fee', 'other_fee'];
  // charged or paid by Cantor: accrued until posted, and replaced by Cantor's own accrual on statement days
  var POSTED_CATS = FIN_CATS.concat(['borrow_fee', 'mmf_income']);
  var ACC_CATS = POSTED_CATS.concat(EXP_CATS);
  var INCOME_CATS = { credit_interest: 1, short_rebate: 1, mmf_income: 1 };
  var LABELS = {
    commission: 'Commissions', fees: 'Exchange fees and taxes', debit_interest: 'Interest on debit balances',
    swap_financing: 'Swap financing', borrow_fee: 'Stock borrow fees', management_fee: 'Management fee', admin_fee: 'Administration',
    audit_fee: 'Audit and tax', legal_fee: 'Legal', custody_fee: 'Custody', other_fee: 'Other fund expenses', launch_costs: 'Launch costs',
    credit_interest: 'Interest on credit balances', short_rebate: 'Short credit rebate', mmf_income: 'Money market fund income'
  };
  var ACCOUNTS = { prime: 'cash', cash: 'cash', swap: 'swap', fund: 'fund', bank: 'fund' };
  function normType(t) {
    var k = String(t || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
    k = TYPE_ALIASES[k] || k;
    return KNOWN[k] ? k : 'other';
  }

  // ---------- securities
  function secName(x) {
    var s = (x && (x.security || x.bbg)) ? String(x.security || x.bbg).trim() : '';
    if (!s && x && x.ticker) s = String(x.ticker).trim() + ' Equity';
    s = s.replace(/\s+/g, ' ');
    if (s && !/ (Equity|Index|Curncy|Corp|Govt|Comdty|Pfd|Mtge|Muni)$/i.test(s)) s += ' Equity';
    return s;
  }
  function tickerOf(sec) { return String(sec || '').replace(/ (Equity|Index|Curncy|Corp|Govt|Comdty|Pfd|Mtge|Muni)$/i, ''); }

  function lastLE(arr, n) {
    if (!arr || !arr.length) return null;
    var lo = 0, hi = arr.length - 1, best = -1;
    while (lo <= hi) { var mid = (lo + hi) >> 1; if (arr[mid][0] <= n) { best = mid; lo = mid + 1; } else hi = mid - 1; }
    return best < 0 ? null : arr[best];
  }
  function firstGE(arr, n) {
    if (!arr || !arr.length) return null;
    for (var i = 0; i < arr.length; i++) if (arr[i][0] >= n) return arr[i];
    return arr[arr.length - 1];
  }
  function pushSeries(map, key, n, v) { if (!isNum(v) || n === null) return; (map[key] = map[key] || []).push([n, v]); }
  function sortSeries(map) { Object.keys(map).forEach(function (k) { map[k].sort(function (a, b) { return a[0] - b[0]; }); }); }

  // =====================================================================================
  // prepare: raw database documents -> model
  // raw = { fund, rates, book, expenses, trades: [], cash: [], statements: [] }
  function prepare(raw, opts) {
    opts = opts || {};
    var fund = raw.fund || {}, rates = raw.rates || {}, book = raw.book || {}, expCfg = raw.expenses || {};
    var M = { fund: fund, rates: rates, book: book, expenses: (expCfg.items || []).filter(function (x) { return x && x.category; }),
      base: (fund.baseCcy || 'USD').toUpperCase(), warnings: [], meta: {}, trades: [], events: [], statements: [], flows: [],
      px: {}, fxS: {}, fxT: {}, secs: [], historyRaw: [] };
    M.incN = dn(fund.inception);
    // the itemised Cantor book can start after inception; earlier periods then come from the history settings
    M.bookN = dn(fund.bookStart);
    if (M.bookN !== null && M.incN !== null && M.bookN <= M.incN) M.bookN = null;
    M.historyRaw = ((raw.history && raw.history.periods) || []).filter(function (h) { return h && dn(h.from) !== null && dn(h.to) !== null; })
      .sort(function (a, b) { return dn(a.from) - dn(b.from); });
    M.openUnits = num(fund.unitsAtBookStart);
    if (M.openUnits === null && M.historyRaw.length) M.openUnits = num(M.historyRaw[M.historyRaw.length - 1].unitsEnd);
    if (M.openUnits === null) M.openUnits = num(fund.initialUnits) || 0;

    function meta(sec, hint) {
      var m = M.meta[sec];
      if (!m) {
        var tk = tickerOf(sec), parts2 = tk.split(' '), ex = parts2.length > 1 ? parts2[parts2.length - 1].toUpperCase() : '';
        m = M.meta[sec] = { sec: sec, ticker: tk, name: null, quote: null, ccy: null, k: 1, mult: 1, instrument: 'equity', country: EXCH[ex] || null, group: null, strategy: null };
      }
      if (hint) {
        if (!m.name && hint.name) m.name = String(hint.name);
        var q = hint.priceCcy || hint.ccy;
        if (!m.quote && q) { var u = unit(q); m.quote = String(q); m.ccy = u.ccy; m.mult = num(hint.multiplier) || 1; m.k = u.k * m.mult; }
        if (hint.instrument === 'swap' || hint.instrument === 'mmf' || hint.instrument === 'private' || hint.instrument === 'fxfwd') m.instrument = hint.instrument;
        if (!m.fwd && hint.fwd && typeof hint.fwd === 'object' && hint.fwd.ccy) m.fwd = { ccy: unit(hint.fwd.ccy).ccy, valueDate: hint.fwd.valueDate || null, points: num(hint.fwd.points), spot: num(hint.fwd.spot), counterparty: hint.fwd.counterparty || null };
        if (!m.accrual && hint.accrual && typeof hint.accrual === 'object' && isNum(num(hint.accrual.ratePct)) && dn(hint.accrual.start) !== null) m.accrual = hint.accrual;
        // a swap settled in one currency on a stock quoted in another: Bloomberg prices are converted from the native currency
        if (!m.native && hint.nativeCcy && unit(hint.nativeCcy).ccy !== m.ccy) m.native = unit(hint.nativeCcy);
        if (!m.group && hint.group) m.group = String(hint.group);
        if (!m.strategy && hint.strategy) m.strategy = String(hint.strategy);
        if (!m.isin && hint.isin) m.isin = String(hint.isin);
      }
      return m;
    }

    // administrator (Opus) NAVs: the official NAV
    M.admin = [];
    (raw.admin || []).forEach(function (a) {
      var n = dn(a && a.date), nav = num(a && a.nav);
      if (n === null || nav === null) return;
      M.admin.push({ n: n, date: iso(n), nav: nav, units: num(a.units), navpu: num(a.navPerUnit), kind: a.kind || 'daily', source: a.source || 'Opus',
        prepaidLaunch: num(a.prepaidLaunch), detail: a.detail || null, notes: a.notes || '' });
    });
    M.admin.sort(function (x, y) { return x.n - y.n; });

    // statements
    (raw.statements || []).forEach(function (s) {
      var n = dn(s && s.date);
      if (n === null) return;
      var st = { n: n, date: iso(n), id: s._id || iso(n), kind: s.kind || 'daily', equity: num(s.equity), capturedAt: s.capturedAt || null,
        positions: [], buckets: {}, swapCost: {}, fx: {}, accr: null, notes: s.notes || '', source: s.source || 'Cantor portal' };
      Object.keys(s.fx || {}).forEach(function (c) { var u = unit(c), v = num(s.fx[c]); if (v && v > 0) { st.fx[u.ccy] = u.k === 1 ? v : v / u.k; pushSeries(M.fxS, u.ccy, n, st.fx[u.ccy]); } });
      (s.positions || []).forEach(function (p) {
        var sec = secName(p); if (!sec) return;
        var m = meta(sec, p), qty = num(p.qty), px = num(p.price);
        if (qty === null) return;
        var inst = p.instrument === 'swap' || p.instrument === 'mmf' ? p.instrument : 'equity';
        var pos = { sec: sec, qty: qty, price: px, instrument: inst, mvLocal: num(p.mvLocal), mvBase: num(p.mvBase) };
        if (px === null && pos.mvLocal !== null && qty) px = pos.price = pos.mvLocal / (qty * m.k);
        if (px !== null) (M.px[sec] = M.px[sec] || { stmt: [], trade: [] }).stmt.push([n, px]);
        if (inst === 'swap') {
          var cost = num(p.costLocal), mtm = num(p.mtmLocal), mvL = pos.mvLocal !== null ? pos.mvLocal : (px !== null ? qty * px * m.k : null);
          var swapBal = cost !== null ? -cost : (mtm !== null && mvL !== null ? mtm - mvL : (mvL !== null ? -mvL : 0));
          if (cost === null && mtm === null) M.warnings.push('Swap ' + tickerOf(sec) + ' on the ' + iso(n) + ' statement has no cost or unrealised PnL; its value was taken as zero.');
          var key = 'swap:' + m.ccy; st.buckets[key] = (st.buckets[key] || 0) + swapBal;
          st.swapCost[m.ccy] = (st.swapCost[m.ccy] || 0) - swapBal;
        }
        if (!m.ccy) { M.warnings.push(tickerOf(sec) + ' has no currency on the ' + iso(n) + ' statement.'); m.ccy = 'USD'; }
        st.positions.push(pos);
        if (inst !== 'equity') m.instrument = inst;
      });
      (s.cash || []).forEach(function (c) {
        var u = unit(c.ccy), bal = num(c.balance);
        if (bal === null) return;
        var key = 'cash:' + u.ccy; st.buckets[key] = (st.buckets[key] || 0) + bal * u.k;
        var bb = num(c.balanceBase);
        if (!st.fx[u.ccy] && bb !== null && bal) { st.fx[u.ccy] = bb / (bal * u.k); pushSeries(M.fxS, u.ccy, n, st.fx[u.ccy]); }
      });
      // cash held in the swap account: swap value is this cash plus market value less cost
      (s.swapCash || []).forEach(function (c) {
        var u = unit(c.ccy), bal = num(c.balance);
        if (bal === null) return;
        var key = 'swap:' + u.ccy; st.buckets[key] = (st.buckets[key] || 0) + bal * u.k;
      });
      // Cantor's own accrued interest, rebates and fees not yet posted, by category, in local currency
      if (Array.isArray(s.accruals)) {
        st.accr = {};
        s.accruals.forEach(function (x) {
          var k = normType(x && x.category), u = unit(x && x.ccy), v = num(x && x.amount);
          if (POSTED_CATS.indexOf(k) < 0 || v === null) return;
          (st.accr[k] = st.accr[k] || []).push({ ccy: u.ccy, amt: v * u.k });
        });
      }
      M.statements.push(st);
    });
    M.statements.sort(function (a, b) { return a.n - b.n; });

    // trades
    var rc = rates.commission || {};
    (raw.trades || []).forEach(function (t) {
      var n = dn(t && (t.tradeDate || t.date));
      var sec = secName(t || {});
      var qty = num(t && t.qty), price = num(t && t.price);
      if (n === null || !sec || qty === null || !qty || price === null) { M.warnings.push('A trade was skipped because its date, security, quantity or price is missing' + (t && t._id ? ' (' + t._id + ').' : '.')); return; }
      var m = meta(sec, t);
      if (!m.ccy) { m.ccy = 'USD'; m.quote = 'USD'; }
      var inst = t.instrument === 'swap' ? 'swap' : m.instrument;
      var notional = Math.abs(qty * price * m.k);
      var comm = num(t.commission), commEst = false;
      if (comm === null) {
        var card = rc[m.country || ''] || null;
        if (card) {
          var c1 = card.cps ? Math.abs(qty) * card.cps / 100 : notional * (card.lowBp || 0) / 10000;
          comm = Math.max(c1, num(card.min) || 0); commEst = true;
        } else comm = 0;
      }
      var tr = { id: t._id || null, n: n, date: iso(n), sec: sec, qty: qty, price: price, instrument: inst, commission: comm, commEst: commEst,
        fees: (num(t.fees) || 0) + (num(t.taxes) || 0), fx: num(t.fx), ref: t.sourceRef || t._id || null, source: t.source || 'Cantor portal',
        strategy: t.strategy || null, group: t.group || null };
      M.trades.push(tr);
      (M.px[sec] = M.px[sec] || { stmt: [], trade: [] }).trade.push([n, price]);
      if (tr.fx) pushSeries(M.fxT, m.ccy, n, tr.fx);
    });
    M.trades.sort(function (a, b) { return a.n - b.n; });

    // FX forwards: average contract rate and open amount after each trade; closing a forward realises
    // the closed amount times (contract rate less closing rate), owed at the value date
    M.fwdK = {};
    var fq = {};
    M.trades.forEach(function (t) {
      var m = M.meta[t.sec];
      if (m.instrument !== 'fxfwd') return;
      if (!m.fwd) { M.warnings.push('FX forward ' + m.ticker + ' has no currency (fwd.ccy); it was valued at nil.'); }
      var s = fq[t.sec] = fq[t.sec] || { Q: 0, K: 0 }, x = t.qty, real = 0;
      if (Math.abs(s.Q) < 1e-9 || (s.Q > 0) === (x > 0)) { s.K = (s.Q * s.K + x * t.price) / (s.Q + x); s.Q += x; }
      else {
        var c = Math.abs(x) <= Math.abs(s.Q) ? x : -s.Q;
        real = c * (s.K - t.price); s.Q += c;
        if (Math.abs(x - c) > 1e-9) { s.Q = x - c; s.K = t.price; }
        if (Math.abs(s.Q) < 1e-9) s.Q = 0;
      }
      t.fwdRealised = real * m.k;
      (M.fwdK[t.sec] = M.fwdK[t.sec] || []).push([t.n, s.K, s.Q]);
    });
    // counterparty marks for FX forwards: the forward rate, or the contract's value in its settlement currency
    M.marks = {};
    (raw.marks || []).forEach(function (x) {
      var n = dn(x && x.date), sec = secName(x || {}), m = M.meta[sec];
      if (n === null || !m || m.instrument !== 'fxfwd') { M.warnings.push('A mark was skipped because its date or forward is not known' + (x && x._id ? ' (' + x._id + ').' : '.')); return; }
      var F = num(x.price), mtm = num(x.mtm), kq = lastLE(M.fwdK[sec], n);
      if (F === null && mtm !== null && kq && kq[2]) F = kq[1] + mtm / (kq[2] * m.k);
      if (F === null) { M.warnings.push('A mark for ' + m.ticker + ' has no rate or value' + (x._id ? ' (' + x._id + ').' : '.')); return; }
      (M.marks[sec] = M.marks[sec] || []).push([n, F, num(x.spot), x.source || 'Counterparty mark']);
    });
    Object.keys(M.marks).forEach(function (k) { M.marks[k].sort(function (a, b) { return a[0] - b[0]; }); });

    // cash activity
    var hasSub = false;
    (raw.cash || []).forEach(function (e) {
      var n = dn(e && (e.date || e.valueDate)), amt = num(e && e.amount);
      if (n === null || amt === null) { M.warnings.push('A cash entry was skipped because its date or amount is missing' + (e && e._id ? ' (' + e._id + ').' : '.')); return; }
      var u = unit(e.ccy), type = normType(e.type);
      if (type === 'subscription' && M.incN !== null && n <= M.incN + 7) hasSub = true;
      var sec = e.security || e.ticker ? secName(e) : null;
      if (sec) meta(sec, null);
      M.events.push({ id: e._id || null, n: n, date: iso(n), ccy: u.ccy, amount: amt * u.k, type: type, rawType: e.type || '', sec: sec,
        account: ACCOUNTS[String(e.account || '').toLowerCase()] || 'cash',
        period: /^\d{4}-\d{2}$/.test(e.period || '') ? e.period : null, units: num(e.units), description: e.description || '', source: e.source || 'Cantor portal' });
    });
    // fund assets and liabilities held outside Cantor (bank cash, prepaid costs, payables not accrued here)
    (fund.otherAssets || []).forEach(function (x, i) {
      var n = dn(x && x.date), v = num(x && x.amount), u = unit(x && x.ccy);
      if (n === null || v === null) return;
      M.events.push({ id: 'other' + i, n: n, date: iso(n), ccy: u.ccy, amount: v * u.k, type: 'opening', rawType: 'opening', sec: null, account: 'fund',
        period: null, units: null, description: x.label || 'Fund assets and liabilities outside Cantor', source: x.source || 'Fund settings', estimate: !!x.estimate });
    });
    if (M.bookN !== null) hasSub = true;
    if (!hasSub && M.incN !== null && num(fund.initialCapital)) {
      M.events.push({ id: 'inception', n: M.incN, date: iso(M.incN), ccy: M.base, amount: num(fund.initialCapital), type: 'subscription', sec: null, account: 'cash',
        period: null, units: num(fund.initialUnits), description: 'Starting capital (fund settings)', source: 'Fund settings', synthetic: true });
    }
    M.events.sort(function (a, b) { return a.n - b.n; });

    // securities traded before the book start appear only in the history settings
    M.historyRaw.forEach(function (h) { (h.positions || []).forEach(function (p) { var s = secName(p || {}); if (s) meta(s, p); }); });

    // book mapping: trade group and strategy for each security
    var bm = (book && book.securities) || {};
    Object.keys(M.meta).forEach(function (sec) {
      var m = M.meta[sec], b = bm[sec] || bm[tickerOf(sec)] || {};
      m.group = b.group || m.group || m.ticker;
      m.strategy = b.strategy || m.strategy || 'Unassigned';
      if (b.name) m.name = b.name;
    });
    M.trades.forEach(function (t) { if (!bm[t.sec] && t.strategy) M.meta[t.sec].strategy = t.strategy; });
    M.secs = Object.keys(M.meta).sort();

    // flows: every change to holdings and to cash and swap balances
    M.trades.forEach(function (t) {
      var m = M.meta[t.sec], pv = m.instrument === 'private' || m.instrument === 'fxfwd', cb = (pv ? 'fund:' : 'cash:') + m.ccy;
      // an FX forward costs nothing to open: only an amount realised by closing it is owed
      var amt = m.instrument === 'fxfwd' ? (t.fwdRealised || 0) : -t.qty * t.price * m.k;
      M.flows.push({ n: t.n, sec: t.sec, dq: t.qty, b: (t.instrument === 'swap' ? 'swap:' + m.ccy : cb), ccy: m.ccy, amt: amt, cat: 'principal', trade: t, fund: pv });
      if (t.commission) M.flows.push({ n: t.n, sec: t.sec, b: cb, ccy: m.ccy, amt: -t.commission, cat: 'commission', est: t.commEst, trade: t, fund: pv });
      if (t.fees) M.flows.push({ n: t.n, sec: t.sec, b: cb, ccy: m.ccy, amt: -t.fees, cat: 'fees', trade: t, fund: pv });
    });
    M.events.forEach(function (e) {
      M.flows.push({ n: e.n, sec: e.sec, b: e.account + ':' + e.ccy, ccy: e.ccy, amt: e.amount, cat: e.type, ev: e, fund: e.account === 'fund' });
      if (e.type === 'swap_settlement') M.flows.push({ n: e.n, sec: e.sec, b: 'swap:' + e.ccy, ccy: e.ccy, amt: -e.amount, cat: 'swap_settlement', ev: e });
    });
    M.flows.sort(function (a, b) { return a.n - b.n; });

    sortSeries(M.fxS); sortSeries(M.fxT);
    Object.keys(M.px).forEach(function (s) { M.px[s].stmt.sort(function (a, b) { return a[0] - b[0]; }); M.px[s].trade.sort(function (a, b) { return a[0] - b[0]; }); });
    if (M.incN === null) {
      var first = [M.flows[0] && M.flows[0].n, M.statements[0] && M.statements[0].n].filter(isNum);
      M.incN = first.length ? Math.min.apply(null, first) : null;
    }
    return M;
  }

  // =====================================================================================
  // prices and FX. B = { live: {sec: px}, liveFx: {ccy: usdPerUnit}, hist: {sec: [[n, px]]}, histFx: {ccy: [[n, fx]]}, histRate: {ccy: [[n, pct]]} }
  var SRC_RANK = { cantor: 3, bbg: 2, trade: 1 };
  function pick(cands) {
    var best = null;
    cands.forEach(function (c) { if (!c) return; if (!best || c.n > best.n || (c.n === best.n && SRC_RANK[c.src] > SRC_RANK[best.src])) best = c; });
    return best;
  }
  // dividend accrued per share up to and including day n: daily on a 365-day year from the start date, the unpaid
  // amount added to the base on each anniversary (annual compounding), nothing paid out
  function accruedPerUnit(a, issue, n) {
    var s = dn(a.start), r = (num(a.ratePct) || 0) / 100, basis = num(a.dayBasis) || 365;
    if (s === null || n < s || !isNum(issue)) return 0;
    var base = issue, from = s, p = parts(s), k = 1;
    while (true) {
      var next = Date.UTC(p.y + k, p.m - 1, p.d) / DAY;
      if (a.compounding === 'none' || next > n) break;
      base += base * r / basis * (next - from);
      from = next; k++;
    }
    return base - issue + base * r / basis * (n - from + 1);
  }
  function priceAt(M, sec, n, B, live) {
    var m = M.meta[sec] || {}, p = M.px[sec] || { stmt: [], trade: [] };
    var s = lastLE(p.stmt, n), t = lastLE(p.trade, n);
    // unlisted holdings: cost (the latest trade price) plus the dividend accrued per share under their terms
    if (m.instrument === 'private') {
      if (!t) return null;
      var ac = m.accrual ? accruedPerUnit(m.accrual, num(m.accrual.issuePrice) || t[1], n) : 0;
      return { px: t[1] + ac, n: n, src: m.accrual ? 'accrued' : 'mark', cost: t[1], accrued: ac };
    }
    if (m.instrument === 'fxfwd') return fwdPrice(M, sec, n, B, live);
    // money market funds stay at Cantor's price
    if (m.instrument === 'mmf') return s ? { px: s[1], n: s[0], src: 'cantor' } : (t ? { px: t[1], n: t[0], src: 'trade' } : null);
    function conv(px, at, isLive) {
      if (!m.native) return px;
      var a = fxAt(M, m.native.ccy, at, B, isLive), b = fxAt(M, m.ccy, at, B, isLive), k = unit(m.quote).k;
      return a && b ? px * m.native.k * a.fx / b.fx / k : null;
    }
    if (live && B && B.live && isNum(B.live[sec])) { var lp = conv(B.live[sec], n, true); if (isNum(lp)) return { px: lp, src: 'live', n: n }; }
    var h = B && B.hist ? lastLE(B.hist[sec], n) : null;
    if (h) { var hp = conv(h[1], h[0], false); h = isNum(hp) ? [h[0], hp] : null; }
    return pick([s && { px: s[1], n: s[0], src: 'cantor' }, h && { px: h[1], n: h[0], src: 'bbg' }, t && { px: t[1], n: t[0], src: 'trade' }]);
  }
  // FX forward rate for day n: the counterparty's mark for that day, else spot plus the latest forward points (from the
  // latest mark, else from the trade's own spot or points), shrinking in a straight line to nothing at the value date
  function fwdPrice(M, sec, n, B, live) {
    var m = M.meta[sec], fw = m.fwd, kq = lastLE(M.fwdK[sec], n);
    if (!kq || !fw) return null;
    var K = kq[1], first = M.fwdK[sec][0], vd = dn(fw.valueDate), mk = lastLE(M.marks[sec], n);
    if (mk && mk[0] === n) return { px: mk[1], n: n, src: 'velocity', contract: K, markSource: mk[3] };
    var sp = fxAt(M, fw.ccy, n, B, live);
    if (!sp || sp.src === 'base') return mk ? { px: mk[1], n: mk[0], src: 'velocity', contract: K, markSource: mk[3] } : null;
    function rem(x) { return vd === null ? 1 : Math.max(0, vd - x); }
    var pts = 0, from = first[0], how = 'none';
    if (mk) { var s0 = isNum(mk[2]) ? mk[2] : (fxAt(M, fw.ccy, mk[0], B, false) || {}).fx; if (isNum(s0)) { pts = mk[1] - s0; from = mk[0]; how = 'mark'; } }
    else if (isNum(fw.points)) { pts = fw.points; how = 'trade'; }
    else if (isNum(fw.spot)) { pts = first[1] - fw.spot; how = 'trade'; }
    var r0 = rem(from), sc = r0 > 0 ? rem(n) / r0 : 0;
    return { px: sp.fx + pts * sc, n: sp.n, src: 'fwdest', contract: K, spot: sp.fx, spotSrc: sp.src, points: pts * sc, pointsFrom: how };
  }
  function fxAt(M, ccy, n, B, live) {
    if (!ccy || ccy === M.base) return { fx: 1, src: 'base', n: n };
    if (live && B && B.liveFx && isNum(B.liveFx[ccy])) return { fx: B.liveFx[ccy], src: 'live', n: n };
    var s = lastLE(M.fxS[ccy], n), h = B && B.histFx ? lastLE(B.histFx[ccy], n) : null, t = lastLE(M.fxT[ccy], n);
    var r = pick([s && { fx: s[1], n: s[0], src: 'cantor' }, h && { fx: h[1], n: h[0], src: 'bbg' }, t && { fx: t[1], n: t[0], src: 'trade' }]);
    if (r) return r;
    var later = firstGE(M.fxS[ccy], n) || (B && B.histFx ? firstGE(B.histFx[ccy], n) : null) || firstGE(M.fxT[ccy], n);
    if (later) return { fx: later[1], n: later[0], src: 'later' };
    var fb = M.rates && M.rates.fxFallback && num(M.rates.fxFallback[ccy]);
    return fb ? { fx: fb, n: n, src: 'setting' } : null;
  }
  function rateAt(M, ccy, n, B) {
    var h = B && B.histRate ? lastLE(B.histRate[ccy], n) : null;
    if (h) return { pct: h[1], src: 'bbg', n: h[0] };
    var fb = M.rates && M.rates.fallback ? M.rates.fallback[ccy] : null;
    if (fb && isNum(num(fb.pct))) return { pct: num(fb.pct), src: 'setting', n: dn(fb.asOf) };
    return null;
  }

  // =====================================================================================
  // holdings and balances
  function lastStatement(M, n) {
    var arr = M.statements, best = null;
    for (var i = 0; i < arr.length; i++) { if (arr[i].n <= n) best = arr[i]; else break; }
    return best;
  }
  // ledgerOnly: from the book start statement (or nothing) forward, ignoring later statements; S: start from this statement
  function stateAt(M, n, ledgerOnly, S) {
    if (S === undefined) S = ledgerOnly ? bookStatement(M, n) : lastStatement(M, n);
    var st = { n: n, base: S, q: {}, b: {}, sc: {} };
    if (S) {
      S.positions.forEach(function (p) { st.q[p.sec] = (st.q[p.sec] || 0) + p.qty; });
      Object.keys(S.buckets).forEach(function (k) { st.b[k] = S.buckets[k]; });
      Object.keys(S.swapCost).forEach(function (k) { st.sc[k] = S.swapCost[k]; });
    }
    // balances and holdings outside Cantor never appear on a Cantor statement, so they always come from the ledger
    for (var i = 0; i < M.flows.length; i++) {
      var f = M.flows[i]; if (f.n > n) break;
      if (f.fund && S && f.n <= S.n) { st.b[f.b] = (st.b[f.b] || 0) + f.amt; if (f.dq) st.q[f.sec] = (st.q[f.sec] || 0) + f.dq; }
    }
    applyFlows(st, M.flows, S ? S.n : -Infinity, n);
    return st;
  }
  function bookStatement(M, n) {
    if (M.bookN === null) return null;
    var S = lastStatement(M, M.bookN);
    return S && S.n === M.bookN && S.n <= n ? S : null;
  }
  function applyFlows(st, flows, a, b) {
    for (var i = 0; i < flows.length; i++) {
      var f = flows[i];
      if (f.n <= a) continue;
      if (f.n > b) break;
      if (f.dq) st.q[f.sec] = (st.q[f.sec] || 0) + f.dq;
      st.b[f.b] = (st.b[f.b] || 0) + f.amt;
      if (f.cat === 'principal' && f.b.indexOf('swap:') === 0) st.sc[f.ccy] = (st.sc[f.ccy] || 0) - f.amt;
    }
    return st;
  }
  function cloneState(st) {
    var c = { n: st.n, base: st.base, q: {}, b: {}, sc: {} };
    Object.keys(st.q).forEach(function (k) { c.q[k] = st.q[k]; });
    Object.keys(st.b).forEach(function (k) { c.b[k] = st.b[k]; });
    Object.keys(st.sc || {}).forEach(function (k) { c.sc[k] = st.sc[k]; });
    return c;
  }

  // market value of a state: positions and balances, before accruals
  function valueState(M, st, n, B, live) {
    var out = { n: n, live: !!live, st: st, pos: {}, bucket: {}, longMV: 0, shortMV: 0, swapLongN: 0, swapShortN: 0, swapMV: 0, swapBal: 0,
      mmfMV: 0, privateMV: 0, fwdMV: 0, fundBal: 0, cashCredit: 0, cashDebit: 0, navEx: 0, missing: [], shortProceeds: {}, swapNotional: {}, swapCash: {} };
    Object.keys(st.q).forEach(function (sec) {
      var q = st.q[sec];
      if (Math.abs(q) < 1e-9) return;
      var m = M.meta[sec], p = priceAt(M, sec, n, B, live), f = fxAt(M, m.ccy, n, B, live);
      if (!p) { out.missing.push('No price for ' + m.ticker); return; }
      if (!f) { out.missing.push('No ' + m.ccy + ' rate'); return; }
      var mvL = m.instrument === 'fxfwd' ? q * (p.px - p.contract) * m.k : q * p.px * m.k, mv = mvL * f.fx;
      out.pos[sec] = { q: q, px: p.px, pxSrc: p.src, pxN: p.n, fx: f.fx, fxSrc: f.src, mvL: mvL, mv: mv };
      if (m.instrument === 'fxfwd') { out.pos[sec].contract = p.contract; out.pos[sec].spot = p.spot; out.pos[sec].points = p.points; out.pos[sec].pointsFrom = p.pointsFrom; out.pos[sec].spotSrc = p.spotSrc; out.pos[sec].markSource = p.markSource; }
      if (m.instrument === 'fxfwd') {
        out.fwdMV += mv;
      } else if (m.instrument === 'swap') {
        out.swapMV += mv;
        if (mv >= 0) out.swapLongN += mv; else out.swapShortN += mv;
        out.swapNotional[m.ccy] = out.swapNotional[m.ccy] || { long: 0, short: 0 };
        if (mvL >= 0) out.swapNotional[m.ccy].long += mvL; else out.swapNotional[m.ccy].short -= mvL;
      } else if (m.instrument === 'mmf') {
        out.mmfMV += mv;
      } else if (m.instrument === 'private') {
        out.privateMV += mv;
      } else {
        if (mv >= 0) out.longMV += mv; else { out.shortMV += mv; out.shortProceeds[m.ccy] = (out.shortProceeds[m.ccy] || 0) - mvL; }
      }
      out.navEx += mv;
    });
    Object.keys(st.b).forEach(function (k) {
      var amt = st.b[k];
      if (Math.abs(amt) < 1e-7) return;
      var ccy = k.split(':')[1], f = fxAt(M, ccy, n, B, live);
      if (!f) { out.missing.push('No ' + ccy + ' rate'); return; }
      var v = amt * f.fx, kind = k.split(':')[0];
      out.bucket[k] = { amt: amt, ccy: ccy, fx: f.fx, fxSrc: f.src, v: v, kind: kind };
      if (kind === 'swap') out.swapBal += v; else if (kind === 'fund') out.fundBal += v; else if (v >= 0) out.cashCredit += v; else out.cashDebit += v;
      out.navEx += v;
    });
    // cash in the swap account, which earns interest: swap balance plus swap cost
    var ccys = {};
    Object.keys(st.b).forEach(function (k) { if (k.indexOf('swap:') === 0) ccys[k.slice(5)] = 1; });
    Object.keys(st.sc || {}).forEach(function (c) { ccys[c] = 1; });
    Object.keys(ccys).forEach(function (c) { var v = (st.b['swap:' + c] || 0) + ((st.sc && st.sc[c]) || 0); if (Math.abs(v) > 0.005) out.swapCash[c] = v; });
    return out;
  }

  // =====================================================================================
  // daily build: estimated financing, fund expense accruals, units in issue, NAV, from inception to endN
  function buildDaily(M, B, endN) {
    var n0 = M.bookN !== null ? M.bookN : M.incN;
    if (n0 === null || endN < n0) { M.daily = null; return null; }
    var len = endN - n0 + 1, D = { n0: n0, n1: endN, R: {}, P: {}, E: {}, openExp: {}, navEx: new Array(len), nav: new Array(len), units: new Array(len), acc: new Array(len), rateGaps: {}, mmfYield: {}, mv: {} };
    ACC_CATS.forEach(function (k) { D.R[k] = new Array(len).fill(0); D.P[k] = new Array(len).fill(0); D.E[k] = new Array(len).fill(0); });
    var r = M.rates || {}, sp = r.spreads || { debitBp: 150, shortRebateBp: -100, creditBp: -70 }, swp = r.swap || {}, swc = r.swapCash || {};
    var pbc = r.primeBenchmarkCcy ? String(r.primeBenchmarkCcy).toUpperCase() : null;

    // actual postings: base value, recognition month
    var actual = {}, posted = {}, postIdx = {};
    M.events.forEach(function (e) {
      if (ACC_CATS.indexOf(e.type) < 0) return;
      var f = fxAt(M, e.ccy, e.n, B, false), v = e.amount * (f ? f.fx : 0);
      var i = e.n - n0;
      (postIdx[e.type] = postIdx[e.type] || []).push([Math.max(0, i), v]);
      var hasCfg = M.expenses.some(function (x) { return x.category === e.type; });
      if (POSTED_CATS.indexOf(e.type) >= 0) {
        var per = e.period || inferPeriod(e);
        actual[e.type] = actual[e.type] || {};
        actual[e.type][per] = (actual[e.type][per] || 0) + v;
      } else if (!hasCfg) {
        (posted[e.type] = posted[e.type] || []).push([Math.max(0, i), v]);
      }
    });

    // money market fund yield: from the latest month of income Cantor has paid, else the rate card
    var mmfCfg = r.mmf || {};
    Object.keys(M.meta).forEach(function (sec) {
      var m = M.meta[sec];
      if (m.instrument !== 'mmf') return;
      var cfg = mmfCfg[sec] || mmfCfg[m.ticker] || {}, y = num(cfg.yieldPct), basis = num(cfg.basis) || 360, best = null;
      M.events.forEach(function (e) { if (e.type === 'mmf_income' && e.sec === sec && e.period && (!best || e.period > best)) best = e.period; });
      if (best) {
        var me = monthStart(best) + daysInMonth(best) - 1, st = stateAt(M, Math.max(me, n0)), q = st.q[sec] || 0, p = priceAt(M, sec, Math.max(me, n0), null, false);
        var inc = 0; M.events.forEach(function (e) { if (e.type === 'mmf_income' && e.sec === sec && e.period === best) inc += e.amount; });
        if (q && p && p.px) y = inc / (q * p.px * m.k) / daysInMonth(best) * basis * 100;
      }
      D.mmfYield[sec] = isNum(y) ? { pct: y, basis: basis, from: best } : null;
    });

    // Cantor's accruals on statement days
    var stAcc = {};
    M.statements.forEach(function (S) {
      if (!S.accr || S.n < n0 || S.n > endN) return;
      var o = {};
      Object.keys(S.accr).forEach(function (k) {
        o[k] = S.accr[k].reduce(function (s, x) { var f = fxAt(M, x.ccy, S.n, B, false); return s + x.amt * (f ? f.fx : 0); }, 0);
      });
      stAcc[S.n - n0] = o;
    });

    var units = M.bookN !== null ? (M.openUnits || 0) : 0, capIdx = 0;
    var caps = M.events.filter(function (e) { return (e.type === 'subscription' || e.type === 'redemption') && (M.bookN === null || e.n > n0); });
    var startPU = num(M.fund.navPerUnitStart) || 100, prevNav = 0, prevUnits = 0;
    var cumR = {}, cumP = {}, cumE = {}, estSince = {}, anchored = {};
    ACC_CATS.forEach(function (k) { cumR[k] = 0; cumP[k] = 0; cumE[k] = 0; estSince[k] = 0; });

    // opening: posted months that began on or before the first day are recognised on it, pro rata
    POSTED_CATS.forEach(function (k) {
      if (!actual[k]) return;
      Object.keys(actual[k]).forEach(function (mk) {
        var fr = Math.max(0, Math.min(1, (n0 - monthStart(mk) + 1) / daysInMonth(mk)));
        if (fr > 0) cumR[k] += actual[k][mk] * fr;
      });
    });
    // opening: fund expenses accrued from their start date to the book start, not yet paid
    if (M.bookN !== null) {
      var V0 = valueState(M, stateAt(M, n0), n0, B, false);
      M.expenses.forEach(function (x) {
        var k = x.category, s0 = dn(x.start), s1 = dn(x.end);
        if (ACC_CATS.indexOf(k) < 0 || s0 === null || s0 > n0) return;
        var days = Math.min(n0, s1 !== null ? s1 : n0) - s0 + 1;
        if (days <= 0) return;
        var amt;
        if (x.basis === 'pct_nav') amt = (num(x.rate) || 0) / 100 / 365 * V0.navEx * days;
        else { var fe = fxAt(M, unit(x.ccy || M.base).ccy, n0, B, false); amt = (num(x.amount) || 0) / 365 * (fe ? fe.fx : 1) * days; }
        cumR[k] -= amt; cumE[k] -= amt; D.openExp[k] = (D.openExp[k] || 0) - amt;
      });
    }

    for (var i = 0; i < len; i++) {
      var n = n0 + i, mk = monthKey(n);
      var st = stateAt(M, n), V = valueState(M, st, n, B, false);
      Object.keys(V.pos).forEach(function (sec) { (D.mv[sec] = D.mv[sec] || new Array(len).fill(0))[i] = V.pos[sec].mv; });

      // capital and units
      while (capIdx < caps.length && caps[capIdx].n <= n) {
        var c = caps[capIdx++], fxc = fxAt(M, c.ccy, c.n, B, false), cv = c.amount * (fxc ? fxc.fx : 1);
        var u = c.units;
        if (!isNum(u)) {
          var pu = prevUnits > 0 && prevNav > 0 ? prevNav / prevUnits : startPU;
          u = cv / pu;
          if (c.type === 'redemption' && u > 0) u = -u;
        }
        c.unitsResolved = u;
        units += u;
      }

      // estimated daily interest, rebates, financing and fund income, converted at the day's rate
      var est = { credit_interest: 0, short_rebate: 0, debit_interest: 0, swap_financing: 0, borrow_fee: 0, mmf_income: 0 };
      if (i > 0) {
        // prime account: short sale proceeds earn the rebate; the rest of the balance earns or pays interest
        Object.keys(V.bucket).forEach(function (k) {
          var bk = V.bucket[k];
          if (bk.kind !== 'cash') return;
          var rc = pbc || bk.ccy, rt = rateAt(M, rc, n, B), basis = BASIS365[rc] ? 365 : 360;
          if (!rt) { D.rateGaps[rc] = true; return; }
          var proceeds = Math.max(0, V.shortProceeds[bk.ccy] || 0), rest = bk.amt - proceeds;
          if (proceeds) est.short_rebate += proceeds * (rt.pct + (sp.shortRebateBp || 0) / 100) / 100 / basis * bk.fx;
          if (rest < 0) est.debit_interest -= -rest * (rt.pct + (sp.debitBp || 0) / 100) / 100 / basis * bk.fx;
          else est.credit_interest += rest * (rt.pct + (sp.creditBp || 0) / 100) / 100 / basis * bk.fx;
        });
        // swaps: financing on notional, and interest on cash in the swap account
        Object.keys(V.swapNotional).forEach(function (ccy) {
          var sn = V.swapNotional[ccy], rt = rateAt(M, ccy, n, B), basis = BASIS365[ccy] ? 365 : 360, card = swp[ccy] || swp.default || swp.GBP || { longBp: 120, shortBp: -80 };
          var f = fxAt(M, ccy, n, B, false);
          if (!rt || !f) { D.rateGaps[ccy] = true; return; }
          est.swap_financing -= sn.long * (rt.pct + (card.longBp || 0) / 100) / 100 / basis * f.fx;
          est.swap_financing += sn.short * (rt.pct + (card.shortBp || 0) / 100) / 100 / basis * f.fx;
        });
        Object.keys(V.swapCash).forEach(function (ccy) {
          var amt = V.swapCash[ccy], rt = rateAt(M, ccy, n, B), basis = BASIS365[ccy] ? 365 : 360, f = fxAt(M, ccy, n, B, false);
          var bp = num((swc[ccy] || swc.default || {}).bp);
          if (bp === null) bp = sp.creditBp || 0;
          if (!rt || !f) { D.rateGaps[ccy] = true; return; }
          var v = amt * (rt.pct + (amt >= 0 ? bp : (sp.debitBp || 0)) / 100) / 100 / basis * f.fx;
          if (v >= 0) est.credit_interest += v; else est.debit_interest += v;
        });
        // money market funds: the latest yield on the day's holding
        Object.keys(V.pos).forEach(function (sec) {
          var y = D.mmfYield[sec];
          if (!y) { if (M.meta[sec] && M.meta[sec].instrument === 'mmf') D.rateGaps[sec] = true; return; }
          est.mmf_income += V.pos[sec].mv * y.pct / 100 / y.basis;
        });
      }

      var acc = stAcc[i];
      ACC_CATS.forEach(function (k) {
        var rec = 0, e = 0, post = 0;
        (postIdx[k] || []).forEach(function (pp) { if (pp[0] === i) post += pp[1]; });
        cumP[k] += post;
        if (POSTED_CATS.indexOf(k) >= 0) {
          if (acc && k in acc) {
            // a statement with Cantor's accrual: it replaces the running estimate
            rec = acc[k] - (cumR[k] - cumP[k]);
            cumE[k] -= estSince[k]; estSince[k] = 0; anchored[k] = true;
          } else if (i === 0) {
            rec = 0;
          } else if (anchored[k]) {
            rec = est[k]; e = est[k];
          } else if (actual[k] && isNum(actual[k][mk])) {
            rec = actual[k][mk] / daysInMonth(mk);
          } else if (k !== 'borrow_fee') {
            rec = est[k]; e = est[k];
          }
          estSince[k] += e;
        } else {
          var items = M.expenses.filter(function (x) { return x.category === k; });
          if (items.length) {
            items.forEach(function (x) {
              var s0 = dn(x.start) || n0, s1 = dn(x.end);
              if (n <= n0 || n < s0 || (s1 !== null && n > s1)) return;
              if (x.basis === 'pct_nav') rec -= (num(x.rate) || 0) / 100 / 365 * (prevNav || V.navEx);
              else { var fe = fxAt(M, unit(x.ccy || M.base).ccy, n, B, false); rec -= (num(x.amount) || 0) / 365 * (fe ? fe.fx : 1); }
            });
            e = rec;
          }
          (posted[k] || []).forEach(function (pp) { if (pp[0] === i) rec += pp[1]; });
        }
        cumR[k] += rec; cumE[k] += e;
        D.R[k][i] = cumR[k]; D.P[k][i] = cumP[k]; D.E[k][i] = cumE[k];
      });

      var accT = 0;
      ACC_CATS.forEach(function (k) { accT += cumR[k] - cumP[k]; });
      D.navEx[i] = V.navEx; D.acc[i] = accT; D.nav[i] = V.navEx + accT; D.units[i] = units;
      prevNav = D.nav[i]; prevUnits = units;
    }
    M.daily = D;
    return D;
  }
  function inferPeriod(e) {
    var p = parts(e.n);
    if (p.d <= 15) { var m = p.m - 1, y = p.y; if (m === 0) { m = 12; y--; } return y + '-' + (m < 10 ? '0' : '') + m; }
    return monthKey(e.n);
  }
  function dIdx(M, n) { var D = M.daily; if (!D) return -1; if (n < D.n0) return -1; return Math.min(n, D.n1) - D.n0; }
  function cum(M, arr, n) { var i = dIdx(M, n); return i < 0 ? 0 : arr[i]; }
  function accrualsAt(M, n) {
    var out = { total: 0, byCat: {} };
    if (!M.daily) return out;
    ACC_CATS.forEach(function (k) { var a = cum(M, M.daily.R[k], n) - cum(M, M.daily.P[k], n); out.byCat[k] = a; out.total += a; });
    return out;
  }
  function unitsAt(M, n) { var i = dIdx(M, n); return i < 0 ? 0 : M.daily.units[i]; }
  // average daily balance of a set of positions over (a, b]: Cantor's daily holdings from the book start; before it, each
  // history period's stated money market average (mmfAvg) or, failing that, the holding at the book start (an estimate)
  function avgBalance(M, secs, a, b) {
    var D = M.daily, out = { avg: null, days: 0, bal: 0, est: false, histDays: 0, open: 0 };
    if (!D || a === null || !(b > a)) return out;
    secs.forEach(function (s) { var x = D.mv[s]; if (x) out.open += x[0] || 0; });
    var bk = M.bookN !== null ? M.bookN : D.n0, hs = M.hist || [];
    for (var n = a + 1; n <= Math.min(b, bk); n++) {
      var h = null;
      for (var j = 0; j < hs.length; j++) if (n > hs[j].fromN && n <= hs[j].toN) { h = hs[j]; break; }
      var v = h && isNum(h.mmfAvg) ? h.mmfAvg : out.open;
      if (!(h && isNum(h.mmfAvg) && h.official)) out.est = true;
      out.bal += v; out.days++; out.histDays++;
    }
    for (var m = Math.max(a, bk) + 1; m <= b; m++) {
      var i = dIdx(M, m); if (i < 0) continue;
      secs.forEach(function (s) { var x = D.mv[s]; if (x) out.bal += x[i] || 0; });
      out.days++;
    }
    out.avg = out.days ? out.bal / out.days : null;
    return out;
  }

  // =====================================================================================
  // valuation at a day (live uses Bloomberg prices where they exist)
  // launch costs the dashboard expenses in full but the administrator amortises: the part not yet amortised on day n
  function launchUnamortised(M, n) {
    var L = 0;
    (M.hist || []).forEach(function (h) { L += h.costs.launch_costs || 0; });
    var lc = M.fund.launchCosts || {}, months = num(lc.amortMonths) || 60, s0 = dn(lc.amortStart);
    if (s0 === null) s0 = M.incN;
    // the administrator's own treatment, once seen in its accounts: expensed in full like the dashboard, so nothing to explain
    if (lc.adminTreatment === 'expensed') return { v: 0, L: L, est: false, expensed: true };
    if (!L || s0 === null) return { v: 0, L: L, est: false };
    var p = parts(s0), mm = p.m - 1 + months, y = p.y + Math.floor(mm / 12), m = mm % 12 + 1;
    var e = dn(y + '-' + (m < 10 ? '0' : '') + m + '-' + (p.d < 10 ? '0' : '') + p.d);
    var frac = Math.min(1, Math.max(0, (n - s0) / Math.max(1, e - s0)));
    return { v: L * (1 - frac), L: L, est: true, start: s0, end: e, months: months };
  }
  // the administrator's NAV against the dashboard's Cantor-based NAV on the same day; what the launch cost treatment does
  // not explain is flagged when it exceeds the materiality threshold (fund.breakThresholdPct of NAV, 0.05% by default)
  function adminBreaks(M, B, maxN, cache) {
    var thrPct = num(M.fund.breakThresholdPct); if (thrPct === null) thrPct = 0.05;
    return M.admin.filter(function (a) { return (M.bookN === null || a.n >= M.bookN) && (maxN === undefined || a.n <= maxN); }).map(function (a) {
      var V = valuation(M, a.n, B, false, cache);
      var lu = isNum(a.prepaidLaunch) ? { v: a.prepaidLaunch, est: false, reported: true } : launchUnamortised(M, a.n);
      var diff = a.nav - V.nav, other = diff - lu.v, thr = Math.abs(a.nav) * thrPct / 100;
      return { n: a.n, date: a.date, admin: a, cantorNav: V.nav, diff: diff, explained: lu.v, explainedEst: !!lu.est, reported: !!lu.reported, expensed: !!lu.expensed,
        other: other, threshold: thr, thrPct: thrPct, material: Math.abs(other) > thr };
    });
  }
  function valuation(M, n, B, live, cache) {
    var key = n + (live ? 'L' : '');
    if (cache && cache[key]) return cache[key];
    var st = stateAt(M, n), V = valueState(M, st, n, B, live), A = accrualsAt(M, n);
    V.acc = A; V.nav = V.navEx + A.total; V.units = unitsAt(M, n); V.navpu = V.units > 0 ? V.nav / V.units : null;
    V.accIncome = 0; V.accCost = 0;
    Object.keys(A.byCat).forEach(function (k) { if (A.byCat[k] >= 0) V.accIncome += A.byCat[k]; else V.accCost += A.byCat[k]; });
    if (cache) cache[key] = V;
    return V;
  }

  // =====================================================================================
  // stress tests: the valuation V revalued with one scenario's price and currency moves.
  // cfg is the config/stress document. kase: 'hold' keeps open deals at today's price; 'break' takes them to their
  // break price first, then the market move; 'all' also marks unlisted holdings down with European equities and
  // closes the price gap between linked share classes.
  function stressMove(cfg, sc, factor) {
    var h = sc.f ? num(sc.f[factor]) : null, F = (cfg.factors || {})[factor], b = F ? num(F.beta) : null;
    if (h !== null) return { r: h, est: false };
    return { r: Math.pow(1 + (num(sc.eu) || 0), b === null ? 1 : b) - 1, est: true };
  }
  function stress(M, V, cfg, sc, kase) {
    var H = cfg.holdings || {}, out = { nav0: V.nav, pos: {}, fxBal: 0, swap: 0, est: false, missingFx: [] };
    function fxm(c) {
      if (!c || c === M.base) return 0;
      var v = num((sc.fx || {})[c]);
      if (v === null) { if (out.missingFx.indexOf(c) < 0) out.missingFx.push(c); return 0; }
      return v;
    }
    Object.keys(V.pos).forEach(function (sec) {
      var p = V.pos[sec], m = M.meta[sec], h = H[sec] || {}, o = { px1: p.px, r: 0, ccy: m.ccy, rule: 'flat', est: false };
      if (m.instrument === 'fxfwd') {
        o.ccy = (m.fwd && m.fwd.ccy) || m.ccy; o.rule = 'fwd'; o.px1 = p.px * (1 + fxm(o.ccy)) / (1 + fxm(m.ccy));
      } else if (m.instrument === 'private') {
        o.rule = 'unlisted';
        if (kase === 'all') { o.r = num(sc.eu) || 0; o.est = true; o.px1 = p.px * (1 + o.r); }
      } else if (m.instrument !== 'mmf') {
        var deal = h.deal || null, brk = deal ? num(deal.breakPx) : null, from = p.px;
        o.ccy = h.riskCcy || m.ccy;
        if (deal && (deal.status === 'closing' || kase === 'hold')) o.rule = deal.status === 'closing' ? 'closing' : 'deal';
        else {
          var mv = stressMove(cfg, sc, h.factor);
          if (deal && brk !== null) from = p.q >= 0 ? Math.min(p.px, brk) : p.px;
          o.rule = deal ? 'break' : h.factor ? 'factor' : 'market';
          o.r = mv.r; o.est = mv.est || !h.factor;
          o.px1 = from * (1 + mv.r) * (1 + fxm(o.ccy)) / (1 + fxm(m.ccy));
        }
      }
      out.pos[sec] = o;
    });
    if (kase === 'all') Object.keys(out.pos).forEach(function (sec) {
      var par = (H[sec] || {}).parity, q = par && out.pos[par.sec];
      if (!q) return;
      var a = M.meta[sec], b = M.meta[par.sec];
      out.pos[sec].px1 = q.px1 * b.k * V.pos[par.sec].fx * (1 + fxm(b.ccy)) * (num(par.ratio) || 1) / (a.k * V.pos[sec].fx * (1 + fxm(a.ccy)));
      out.pos[sec].rule = 'parity';
    });
    // each holding's PnL in the base currency; a swap has no currency effect on its notional, only on its PnL
    var chg = 0;
    Object.keys(out.pos).forEach(function (sec) {
      var o = out.pos[sec], p = V.pos[sec], m = M.meta[sec], fx1 = p.fx * (1 + fxm(m.ccy)), dpx = (o.px1 - p.px) * p.q * m.k * fx1;
      o.fx = fxm(o.ccy);
      if (m.instrument === 'swap') { o.pnl = dpx; out.swap += dpx; out.fxBal += p.mvL * p.fx * fxm(m.ccy); }
      else o.pnl = dpx + p.mvL * p.fx * fxm(m.ccy);
      if (o.est && Math.abs(o.pnl) >= 0.5) out.est = true;
      chg += o.pnl;
    });
    Object.keys(V.bucket).forEach(function (k) { var b = V.bucket[k]; out.fxBal += b.v * fxm(b.ccy); });
    out.pnl = chg + out.fxBal; out.nav1 = V.nav + out.pnl; out.pct = V.nav ? out.pnl / V.nav : null;
    return out;
  }

  // =====================================================================================
  // profit and loss between two days, gross and net of fund costs
  function pnl(M, a, b, B, liveB, cache) {
    var Va = valuation(M, a, B, false, cache), Vb = valuation(M, b, B, liveB, cache);
    var L = applyFlows(cloneState(Va.st), M.flows, a, b);
    var R = { a: a, b: b, live: !!liveB, Va: Va, Vb: Vb, pos: {}, buckets: {}, costs: {}, est: {}, income: {}, lines: {} };
    var fxCache = {};
    function fxv(ccy, n) { var k = ccy + n; if (!(k in fxCache)) { var f = fxAt(M, ccy, n, B, false); fxCache[k] = f ? f.fx : 0; } return fxCache[k]; }
    function P(sec) { return R.pos[sec] = R.pos[sec] || { sec: sec, flow: 0, flowL: 0, div: 0, comm: 0, fees: 0, brk: 0, pnl: 0, mvA: 0, mvB: 0, price: 0, fxEff: 0 }; }
    var bflow = {}, capital = 0, capFlows = [], fxconv = 0, other = 0, divUn = 0, comm = 0, fees = 0, commEst = 0;
    M.flows.forEach(function (f) {
      if (f.n <= a || f.n > b) return;
      var v = f.amt * fxv(f.ccy, f.n);
      bflow[f.b] = (bflow[f.b] || 0) + v;
      switch (f.cat) {
        case 'principal': P(f.sec).flow += v; P(f.sec).flowL += f.amt; break;
        case 'dividend': case 'withholding_tax': if (f.sec) P(f.sec).div += v; else divUn += v; break;
        case 'commission': P(f.sec).comm -= v; comm -= v; if (f.est) commEst -= v; break;
        case 'fees': P(f.sec).fees -= v; fees -= v; break;
        case 'subscription': case 'redemption': capital += v; capFlows.push([f.n, v]); break;
        case 'fx_conversion': fxconv += v; break;
        case 'swap_settlement': break;
        case 'transfer': case 'other': case 'opening': other += v; break;
        default: break; // accrual categories are recognised through the daily build
      }
    });
    // positions
    var secs = {};
    Object.keys(Va.pos).concat(Object.keys(Vb.pos)).concat(Object.keys(R.pos)).forEach(function (s) { secs[s] = 1; });
    var trading = 0, breaks = 0;
    Object.keys(secs).forEach(function (sec) {
      var p = P(sec), m = M.meta[sec], pa = Va.pos[sec], pb = Vb.pos[sec];
      p.mvA = pa ? pa.mv : 0; p.mvB = pb ? pb.mv : 0;
      var qL = L.q[sec] || 0, qB = Vb.st.q[sec] || 0;
      if (Math.abs(qB - qL) > 1e-6 && pb) p.brk = (qB - qL) * pb.px * m.k * pb.fx;
      else if (Math.abs(qB - qL) > 1e-6) { var pr = priceAt(M, sec, b, B, liveB), fx = fxAt(M, m.ccy, b, B, liveB); if (pr && fx) p.brk = (qB - qL) * pr.px * m.k * fx.fx; }
      p.pnl = p.mvB - p.mvA + p.flow + p.div - p.brk;
      p.net = p.pnl - p.comm - p.fees;
      // attribution: the price move in local currency at the closing rate; FX is what remains after price and dividends
      var fxEnd = pb ? pb.fx : null;
      if (!fxEnd) { var fe = fxAt(M, m.ccy, b, B, liveB); fxEnd = fe ? fe.fx : 1; }
      var brkL = fxEnd ? p.brk / fxEnd : 0;
      p.priceL = (pb ? pb.mvL : 0) - (pa ? pa.mvL : 0) + p.flowL - brkL;
      p.price = p.priceL * fxEnd;
      p.fxEff = p.pnl - p.div - p.price;
      // FX forwards: the whole move is currency
      if (m.instrument === 'fxfwd') { p.fxEff = p.pnl - p.div; p.price = 0; p.priceL = 0; p.est = !!((pb && pb.pxSrc === 'fwdest') || (pa && pa.pxSrc === 'fwdest')); }
      // unlisted holdings: the accrued dividend inside the mark is income, shown with dividends
      if (m.instrument === 'private' && m.accrual) {
        var iss = num(m.accrual.issuePrice) || (priceAt(M, sec, b, B, false) || {}).cost;
        var acA = pa ? pa.q * accruedPerUnit(m.accrual, iss, a) : 0, acB = pb ? pb.q * accruedPerUnit(m.accrual, iss, b) : 0;
        var acc = (acB - acA) * m.k * fxEnd;
        p.accrued = acc; p.price -= acc; p.div += acc;
      }
      trading += p.pnl; breaks += p.brk;
    });
    // balances: FX revaluation and differences against the statement
    var fxBal = 0;
    var keys = {};
    Object.keys(Va.st.b).concat(Object.keys(L.b)).concat(Object.keys(Vb.st.b)).forEach(function (k) { keys[k] = 1; });
    Object.keys(keys).forEach(function (k) {
      var ccy = k.split(':')[1], BA = Va.st.b[k] || 0, BL = L.b[k] || 0, BB = Vb.st.b[k] || 0;
      var fa = fxAt(M, ccy, a, B, false), fb = fxAt(M, ccy, b, B, liveB);
      var xa = fa ? fa.fx : 0, xb = fb ? fb.fx : 0;
      var reval = BL * xb - BA * xa - (bflow[k] || 0), brk = (BB - BL) * xb;
      R.buckets[k] = { ccy: ccy, kind: k.split(':')[0], A: BA, L: BL, B: BB, reval: reval, brk: brk };
      fxBal += reval; breaks += brk;
    });
    // fund costs and income recognised through the daily build
    var income = 0, costs = 0, estAmt = 0;
    ACC_CATS.forEach(function (k) {
      var d = cum(M, M.daily ? M.daily.R[k] : [], b) - cum(M, M.daily ? M.daily.R[k] : [], a);
      var e = cum(M, M.daily ? M.daily.E[k] : [], b) - cum(M, M.daily ? M.daily.E[k] : [], a);
      if (INCOME_CATS[k]) { R.income[k] = d; income += d; }
      else { R.costs[k] = -d; costs += -d; }
      R.est[k] = Math.abs(e) > 0.005 ? e : 0;
      estAmt += Math.abs(R.est[k]);
    });
    R.costs.commission = comm; R.costs.fees = fees; costs += comm + fees;
    R.est.commission = commEst;
    R.lines = { trading: trading, fxBalances: fxBal, fxConversions: fxconv, dividendsUnallocated: divUn, income: income };
    R.gross = trading + fxBal + fxconv + divUn + income;
    var ap = 0, af = 0, ad = 0;
    Object.keys(R.pos).forEach(function (s2) { ap += R.pos[s2].price; af += R.pos[s2].fxEff; ad += R.pos[s2].div; });
    R.attr = { price: ap, fxPos: af, div: ad + divUn, fxBal: fxBal + fxconv, credit: R.income.credit_interest || 0, rebate: R.income.short_rebate || 0, mmf: R.income.mmf_income || 0, unitemised: 0 };
    R.totalCosts = costs;
    R.net = R.gross - costs;
    R.capital = capital; R.other = other; R.breaks = breaks;
    R.dNav = Vb.nav - Va.nav;
    R.residual = R.dNav - (R.net + capital + other + breaks);
    // returns: NAV per unit for net; gross adds the cost drag on a Modified Dietz base
    var T = Math.max(1, b - a), denom = Va.nav;
    capFlows.forEach(function (cf) { denom += cf[1] * (b - cf[0]) / T; });
    R.denom = denom;
    if (Va.navpu && Vb.navpu) R.netRet = Vb.navpu / Va.navpu - 1;
    else R.netRet = denom > 0 ? R.net / denom : null;
    R.costDrag = denom > 0 ? costs / denom : null;
    R.grossRet = R.netRet !== null && R.costDrag !== null ? R.netRet + R.costDrag : null;
    R.estimated = estAmt;
    return R;
  }

  // =====================================================================================
  // report for one valuation day
  function periods(M, vN, live) {
    var inc = M.incN, out = [];
    function add(key, label, a) {
      if (a === null || inc === null) return out.push({ key: key, label: label, a: null });
      a = Math.max(a, inc);
      out.push({ key: key, label: label, a: a < vN ? a : null });
    }
    add('day', 'Day', prevBiz(vN));
    add('mtd', 'MTD', monthEndBefore(vN));
    add('qtd', 'QTD', quarterEndBefore(vN));
    add('ytd', 'YTD', yearEndBefore(vN));
    add('itd', 'ITD', inc);
    return out;
  }

  // =====================================================================================
  // history before the Cantor book: official periods (administrator accounts) and an estimated bridge to the book start
  var ATTR_KEYS = ['price', 'fxPos', 'div', 'fxBal', 'credit', 'rebate', 'mmf', 'unitemised'];
  var LINE_KEYS = ['trading', 'fxBalances', 'fxConversions', 'dividendsUnallocated', 'income'];
  function resolveHistory(M, B, cache) {
    var out = [], prev = null, startPU = num(M.fund.navPerUnitStart) || 100;
    M.historyRaw.forEach(function (h) {
      var x = { key: h.key || h.from, label: h.label || (h.from + ' to ' + h.to), source: h.source || '', note: h.note || '', fromN: dn(h.from), toN: dn(h.to),
        official: !!h.official && !h.bridge, bridge: !!h.bridge, costs: {}, income: {}, est: {}, lines: {}, attr: {}, pos: {},
        capital: num(h.capital) || 0, other: num(h.other) || 0, breaks: 0, residual: 0, detail: h.detail || null, mmfAvg: num(h.mmfAvg) };
      LINE_KEYS.forEach(function (k) { x.lines[k] = 0; });
      ATTR_KEYS.forEach(function (k) { x.attr[k] = 0; });
      x.navStart = prev ? prev.navEnd : num(h.navStart);
      x.unitsStart = prev ? prev.unitsEnd : num(h.unitsStart);
      if (!isNum(x.navStart)) return;
      // gross PnL by position before the book start: administrator figures or estimates from the trading journal
      var posSum = 0, divSum = 0;
      (h.positions || []).forEach(function (p) {
        var sec = secName(p || {}), g = num(p && p.gross), d = num(p && p.div) || 0;
        if (!sec || !isNum(g)) return;
        var q = x.pos[sec] = x.pos[sec] || { sec: sec, pnl: 0, net: 0, div: 0, price: 0, fxEff: 0, comm: 0, fees: 0, brk: 0, flow: 0, mvA: 0, mvB: 0, hist: true, notes: [] };
        q.pnl += g; q.net += g; q.div += d; q.price += g - d;
        if (p.estimate || (h.bridge && p.estimate !== false)) q.est = true;
        if (p.note) q.notes.push(p.note);
        posSum += g; divSum += d;
      });
      x.posSum = posSum;
      if (x.bridge) {
        if (M.bookN === null || x.toN !== M.bookN || !M.daily) return;
        var V = valuation(M, M.bookN, B, false, cache);
        x.navEnd = V.nav; x.unitsEnd = V.units;
        // fund costs: the administrator's figures when given, else the expense schedule accrued to the book start
        var given = !!h.costs && typeof h.costs === 'object';
        if (given) Object.keys(h.costs).forEach(function (k) { var v = num(h.costs[k]); if (isNum(v) && Math.abs(v) > 0.005) x.costs[k] = v; });
        else EXP_CATS.forEach(function (k) { var c = -(M.daily.openExp[k] || 0); if (Math.abs(c) > 0.005) { x.costs[k] = c; x.est[k] = c; } });
        var known = h.known || {};
        Object.keys(INCOME_CATS).forEach(function (k) { if (isNum(num(known[k]))) x.income[k] = num(known[k]); });
        x.lines.fxBalances = num((h.lines || {}).fxBalances) || 0;
        x.totalCosts = Object.keys(x.costs).reduce(function (s, k) { return s + x.costs[k]; }, 0);
        x.net = x.navEnd - x.navStart - x.capital - x.other;
        x.gross = x.net + x.totalCosts;
        x.lines.income = Object.keys(x.income).reduce(function (s, k) { return s + x.income[k]; }, 0);
        x.lines.trading = x.gross - x.lines.income - x.lines.fxBalances;
        x.attr.mmf = x.income.mmf_income || 0; x.attr.credit = x.income.credit_interest || 0; x.attr.rebate = x.income.short_rebate || 0;
        x.attr.div = divSum; x.attr.price = posSum - divSum; x.attr.fxBal = x.lines.fxBalances;
        x.attr.unitemised = x.gross - posSum - x.lines.income - x.lines.fxBalances;
        // a residual the manager has identified as costs (for example launch costs charged to the fund) moves from gross to fund costs
        var rc = h.residualCost;
        if (rc && Math.abs(x.attr.unitemised) > 0.005) {
          var cat = String(rc.category || 'launch_costs'), amt = -x.attr.unitemised;
          x.costs[cat] = (x.costs[cat] || 0) + amt; x.est[cat] = (x.est[cat] || 0) + amt;
          x.totalCosts += amt; x.gross += amt; x.lines.trading += amt; x.attr.unitemised = 0;
          x.residualCost = { category: cat, amount: amt, label: rc.label || '' };
        }
        x.adjusted = !!h.adjusted;
        x.estimated = given ? Math.abs(x.attr.unitemised) : x.totalCosts + Math.abs(x.gross);
        x.estTrading = !given;
      } else {
        x.navEnd = num(h.navEnd); x.unitsEnd = num(h.unitsEnd);
        if (!isNum(x.navEnd)) return;
        Object.keys(h.costs || {}).forEach(function (k) { var v = num(h.costs[k]); if (isNum(v)) x.costs[k] = v; });
        Object.keys(h.income || {}).forEach(function (k) { var v = num(h.income[k]); if (isNum(v)) x.income[k] = v; });
        Object.keys(h.lines || {}).forEach(function (k) { var v = num(h.lines[k]); if (isNum(v)) x.lines[k] = v; });
        Object.keys(h.attr || {}).forEach(function (k) { var v = num(h.attr[k]); if (isNum(v)) x.attr[k] = v; });
        x.lines.income = Object.keys(x.income).reduce(function (s, k) { return s + x.income[k]; }, 0);
        x.totalCosts = Object.keys(x.costs).reduce(function (s, k) { return s + x.costs[k]; }, 0);
        x.gross = x.lines.trading + x.lines.fxBalances + x.lines.fxConversions + x.lines.dividendsUnallocated + x.lines.income;
        x.net = x.gross - x.totalCosts;
        x.residual = x.navEnd - x.navStart - x.capital - x.other - x.net;
        x.estimated = 0;
        if ((h.positions || []).length) {
          var fxp = num((h.attr || {}).fxPos) || 0;
          x.attr.fxPos = fxp; x.attr.price = posSum - divSum - fxp; x.attr.div = divSum + x.lines.dividendsUnallocated;
          x.attr.fxBal = x.lines.fxBalances + x.lines.fxConversions;
          x.attr.credit = x.income.credit_interest || 0; x.attr.rebate = x.income.short_rebate || 0; x.attr.mmf = x.income.mmf_income || 0;
          x.attr.unitemised = x.gross - posSum - x.lines.fxBalances - x.lines.fxConversions - x.lines.dividendsUnallocated - x.lines.income;
        }
      }
      x.dNav = x.navEnd - x.navStart;
      var puA = x.unitsStart > 0 ? x.navStart / x.unitsStart : startPU, puB = x.unitsEnd > 0 ? x.navEnd / x.unitsEnd : null;
      x.navpuStart = puA; x.navpuEnd = puB;
      x.denom = x.navStart + x.capital;
      x.netRet = puA && puB ? puB / puA - 1 : (x.denom > 0 ? x.net / x.denom : null);
      x.costDrag = x.denom > 0 ? x.totalCosts / x.denom : null;
      x.grossRet = x.netRet !== null && x.costDrag !== null ? x.netRet + x.costDrag : null;
      x.days = Math.max(1, x.toN - x.fromN);
      out.push(x); prev = x;
    });
    M.hist = out;
    return out;
  }
  function histFrom(M, a) {
    var H = M.hist || [], i = -1;
    for (var j = 0; j < H.length; j++) if (H[j].fromN === a) { i = j; break; }
    if (i < 0 || M.bookN === null) return null;
    var hs = H.slice(i);
    for (var k = 1; k < hs.length; k++) if (hs[k].fromN !== hs[k - 1].toN) return null;
    return hs.length && hs[hs.length - 1].toN === M.bookN ? hs : null;
  }
  // a period that starts before the Cantor book: history periods chained with the itemised PnL from the book start
  function composite(M, a, b, B, live, cache) {
    var hs = histFrom(M, a);
    if (!hs) return null;
    var r = pnl(M, M.bookN, b, B, live && b !== M.bookN, cache), parts = hs.concat([r]);
    var pos = {};
    Object.keys(r.pos).forEach(function (k) { pos[k] = Object.assign({}, r.pos[k]); });
    hs.forEach(function (h) {
      Object.keys(h.pos).forEach(function (k) {
        var p = h.pos[k], q = pos[k] = pos[k] || { sec: k, pnl: 0, net: 0, div: 0, price: 0, fxEff: 0, comm: 0, fees: 0, brk: 0, flow: 0, mvA: 0, mvB: 0 };
        q.pnl += p.pnl; q.net = (q.net || 0) + p.pnl; q.div += p.div; q.price += p.price; q.histPnl = (q.histPnl || 0) + p.pnl;
        if (p.est) q.est = true;
      });
    });
    var C = { a: a, b: b, live: r.live, composite: true, hist: hs, itemised: r, pos: pos, buckets: r.buckets, Va: r.Va, Vb: r.Vb,
      costs: {}, income: {}, est: {}, lines: {}, attr: {} };
    parts.forEach(function (p) {
      ['costs', 'income', 'est', 'lines', 'attr'].forEach(function (g) { Object.keys(p[g] || {}).forEach(function (k) { C[g][k] = (C[g][k] || 0) + (p[g][k] || 0); }); });
    });
    ['gross', 'net', 'totalCosts', 'capital', 'other', 'breaks', 'residual', 'estimated'].forEach(function (k) { C[k] = parts.reduce(function (s, p) { return s + (p[k] || 0); }, 0); });
    C.histGross = hs.reduce(function (s, h) { return s + h.gross; }, 0);
    C.histUnexplained = hs.reduce(function (s, h) { return s + (h.attr.unitemised || 0); }, 0);
    C.histNet = hs.reduce(function (s, h) { return s + h.net; }, 0);
    C.estTrading = hs.some(function (h) { return h.estTrading; });
    C.dNav = r.Vb.nav - hs[0].navStart;
    var ng = 1, gg = 1, ok = true, wd = 0, dd = 0;
    parts.forEach(function (p) {
      var d = p === r ? Math.max(1, r.b - r.a) : p.days;
      if (p === r && r.b === r.a) return;
      if (p.netRet === null || p.grossRet === null) ok = false; else { ng *= 1 + p.netRet; gg *= 1 + p.grossRet; }
      if (p.denom > 0) { wd += p.denom * d; dd += d; }
    });
    C.netRet = ok ? ng - 1 : null; C.grossRet = ok ? gg - 1 : null;
    C.costDrag = ok ? C.grossRet - C.netRet : null;
    C.denom = dd ? wd / dd : r.denom;
    return C;
  }

  function report(M, B, opt) {
    opt = opt || {};
    var live = !!opt.live, vN = opt.vN;
    if (M.incN === null) return null;
    var endN = Math.max(vN, todayN(opt.now));
    if (!M.daily || M.daily.n1 < endN || opt.rebuild) buildDaily(M, B, endN);
    var cache = {};
    resolveHistory(M, B, cache);
    var bookN = M.bookN !== null ? M.bookN : M.incN;
    var V = valuation(M, vN, B, live, cache);
    var P = periods(M, vN, live).map(function (p) {
      if (p.a === null) p.r = null;
      else if (M.bookN !== null && p.a < M.bookN) { p.r = vN >= M.bookN ? composite(M, p.a, vN, B, live, cache) : null; if (!p.r) p.a = null; }
      else p.r = pnl(M, p.a, vN, B, live, cache);
      return p;
    });
    // balance sheet comparatives
    var cols = [{ key: 'cur', label: live ? 'Live' : 'Current', n: vN, V: V }];
    P.forEach(function (p) {
      if (p.a === null || p.key === 'ytd' || p.key === 'itd' || p.a < bookN) return;
      if (cols.some(function (c) { return c.n === p.a; })) return;
      cols.push({ key: p.key, label: p.key === 'day' ? 'Prior day' : p.key === 'mtd' ? 'Month end' : 'Quarter end', n: p.a, V: valuation(M, p.a, B, false, cache) });
    });
    if (bookN < vN && !cols.some(function (c) { return c.n === bookN; })) cols.push({ key: 'inc', label: M.bookN !== null ? 'Book start' : 'Inception', n: bookN, V: valuation(M, bookN, B, false, cache) });
    // NAV series: history points, then business days from the book start
    var series = [], prev = null, gi = 1;
    if (M.bookN !== null && M.hist && M.hist.length && M.hist[M.hist.length - 1].toN === M.bookN) {
      var h0 = M.hist[0];
      series.push({ n: h0.fromN, nav: h0.navStart, navpu: h0.navpuStart, gross: 0, net: 0, costs: 0, grossIdx: 1, hist: true });
      M.hist.forEach(function (h, i) {
        gi *= 1 + (h.grossRet || 0);
        if (i < M.hist.length - 1) series.push({ n: h.toN, nav: h.navEnd, navpu: h.navpuEnd, gross: h.gross, net: h.net, costs: h.totalCosts, grossIdx: gi, hist: true, estimate: h.bridge });
      });
    }
    var g0 = gi;
    for (var n = bookN; n <= vN; n++) {
      if (!isBiz(n) && n !== bookN && n !== vN) continue;
      var isLive = live && n === vN;
      var Vn = valuation(M, n, B, isLive, cache);
      var pt = { n: n, nav: Vn.nav, navpu: Vn.navpu, gross: 0, net: 0, costs: 0 };
      if (prev) { var r = pnl(M, prev.n, n, B, isLive, cache); pt.gross = r.gross; pt.net = r.net; pt.costs = r.totalCosts; pt.denom = r.denom; }
      if (n === bookN && M.bookN !== null) pt.estimate = M.hist && M.hist.some(function (h) { return h.bridge; });
      series.push(pt); prev = pt;
    }
    gi = g0;
    var ni = 1, first = true;
    series.forEach(function (pt, i) {
      if (pt.hist) { pt.netIdx = pt.navpu && series[0].navpu ? pt.navpu / series[0].navpu : 1; return; }
      if (!first && pt.denom > 0) gi *= 1 + pt.gross / pt.denom;
      first = false;
      pt.grossIdx = gi; pt.netIdx = pt.navpu && series[0].navpu ? pt.navpu / series[0].navpu : (i > 0 && pt.denom > 0 ? (ni *= 1 + pt.net / pt.denom) : ni);
    });
    return { M: M, vN: vN, live: live, V: V, periods: P, cols: cols, series: series, hist: M.hist || [], bookN: M.bookN, recon: recon(M, B, vN, cache) };
  }

  // reconciliation of the ledger (the book start statement, then trades and activity) with the latest Cantor statement
  function recon(M, B, vN, cache) {
    var S = lastStatement(M, vN);
    if (!S) return null;
    var base = bookStatement(M, S.n);
    var L = stateAt(M, S.n, true), out = { S: S, base: base, pos: [], cash: [], ok: true };
    var secs = {};
    S.positions.forEach(function (p) { secs[p.sec] = 1; });
    Object.keys(L.q).forEach(function (s) { if (Math.abs(L.q[s]) > 1e-9 && !(M.meta[s] && (M.meta[s].instrument === 'private' || M.meta[s].instrument === 'fxfwd'))) secs[s] = 1; });
    Object.keys(secs).sort().forEach(function (sec) {
      var qs = 0; S.positions.forEach(function (p) { if (p.sec === sec) qs += p.qty; });
      var ql = L.q[sec] || 0, d = qs - ql;
      var row = { sec: sec, stmt: qs, ledger: ql, diff: d, ok: Math.abs(d) < 1e-6 };
      var sp = S.positions.filter(function (p) { return p.sec === sec; })[0];
      var h = B && B.hist ? lastLE(B.hist[sec], S.n) : null;
      if (h && M.meta[sec] && M.meta[sec].native) { var cp = priceAt(M, sec, S.n, { hist: (function () { var o = {}; o[sec] = [h]; return o; })(), histFx: B.histFx }, false); h = cp && cp.src === 'bbg' ? [h[0], cp.px] : null; }
      if (sp && sp.price && h && h[0] === S.n && M.meta[sec].instrument !== 'mmf') { row.cantorPx = sp.price; row.bbgPx = h[1]; row.pxDiff = sp.price / h[1] - 1; row.pxOk = Math.abs(row.pxDiff) < 0.005; }
      if (!row.ok) out.ok = false;
      out.pos.push(row);
    });
    var keys = {};
    Object.keys(S.buckets).concat(Object.keys(L.b)).forEach(function (k) { if (k.indexOf('fund:') !== 0) keys[k] = 1; });
    Object.keys(keys).sort().forEach(function (k) {
      var s = S.buckets[k] || 0, l = L.b[k] || 0, d = s - l;
      var row = { key: k, ccy: k.split(':')[1], kind: k.split(':')[0], stmt: s, ledger: l, diff: d, ok: Math.abs(d) < 1 };
      if (!row.ok) out.ok = false;
      out.cash.push(row);
    });
    var V = valuation(M, S.n, B, false, cache);
    out.navEx = V.navEx - V.fundBal - V.privateMV - V.fwdMV; out.equity = S.equity; out.equityDiff = isNum(S.equity) ? out.navEx - S.equity : null;
    return out;
  }

  return {
    dn: dn, iso: iso, parts: parts, isBiz: isBiz, prevBiz: prevBiz, bizOnOrBefore: bizOnOrBefore, monthEndBefore: monthEndBefore,
    quarterEndBefore: quarterEndBefore, yearEndBefore: yearEndBefore, todayN: todayN, monthKey: monthKey,
    unit: unit, fxTicker: fxTicker, fxFromQuote: fxFromQuote, secName: secName, tickerOf: tickerOf, normType: normType, num: num,
    prepare: prepare, fwdPrice: fwdPrice, buildDaily: buildDaily, valuation: valuation, avgBalance: avgBalance, adminBreaks: adminBreaks, launchUnamortised: launchUnamortised, pnl: pnl, stress: stress, stressMove: stressMove, report: report, priceAt: priceAt, accruedPerUnit: accruedPerUnit, fxAt: fxAt, rateAt: rateAt,
    stateAt: stateAt, lastStatement: lastStatement, LABELS: LABELS, ACC_CATS: ACC_CATS, FIN_CATS: FIN_CATS, EXP_CATS: EXP_CATS, POSTED_CATS: POSTED_CATS, INCOME_CATS: INCOME_CATS, EXCH: EXCH
  };
})();
if (typeof module !== 'undefined') module.exports = SFE;
