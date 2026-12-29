(function () {
  'use strict';
  var E = SFE;
  var $ = function (id) { return document.getElementById(id); };
  var PREF_KEY = 'sargasso-fund-dashboard.v1';
  var prefs = { val: 'auto', mode: 'gross', bbgWant: false, every: 60, showClosed: true, attrP: 'mtd', attrBy: 'source', pbpUnit: 'usd', stSc: '', stCase: 'break' };
  try { var sp = JSON.parse(localStorage.getItem(PREF_KEY) || 'null'); if (sp && typeof sp === 'object') Object.keys(prefs).forEach(function (k) { if (sp[k] !== undefined) prefs[k] = sp[k]; }); } catch (e) {}
  if ([60, 120, 300].indexOf(prefs.every) < 0) prefs.every = 60;
  if (prefs.mode !== 'gross' && prefs.mode !== 'net') prefs.mode = 'gross';
  if (['day', 'mtd', 'qtd', 'ytd', 'itd'].indexOf(prefs.attrP) < 0) prefs.attrP = 'mtd';
  if (['source', 'strategy', 'trade'].indexOf(prefs.attrBy) < 0) prefs.attrBy = 'source';
  if (prefs.pbpUnit !== 'pct') prefs.pbpUnit = 'usd';
  if (['hold', 'break', 'all'].indexOf(prefs.stCase) < 0) prefs.stCase = 'break';
  function savePrefs() { try { localStorage.setItem(PREF_KEY, JSON.stringify(prefs)); } catch (e) {} }

  var S = { db: undefined, user: null, canEdit: false, isOwner: false, downloads: null,
    raw: { fund: null, rates: null, book: null, expenses: null, history: null, stress: null, trades: [], cash: [], statements: [], marks: [], sync: null, admin: [] },
    got: {}, example: false, M: null, rep: null, vN: null, live: false, dbError: null, loadTimedOut: false };
  // Bloomberg values live in memory for this view only; nothing from Bloomberg is written to the database.
  var B = { live: {}, liveFx: {}, hist: {}, histFx: {}, histRate: {} };
  var BBG = { server: 'host:bloomberg', mcp: null, perms: null, state: 'checking', tools: [], on: false, starting: false, liveAt: null, stale: false,
    histAt: null, histKey: '', histBusy: false, unsub: null, secsKey: '', log: [], errors: {}, version: null, msg: '', msgErr: false, fxMap: {} };
  var IN_APP = /Electron|Claude\//i.test(navigator.userAgent || '');

  // ---------------------------------------------------------------- formatting
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function dLong(n) { var p = E.parts(n); return p.d + ' ' + MON[p.m - 1] + ' ' + p.y; }
  function dShort(n) { var p = E.parts(n); return p.d + ' ' + MON[p.m - 1]; }
  function clock(ms) { var t = new Date(ms); return String(t.getHours()).padStart(2, '0') + ':' + String(t.getMinutes()).padStart(2, '0') + ':' + String(t.getSeconds()).padStart(2, '0'); }
  function stamp(isoStr) { var t = new Date(isoStr); if (isNaN(t.getTime())) return esc(isoStr || ''); return t.getDate() + ' ' + MON[t.getMonth()] + ' ' + t.getFullYear() + ', ' + String(t.getHours()).padStart(2, '0') + ':' + String(t.getMinutes()).padStart(2, '0'); }
  function grp(x, dp) { return Math.abs(x).toLocaleString('en-US', { minimumFractionDigits: dp || 0, maximumFractionDigits: dp || 0 }); }
  function money(v, signed) {
    if (!isNum(v)) return '<span class="fnt">n/a</span>';
    if (Math.abs(v) < 0.5) return '-';
    return (v < 0 ? '-' : signed ? '+' : '') + '$' + grp(v);
  }
  function moneyPlain(v) { return isNum(v) ? (v < 0 ? '-' : '') + '$' + grp(v) : 'n/a'; }
  function moneyC(v, signed) {
    if (!isNum(v)) return 'n/a';
    var a = Math.abs(v), s = v < 0 ? '-' : signed && a >= 0.5 ? '+' : '', t;
    if (a >= 1e9) t = (a / 1e9).toFixed(2) + 'bn';
    else if (a >= 1e6) t = (a / 1e6).toFixed(2) + 'm';
    else if (a >= 1e5) t = (a / 1e3).toFixed(0) + 'k';
    else if (a >= 1e4) t = (a / 1e3).toFixed(1) + 'k';
    else t = grp(a);
    return s + '$' + t;
  }
  function pct(v, signed, dp) {
    if (!isNum(v)) return '<span class="fnt">n/a</span>';
    dp = dp == null ? 2 : dp;
    var t = (v * 100).toFixed(dp);
    if (Number(t) === 0) t = (0).toFixed(dp);
    return (signed && Number(t) > 0 ? '+' : '') + t + '%';
  }
  function cls(v) { return isNum(v) && Math.abs(v) >= 0.5 ? (v > 0 ? 'pos' : 'neg') : ''; }
  function clsP(v) { return isNum(v) && Math.abs(v) >= 0.000005 ? (v > 0 ? 'pos' : 'neg') : ''; }
  function qty(v) { if (!isNum(v)) return ''; var d = Math.abs(v % 1) > 1e-9 ? 2 : 0; return (v < 0 ? '-' : '') + grp(v, d); }
  function price(v) { if (!isNum(v)) return '<span class="fnt">n/a</span>'; var a = Math.abs(v), dp = a >= 1000 ? 2 : a >= 10 ? 2 : 4; return v.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp }); }
  function eMark(x) { return x ? '<sup class="e" title="Includes estimates">e</sup>' : ''; }
  var SRC_LABEL = { live: 'LIVE', cantor: 'CANTOR', bbg: 'BBG', trade: 'TRADE', later: 'LATER', setting: 'SETTING', mark: 'COST', accrued: 'COST + ACCRUED', velocity: 'MARK', fwdest: 'SPOT', base: '' };

  // ---------------------------------------------------------------- runtime capabilities
  var C = window.claude;
  function use(n) { try { return C && typeof C.use === 'function' ? Promise.resolve(C.use(n)).catch(function () { return null; }) : Promise.resolve(null); } catch (e) { return Promise.resolve(null); } }

  // ---------------------------------------------------------------- data from the fund database
  var COLLS = ['config', 'trades', 'cash', 'statements', 'marks', 'sync', 'admin'];
  function startDb() {
    use('db').then(function (db) {
      S.db = db || null;
      if (!db) { schedule(); return; }
      COLLS.forEach(function (name) {
        try {
          db.collection(name).limit(1000).onSnapshot(function (snap) {
            var docs = snap.docs.filter(function (d) { return d.exists; }).map(function (d) { var o = Object.assign({}, d.data()); o._id = d.id; return o; });
            if (name === 'config') {
              var by = {}; docs.forEach(function (d) { by[d._id] = d; });
              S.raw.fund = by.fund || null; S.raw.rates = by.rates || null; S.raw.book = by.book || null; S.raw.expenses = by.expenses || null; S.raw.history = by.history || null; S.raw.stress = by.stress || null;
            } else if (name === 'sync') {
              S.raw.sync = docs.filter(function (d) { return d._id === 'last'; })[0] || null;
            } else S.raw[name] = docs;
            S.got[name] = true; schedule(true);
          }, function (e) { S.got[name] = true; S.dbError = (e && e.code) || 'error'; schedule(true); });
        } catch (e) { S.got[name] = true; S.dbError = 'error'; }
      });
      setTimeout(function () { S.loadTimedOut = true; schedule(true); }, 9000);
    });
    use('user').then(function (u) {
      S.user = u;
      if (!u) return;
      Promise.resolve(u.canEdit ? u.canEdit() : false).then(function (v) { S.canEdit = !!v; schedule(true); }).catch(function () {});
      Promise.resolve(u.isOwner ? u.isOwner() : false).then(function (v) { S.isOwner = !!v; schedule(true); }).catch(function () {});
    });
    use('downloads').then(function (d) { S.downloads = d; });
  }
  function loaded() { return S.db === null || S.loadTimedOut || COLLS.every(function (c) { return S.got[c]; }); }
  function hasData(raw) { return !!(raw.trades.length || raw.cash.length || raw.statements.length); }
  function currentRaw() { return S.example ? EX.raw() : S.raw; }

  var timer = null, settingsDirty = true;
  function schedule(cfgChanged) { if (cfgChanged) settingsDirty = true; if (timer) return; timer = setTimeout(function () { timer = null; render(); }, 120); }

  // ---------------------------------------------------------------- valuation choice
  function valOptions(M) {
    var o = [];
    if (BBG.on && (Object.keys(B.live).length || !openSecs(M).length)) o.push({ v: 'live', label: 'Live, Bloomberg prices' });
    var st = M.statements.slice().reverse();
    var tN = E.todayN();
    if (!st.length || st[0].n < E.bizOnOrBefore(tN)) o.push({ v: 'today', label: 'Today, ' + dShort(tN) + ', last known prices' });
    st.forEach(function (s) { o.push({ v: s.date, label: 'Cantor close ' + dLong(s.n) }); });
    return o;
  }
  function pickVal(M, opts) {
    var want = prefs.val;
    if (want !== 'auto' && opts.some(function (o) { return o.v === want; })) return want;
    if (opts.some(function (o) { return o.v === 'live'; })) return 'live';
    var s = opts.filter(function (o) { return /^\d{4}-/.test(o.v); })[0];
    return s ? s.v : (opts[0] ? opts[0].v : 'today');
  }

  // ---------------------------------------------------------------- render
  function render() {
    renderSources();
    var raw = currentRaw();
    var notices = [];
    if (S.example) notices.push('<div class="notice example"><b>Example data.</b> These are made-up positions and figures that show how the dashboard reads; they are not the fund\'s. <button class="btn" type="button" id="exOff" style="margin-left:8px">Back to the fund</button></div>');
    if (!S.example && !loaded()) { $('notices').innerHTML = notices.join(''); return; }
    if (!S.example && (!raw.fund || !hasData(raw))) { $('notices').innerHTML = notices.join(''); renderEmpty(raw); return; }
    var M;
    try { M = E.prepare(raw); } catch (e) { $('main').innerHTML = '<div class="notice">The fund data could not be read: ' + esc(e.message) + '</div>'; return; }
    S.M = M;
    var opts = valOptions(M), v = pickVal(M, opts);
    S.live = v === 'live';
    S.vN = S.live || v === 'today' ? E.todayN() : E.dn(v);
    var sel = $('valSel');
    sel.innerHTML = opts.map(function (o) { return '<option value="' + esc(o.v) + '"' + (o.v === v ? ' selected' : '') + '>' + esc(o.label) + '</option>'; }).join('');
    var rep;
    try { rep = E.report(M, B, { vN: S.vN, live: S.live, rebuild: true }); } catch (e) { console.error(e); $('main').innerHTML = '<div class="notice">The valuation failed: ' + esc(e.message) + '</div>'; return; }
    S.rep = rep;
    if (!rep) { renderEmpty(raw); return; }
    try { rep.adminB = E.adminBreaks(M, B, S.vN); } catch (e) { console.error(e); rep.adminB = []; }
    $('asof').innerHTML = S.live ? 'Live at ' + (BBG.liveAt ? clock(BBG.liveAt) : '') + ', ' + dLong(S.vN) : (v === 'today' ? 'Today, ' + dLong(S.vN) + ', last known prices' : 'Cantor close of ' + dLong(S.vN));
    $('hdrCcy').textContent = M.base;
    $('lede').textContent = 'Balance sheet and profit and loss, gross and net of fund costs. ' + M.base + ', since ' + dLong(M.incN) + '. Positions, cash and charges from Cantor prime brokerage' + (M.bookN !== null ? ', itemised from ' + dLong(M.bookN) : '') + '; live prices from Bloomberg.';
    // notices
    var warn = M.warnings.slice(0, 6);
    if (rep.V.missing.length) warn.unshift('Missing data for this valuation: ' + uniq(rep.V.missing).join('; ') + '.');
    if (M.daily && Object.keys(M.daily.rateGaps).length) warn.push('No benchmark rate for ' + Object.keys(M.daily.rateGaps).join(', ') + ', so interest on those balances is not estimated. Set a rate under Data and setup, or open the dashboard on the Bloomberg PC.');
    if (!M.statements.length && !S.example) warn.push('No Cantor statement has been loaded yet. Prices are the last trade prices until the first statement arrives.');
    var lastB = rep.adminB.length ? rep.adminB[rep.adminB.length - 1] : null;
    if (lastB && lastB.material) warn.unshift('The Opus NAV for ' + dLong(lastB.n) + ' differs from the Cantor-based NAV by ' + moneyPlain(lastB.other) + (lastB.explained ? ' more than the launch cost amortisation explains' : '') + '. See Official NAV: Opus against Cantor.');
    if (warn.length) notices.push('<div class="notice"><b>Check before relying on these figures.</b><ul>' + warn.map(function (w) { return '<li>' + esc(w) + '</li>'; }).join('') + '</ul></div>');
    $('notices').innerHTML = notices.join('');
    if (!$('kpis')) buildShell();
    showTab(raw);
    renderKpis(rep); renderStatements(rep); renderByPosition(rep); renderNavRecon(rep); renderAdmin(rep); renderChart(rep); renderAttribution(rep); renderPositions(rep); renderMid(rep); renderCosts(rep); renderRecon(rep); renderStress(rep, raw.stress);
    if (settingsDirty && !(document.activeElement && $('setup').contains(document.activeElement))) { renderSetup(rep); settingsDirty = false; }
    $('foot').textContent = 'Valuation engine 1.5 · ' + M.trades.length + ' trades, ' + M.events.filter(function (e) { return !e.synthetic; }).length + ' cash entries, ' + M.statements.length + ' Cantor statements';
  }
  function uniq(a) { var o = {}; return a.filter(function (x) { if (o[x]) return false; o[x] = 1; return true; }); }

  function buildShell() {
    settingsDirty = true;
    $('main').innerHTML =
      '<div class="view" id="fundV" role="tabpanel" aria-labelledby="tabFund"><section class="kpis" id="kpis" aria-label="Summary"></section>' +
      '<div class="grid2"><section class="panel" id="pnlP"></section><section class="panel" id="bsP"></section></div>' +
      '<section class="panel" id="pbpP"></section>' +
      '<section class="panel" id="navrecP"></section>' +
      '<section class="panel" id="adminP"></section>' +
      '<section class="panel" id="chartP"></section>' +
      '<section class="panel" id="attrP"></section>' +
      '<section class="panel" id="posP"></section>' +
      '<div class="grid2"><section class="panel" id="stratP"></section><section class="panel" id="cashP"></section></div>' +
      '<section class="panel" id="costP"></section>' +
      '<section class="panel" id="reconP"></section>' +
      '<details class="panel" id="setup"><summary><h2>Data and setup</h2><span class="hint">Cantor sync, Bloomberg connection, strategies, fund costs and benchmark rates</span></summary><div class="pb" id="setupBody"></div></details></div>' +
      '<div class="view" id="stressV" role="tabpanel" aria-labelledby="tabStress" hidden><section class="panel" id="stSumP"></section><section class="panel" id="stPosP"></section><section class="panel" id="stSrcP"></section></div>';
  }

  function renderEmpty(raw) {
    var cfg = !!raw.fund;
    $('tabs').hidden = true;
    $('main').innerHTML = '<div class="empty">' +
      '<h2>' + (S.db === null ? 'This view has no access to the fund database' : 'Waiting for the first Cantor sync') + '</h2>' +
      (S.db === null
        ? '<p>Open the dashboard from claude.ai or the Claude desktop app, signed in with the fund\'s account, to see the fund.</p>'
        : '<p>The dashboard values the fund from the Cantor prime brokerage records: daily statements of positions, marks and cash, every trade with its commission, and each interest, borrow and fee charge. ' + (cfg ? 'The fund settings and Cantor\'s rate card are loaded.' : 'The fund settings are not loaded yet.') + '</p>' +
          '<ol><li>Run the Cantor import in Claude.</li><li>It reads positions, activity and statements from Cantor\'s reports and writes them here.</li><li>The balance sheet, PnL, positions and costs fill in as soon as it finishes. On the Bloomberg PC, live prices take over from Cantor\'s closing marks.</li></ol>') +
      '<div class="acts"><button class="btn primary" type="button" id="exOn">Preview with example data</button></div></div>';
    $('valSel').innerHTML = '<option>No valuation yet</option>';
    $('asof').textContent = '';
  }

  // ---------------------------------------------------------------- source strip
  function renderSources() {
    var raw = S.raw, c = $('srcCantor'), t = $('cantorText');
    c.className = 'src';
    if (S.example) { c.className = 'src ok'; t.textContent = 'Example data, not the fund'; }
    else if (S.db === undefined || !loaded()) t.textContent = 'Loading the fund database';
    else if (S.db === null) { c.className = 'src stale'; t.textContent = 'No database in this view'; }
    else if (S.dbError) { c.className = 'src stale'; t.textContent = 'The fund database could not be read (' + S.dbError + ')'; }
    else {
      var st = raw.statements.map(function (s) { return s.date; }).filter(Boolean).sort();
      var last = st[st.length - 1], sync = raw.sync;
      var parts = [];
      if (last) parts.push('statement ' + dLong(E.dn(last)));
      else parts.push('no statement yet');
      if (sync && sync.runAt) parts.push('synced ' + stamp(sync.runAt) + (sync.status && sync.status !== 'ok' ? ' (' + sync.status + ')' : ''));
      else parts.push('not synced yet');
      t.textContent = parts.join(' · ');
      var fresh = last && E.dn(last) >= E.prevBiz(E.todayN());
      c.className = 'src ' + (fresh ? 'ok' : 'stale');
    }
    // Bloomberg
    var b = $('srcBbg'), bt = $('bbgText'), btn = $('bbgBtn'), ev = $('bbgEvery');
    b.className = 'src'; btn.hidden = true; ev.hidden = true; btn.disabled = false;
    var s = BBG.state;
    if (s === 'checking') bt.textContent = 'Checking for the Bloomberg connector';
    else if (BBG.on) {
      b.className = 'src ' + (BBG.stale ? 'stale' : 'live');
      bt.textContent = 'Live prices ' + (BBG.liveAt ? clock(BBG.liveAt) : '') + (BBG.histAt ? ' · closes since inception loaded' : '') + (BBG.msg ? ' · ' + BBG.msg : '');
      btn.hidden = false; btn.textContent = 'Stop live prices'; ev.hidden = false; ev.value = String(prefs.every);
    } else if (BBG.starting) { bt.textContent = 'Connecting to Bloomberg'; btn.hidden = false; btn.textContent = 'Connecting'; btn.disabled = true; }
    else if (s === 'ready') { bt.textContent = BBG.msg || 'Connector found on this PC. Live prices are off.'; btn.hidden = false; btn.textContent = 'Live prices'; }
    else if (s === 'error') { b.className = 'src stale'; bt.textContent = BBG.msg; btn.hidden = false; btn.textContent = 'Try again'; }
    else {
      bt.textContent = IN_APP
        ? 'The Bloomberg connector is not running in this Claude app. Prices are Cantor\'s closing marks.'
        : 'Live prices work only in the Claude desktop app on the Bloomberg PC. Prices here are Cantor\'s closing marks.';
      if (IN_APP && BBG.mcp) { btn.hidden = false; btn.textContent = 'Test connection'; }
    }
  }

  // ---------------------------------------------------------------- KPI tiles
  function byKey(rep) { var o = {}; rep.periods.forEach(function (p) { o[p.key] = p; }); return o; }
  function renderKpis(rep) {
    var V = rep.V, P = byKey(rep), h = [], AB = rep.adminB || [], la = AB.length ? AB[AB.length - 1] : null;
    // the administrator's NAV is the official NAV; the Cantor-based NAV sits under it
    if (la) h.push('<div class="kpi nav"><div class="k"><span>Official NAV, Opus</span><span>' + dShort(la.n) + '</span></div><div class="v">' + moneyC(la.admin.nav) + '</div>' +
      '<div class="s">Cantor ' + moneyC(V.nav) + (rep.live || rep.vN !== la.n ? ' ' + (rep.live ? 'live' : dShort(rep.vN)) : '') + '</div>' +
      '<div class="s2">' + (la.material ? '<span class="warn">Break to investigate ' + moneyC(la.other, true) + '</span>' : 'Difference explained by launch cost amortisation') + '</div></div>');
    else h.push('<div class="kpi nav"><div class="k"><span>Net asset value</span><span>' + (rep.live ? 'live' : dShort(rep.vN)) + '</span></div><div class="v">' + moneyC(V.nav) + '</div>' +
      '<div class="s">Per unit ' + (isNum(V.navpu) ? V.navpu.toFixed(4) : 'n/a') + '</div><div class="s2">Cantor-based; Opus NAV awaited</div></div>');
    ['day', 'mtd', 'qtd', 'ytd', 'itd'].forEach(function (k) {
      var p = P[k], r = p && p.r;
      var lbl = { day: 'Day', mtd: 'Month to date', qtd: 'Quarter to date', ytd: 'Year to date', itd: 'Since inception' }[k];
      if (!r) { h.push('<div class="kpi"><div class="k"><span>' + lbl + '</span></div><div class="v fnt">n/a</div><div class="s2">No earlier valuation</div></div>'); return; }
      var ytdIsItd = k === 'ytd' && P.itd && P.itd.a === p.a;
      h.push('<div class="kpi"><div class="k"><span>' + lbl + '</span><span>' + (ytdIsItd ? 'since inception' : 'from ' + dShort(p.a)) + '</span></div>' +
        '<div class="v ' + clsP(r.netRet) + '">' + pct(r.netRet, true) + '</div>' +
        '<div class="s">Net <span class="' + cls(r.net) + '">' + moneyC(r.net, true) + '</span></div>' +
        '<div class="s2">Gross ' + pct(r.grossRet, true) + ' · costs ' + moneyC(r.totalCosts) + eMark(r.estimated > 0.5) + '</div></div>');
    });
    $('kpis').innerHTML = h.join('');
  }

  // ---------------------------------------------------------------- profit and loss, balance sheet
  var COST_ROWS = ['commission', 'fees', 'debit_interest', 'swap_financing', 'borrow_fee', 'management_fee', 'admin_fee', 'audit_fee', 'legal_fee', 'custody_fee', 'other_fee', 'launch_costs'];
  function renderStatements(rep) {
    var P = rep.periods.filter(function (p) { return p.r; });
    var head = '<thead><tr><th>' + (rep.live ? 'Live' : 'To ' + dShort(rep.vN)) + '</th>' + P.map(function (p) { return '<th>' + p.label + '<span class="d">from ' + dShort(p.a) + '</span></th>'; }).join('') + '</tr></thead>';
    function row(label, get, opt) {
      opt = opt || {};
      var vals = P.map(function (p) { return get(p.r); });
      if (opt.optional && vals.every(function (v) { return !isNum(v) || Math.abs(v) < 0.5; })) return '';
      return '<tr class="' + (opt.cls || '') + '"><td>' + label + '</td>' + P.map(function (p, i) {
        var v = vals[i], est = opt.est ? opt.est(p.r) : false;
        var f = opt.pct ? pct(v, true) : money(opt.neg ? -v : v, opt.signed);
        return '<td class="' + (opt.color ? (opt.pct ? clsP(v) : cls(v)) : '') + '">' + f + eMark(est) + '</td>';
      }).join('') + '</tr>';
    }
    var body = '';
    body += row('Trading PnL, incl. dividends', function (r) { return r.lines.trading; }, { color: true, est: function (r) { return !!r.estTrading; } });
    body += row('FX on cash and swap balances', function (r) { return r.lines.fxBalances; }, { color: true });
    body += row('FX conversions', function (r) { return r.lines.fxConversions; }, { color: true, optional: true });
    body += row('Dividends not matched to a position', function (r) { return r.lines.dividendsUnallocated; }, { color: true, optional: true });
    body += row('Interest on credit balances', function (r) { return r.income.credit_interest; }, { color: true, est: function (r) { return !!r.est.credit_interest; } });
    body += row('Short credit rebate', function (r) { return r.income.short_rebate; }, { color: true, optional: true, est: function (r) { return !!r.est.short_rebate; } });
    body += row(E.LABELS.mmf_income, function (r) { return r.income.mmf_income; }, { color: true, optional: true, est: function (r) { return !!r.est.mmf_income; } });
    body += row('Gross PnL', function (r) { return r.gross; }, { cls: 'tot', color: true });
    body += '<tr class="sec"><td colspan="' + (P.length + 1) + '">Fund costs</td></tr>';
    COST_ROWS.forEach(function (k) {
      var always = k === 'commission' || k === 'debit_interest';
      body += row(E.LABELS[k], function (r) { return -(r.costs[k] || 0); }, { cls: 'sub', optional: !always, est: function (r) { return !!r.est[k]; } });
    });
    body += row('Total fund costs', function (r) { return -r.totalCosts; }, { cls: 'tot', est: function (r) { return r.estimated > 0.5; } });
    body += row('Net PnL', function (r) { return r.net; }, { cls: 'key', color: true });
    body += row('Gross return', function (r) { return r.grossRet; }, { cls: 'ret', pct: true, color: true });
    body += row('Net return', function (r) { return r.netRet; }, { cls: 'ret', pct: true, color: true });
    body += row('Cost drag', function (r) { return r.costDrag === null ? null : -r.costDrag; }, { cls: 'ret', pct: true });
    var extra = row('Capital subscribed or redeemed', function (r) { return r.capital; }, { optional: true }) +
      row('Differences against Cantor statements', function (r) { return r.breaks; }, { optional: true, color: true }) +
      row('Other cash movements', function (r) { return r.other; }, { optional: true });
    if (extra) body += '<tr class="sec"><td colspan="' + (P.length + 1) + '">Change in NAV not from performance</td></tr>' + extra;
    var comp = P.filter(function (p) { return p.r.composite; })[0], hnote = '';
    if (comp) hnote = '<p class="note">' + comp.r.hist.map(function (h) { return esc(h.label) + ': ' + (h.official ? esc(h.source) : 'estimated bridge to the Cantor book <sup class="e">e</sup>'); }).join('; ') + '. Itemised from Cantor records from ' + dLong(rep.M.bookN) + '.</p>';
    $('pnlP').innerHTML = '<div class="ph"><h2>Profit and loss</h2><span class="hint">Gross, fund costs, net</span>' + (S.downloads ? '<button class="btn" type="button" id="csvBtn">Download CSV</button>' : '') + '</div>' +
      '<div class="pb tw"><table class="st">' + head + '<tbody>' + body + '</tbody></table>' + hnote + '</div>';

    // balance sheet
    var cols = rep.cols;
    var bh = '<thead><tr><th>' + esc(rep.M.base) + '</th>' + cols.map(function (c) { return '<th>' + esc(c.label) + '<span class="d">' + dShort(c.n) + '</span></th>'; }).join('') + '</tr></thead>';
    function brow(label, get, opt) {
      opt = opt || {};
      var vals = cols.map(function (c) { return get(c.V); });
      if (opt.optional && vals.every(function (v) { return !isNum(v) || Math.abs(v) < 0.5; })) return '';
      return '<tr class="' + (opt.cls || '') + '"><td>' + label + '</td>' + vals.map(function (v) {
        return '<td>' + (opt.fmt ? opt.fmt(v) : money(v)) + '</td>';
      }).join('') + '</tr>';
    }
    function swapFV(V) { return V.swapMV + V.swapBal; }
    function assets(V) { return V.longMV + (V.privateMV || 0) + V.mmfMV + Math.max(swapFV(V), 0) + Math.max(V.fwdMV || 0, 0) + V.cashCredit + Math.max(V.fundBal, 0) + V.accIncome; }
    function liabs(V) { return -V.shortMV + Math.max(-swapFV(V), 0) + Math.max(-(V.fwdMV || 0), 0) - V.cashDebit + Math.max(-V.fundBal, 0) - V.accCost; }
    function gross(V) { return V.longMV + (V.privateMV || 0) - V.shortMV + V.swapLongN - V.swapShortN; }
    function net(V) { return V.longMV + (V.privateMV || 0) + V.shortMV + V.swapLongN + V.swapShortN; }
    var n = cols.length + 1, bb = '';
    bb += '<tr class="sec"><td colspan="' + n + '">Assets</td></tr>';
    bb += brow('Long equities at market value', function (V) { return V.longMV; }, { cls: 'sub' });
    bb += brow('Unlisted investments, cost plus accrued dividend', function (V) { return V.privateMV || 0; }, { cls: 'sub', optional: true });
    bb += brow('Equity swaps at fair value', function (V) { return Math.max(swapFV(V), 0); }, { cls: 'sub', optional: true });
    bb += brow('FX forwards at fair value', function (V) { return Math.max(V.fwdMV || 0, 0); }, { cls: 'sub', optional: true });
    bb += brow('Money market fund', function (V) { return V.mmfMV; }, { cls: 'sub', optional: true });
    bb += brow('Cash at Cantor', function (V) { return V.cashCredit; }, { cls: 'sub' });
    bb += brow('Other fund assets, outside Cantor' + eMark(true), function (V) { return Math.max(V.fundBal, 0); }, { cls: 'sub', optional: true });
    bb += brow('Accrued income', function (V) { return V.accIncome; }, { cls: 'sub', optional: true });
    bb += brow('Total assets', assets, { cls: 'tot' });
    bb += '<tr class="sec"><td colspan="' + n + '">Liabilities</td></tr>';
    bb += brow('Short equities at market value', function (V) { return -V.shortMV; }, { cls: 'sub' });
    bb += brow('Equity swaps at fair value', function (V) { return Math.max(-swapFV(V), 0); }, { cls: 'sub', optional: true });
    bb += brow('FX forwards at fair value', function (V) { return Math.max(-(V.fwdMV || 0), 0); }, { cls: 'sub', optional: true });
    bb += brow('Debit balances at Cantor', function (V) { return -V.cashDebit; }, { cls: 'sub' });
    bb += brow('Other fund liabilities, outside Cantor' + eMark(true), function (V) { return Math.max(-V.fundBal, 0); }, { cls: 'sub', optional: true });
    bb += brow('Accrued fund costs', function (V) { return -V.accCost; }, { cls: 'sub', optional: true });
    bb += brow('Total liabilities', liabs, { cls: 'tot' });
    bb += brow('Net asset value', function (V) { return V.nav; }, { cls: 'key' });
    bb += brow('Units in issue', function (V) { return V.units; }, { cls: 'ret', fmt: function (v) { return isNum(v) && v ? grp(v, 2) : '-'; } });
    bb += brow('NAV per unit', function (V) { return V.navpu; }, { cls: 'ret', fmt: function (v) { return isNum(v) ? v.toFixed(4) : '-'; } });
    bb += brow('Gross exposure', function (V) { return V.nav ? gross(V) / V.nav : null; }, { cls: 'ret', fmt: function (v) { return pct(v, false, 1); } });
    bb += brow('Net exposure', function (V) { return V.nav ? net(V) / V.nav : null; }, { cls: 'ret', fmt: function (v) { return pct(v, true, 1); } });
    $('bsP').innerHTML = '<div class="ph"><h2>Balance sheet</h2><span class="hint">At market, with accruals</span></div><div class="pb tw"><table class="st">' + bh + '<tbody>' + bb + '</tbody></table></div>';
  }

  // ---------------------------------------------------------------- gross PnL by position, every period
  // money market fund income belongs to the fund's money market position; history before the book start is included
  function mmfSec(M) { var best = null; Object.keys(M.meta).forEach(function (s) { if (M.meta[s].instrument === 'mmf' && (best === null || s < best)) best = s; }); return best; }
  function bySec(M, r, net) {
    var o = {};
    if (!r) return o;
    Object.keys(r.pos).forEach(function (s) { var p = r.pos[s]; o[s] = net ? (isNum(p.net) ? p.net : p.pnl) : p.pnl; });
    var mf = mmfSec(M), mi = r.income.mmf_income || 0;
    if (mf && Math.abs(mi) > 0.004) o[mf] = (o[mf] || 0) + mi;
    return o;
  }
  function secEst(M, r, sec) { return !!(r && ((r.pos[sec] && r.pos[sec].est) || (sec === mmfSec(M) && r.est.mmf_income))); }
  function fundRows(M, r) {
    var b = M.bookN !== null ? dShort(M.bookN) : '';
    return [
      { label: 'FX on cash and swap balances', v: (r.lines.fxBalances || 0) + (r.lines.fxConversions || 0) },
      { label: E.LABELS.credit_interest, v: r.income.credit_interest || 0, est: !!r.est.credit_interest },
      { label: E.LABELS.short_rebate, v: r.income.short_rebate || 0, est: !!r.est.short_rebate },
      { label: 'Dividends not matched to a position', v: r.lines.dividendsUnallocated || 0 },
      { label: 'Not explained, before ' + b, v: r.attr.unitemised || 0, est: true, tip: 'Part of the change in NAV before the Cantor book that positions, income and accrued expenses do not explain' }
    ];
  }
  function renderByPosition(rep) {
    var M = rep.M, V = rep.V, P = byKey(rep), keys = ['day', 'mtd', 'qtd', 'ytd', 'itd'].filter(function (k) { return P[k] && P[k].r; });
    var el = $('pbpP');
    if (!keys.length) { el.innerHTML = '<div class="ph"><h2>Gross PnL by position</h2></div><div class="pb"><p class="note">Appears once there is an earlier valuation to measure from.</p></div>'; return; }
    var pct = prefs.pbpUnit === 'pct';
    var vals = {}, est = {}, secs = {};
    keys.forEach(function (k) { var r = P[k].r; vals[k] = bySec(M, r, false); Object.keys(vals[k]).forEach(function (s) { secs[s] = 1; }); });
    Object.keys(V.pos).forEach(function (s) { secs[s] = 1; });
    var groups = {};
    Object.keys(secs).forEach(function (sec) {
      var m = M.meta[sec]; if (!m) return;
      var any = keys.some(function (k) { return Math.abs(vals[k][sec] || 0) >= 0.5; });
      if (!any && !V.pos[sec]) return;
      var g = groups[m.group] = groups[m.group] || { name: m.group, strategy: m.strategy, legs: [], open: false };
      if (V.pos[sec]) g.open = true;
      if (g.strategy === 'Unassigned' && m.strategy !== 'Unassigned') g.strategy = m.strategy;
      g.legs.push({ sec: sec, m: m, open: !!V.pos[sec] });
    });
    var list = Object.keys(groups).map(function (k) { return groups[k]; });
    function gsum(g, k) { return g.legs.reduce(function (s, l) { return s + (vals[k][l.sec] || 0); }, 0); }
    var lastK = keys[keys.length - 1];
    list.sort(function (a, b) { if (a.open !== b.open) return a.open ? -1 : 1; return Math.abs(gsum(b, lastK)) - Math.abs(gsum(a, lastK)) || a.name.localeCompare(b.name); });
    function cell(k, v, e) {
      var r = P[k].r, x = pct ? (r.denom > 0 ? v / r.denom : null) : v;
      return '<td class="' + (pct ? clsP(x) : cls(x)) + '">' + (pct ? pctC(x) : money(x)) + eMark(e) + '</td>';
    }
    function pctC(x) { if (!isNum(x)) return '<span class="fnt">n/a</span>'; if (Math.abs(x) < 0.0000005) return '-'; return pctFmt(x); }
    var head = '<thead><tr><th class="l">Position</th><th class="l">Strategy</th>' + keys.map(function (k) { return '<th>' + P[k].label + '<span class="d">from ' + dShort(P[k].a) + '</span></th>'; }).join('') + '</tr></thead>';
    var body = '';
    list.forEach(function (g) {
      var single = g.legs.length === 1 && g.legs[0].m.ticker === g.name;
      var gEst = function (k) { return g.legs.some(function (l) { return secEst(M, P[k].r, l.sec); }); };
      var chip = g.open ? '' : '<span class="chip closed">CLOSED</span>';
      if (single) {
        var l = g.legs[0];
        body += '<tr class="grp' + (g.open ? '' : ' closed') + '"><td>' + esc(l.m.ticker) + instChip(l.m) + chip + (l.m.name ? ' <span class="fnt">' + esc(l.m.name) + '</span>' : '') + '</td><td class="strat">' + esc(g.strategy) + '</td>' +
          keys.map(function (k) { return cell(k, vals[k][l.sec] || 0, secEst(M, P[k].r, l.sec)); }).join('') + '</tr>';
        return;
      }
      body += '<tr class="grp' + (g.open ? '' : ' closed') + '"><td>' + esc(g.name) + chip + '</td><td class="strat">' + esc(g.strategy) + '</td>' + keys.map(function (k) { return cell(k, gsum(g, k), gEst(k)); }).join('') + '</tr>';
      g.legs.sort(function (a, b) { return Math.abs(vals[lastK][b.sec] || 0) - Math.abs(vals[lastK][a.sec] || 0); }).forEach(function (l) {
        body += '<tr class="leg' + (l.open ? '' : ' closed') + '"><td>' + esc(l.m.ticker) + instChip(l.m) + (l.m.name ? ' <span class="fnt">' + esc(l.m.name) + '</span>' : '') + '</td><td class="strat">' + esc(l.m.quote || l.m.ccy || '') + '</td>' +
          keys.map(function (k) { return cell(k, vals[k][l.sec] || 0, secEst(M, P[k].r, l.sec)); }).join('') + '</tr>';
      });
    });
    var posTot = keys.map(function (k) { return Object.keys(vals[k]).reduce(function (s, x) { return s + vals[k][x]; }, 0); });
    body += '<tr class="tot"><td>Positions</td><td></td>' + keys.map(function (k, i) { return cell(k, posTot[i], false); }).join('') + '</tr>';
    var fr = keys.map(function (k) { return fundRows(M, P[k].r); });
    var frBody = '';
    fr[0].forEach(function (row, j) {
      var vs = keys.map(function (k, i) { return fr[i][j]; });
      if (vs.every(function (x) { return Math.abs(x.v) < 0.5; })) return;
      frBody += '<tr class="sub" title="' + esc(row.tip || '') + '"><td>' + esc(row.label) + '</td><td></td>' + keys.map(function (k, i) { return cell(k, vs[i].v, vs[i].est && Math.abs(vs[i].v) >= 0.5); }).join('') + '</tr>';
    });
    if (frBody) body += '<tr class="sec"><td colspan="' + (keys.length + 2) + '">Fund level</td></tr>' + frBody;
    body += '<tr class="key"><td>Gross PnL</td><td></td>' + keys.map(function (k) { return cell(k, P[k].r.gross, false); }).join('') + '</tr>';
    var gap = keys.some(function (k, i) { var t = posTot[i] + fr[i].reduce(function (s, x) { return s + x.v; }, 0); return Math.abs(t - P[k].r.gross) > 1; });
    var comp = keys.some(function (k) { return P[k].r.composite; });
    var seg = '<div class="seg" role="group" aria-label="Units"><button type="button" data-pbp="usd" aria-pressed="' + !pct + '">' + esc(M.base) + '</button><button type="button" data-pbp="pct" aria-pressed="' + pct + '">% of capital</button></div>';
    el.innerHTML = '<div class="ph"><h2>Gross PnL by position</h2><span class="hint">Before fund costs; live and closed positions; rows add up to gross PnL in the profit and loss</span>' + seg + '</div>' +
      '<div class="pb tw"><table class="st pos-t">' + head + '<tbody>' + body + '</tbody></table>' +
      '<p class="note">' + (mmfSec(M) ? esc(M.meta[mmfSec(M)].ticker) + ' carries the money market fund income. ' : '') + 'Position PnL includes dividends and the currency effect.' +
      (comp ? ' YTD and ITD include positions before ' + dLong(M.bookN) + ': to 30 Jun from the administrator\'s accounts, then estimated from the trading journal and Cantor\'s marks <sup class="e">e</sup>.' : '') +
      (gap ? ' <span class="warn">The rows do not add up to gross PnL; check the data.</span>' : '') + '</p></div>';
  }
  function instChip(m) { return m.instrument === 'swap' ? '<span class="chip swap">SWAP</span>' : m.instrument === 'mmf' ? '<span class="chip swap">MMF</span>' : m.instrument === 'private' ? '<span class="chip swap">UNLISTED</span>' : m.instrument === 'fxfwd' ? '<span class="chip swap">FX FWD</span>' : ''; }
  function pctFmt(x) { var a = Math.abs(x) * 100, dp = a < 0.01 ? 4 : a < 1 ? 3 : 2; return (x > 0 ? '+' : '') + (x * 100).toFixed(dp) + '%'; }

  // ---------------------------------------------------------------- official NAV: the administrator's NAV against the Cantor-based NAV
  function renderAdmin(rep) {
    var M = rep.M, el = $('adminP'); if (!el) return;
    var AB = (rep.adminB || []).slice().reverse(), lu = E.launchUnamortised(M, rep.vN), thrPct = E.num(M.fund.breakThresholdPct);
    if (thrPct === null) thrPct = 0.05;
    var head = '<div class="ph"><h2>Official NAV: Opus against Cantor</h2><span class="hint">The administrator\'s NAV is the official NAV</span></div>';
    var note = '<p class="note">' + (lu.L && lu.expensed ? '<b>' + esc(E.LABELS.launch_costs) + '.</b> ' + esc((M.fund.launchCosts || {}).adminNote || 'Opus expenses the ' + moneyPlain(lu.L) + ' in full, as the dashboard does, so no difference is expected from them.') + ' ' :
      lu.L ? '<b>' + esc(E.LABELS.launch_costs) + '.</b> The dashboard expenses the ' + moneyPlain(lu.L) + ' in full; the administrator amortises it over ' + lu.months + ' months from ' + dLong(lu.start) +
      ', so the Opus NAV should be higher by the part not yet amortised (' + moneyPlain(lu.v) + ' on ' + dShort(rep.vN) + ', estimated until Opus reports its own prepaid balance). ' : '') +
      'Any other difference above ' + thrPct.toFixed(2) + '% of NAV is flagged to investigate and reconcile.</p>';
    var why = AB.filter(function (b) { return b.admin.notes; }).slice(0, 5).map(function (b) { return '<p class="note"><b>' + dLong(b.n) + '.</b> ' + esc(b.admin.notes) + '</p>'; }).join('');
    if (!AB.length) { el.innerHTML = head + '<div class="pb"><p class="note">No administrator statement has been loaded yet. Each daily Opus NAV will be set against the dashboard\'s Cantor-based NAV for the same day.</p>' + note + '</div>'; return; }
    var rows = AB.slice(0, 30).map(function (b) {
      return '<tr><td>' + dLong(b.n) + '</td><td>' + money(b.admin.nav) + '</td><td>' + money(b.cantorNav) + '</td><td class="' + cls(b.diff) + '">' + money(b.diff, true) + '</td>' +
        '<td>' + money(b.explained, true) + (b.explainedEst ? eMark(true) : '') + '</td><td class="' + (b.material ? 'warn' : '') + '">' + money(b.other, true) + '</td>' +
        '<td>' + (b.material ? '<span class="chip flag">INVESTIGATE</span>' : '<span class="fnt">Explained</span>') + '</td></tr>';
    }).join('');
    el.innerHTML = head + '<div class="pb"><div class="tw"><table class="st"><thead><tr><th>NAV date</th><th>Opus NAV</th><th>Cantor-based NAV</th><th>Difference</th><th>Launch costs not yet amortised</th><th>Other differences</th><th>Status</th></tr></thead><tbody>' + rows + '</tbody></table></div>' + why + note + '</div>';
  }

  // ---------------------------------------------------------------- NAV reconciliation: from the capital subscribed to today's NAV
  function renderNavRecon(rep) {
    var M = rep.M, P = byKey(rep), el = $('navrecP'), itd = P.itd && P.itd.r;
    if (!itd) { el.innerHTML = ''; el.hidden = true; return; }
    el.hidden = false;
    var cols = [];
    if (itd.composite) {
      itd.hist.forEach(function (h) { cols.push({ label: dShort(h.fromN) + ' to ' + dShort(h.toN), sub: h.official ? 'Administrator' : h.adjusted ? 'Administrator, adjusted' : 'Estimate', p: h, est: !h.official && !h.adjusted, start: h.navStart, end: h.navEnd, ret: h.netRet }); });
      var it = itd.itemised;
      cols.push({ label: dShort(it.a) + ' to ' + (rep.live ? 'now' : dShort(it.b)), sub: 'Cantor', p: it, start: it.Va.nav, end: it.Vb.nav, ret: it.netRet });
    }
    cols.push({ label: 'Since launch', sub: dLong(M.incN), p: itd, total: true, start: itd.composite ? itd.hist[0].navStart : itd.Va.nav, end: rep.V.nav, ret: itd.netRet });
    function g(p, f) { return f(p); }
    var rows = [
      ['sec', 'Gross PnL'],
      ['Positions, incl. dividends', function (p) { return (p.lines.trading || 0) + (p.lines.dividendsUnallocated || 0) - (p.attr.unitemised || 0); }, 'sub'],
      [E.LABELS.mmf_income, function (p) { return p.income.mmf_income || 0; }, 'sub'],
      ['FX on cash and swap balances', function (p) { return (p.lines.fxBalances || 0) + (p.lines.fxConversions || 0); }, 'sub'],
      ['Interest and short rebates', function (p) { return (p.income.credit_interest || 0) + (p.income.short_rebate || 0); }, 'sub'],
      ['Not explained' + eMark(true), function (p) { return p.attr.unitemised || 0; }, 'sub', true],
      ['Gross PnL', function (p) { return p.gross; }, 'tot'],
      ['sec', 'Fund costs'],
      ['Commissions, fees and taxes', function (p) { return -((p.costs.commission || 0) + (p.costs.fees || 0)); }, 'sub'],
      ['Financing: debit interest, swaps, borrow', function (p) { return -((p.costs.debit_interest || 0) + (p.costs.swap_financing || 0) + (p.costs.borrow_fee || 0)); }, 'sub'],
      [E.LABELS.management_fee, function (p) { return -(p.costs.management_fee || 0); }, 'sub'],
      [E.LABELS.admin_fee, function (p) { return -(p.costs.admin_fee || 0); }, 'sub'],
      [E.LABELS.audit_fee, function (p) { return -(p.costs.audit_fee || 0); }, 'sub'],
      [E.LABELS.legal_fee, function (p) { return -(p.costs.legal_fee || 0); }, 'sub'],
      [E.LABELS.other_fee, function (p) { return -((p.costs.other_fee || 0) + (p.costs.custody_fee || 0)); }, 'sub'],
      [E.LABELS.launch_costs + eMark(itd.composite && itd.hist.some(function (h) { return h.est && h.est.launch_costs; })), function (p) { return -(p.costs.launch_costs || 0); }, 'sub'],
      ['Total fund costs', function (p) { return -p.totalCosts; }, 'tot'],
      ['Net PnL', function (p) { return p.net; }, 'key']
    ];
    var head = '<thead><tr><th>' + esc(M.base) + '</th>' + cols.map(function (c) { return '<th>' + esc(c.label) + '<span class="d">' + esc(c.sub) + (c.est ? ' e' : '') + '</span></th>'; }).join('') + '</tr></thead>';
    var body = '<tr class="tot"><td>NAV at start</td>' + cols.map(function (c) { return '<td>' + money(c.start) + '</td>'; }).join('') + '</tr>';
    var capRow = cols.map(function (c) { return c.p.capital || 0; });
    if (capRow.some(function (v) { return Math.abs(v) >= 0.5; })) body += '<tr><td>Capital subscribed less redeemed</td>' + capRow.map(function (v) { return '<td>' + money(v) + '</td>'; }).join('') + '</tr>';
    rows.forEach(function (rw) {
      if (rw[0] === 'sec') { body += '<tr class="sec"><td colspan="' + (cols.length + 1) + '">' + rw[1] + '</td></tr>'; return; }
      var vs = cols.map(function (c) { return rw[1](c.p); });
      if (rw[2] === 'sub' && vs.every(function (v) { return !isNum(v) || Math.abs(v) < 0.5; })) return;
      body += '<tr class="' + rw[2] + '"><td>' + rw[0] + '</td>' + vs.map(function (v, i) { return '<td class="' + (rw[2] === 'key' || rw[3] ? cls(v) : '') + '">' + money(v) + (rw[2] !== 'sub' && cols[i].est ? eMark(true) : '') + '</td>'; }).join('') + '</tr>';
    });
    var other = cols.map(function (c) { return (c.p.other || 0) + (c.p.breaks || 0); });
    if (other.some(function (v) { return Math.abs(v) >= 0.5; })) body += '<tr><td>Other movements and differences against Cantor</td>' + other.map(function (v) { return '<td>' + money(v) + '</td>'; }).join('') + '</tr>';
    body += '<tr class="key"><td>NAV at end</td>' + cols.map(function (c) { return '<td>' + money(c.end) + '</td>'; }).join('') + '</tr>';
    body += '<tr class="ret"><td>Net return</td>' + cols.map(function (c) { return '<td class="' + clsP(c.ret) + '">' + pct(c.ret, true) + '</td>'; }).join('') + '</tr>';
    var ties = cols.every(function (c) { return Math.abs(c.start + (c.p.capital || 0) + c.p.net + (c.p.other || 0) + (c.p.breaks || 0) - c.end) < 1; });
    var f = M.fund || {}, plan = E.num(f.plannedNav), subd = itd.composite ? itd.hist[0].navStart + itd.hist.reduce(function (s, h) { return s + (h.capital || 0); }, 0) : null;
    var lead = '';
    if (isNum(plan) && isNum(subd)) {
      lead = '<dl class="kv recon-lead"><dt>Planned NAV</dt><dd>' + money(plan) + '</dd><dt>Subscribed less planned</dt><dd>' + money(subd - plan) + '</dd><dt>Capital subscribed, ' + dLong(M.incN) + '</dt><dd>' + money(subd) + '</dd>' +
        '<dt>Net PnL since launch</dt><dd class="' + cls(itd.net) + '">' + money(itd.net, true) + '</dd><dt>NAV ' + (rep.live ? 'now' : 'on ' + dLong(rep.vN)) + '</dt><dd>' + money(rep.V.nav) + '</dd></dl>';
    }
    el.innerHTML = '<div class="ph"><h2>NAV reconciliation</h2><span class="hint">From the capital subscribed to the NAV ' + (rep.live ? 'now' : 'on ' + dShort(rep.vN)) + ' · ' + (ties ? '<span class="pos">every column ties</span>' : '<span class="warn">a column does not tie</span>') + '</span></div>' +
      '<div class="pb">' + lead + '<div class="tw"><table class="st">' + head + '<tbody>' + body + '</tbody></table></div>' +
      (f.plannedNavNote ? '<p class="note">' + esc(f.plannedNavNote) + '</p>' : '') +
      (itd.composite ? itd.hist.filter(function (h) { return h.adjusted || Math.abs(h.attr.unitemised || 0) >= 0.5; }).map(function (h) { return '<p class="note"><b>' + esc(h.adjusted ? h.label : 'Not explained') + '.</b> ' + esc(h.note) + '</p>'; }).join('') : '') +
      (itd.composite && itd.hist.some(function (h) { return h.residualCost; }) ? '<p class="note"><b>' + esc(E.LABELS.launch_costs) + '.</b> ' + esc(itd.hist.filter(function (h) { return h.residualCost; }).map(function (h) { return h.note; }).join(' ')) + '</p>' : '') + '</div>';
  }

  // ---------------------------------------------------------------- NAV chart
  function renderChart(rep) {
    var s = rep.series.filter(function (p) { return isNum(p.navpu); });
    var el = $('chartP');
    if (s.length < 2) { el.innerHTML = '<div class="ph"><h2>NAV per unit</h2></div><div class="pb"><p class="note">The chart starts once there are two valuation days.</p></div>'; return; }
    var base = s[0].navpu;
    var pts = s.map(function (p) { return { n: p.n, net: p.navpu, gross: base * p.grossIdx }; });
    var W = 1000, H = 260, L = 58, Rr = 14, T = 14, Bm = 28;
    var lo = Infinity, hi = -Infinity;
    pts.forEach(function (p) { lo = Math.min(lo, p.net, p.gross); hi = Math.max(hi, p.net, p.gross); });
    var pad = Math.max((hi - lo) * 0.12, base * 0.002); lo -= pad; hi += pad;
    var step = niceStep((hi - lo) / 4), y0 = Math.ceil(lo / step) * step;
    var n0 = pts[0].n, n1 = pts[pts.length - 1].n, span = Math.max(1, n1 - n0);
    function X(n) { return L + (n - n0) / span * (W - L - Rr); }
    function Y(v) { return T + (hi - v) / (hi - lo) * (H - T - Bm); }
    var g = '';
    for (var y = y0; y <= hi; y += step) g += '<line x1="' + L + '" x2="' + (W - Rr) + '" y1="' + Y(y).toFixed(1) + '" y2="' + Y(y).toFixed(1) + '" stroke="var(--grid)"/><text x="' + (L - 8) + '" y="' + (Y(y) + 4).toFixed(1) + '" text-anchor="end" fill="var(--faint)" font-size="11" font-family="IBM Plex Mono, monospace">' + y.toFixed(step < 0.1 ? 2 : 1) + '</text>';
    var p0 = E.parts(n0), ticks = [];
    for (var yy = p0.y, mm = p0.m + 1; ; mm++) { if (mm > 12) { mm = 1; yy++; } var tn = E.dn(yy + '-' + String(mm).padStart(2, '0') + '-01'); if (tn > n1) break; ticks.push(tn); }
    if (ticks.length > 12) ticks = ticks.filter(function (t, i) { return i % Math.ceil(ticks.length / 12) === 0; });
    ticks.forEach(function (tn) { var pp = E.parts(tn); g += '<line x1="' + X(tn).toFixed(1) + '" x2="' + X(tn).toFixed(1) + '" y1="' + T + '" y2="' + (H - Bm) + '" stroke="var(--grid)"/><text x="' + X(tn).toFixed(1) + '" y="' + (H - 9) + '" text-anchor="middle" fill="var(--faint)" font-size="11" font-family="IBM Plex Sans, sans-serif">' + MON[pp.m - 1] + (pp.m === 1 ? ' ' + pp.y : '') + '</text>'; });
    function path(key) { return pts.map(function (p, i) { return (i ? 'L' : 'M') + X(p.n).toFixed(1) + ' ' + Y(p[key]).toFixed(1); }).join(' '); }
    var area = path('net') + ' L' + X(n1).toFixed(1) + ' ' + (H - Bm) + ' L' + X(n0).toFixed(1) + ' ' + (H - Bm) + ' Z';
    var last = pts[pts.length - 1];
    var svg = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="NAV per unit since inception, net and gross of fund costs" id="navSvg">' +
      '<defs><linearGradient id="ga" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="var(--acc)" stop-opacity="0.22"/><stop offset="1" stop-color="var(--acc)" stop-opacity="0"/></linearGradient></defs>' + g +
      '<line x1="' + L + '" x2="' + (W - Rr) + '" y1="' + Y(base).toFixed(1) + '" y2="' + Y(base).toFixed(1) + '" stroke="var(--line-2)" stroke-dasharray="3 4"/>' +
      '<path d="' + area + '" fill="url(#ga)"/>' +
      '<path d="' + path('gross') + '" fill="none" stroke="var(--info)" stroke-width="1.6" stroke-dasharray="5 4"/>' +
      '<path d="' + path('net') + '" fill="none" stroke="var(--acc)" stroke-width="2.2"/>' +
      '<circle cx="' + X(last.n).toFixed(1) + '" cy="' + Y(last.net).toFixed(1) + '" r="4" fill="var(--acc)" stroke="var(--panel)" stroke-width="2"/>' +
      '<line id="hx" y1="' + T + '" y2="' + (H - Bm) + '" stroke="var(--muted)" stroke-width="1" visibility="hidden"/>' +
      '<rect x="' + L + '" y="' + T + '" width="' + (W - L - Rr) + '" height="' + (H - T - Bm) + '" fill="transparent" id="hz"/></svg>';
    var hasHist = s.some(function (p) { return p.hist; });
    el.innerHTML = '<div class="ph"><h2>NAV per unit</h2><span class="hint">' + (hasHist ? 'Launch, the administrator\'s 30 Jun NAV and the estimated ' + dShort(rep.M.bookN) + ' book start, then business days; ' : 'Business days since inception; ') + 'days without a Cantor statement use the latest marks' + (BBG.histAt ? ' or Bloomberg closes' : '') + '</span></div>' +
      '<div class="chart" id="chartBox">' + svg + '<div class="tip" id="tip" hidden></div></div>' +
      '<div class="legend"><span><i style="background:var(--acc)"></i>Net of fund costs ' + last.net.toFixed(4) + '</span><span><i style="background:var(--info)"></i>Gross of fund costs ' + last.gross.toFixed(4) + '</span><span><i style="background:var(--line-2)"></i>Start ' + base.toFixed(4) + '</span></div>';
    var hz = $('hz'), tip = $('tip'), hx = $('hx'), svgEl = $('navSvg');
    function move(ev) {
      var r = svgEl.getBoundingClientRect(), x = (ev.clientX - r.left) / r.width * W;
      var n = n0 + (x - L) / (W - L - Rr) * span, best = pts[0];
      pts.forEach(function (p) { if (Math.abs(p.n - n) < Math.abs(best.n - n)) best = p; });
      hx.setAttribute('x1', X(best.n)); hx.setAttribute('x2', X(best.n)); hx.setAttribute('visibility', 'visible');
      tip.hidden = false;
      tip.style.left = (X(best.n) / W * r.width + 12) + 'px';
      tip.style.top = (Y(Math.max(best.net, best.gross)) / H * r.height + 6) + 'px';
      tip.innerHTML = dLong(best.n) + '<br>Net ' + best.net.toFixed(4) + '<br>Gross ' + best.gross.toFixed(4);
    }
    hz.addEventListener('mousemove', move);
    hz.addEventListener('mouseleave', function () { tip.hidden = true; hx.setAttribute('visibility', 'hidden'); });
  }
  function niceStep(x) { var p = Math.pow(10, Math.floor(Math.log10(x))), f = x / p; return (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * p; }

  // ---------------------------------------------------------------- performance attribution, gross PnL only
  function renderAttribution(rep) {
    var M = rep.M, P = byKey(rep), el = $('attrP');
    var avail = ['day', 'mtd', 'qtd', 'ytd', 'itd'].filter(function (k) { return P[k] && P[k].r; });
    if (!avail.length) { el.innerHTML = '<div class="ph"><h2>Performance attribution</h2></div><div class="pb"><p class="note">Appears once there is an earlier valuation to measure from.</p></div>'; return; }
    var pk = avail.indexOf(prefs.attrP) >= 0 ? prefs.attrP : avail[avail.length > 1 ? 1 : 0], p = P[pk], r = p.r, by = prefs.attrBy;
    var den = r.denom > 0 ? r.denom : null;
    var rows = [];
    if (by === 'source') {
      var A = r.attr;
      rows.push({ label: 'Price moves, in local currency', v: A.price, tip: 'Change in market value at each stock\'s own price, converted at the closing FX rate' });
      rows.push({ label: 'FX on positions', v: A.fxPos, tip: 'Effect of currency moves on positions held in GBP, EUR and other currencies' });
      rows.push({ label: 'Dividends', v: A.div, tip: 'Dividends received less dividends paid on shorts, net of withholding tax' });
      rows.push({ label: 'FX on cash and swap balances', v: A.fxBal, tip: 'Revaluation of non-USD cash and swap balances, and FX conversions' });
      rows.push({ label: 'Interest on credit balances', v: A.credit, est: !!r.est.credit_interest, tip: 'Interest Cantor pays on cash, accrued from the rate card until posted' });
      if (Math.abs(A.rebate) >= 0.5) rows.push({ label: 'Short credit rebate', v: A.rebate, est: !!r.est.short_rebate, tip: 'Rebate on short sale proceeds, accrued from the rate card until posted' });
      if (Math.abs(A.mmf || 0) >= 0.5) rows.push({ label: E.LABELS.mmf_income, v: A.mmf, est: !!r.est.mmf_income, tip: 'Income on the Cantor government money market fund, accrued at the latest monthly yield until paid' });
      if (Math.abs(A.unitemised || 0) >= 0.5) rows.push({ label: 'Not explained, before ' + dShort(M.bookN), v: A.unitemised, est: true, tip: 'Part of the change in NAV before the Cantor book that positions, income and accrued expenses do not explain' });
    } else {
      var agg = {}, posSum = 0, gs = bySec(M, r, false);
      Object.keys(gs).forEach(function (sec) {
        var m = M.meta[sec]; if (!m) return;
        var key = by === 'strategy' ? m.strategy : m.group, x = agg[key] = agg[key] || { label: key, v: 0, open: false, strategy: m.strategy };
        x.v += gs[sec]; posSum += gs[sec];
        if (rep.V.pos[sec]) x.open = true;
      });
      var list = Object.keys(agg).map(function (k) { return agg[k]; }).filter(function (x) { return Math.abs(x.v) >= 0.5 || x.open; });
      list.sort(function (a, b) { return b.v - a.v; });
      if (by === 'trade' && list.length > 14) {
        var top = list.slice(0, 7), bot = list.slice(-7), mid = list.slice(7, -7), mv = mid.reduce(function (s, x) { return s + x.v; }, 0);
        list = top.concat([{ label: mid.length + ' other trades', v: mv, other: true }]).concat(bot);
      }
      list.forEach(function (x) { rows.push({ label: x.label, v: x.v, sub: by === 'trade' && !x.other ? x.strategy : '', closed: by === 'trade' && !x.open && !x.other, tip: '' }); });
      var unexp = r.attr.unitemised || 0;
      rows.push({ label: 'Fund level: FX on balances and interest', v: r.gross - posSum - unexp, fund: true, tip: 'Not attributable to a position: FX on cash and swap balances, interest and short rebates' });
      if (Math.abs(unexp) >= 0.5) rows.push({ label: 'Not explained, before ' + dShort(M.bookN), v: unexp, fund: true, est: true, tip: 'Part of the change in NAV before the Cantor book that positions, income and accrued expenses do not explain' });
    }
    var max = rows.reduce(function (m2, x) { return Math.max(m2, Math.abs(x.v)); }, 0) || 1;
    var small = den && rows.every(function (x) { return Math.abs(x.v / den) < 0.0005; });
    function cpct(v) { return den ? pct(v / den, true, small ? 3 : 2) : '<span class="fnt">n/a</span>'; }
    var body = rows.map(function (x) {
      var w = Math.abs(x.v) / max * 50, bar = Math.abs(x.v) < 0.5 ? '' : '<i class="' + (x.v > 0 ? 'g' : 'l') + '" style="width:' + w.toFixed(2) + '%"></i>';
      var share = r.gross && Math.abs(r.gross) >= 1 ? ', ' + Math.round(x.v / r.gross * 100) + '% of gross PnL' : '';
      return '<tr class="row' + (x.fund ? ' sub' : '') + '" title="' + esc(x.label + ': ' + moneyC(x.v, true) + share + (x.tip ? '. ' + x.tip : '')) + '"><td>' + esc(x.label) + (x.closed ? '<span class="chip closed">CLOSED</span>' : '') + (x.sub ? ' <span class="fnt">' + esc(x.sub) + '</span>' : '') + '</td>' +
        '<td class="bcell"><div class="track">' + bar + '</div></td><td>' + cpct(x.v) + eMark(x.est) + '</td><td>' + money(x.v) + eMark(x.est) + '</td></tr>';
    }).join('');
    body += '<tr class="key"><td>Gross PnL</td><td></td><td>' + cpct(r.gross) + '</td><td>' + money(r.gross) + '</td></tr>';
    var seg = function (attr, cur, opts) { return '<div class="seg" role="group">' + opts.map(function (o) { return '<button type="button" data-' + attr + '="' + o[0] + '" aria-pressed="' + (o[0] === cur) + '">' + o[1] + '</button>'; }).join('') + '</div>'; };
    el.innerHTML = '<div class="ph"><h2>Performance attribution</h2><span class="hint">Gross PnL, before fund costs, ' + (p.key === 'itd' || (p.key === 'ytd' && P.itd && P.itd.a === p.a) ? 'since inception' : 'from ' + dLong(p.a)) + '</span>' +
      '<span class="ctl">' + seg('attrp', pk, avail.map(function (k) { return [k, P[k].label]; })) + seg('attrby', by, [['source', 'By source'], ['strategy', 'By strategy'], ['trade', 'By trade']]) + '</span></div>' +
      '<div class="pb tw"><table class="st attr-t"><thead><tr><th>' + { source: 'Source', strategy: 'Strategy', trade: 'Trade' }[by] + '</th><th style="text-align:center">Loss <span class="fnt">|</span> Gain</th><th>Contribution</th><th>' + esc(M.base) + '</th></tr></thead><tbody>' + body + '</tbody></table>' +
      '<p class="note">Contribution is each item\'s gross PnL as a % of the period\'s capital, so the rows add up to the gross return before fund costs. Price moves are measured in each stock\'s own currency and converted at the closing rate; the currency effect is shown separately.</p></div>';
  }

  // ---------------------------------------------------------------- positions and strategies
  function secPnl(r, sec) { if (!r) return 0; return bySec(S.M, r, prefs.mode === 'net')[sec] || 0; }
  function segHtml() { return '<div class="seg" role="group" aria-label="Show PnL"><button type="button" data-mode="gross" aria-pressed="' + (prefs.mode === 'gross') + '">Gross</button><button type="button" data-mode="net" aria-pressed="' + (prefs.mode === 'net') + '">Net of trading costs</button></div>'; }
  function renderPositions(rep) {
    var M = rep.M, V = rep.V, P = byKey(rep), keys = ['day', 'mtd', 'qtd', 'ytd', 'itd'], itd = P.itd && P.itd.r;
    var secs = {};
    Object.keys(V.pos).forEach(function (s) { secs[s] = 1; });
    if (itd) { var gi = bySec(M, itd, false); Object.keys(gi).forEach(function (s) { if (Math.abs(gi[s]) >= 0.5 || (itd.pos[s] && Math.abs(itd.pos[s].comm) >= 0.5)) secs[s] = 1; }); }
    var groups = {};
    Object.keys(secs).forEach(function (sec) {
      var m = M.meta[sec]; if (!m) return;
      var g = groups[m.group] = groups[m.group] || { name: m.group, strategy: m.strategy, legs: [], mv: 0, gross: 0, open: false };
      var pos = V.pos[sec];
      var leg = { sec: sec, m: m, pos: pos, mv: pos ? pos.mv : 0, pnl: {}, costs: itd && itd.pos[sec] ? itd.pos[sec].comm + itd.pos[sec].fees : 0 };
      keys.forEach(function (k) { leg.pnl[k] = P[k] && P[k].r ? secPnl(P[k].r, sec) : null; });
      if (pos) { g.open = true; g.mv += pos.mv; g.gross += Math.abs(pos.mv); }
      if (g.strategy === 'Unassigned' && m.strategy !== 'Unassigned') g.strategy = m.strategy;
      g.legs.push(leg);
    });
    var list = Object.keys(groups).map(function (k) { return groups[k]; });
    list.sort(function (a, b) { if (a.open !== b.open) return a.open ? -1 : 1; return b.gross - a.gross || a.name.localeCompare(b.name); });
    var nav = V.nav;
    var cols = keys.filter(function (k) { return P[k] && P[k].r; });
    var head = '<thead><tr><th class="l">Position</th><th class="l">Strategy</th><th>Quantity</th><th>Price</th><th>Market value</th><th>% NAV</th>' +
      cols.map(function (k) { return '<th>' + P[k].label + '</th>'; }).join('') + '<th>Trading costs<span class="d">ITD</span></th></tr></thead>';
    var body = '', shown = 0, closedCount = 0;
    list.forEach(function (g) {
      if (!g.open) closedCount++;
      if (!g.open && !prefs.showClosed) return;
      shown++;
      var sum = function (k) { return g.legs.reduce(function (s, l) { return s + (l.pnl[k] || 0); }, 0); };
      var costs = g.legs.reduce(function (s, l) { return s + l.costs; }, 0);
      if (g.legs.length === 1 && g.legs[0].m.ticker === g.name) { body += legRow(g.legs[0], cols, nav, true, g.strategy); return; }
      body += '<tr class="grp' + (g.open ? '' : ' closed') + '"><td>' + esc(g.name) + (g.open ? '' : '<span class="chip closed">CLOSED</span>') + '</td><td class="strat">' + esc(g.strategy) + '</td><td></td><td></td>' +
        '<td>' + (g.open ? money(g.mv) : '-') + '</td><td>' + (g.open && nav ? pct(g.mv / nav, true) : '') + '</td>' +
        cols.map(function (k) { var v = sum(k); return '<td class="' + cls(v) + '">' + money(v) + '</td>'; }).join('') + '<td>' + money(-costs) + '</td></tr>';
      g.legs.sort(function (a, b) { return Math.abs(b.mv) - Math.abs(a.mv); }).forEach(function (l) { body += legRow(l, cols, nav, false); });
    });
    if (!shown) body = '<tr><td colspan="' + (7 + cols.length) + '" class="fnt">No positions.</td></tr>';
    $('posP').innerHTML = '<div class="ph"><h2>Positions</h2><span class="hint">By trade, legs below; PnL in ' + esc(M.base) + (prefs.mode === 'net' ? ' after commissions and taxes' : ' before costs') + (itd && itd.composite ? '; YTD and ITD include estimates before ' + dShort(M.bookN) : '') + '</span>' +
      '<span style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">' + segHtml() + (closedCount ? '<label class="msg"><input type="checkbox" id="showClosed"' + (prefs.showClosed ? ' checked' : '') + '> Closed trades (' + closedCount + ')</label>' : '') + '</span></div>' +
      '<div class="pb tw"><table class="st pos-t">' + head + '<tbody>' + body + '</tbody></table></div>';
  }
  function legRow(l, cols, nav, single, strategy) {
    var p = l.pos;
    return '<tr class="' + (single ? 'grp' : 'leg') + (p ? '' : ' closed') + '"><td>' + esc(l.m.ticker) + instChip(l.m) + (single && !p ? '<span class="chip closed">CLOSED</span>' : '') + (l.m.name ? ' <span class="fnt">' + esc(l.m.name) + '</span>' : '') + '</td>' +
      '<td class="strat">' + esc(single ? strategy + ' · ' + (l.m.quote || l.m.ccy || '') : (l.m.quote || l.m.ccy || '')) + '</td>' +
      '<td>' + (p ? qty(p.q) : '0') + '</td><td>' + (p ? price(p.px) + (SRC_LABEL[p.pxSrc] ? '<span class="chip ' + p.pxSrc + '" title="' + esc(srcTitle(p)) + '">' + SRC_LABEL[p.pxSrc] + '</span>' : '') : '') + '</td>' +
      '<td>' + (p ? money(p.mv) + eMark(p.pxSrc === 'fwdest') : '-') + '</td><td>' + (p && nav ? pct(p.mv / nav, true) : '') + '</td>' +
      cols.map(function (k) { var v = l.pnl[k]; return '<td class="' + cls(v) + '">' + money(v) + '</td>'; }).join('') + '<td>' + money(-l.costs) + '</td></tr>';
  }
  function srcTitle(p) {
    if (p.pxSrc === 'fwdest') return 'Forward rate estimated from spot ' + (isNum(p.spot) ? p.spot.toFixed(4) : 'n/a') + (p.spotSrc === 'live' ? ', live Bloomberg' : ({ cantor: ', Cantor close', bbg: ', Bloomberg close', trade: ', trade rate', setting: ', settings rate', later: ', next available rate' }[p.spotSrc] || '') + (p.pxN ? ' ' + dLong(p.pxN) : '')) +
      (p.pointsFrom === 'none' ? ', no forward points until the counterparty confirms them' : ' plus forward points ' + (p.points >= 0 ? '+' : '') + (p.points * 10000).toFixed(1) + ' pips' + (p.pointsFrom === 'mark' ? ' from the latest counterparty mark' : ' from the trade confirmation')) +
      '; contract rate ' + (isNum(p.contract) ? p.contract.toFixed(4) : 'n/a');
    if (p.pxSrc === 'velocity') return 'Forward rate from ' + (p.markSource || 'the counterparty mark') + (p.pxN ? ', ' + dLong(p.pxN) : '') + '; contract rate ' + (isNum(p.contract) ? p.contract.toFixed(4) : 'n/a');
    var t = { live: 'Live Bloomberg price', cantor: 'Cantor closing mark', bbg: 'Bloomberg close', trade: 'Last trade price: no later mark', mark: 'Unlisted, outside Cantor: at cost', accrued: 'Unlisted, outside Cantor: cost plus accrued dividend', later: 'Next available mark', setting: 'Fallback rate from settings' }[p.pxSrc] || '';
    return t + (p.pxN && p.pxSrc !== 'live' ? ', ' + dLong(p.pxN) : '');
  }

  function renderMid(rep) {
    var M = rep.M, V = rep.V, P = byKey(rep), keys = ['day', 'mtd', 'qtd', 'ytd', 'itd'].filter(function (k) { return P[k] && P[k].r; });
    // strategies
    var strat = {};
    var allSecs = {};
    Object.keys(V.pos).forEach(function (s) { allSecs[s] = 1; });
    keys.forEach(function (k) { Object.keys(bySec(M, P[k].r, false)).forEach(function (s) { allSecs[s] = 1; }); });
    Object.keys(allSecs).forEach(function (sec) {
      var m = M.meta[sec]; if (!m) return;
      var s = strat[m.strategy] = strat[m.strategy] || { name: m.strategy, long: 0, short: 0, pnl: {} };
      var p = V.pos[sec]; if (p) { if (p.mv >= 0) s.long += p.mv; else s.short += p.mv; }
      keys.forEach(function (k) { s.pnl[k] = (s.pnl[k] || 0) + secPnl(P[k].r, sec); });
    });
    var rows = Object.keys(strat).map(function (k) { return strat[k]; }).sort(function (a, b) { return (b.long - b.short) - (a.long - a.short) || a.name.localeCompare(b.name); });
    var head = '<thead><tr><th>Strategy</th><th>Net MV</th><th>% NAV</th>' + keys.map(function (k) { return '<th>' + P[k].label + '</th>'; }).join('') + '</tr></thead>';
    var cashY = cashYield(rep, keys, Object.keys(allSecs).filter(function (sec) { return M.meta[sec] && M.meta[sec].strategy === 'Cash Management'; }));
    var body = rows.map(function (s) {
      var net = s.long + s.short;
      var tr = '<tr><td>' + esc(s.name) + '</td><td>' + money(net) + '</td><td>' + (V.nav ? pct(net / V.nav, true) : '') + '</td>' + keys.map(function (k) { return '<td class="' + cls(s.pnl[k]) + '">' + money(s.pnl[k]) + '</td>'; }).join('') + '</tr>';
      if (s.name === 'Cash Management' && cashY.any) tr += '<tr class="sub"><td>Implied return on average balance' + eMark(cashY.est) + '</td><td></td><td></td>' + keys.map(function (k) {
        var c = cashY.byKey[k];
        return c ? '<td title="' + esc(c.tip) + '">' + pct(c.ret, false, 2) + '</td>' : '<td></td>';
      }).join('') + '</tr>';
      return tr;
    }).join('');
    var histLevel = keys.map(function (k) { return P[k].r.attr.unitemised || 0; });
    var fundLevel = keys.map(function (k, i) {
      var r = P[k].r, gs = bySec(M, r, prefs.mode === 'net'), posSum = 0;
      Object.keys(gs).forEach(function (sec) { posSum += gs[sec]; });
      return (prefs.mode === 'net' ? r.net : r.gross) - posSum - histLevel[i];
    });
    if (histLevel.some(function (v) { return Math.abs(v) >= 0.5; })) body += '<tr class="sub"><td>Not explained, before ' + dShort(M.bookN) + eMark(true) + '</td><td></td><td></td>' + histLevel.map(function (v) { return '<td class="' + cls(v) + '">' + money(v) + '</td>'; }).join('') + '</tr>';
    body += '<tr class="sub"><td>' + (prefs.mode === 'net' ? 'Fund level: FX, interest, financing, expenses' : 'Fund level: FX and interest') + '</td><td></td><td></td>' + fundLevel.map(function (v) { return '<td class="' + cls(v) + '">' + money(v) + '</td>'; }).join('') + '</tr>';
    var posMV = V.longMV + (V.privateMV || 0) + (V.fwdMV || 0) + V.shortMV + V.swapMV;
    body += '<tr class="key"><td>' + (prefs.mode === 'net' ? 'Net PnL' : 'Gross PnL') + '</td><td>' + money(posMV) + '</td><td>' + (V.nav ? pct(posMV / V.nav, true) : '') + '</td>' +
      keys.map(function (k) { var v = prefs.mode === 'net' ? P[k].r.net : P[k].r.gross; return '<td class="' + cls(v) + '">' + money(v) + '</td>'; }).join('') + '</tr>';
    $('stratP').innerHTML = '<div class="ph"><h2>By strategy</h2>' + segHtml() + '</div><div class="pb tw"><table class="st">' + head + '<tbody>' + body + '</tbody></table>' +
      (prefs.mode === 'net' ? '<p class="note">Strategies carry their own commissions and taxes; financing and fund expenses sit at fund level.</p>' : '') + (cashY.any ? '<p class="note">' + cashY.note + '</p>' : '') + '</div>';

    // exposure and cash
    var pvMV = V.privateMV || 0, gross = V.longMV + pvMV - V.shortMV + V.swapLongN - V.swapShortN, net = V.longMV + pvMV + V.shortMV + V.swapLongN + V.swapShortN;
    function tile(lbl, v) { return '<div><b>' + lbl + '</b><span>' + (V.nav ? pct(v / V.nav, false, 1) : 'n/a') + '</span><em>' + moneyC(v) + '</em></div>'; }
    var ex = '<div class="expo">' + tile('Long', V.longMV + pvMV + V.swapLongN) + tile('Short', -(V.shortMV + V.swapShortN)) + tile('Gross', gross) + tile('Net', net) + '</div>';
    var rc = M.rates || {}, r = rc.spreads || { debitBp: 150, shortRebateBp: -100, creditBp: -70 }, pbc = rc.primeBenchmarkCcy || null, swc = rc.swapCash || {};
    function basisOf(c) { return /^(GBP|CAD|AUD|NZD|HKD|SGD|ZAR|NOK|ILS)$/.test(c) ? 365 : 360; }
    function line(label, amt, ccy, v, rateCcy, spb, extra) {
      var rt = rateCcy ? E.rateAt(M, rateCcy, rep.vN, B) : null, eff = rt && isNum(spb) ? rt.pct + spb / 100 : (isNum(extra) ? extra : null);
      var note = rt && isNum(spb) ? benchName(M, rateCcy) + ' ' + rt.pct.toFixed(2) + '% ' + (spb >= 0 ? '+' : '') + (spb / 100).toFixed(2) + '%' + (rt.src === 'setting' ? ', set rate' : ', Bloomberg') : '';
      var perDay = eff !== null ? v * eff / 100 / basisOf(rateCcy || 'USD') : null;
      return '<tr><td>' + label + '</td><td>' + (isNum(amt) ? qty(Math.round(amt)) : '') + '</td><td>' + money(v) + '</td><td title="' + esc(note) + '">' + (eff !== null ? eff.toFixed(2) + '%' : '<span class="fnt">n/a</span>') + '</td><td class="' + cls(perDay) + '">' + (perDay !== null ? money(perDay) : '') + '</td></tr>';
    }
    var cRows = '';
    Object.keys(V.pos).forEach(function (sec) {
      var m = M.meta[sec]; if (!m || m.instrument !== 'mmf') return;
      var y = M.daily && M.daily.mmfYield ? M.daily.mmfYield[sec] : null;
      cRows += line(esc(m.ticker) + ' <span class="fnt">money market fund</span>', V.pos[sec].mvL, m.ccy, V.pos[sec].mv, null, null, y ? y.pct : null);
    });
    Object.keys(V.bucket).map(function (k) { return V.bucket[k]; }).filter(function (bk) { return bk.kind === 'cash'; }).sort(function (a, b) { return Math.abs(b.v) - Math.abs(a.v); }).forEach(function (bk) {
      var proceeds = Math.max(0, V.shortProceeds[bk.ccy] || 0), rest = bk.amt - proceeds, fx = bk.amt ? bk.v / bk.amt : 0;
      if (proceeds) {
        cRows += line(esc(bk.ccy) + ' <span class="fnt">short sale proceeds</span>', proceeds, bk.ccy, proceeds * fx, pbc || bk.ccy, r.shortRebateBp || 0);
        cRows += line(esc(bk.ccy) + ' <span class="fnt">' + (rest < 0 ? 'debit' : 'credit') + ' balance</span>', rest, bk.ccy, rest * fx, pbc || bk.ccy, rest < 0 ? (r.debitBp || 0) : (r.creditBp || 0));
      } else cRows += line(esc(bk.ccy), bk.amt, bk.ccy, bk.v, pbc || bk.ccy, bk.amt < 0 ? (r.debitBp || 0) : (r.creditBp || 0));
    });
    Object.keys(V.swapCash).sort().forEach(function (c) {
      var amt = V.swapCash[c], f = E.fxAt(M, c, rep.vN, B, rep.live), bp = E.num((swc[c] || swc.default || {}).bp);
      cRows += line(esc(c) + ' <span class="fnt">swap account cash</span>', amt, c, amt * (f ? f.fx : 0), c, isNum(bp) ? bp : (r.creditBp || 0));
    });
    if (Math.abs(V.fundBal) >= 0.5) cRows += '<tr><td>' + esc(M.base) + ' <span class="fnt">outside Cantor, net</span>' + eMark(true) + '</td><td>' + qty(Math.round(V.fundBal)) + '</td><td>' + money(V.fundBal) + '</td><td><span class="fnt">n/a</span></td><td></td></tr>';
    var bn = benchName(M, pbc || 'USD');
    $('cashP').innerHTML = '<div class="ph"><h2>Exposure and cash</h2><span class="hint">% of NAV; the money market fund counts as cash</span></div><div class="pb">' + ex +
      '<h3>Cash and money market</h3><div class="tw"><table class="mini"><thead><tr><th>Balance</th><th>Local</th><th>' + esc(M.base) + '</th><th>Rate</th><th>Per day, est.</th></tr></thead><tbody>' + (cRows || '<tr><td colspan="5" class="fnt">No balances.</td></tr>') + '</tbody></table></div>' +
      '<p class="note">Prime account: debit balances pay ' + bn + ' +' + ((r.debitBp || 0) / 100).toFixed(2) + '%, credit balances earn ' + bn + ' ' + ((r.creditBp || 0) / 100).toFixed(2) + '% and short sale proceeds ' + bn + ' ' + ((r.shortRebateBp || 0) / 100).toFixed(2) + '%' + (pbc ? ', in every currency' : '') + '. Swap account cash earns its own currency\'s benchmark less Cantor\'s spread. The money market fund earns its latest monthly yield.</p></div>';
  }
  // implied return on the Cash Management line: its gross income over its average daily balance, annualised on the
  // money market fund's own day basis (actual/360 for USD), so it compares with the fund's quoted yield
  function cashYield(rep, keys, secs) {
    var M = rep.M, P = byKey(rep), out = { any: false, est: false, byKey: {}, note: '' }, hist = false, open = 0;
    if (!secs.length || !M.daily) return out;
    var basis = 360;
    secs.forEach(function (sec) { var y = M.daily.mmfYield && M.daily.mmfYield[sec]; if (y && y.basis) basis = y.basis; });
    keys.forEach(function (k) {
      if (k === 'day' || !P[k] || !P[k].r) return;
      var r = P[k].r, gs = bySec(M, r, false), inc = 0, est = false;
      secs.forEach(function (sec) { inc += gs[sec] || 0; if (secEst(M, r, sec)) est = true; });
      var b = E.avgBalance(M, secs, P[k].a, rep.vN);
      if (!b.avg || !b.days) return;
      if (b.histDays) hist = true;
      open = b.open;
      var ret = inc / b.avg / b.days * basis;
      out.byKey[k] = { ret: ret, tip: 'Income ' + moneyPlain(inc) + ' on an average balance of ' + moneyPlain(b.avg) + ' over ' + b.days + ' days, annualised on an actual/' + basis + ' basis' };
      out.any = true; if (est || b.est) out.est = true;
    });
    out.note = 'Implied return: the Cash Management line\'s gross income divided by its average daily balance, annualised on an actual/' + basis + ' basis so it compares with the money market fund\'s quoted yield. ' +
      'From ' + dLong(M.bookN) + ' the balance is Cantor\'s daily holding, and the current month\'s income is accrued at the latest monthly yield until Cantor pays it.' +
      (hist ? ' Before ' + dLong(M.bookN) + ' the daily balance is not yet known, so the ' + dShort(M.bookN) + ' holding of ' + moneyPlain(open) + ' is used (estimate) until Cantor\'s July and August statements are loaded.' : '');
    return out;
  }
  function benchName(M, ccy) { var b = M.rates && M.rates.benchmarks && M.rates.benchmarks[ccy]; return b && b.name ? b.name : (b && b.ticker ? b.ticker.replace(/ Index$/, '') : ccy); }

  // ---------------------------------------------------------------- fund costs
  function renderCosts(rep) {
    var M = rep.M, P = byKey(rep), keys = ['day', 'mtd', 'qtd', 'ytd', 'itd'].filter(function (k) { return P[k] && P[k].r; });
    var head = '<thead><tr><th>Cost</th>' + keys.map(function (k) { return '<th>' + P[k].label + '</th>'; }).join('') + '</tr></thead>';
    var rows = COST_ROWS.map(function (k) {
      var vals = keys.map(function (pk) { return P[pk].r.costs[k] || 0; });
      if (vals.every(function (v) { return Math.abs(v) < 0.5; }) && k !== 'commission' && k !== 'debit_interest') return '';
      return '<tr><td>' + E.LABELS[k] + '</td>' + keys.map(function (pk, i) { return '<td>' + money(vals[i]) + eMark(P[pk].r.est[k]) + '</td>'; }).join('') + '</tr>';
    }).join('');
    rows += '<tr class="tot"><td>Total fund costs</td>' + keys.map(function (pk) { return '<td>' + money(P[pk].r.totalCosts) + eMark(P[pk].r.estimated > 0.5) + '</td>'; }).join('') + '</tr>';
    rows += '<tr class="ret"><td>As % of NAV, annualised</td>' + keys.map(function (pk) { var r = P[pk].r, d = Math.max(1, r.b - r.a); return '<td>' + (r.denom > 0 ? pct(r.totalCosts / r.denom * 365 / d, false) : '') + '</td>'; }).join('') + '</tr>';
    rows += '<tr class="sec"><td colspan="' + (keys.length + 1) + '">Income earned, included in gross</td></tr>';
    ['credit_interest', 'short_rebate', 'mmf_income'].forEach(function (k) { rows += '<tr class="sub"><td>' + E.LABELS[k] + '</td>' + keys.map(function (pk) { var v = P[pk].r.income[k] || 0; return '<td class="' + cls(v) + '">' + money(v) + eMark(P[pk].r.est[k]) + '</td>'; }).join('') + '</tr>'; });
    // Cantor terms
    var r = M.rates || {}, spd = r.spreads || {}, terms = '', pb = benchName(M, r.primeBenchmarkCcy || 'USD');
    function bp(x) { return (x >= 0 ? '+' : '') + ((x || 0) / 100).toFixed(2) + '%'; }
    terms += '<dl class="kv"><dt>Debit balances</dt><dd>' + pb + ' ' + bp(spd.debitBp) + '</dd>' +
      '<dt>Short sale proceeds</dt><dd>' + pb + ' ' + bp(spd.shortRebateBp) + '</dd>' +
      '<dt>Credit balances</dt><dd>' + pb + ' ' + bp(spd.creditBp) + '</dd>';
    Object.keys(r.swap || {}).forEach(function (c) { var s = r.swap[c]; terms += '<dt>Equity swaps, ' + esc(c) + '</dt><dd>' + benchName(M, c) + ' ' + bp(s.longBp) + ' long, ' + bp(s.shortBp) + ' short</dd>'; });
    Object.keys(r.swapCash || {}).forEach(function (c) { terms += '<dt>Swap account cash, ' + esc(c) + '</dt><dd>' + benchName(M, c) + ' ' + bp(r.swapCash[c].bp) + '</dd>'; });
    Object.keys(rep.M.daily && rep.M.daily.mmfYield || {}).forEach(function (sec) { var y = rep.M.daily.mmfYield[sec]; if (y) terms += '<dt>' + esc(E.tickerOf(sec)) + ' yield</dt><dd>' + y.pct.toFixed(3) + '%' + (y.from ? ', ' + esc(y.from) + ' income' : '') + '</dd>'; });
    terms += '</dl>';
    var comm = r.commission || {}, cm = Object.keys(comm).sort().map(function (c) { var x = comm[c]; return '<tr><td>' + esc(c) + '</td><td>' + (x.cps ? x.cps + ' cps' : (x.lowBp || 0) + 'bp') + '</td><td>' + (x.min ? esc((x.minCcy || '') + ' ' + x.min) : '') + '</td></tr>'; }).join('');
    var bm = r.benchmarks || {}, ccys = {};
    Object.keys(rep.V.bucket).forEach(function (k) { if (rep.V.bucket[k].kind !== 'fund') ccys[r.primeBenchmarkCcy && rep.V.bucket[k].kind === 'cash' ? r.primeBenchmarkCcy : rep.V.bucket[k].ccy] = 1; });
    Object.keys(bm).forEach(function (c) { if (c === 'USD' || c === 'GBP') ccys[c] = 1; });
    var rates = Object.keys(ccys).sort().map(function (c) {
      var rt = E.rateAt(M, c, rep.vN, B);
      return '<tr><td>' + esc(c) + '</td><td>' + esc(bm[c] && bm[c].ticker || '') + '</td><td>' + (rt ? rt.pct.toFixed(3) + '%' : '<span class="warn">not set</span>') + '</td><td class="fnt">' + (rt ? (rt.src === 'bbg' ? 'Bloomberg ' + dShort(rt.n) : 'Setting' + (isNum(rt.n) ? ', ' + dShort(rt.n) : '')) : '') + '</td></tr>';
    }).join('');
    $('costP').innerHTML = '<div class="ph"><h2>Fund costs</h2><span class="hint">Cantor\'s charges and accruals as reported; between reports, accrued from Cantor\'s rates <sup class="e">e</sup></span></div>' +
      '<div class="pb"><div class="tw"><table class="st">' + head + '<tbody>' + rows + '</tbody></table></div>' +
      '<div class="cols3"><div><h3>Cantor financing terms</h3>' + terms + '<p class="note">' + esc(r.primeNote || 'From the prime broker\'s rate card.') + ' Hard-to-borrow stocks are charged as Cantor posts them.</p></div>' +
      '<div><h3>Benchmark rates in use</h3><div class="tw"><table class="mini"><thead><tr><th>Ccy</th><th>Ticker</th><th>Rate</th><th>Source</th></tr></thead><tbody>' + rates + '</tbody></table></div></div>' +
      '<div><h3>Commission schedule, low touch</h3><div class="tw" style="max-height:220px;overflow:auto"><table class="mini"><thead><tr><th>Market</th><th>Rate</th><th>Minimum</th></tr></thead><tbody>' + cm + '</tbody></table></div><p class="note">Used only when Cantor has not reported a trade\'s commission. Exchange fees and taxes come from Cantor.</p></div></div></div>';
  }

  // ---------------------------------------------------------------- reconciliation with Cantor
  // ---------------------------------------------------------------- stress tests
  var CASES = [
    ['hold', 'Deals hold', 'Announced deals stay at today\'s price. Everything else moves with the scenario.'],
    ['break', 'Deals break', 'Announced deals drop to their break price, then fall with the scenario as well.'],
    ['all', 'Everything at once', 'Deals break, unlisted holdings fall like European equities, and share class premiums close.']
  ];
  function showTab(raw) {
    var has = !!(raw.stress && raw.stress.scenarios && raw.stress.scenarios.length), on = has && location.hash === '#stress';
    $('tabs').hidden = !has;
    $('fundV').hidden = on; $('stressV').hidden = !on;
    $('tabFund').setAttribute('aria-selected', String(!on)); $('tabStress').setAttribute('aria-selected', String(on));
  }
  function pct1(v) { return isNum(v) ? (v > 0.0005 ? '+' : v < -0.0005 ? '-' : '') + (Math.abs(v) * 100).toFixed(1) + '%' : 'n/a'; }
  function dRange(sc) { return dLong(E.dn(sc.from)) + ' to ' + dLong(E.dn(sc.to)); }
  function renderStress(rep, cfg) {
    if (!cfg || !cfg.scenarios || !cfg.scenarios.length) return;
    var M = rep.M, V = rep.V, nav = V.nav, R = {};
    cfg.scenarios.forEach(function (sc) { R[sc.id] = {}; CASES.forEach(function (c) { R[sc.id][c[0]] = E.stress(M, V, cfg, sc, c[0]); }); });
    var worst = null, worstSwap = null;
    cfg.scenarios.forEach(function (sc) { CASES.forEach(function (c) {
      var r = R[sc.id][c[0]];
      if (!worst || r.pnl < worst.r.pnl) worst = { sc: sc, c: c, r: r };
      if (!worstSwap || r.swap < worstSwap.r.swap) worstSwap = { sc: sc, c: c, r: r };
    }); });
    var flatF = {}; Object.keys(cfg.factors || {}).forEach(function (k) { flatF[k] = 0; });
    var flatFx = {}; cfg.scenarios.forEach(function (sc) { Object.keys(sc.fx || {}).forEach(function (k) { flatFx[k] = 0; }); });
    var flat = E.stress(M, V, cfg, { id: 'flat', eu: 0, fx: flatFx, f: flatF }, 'break');
    var sel = cfg.scenarios.filter(function (s) { return s.id === prefs.stSc; })[0] || worst.sc;

    // scenarios
    var lo = 0, hi = 0;
    cfg.scenarios.forEach(function (sc) { CASES.forEach(function (c) { var p = R[sc.id][c[0]].pct || 0; lo = Math.min(lo, p); hi = Math.max(hi, p); }); });
    var step = niceStep(Math.max(hi - lo, 0.001) / 4); lo = Math.floor(lo / step - 0.15) * step; hi = hi > 0 ? Math.ceil(hi / step + 0.15) * step : step * 0.4;
    function x(p) { return ((p - lo) / (hi - lo) * 100).toFixed(2) + '%'; }
    var ticks = []; for (var t = Math.ceil(lo / step - 1e-9) * step; t <= hi + 1e-9; t += step) ticks.push(Math.abs(t) < 1e-9 ? 0 : t);
    var grid = ticks.map(function (v) { return '<u' + (v === 0 ? ' class="z"' : '') + ' style="left:' + x(v) + '"></u>'; }).join('');
    var rows = cfg.scenarios.map(function (sc) {
      var ps = CASES.map(function (c) { return R[sc.id][c[0]].pct || 0; }), a = Math.min.apply(null, ps), b = Math.max.apply(null, ps);
      var tip = sc.name + ': ' + CASES.map(function (c) { var r = R[sc.id][c[0]]; return c[1].toLowerCase() + ' ' + moneyC(r.pnl, true) + ' (' + pct1(r.pct) + ')'; }).join(', ');
      return '<tr' + (sc.id === sel.id ? ' class="sel"' : '') + ' title="' + esc(tip) + '"><td><button type="button" class="pick" data-stsc="' + esc(sc.id) + '" aria-pressed="' + (sc.id === sel.id) + '">' + esc(sc.name) + eMark(sc.est) + '</button><small>' + esc(dRange(sc)) + '</small></td>' +
        CASES.map(function (c) { var r = R[sc.id][c[0]]; return '<td class="' + clsP(r.pct) + '">' + pct1(r.pct) + '<small>' + moneyC(r.pnl, true) + '</small></td>'; }).join('') +
        '<td class="rc"><div class="rng">' + grid + '<s style="left:' + x(a) + ';width:' + ((b - a) / (hi - lo) * 100).toFixed(2) + '%"></s>' +
        CASES.map(function (c, i) { return '<i class="sd ' + c[0] + '" style="left:' + x(ps[i]) + '"></i>'; }).join('') + '</div></td>' +
        '<td>' + pct1(sc.us) + '</td><td>' + pct1(sc.eu) + '</td></tr>';
    }).join('');
    $('stSumP').innerHTML = '<div class="ph"><h2>Historical stress tests</h2><span class="hint">Today\'s book taken through past market falls. NAV ' + moneyPlain(nav) + ', ' + (S.live ? 'live prices' : dLong(S.vN)) + '</span></div><div class="pb">' +
      '<div class="expo"><div><b>Worst result</b><span class="neg">' + moneyC(worst.r.pnl, true) + '</span><em>' + pct1(worst.r.pct) + ' of NAV: ' + esc(worst.sc.name) + ', ' + worst.c[1].toLowerCase() + '</em></div>' +
      '<div><b>Deals break, markets flat</b><span class="' + cls(flat.pnl) + '">' + moneyC(flat.pnl, true) + '</span><em>' + pct1(flat.pct) + ' of NAV</em></div>' +
      '<div><b>Most cash needed for swaps</b><span>' + (worstSwap.r.swap < 0 ? moneyC(-worstSwap.r.swap) : 'None') + '</span><em>' + (worstSwap.r.swap < 0 ? esc(worstSwap.sc.name) + ', ' + worstSwap.c[1].toLowerCase() : 'Swaps gain in every scenario') + '</em></div>' +
      '<div><b>In the money market fund</b><span>' + moneyC(V.mmfMV) + '</span><em>' + (nav ? (V.mmfMV / nav * 100).toFixed(1) + '% of NAV' : '') + ', assumed to hold its value</em></div></div>' +
      '<div class="cases">' + CASES.map(function (c) { return '<div><b><i class="sd ' + c[0] + '"></i>' + c[1] + '</b>' + c[2] + '</div>'; }).join('') + '</div>' +
      '<div class="tw"><table class="st stress-t"><thead><tr><th>Scenario</th>' + CASES.map(function (c) { return '<th>' + c[1].replace(' at once', '<br>at once') + '</th>'; }).join('') + '<th class="rc">Change in NAV<div class="rng ax">' + ticks.map(function (v) { return '<span style="left:' + x(v) + '">' + (Math.abs(v) < 1e-9 ? '0' : (v * 100).toFixed(step < 0.01 ? 1 : 0)) + '%</span>'; }).join('') + '</div></th><th>S&amp;P 500</th><th>European<br>equities</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
      '<p class="note">Assumes nothing is sold or hedged on the way down, and leaves out income, financing and changes in margin terms. It shows the size of the loss, not its likelihood. Pick a scenario to see it by holding. <sup class="e">e</sup> marks results that use estimated share price moves.</p></div>';

    // by holding
    var kase = prefs.stCase, res = R[sel.id][kase], H = cfg.holdings || {}, groups = {};
    Object.keys(V.pos).forEach(function (sec) { var m = M.meta[sec], g = groups[m.group] = groups[m.group] || { name: m.group, legs: [], pnl: 0, mv: 0 }; g.legs.push(sec); g.pnl += res.pos[sec].pnl; g.mv += Math.abs(V.pos[sec].mv); });
    var list = Object.keys(groups).map(function (k) { return groups[k]; }), minor = list.filter(function (g) { return g.mv < nav * 0.0001 && Math.abs(g.pnl) < nav * 0.0001; });
    list = list.filter(function (g) { return minor.indexOf(g) < 0; }).sort(function (a, b) { return a.pnl - b.pnl; });
    function fname(k) { var F = (cfg.factors || {})[k]; return F ? F.desc || F.label : 'European equities'; }
    function why(sec) {
      var o = res.pos[sec], h = H[sec] || {}, F = (cfg.factors || {})[h.factor], base = fname(h.factor) + (o.est && F ? '; estimated, sensitivity ' + F.beta.toFixed(2) + ' to European equities' : '');
      if (o.rule === 'factor') return base;
      if (o.rule === 'market') return 'Not mapped: moves with European equities';
      if (o.rule === 'deal') return 'Deal goes ahead: stays at today\'s price';
      if (o.rule === 'closing') return h.why || 'Deal closing: treated as cash due';
      if (o.rule === 'break') return 'Break price of ' + price(h.deal.breakPx) + ', then: ' + base;
      if (o.rule === 'unlisted') return kase === 'all' ? 'Marked down with European equities' : 'Stays at its carrying value';
      if (o.rule === 'parity') return 'Premium closes: priced at ' + (h.parity.ratio || 1) + ' x ' + (M.meta[h.parity.sec] || {}).ticker;
      if (o.rule === 'fwd') return 'Hedge: moves with ' + o.ccy + '/' + M.base;
      return 'No change assumed';
    }
    var mx = list.reduce(function (s, g) { return Math.max(s, Math.abs(g.pnl)); }, Math.abs(res.fxBal)) || 1;
    function bar(v) { return '<div class="track">' + (Math.abs(v) < 0.5 ? '' : '<i class="' + (v > 0 ? 'g' : 'l') + '" style="width:' + (Math.abs(v) / mx * 50).toFixed(2) + '%"></i>') + '</div>'; }
    function cells(v) { return '<td class="' + cls(v) + '">' + money(v) + '</td><td class="' + cls(v) + '">' + (nav ? pct1(v / nav) : '') + '</td>'; }
    function line(sec, single) {
      var o = res.pos[sec], p = V.pos[sec], m = M.meta[sec], q = sel.fx || {}, fq = m.ccy === M.base ? 0 : (q[m.ccy] || 0);
      var mv = o.rule === 'fwd' || !p.px ? null : (o.px1 / p.px) * (1 + fq) / (1 + o.fx) - 1;
      return '<tr class="' + (single ? 'grp' : 'leg') + '"><td>' + esc(m.ticker) + instChip(m) + '</td>' + cells(o.pnl) + '<td class="bcell">' + (single ? bar(o.pnl) : '') + '</td><td>' + (mv === null ? '' : Math.abs(mv) < 0.0005 ? '<span class="fnt">0.0%</span>' : pct1(mv)) + eMark(o.est) + '</td>' +
        '<td>' + (o.ccy === M.base ? '<span class="fnt">-</span>' : esc(o.ccy) + ' ' + pct1(o.fx)) + '</td><td class="why">' + esc(why(sec)) + '</td></tr>';
    }
    var body = list.map(function (g) {
      if (g.legs.length === 1) return line(g.legs[0], true);
      g.legs.sort(function (a, b) { return Math.abs(V.pos[b].mv) - Math.abs(V.pos[a].mv); });
      return '<tr class="grp"><td>' + esc(g.name) + '</td>' + cells(g.pnl) + '<td class="bcell">' + bar(g.pnl) + '</td><td></td><td></td><td></td></tr>' + g.legs.filter(function (s) { return Math.abs(V.pos[s].mv) >= nav * 0.0001 || Math.abs(res.pos[s].pnl) >= 50; }).map(function (s) { return line(s, false); }).join('');
    }).join('');
    var mn = minor.reduce(function (s, g) { return s + g.pnl; }, 0);
    if (Math.abs(mn) >= 0.5) body += '<tr class="grp"><td>Other small holdings</td>' + cells(mn) + '<td></td><td></td><td></td><td></td></tr>';
    body += '<tr class="grp"><td>Cash and swap balances</td>' + cells(res.fxBal) + '<td class="bcell">' + bar(res.fxBal) + '</td><td></td><td></td><td class="why">Currency effect on balances outside ' + esc(M.base) + '</td></tr>';
    body += '<tr class="key"><td>Change in NAV</td><td>' + money(res.pnl) + '</td><td>' + pct1(res.pct) + '</td><td></td><td></td><td></td><td class="why">' + moneyPlain(nav) + ' to ' + moneyPlain(res.nav1) + '</td></tr>';
    $('stPosP').innerHTML = '<div class="ph"><h2>By holding</h2><span class="ctl"><select id="stSel" aria-label="Scenario">' + cfg.scenarios.map(function (s) { return '<option value="' + esc(s.id) + '"' + (s.id === sel.id ? ' selected' : '') + '>' + esc(s.name) + '</option>'; }).join('') + '</select>' +
      '<div class="seg" role="group" aria-label="Case">' + CASES.map(function (c) { return '<button type="button" data-stcase="' + c[0] + '" aria-pressed="' + (c[0] === kase) + '">' + c[1] + '</button>'; }).join('') + '</div></span></div>' +
      '<div class="pb tw"><table class="st pos-t hold-t"><thead><tr><th>Holding</th><th>' + esc(M.base) + '</th><th>% NAV</th><th style="text-align:center">Loss <span class="fnt">|</span> Gain</th><th>Price move</th><th>Currency</th><th class="l">What is assumed</th></tr></thead><tbody>' + body + '</tbody></table>' +
      '<p class="note">On swaps, the currency move applies to the PnL only; the currency effect on their financing side is netted within cash and swap balances.</p></div>';

    // moves applied, break prices and sources
    var fk = Object.keys(cfg.factors || {}), ck = Object.keys(flatFx).filter(function (c) { return Object.keys(V.pos).some(function (s) { return M.meta[s].ccy === c || res.pos[s].ccy === c; }) || Object.keys(V.bucket).some(function (k) { return V.bucket[k].ccy === c; }); });
    function mrow(label, fn, sub) { return '<tr><td>' + label + (sub ? ' <span class="fnt">' + esc(sub) + '</span>' : '') + '</td>' + cfg.scenarios.map(function (sc) { var v = fn(sc); return '<td>' + pct1(v.r) + eMark(v.est) + '</td>'; }).join('') + '</tr>'; }
    var moves = mrow('S&amp;P 500', function (sc) { return { r: sc.us }; }) + mrow('European equities', function (sc) { return { r: sc.eu }; }, 'local currency') +
      fk.map(function (k) { var F = cfg.factors[k]; return mrow(esc(F.label), function (sc) { return E.stressMove(cfg, sc, k); }, isNum(F.beta) ? 'sensitivity ' + F.beta.toFixed(2) : ''); }).join('') +
      ck.map(function (c) { return mrow(esc(c) + ' against ' + esc(M.base), function (sc) { return { r: (sc.fx || {})[c] }; }); }).join('');
    var deals = Object.keys(H).filter(function (s) { return H[s].deal && V.pos[s] && H[s].deal.status !== 'closing' && isNum(H[s].deal.breakPx); }).map(function (s) {
      var d = H[s].deal, p = V.pos[s];
      return '<tr><td>' + esc(M.meta[s].ticker) + '</td><td>' + price(p.px) + '</td><td>' + (isNum(d.offer) ? price(d.offer) : '') + '</td><td>' + price(d.breakPx) + '</td><td>' + pct1(d.breakPx / p.px - 1) + '</td><td>' + money(flat.pos[s].pnl) + '</td></tr>';
    }).join('');
    $('stSrcP').innerHTML = '<div class="ph"><h2>Moves applied</h2><span class="hint">Share prices with dividends, in local currency</span></div><div class="pb"><div class="tw"><table class="mini"><thead><tr><th>Move over the scenario</th>' + cfg.scenarios.map(function (s) { return '<th>' + esc(s.short || s.name) + '</th>'; }).join('') + '</tr></thead><tbody>' + moves + '</tbody></table></div>' +
      '<div class="grid2" style="gap:20px"><div><h3>If the deals break</h3><div class="tw"><table class="mini"><thead><tr><th>Deal</th><th>Price now</th><th>Offer</th><th>Break price</th><th>Fall</th><th>' + esc(M.base) + '</th></tr></thead><tbody>' + (deals || '<tr><td colspan="6" class="fnt">No open deals.</td></tr>') + '</tbody></table></div>' + (cfg.breakSource ? '<p class="note">Break prices from ' + esc(cfg.breakSource) + '.</p>' : '') + '</div>' +
      '<div><h3>Sources</h3><ul class="src-list">' + (cfg.sources || []).map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ul></div></div></div>';
  }

  function renderRecon(rep) {
    var R = rep.recon, el = $('reconP'), M = rep.M;
    if (!R) { el.innerHTML = '<div class="ph"><h2>Check against Cantor</h2></div><div class="pb"><p class="note">Appears once a Cantor statement has been loaded. It compares Cantor\'s positions and balances with the trades and activity recorded since inception.</p></div>'; return; }
    var posRows = R.pos.map(function (p) {
      var m = M.meta[p.sec] || { ticker: p.sec };
      return '<tr class="' + (p.ok && p.pxOk !== false ? '' : 'bad') + '"><td>' + esc(m.ticker) + '</td><td>' + qty(p.stmt) + '</td><td>' + qty(p.ledger) + '</td><td>' + (p.ok ? 'matches' : qty(p.diff)) + '</td>' +
        '<td>' + (isNum(p.cantorPx) ? price(p.cantorPx) : '') + '</td><td>' + (isNum(p.bbgPx) ? price(p.bbgPx) : '<span class="fnt">' + (BBG.histAt ? 'n/a' : 'Bloomberg PC') + '</span>') + '</td><td>' + (isNum(p.pxDiff) ? pct(p.pxDiff, true) : '') + '</td></tr>';
    }).join('');
    var cashRows = R.cash.map(function (c) {
      return '<tr class="' + (c.ok ? '' : 'bad') + '"><td>' + esc(c.ccy) + (c.kind === 'swap' ? ' swap, cash less cost' : '') + '</td><td>' + qty(Math.round(c.stmt)) + '</td><td>' + qty(Math.round(c.ledger)) + '</td><td>' + (c.ok ? 'matches' : qty(Math.round(c.diff))) + '</td></tr>';
    }).join('');
    var eq = isNum(R.equity) ? '<dl class="kv"><dt>Account value per Cantor, before accruals</dt><dd>' + money(R.equity) + '</dd><dt>Positions and cash at Cantor on this dashboard</dt><dd>' + money(R.navEx) + '</dd><dt>Difference</dt><dd class="' + (Math.abs(R.equityDiff) > 1 ? 'warn' : '') + '">' + money(R.equityDiff) + '</dd></dl>' : '';
    el.innerHTML = '<div class="ph"><h2>Check against Cantor</h2><span class="hint">Statement of ' + dLong(R.S.n) + (R.S.capturedAt ? ', read ' + stamp(R.S.capturedAt) : '') + ' · ' + (R.ok ? '<span class="pos">trades and activity reconcile</span>' : '<span class="warn">differences to resolve</span>') + '</span></div>' +
      '<div class="pb"><div class="grid2" style="gap:20px"><div><h3>Positions: Cantor against ' + (R.base ? 'the ' + dShort(R.base.n) + ' book and later trades' : 'trades since inception') + '</h3><div class="tw"><table class="mini"><thead><tr><th>Security</th><th>Cantor</th><th>From trades</th><th>Difference</th><th>Cantor mark</th><th>BBG close</th><th>Gap</th></tr></thead><tbody>' + (posRows || '<tr><td colspan="7" class="fnt">No positions.</td></tr>') + '</tbody></table></div></div>' +
      '<div><h3>Balances: Cantor against ' + (R.base ? 'the ' + dShort(R.base.n) + ' book and later activity' : 'activity since inception') + '</h3><div class="tw"><table class="mini"><thead><tr><th>Balance</th><th>Cantor</th><th>From activity</th><th>Difference</th></tr></thead><tbody>' + (cashRows || '<tr><td colspan="4" class="fnt">No balances.</td></tr>') + '</tbody></table></div>' + eq + '</div></div>' +
      '<p class="note">Differences mean a trade or cash entry is missing from the sync, or Cantor booked something the sync did not read. Valuations always use Cantor\'s statement; any gap shows in the PnL as "Differences against Cantor statements". Marks more than 0.5% away from the Bloomberg close are highlighted.</p></div>';
  }

  // ---------------------------------------------------------------- data and setup
  var STRATS = ['Merger Arbitrage', 'CVR', 'Share Class Arbitrage', 'HoldCo Discount', 'Special Situations', 'Capital Structure Arbitrage', 'Credit', 'Cash Management', 'Other', 'Unassigned'];
  var EXP_LABEL = { management_fee: 'Management fee', admin_fee: 'Administration', audit_fee: 'Audit and tax', legal_fee: 'Legal', custody_fee: 'Custody', other_fee: 'Other' };
  function renderSetup(rep) {
    var M = rep.M, raw = currentRaw(), edit = S.canEdit && !S.example && S.db;
    var sync = raw.sync || {}, h = '';
    h += '<div class="cols3">';
    h += '<div><h3>Cantor sync</h3><dl class="kv"><dt>Last run</dt><dd>' + (sync.runAt ? stamp(sync.runAt) : 'never') + '</dd><dt>Status</dt><dd>' + esc(sync.status || 'n/a') + '</dd>' +
      '<dt>Statements</dt><dd>' + M.statements.length + (M.statements.length ? ', ' + dShort(M.statements[0].n) + ' to ' + dShort(M.statements[M.statements.length - 1].n) : '') + '</dd><dt>Trades</dt><dd>' + M.trades.length + '</dd><dt>Cash entries</dt><dd>' + M.events.filter(function (e) { return !e.synthetic; }).length + '</dd></dl>' +
      (sync.notes ? '<p class="note">' + esc(sync.notes) + '</p>' : '') +
      '<p class="note">The sync runs in Claude on the PC signed in to the Cantor portal in Chrome. It reads the portal and writes statements, trades and activity here; nothing on this page writes to Cantor.</p></div>';
    h += '<div><h3>Bloomberg connector</h3><dl class="kv"><dt>State</dt><dd>' + esc(bbgStateText()) + '</dd><dt>Tools on this PC</dt><dd>' + esc(BBG.tools.join(', ') || 'none') + '</dd>' + (BBG.version ? '<dt>Connector</dt><dd>' + esc(BBG.version) + '</dd>' : '') +
      '<dt>Closes since inception</dt><dd>' + (BBG.histAt ? 'loaded ' + clock(BBG.histAt) : (BBG.tools.indexOf('bdh') >= 0 ? 'not loaded' : 'needs the bdh tool')) + '</dd></dl>' +
      '<div class="form">' + (BBG.mcp ? '<button class="btn" type="button" id="bbgTest">Test connection</button>' : '') + (BBG.on && BBG.tools.indexOf('bdh') >= 0 ? '<button class="btn" type="button" id="bbgHist">Reload closes</button>' : '') + '<button class="btn" type="button" id="bbgCopy">Copy log</button></div>' +
      '<pre class="log" id="bbgLog">' + esc(BBG.log.slice(-40).join('\n') || 'No connection attempts yet.') + '</pre>' +
      '<p class="note">Live prices and closes stay on this screen only. They are never saved, so other viewers see Cantor\'s marks.</p></div>';
    var f = raw.fund || {};
    h += '<div><h3>Fund</h3><dl class="kv"><dt>Base currency</dt><dd>' + esc(f.baseCcy || 'USD') + '</dd><dt>Inception</dt><dd>' + (f.inception ? dLong(E.dn(f.inception)) : 'n/a') + '</dd><dt>Starting capital</dt><dd>' + money(E.num(f.initialCapital)) + '</dd><dt>Starting units</dt><dd>' + (E.num(f.initialUnits) ? grp(E.num(f.initialUnits)) : 'n/a') + '</dd>' + (f.bookStart ? '<dt>Itemised from</dt><dd>' + dLong(E.dn(f.bookStart)) + '</dd>' : '') + '<dt>Prime broker</dt><dd>' + esc(f.primeBroker || 'Cantor Fitzgerald') + '</dd></dl>' +
      (f.note ? '<p class="note">' + esc(f.note) + '</p>' : '') + '</div>';
    h += '</div>';

    // history before the Cantor book, and balances held outside Cantor
    if (rep.hist && rep.hist.length) {
      h += '<h3>Before the Cantor book</h3><div class="tw"><table class="mini"><thead><tr><th>Period</th><th>Basis</th><th>NAV at start</th><th>NAV at end</th><th>Gross PnL</th><th>Fund costs</th><th>Net PnL</th><th>Net return</th></tr></thead><tbody>' +
        rep.hist.map(function (x) { return '<tr title="' + esc(x.note) + '"><td>' + esc(x.label) + '</td><td>' + (x.official ? 'Administrator' : 'Estimate' + eMark(true)) + '</td><td>' + money(x.navStart) + '</td><td>' + money(x.navEnd) + '</td><td>' + money(x.gross) + '</td><td>' + money(-x.totalCosts) + '</td><td>' + money(x.net) + '</td><td>' + pct(x.netRet, true) + '</td></tr>'; }).join('') + '</tbody></table></div>' +
        rep.hist.map(function (x) { return x.note ? '<p class="note"><b>' + esc(x.label) + '.</b> ' + esc(x.note) + '</p>' : ''; }).join('');
    }
    (f.otherAssets || []).forEach(function (x) { h += '<p class="note"><b>' + esc(x.label || 'Fund assets and liabilities outside Cantor') + ', ' + (E.dn(x.date) !== null ? dLong(E.dn(x.date)) : '') + ': ' + money(E.num(x.amount)) + '.</b> ' + esc(x.detail || '') + '</p>'; });

    // strategies
    var secs = M.secs.filter(function (s) { return / Equity$/.test(s); });
    h += '<h3>Trades and strategies</h3><div class="tw"><table class="mini"><thead><tr><th>Security</th><th>Name</th><th>Trade</th><th>Strategy</th></tr></thead><tbody>' +
      secs.map(function (s, i) {
        var m = M.meta[s];
        return '<tr><td>' + esc(m.ticker) + '</td><td>' + esc(m.name || '') + '</td><td>' + (edit ? '<input id="bg' + i + '" data-sec="' + esc(s) + '" value="' + esc(m.group) + '" aria-label="Trade for ' + esc(m.ticker) + '">' : esc(m.group)) + '</td>' +
          '<td>' + (edit ? '<select id="bs' + i + '" data-sec="' + esc(s) + '" aria-label="Strategy for ' + esc(m.ticker) + '">' + (STRATS.indexOf(m.strategy) < 0 ? [m.strategy] : []).concat(STRATS).map(function (x) { return '<option' + (x === m.strategy ? ' selected' : '') + '>' + esc(x) + '</option>'; }).join('') + '</select>' : esc(m.strategy)) + '</td></tr>';
      }).join('') + '</tbody></table></div>' + (edit && secs.length ? '<div class="form"><button class="btn primary" type="button" id="bookSave">Save trades and strategies</button><span class="msg" id="bookMsg"></span></div>' : '');

    // expense accruals
    var items = (raw.expenses && raw.expenses.items) || [];
    h += '<h3>Fund expense accruals</h3><p class="note">Accrued daily into NAV and reversed as Cantor or the administrator posts the payment. Without an accrual, an expense counts on the day it is paid. Rates are run rates from the administrator\'s accounts to 30 Jun; hover a row for its source.</p>' +
      '<div class="tw"><table class="mini"><thead><tr><th>Expense</th><th>Basis</th><th>Amount</th><th>From</th><th>To</th>' + (edit ? '<th></th>' : '') + '</tr></thead><tbody>' +
      (items.length ? items.map(function (x, i) {
        return '<tr title="' + esc(x.source || '') + '"><td>' + esc(x.name || EXP_LABEL[x.category] || x.category) + '</td><td>' + (x.basis === 'pct_nav' ? '% of NAV a year' : 'Fixed a year') + '</td><td>' + (x.basis === 'pct_nav' ? (E.num(x.rate) || 0).toFixed(2) + '%' : esc(x.ccy || 'USD') + ' ' + grp(E.num(x.amount) || 0)) + '</td><td>' + esc(x.start || 'inception') + '</td><td>' + esc(x.end || '') + '</td>' + (edit ? '<td><button class="btn" type="button" data-del="' + i + '">Remove</button></td>' : '') + '</tr>';
      }).join('') : '<tr><td colspan="6" class="fnt">None set. Management, administration, audit and other fund fees count when paid.</td></tr>') + '</tbody></table></div>';
    if (edit) h += '<div class="form"><label>Expense<select id="xCat">' + Object.keys(EXP_LABEL).map(function (k) { return '<option value="' + k + '">' + EXP_LABEL[k] + '</option>'; }).join('') + '</select></label>' +
      '<label>Basis<select id="xBasis"><option value="fixed">Fixed a year</option><option value="pct_nav">% of NAV a year</option></select></label>' +
      '<label>Amount or %<input id="xAmt" type="number" step="any" inputmode="decimal"></label><label>Currency<input id="xCcy" value="USD" size="4"></label>' +
      '<label>From<input id="xFrom" type="date"></label><label>To<input id="xTo" type="date"></label><button class="btn primary" type="button" id="xAdd">Add accrual</button><span class="msg" id="xMsg"></span></div>';

    // benchmark fallbacks
    var fb = (raw.rates && raw.rates.fallback) || {}, bms = (raw.rates && raw.rates.benchmarks) || {};
    var ccys = Object.keys(bms).sort();
    h += '<h3>Benchmark rates when Bloomberg is not connected</h3><p class="note">On the Bloomberg PC the daily fixings come from Bloomberg. Elsewhere these rates estimate interest Cantor has not yet charged.</p>' +
      '<div class="tw"><table class="mini"><thead><tr><th>Currency</th><th>Benchmark</th><th>Rate %</th><th>As of</th></tr></thead><tbody>' +
      ccys.map(function (c, i) { var x = fb[c] || {}; return '<tr><td>' + esc(c) + '</td><td>' + esc(bms[c].name || bms[c].ticker) + '</td><td>' + (edit ? '<input id="fr' + i + '" data-ccy="' + esc(c) + '" type="number" step="0.001" value="' + (isNum(E.num(x.pct)) ? E.num(x.pct) : '') + '" style="width:90px" aria-label="' + esc(c) + ' rate">' : (isNum(E.num(x.pct)) ? E.num(x.pct).toFixed(3) : 'not set')) + '</td><td>' + (edit ? '<input id="fd' + i + '" data-ccy="' + esc(c) + '" type="date" value="' + esc(x.asOf || '') + '" aria-label="' + esc(c) + ' rate date">' : esc(x.asOf || '')) + '</td></tr>'; }).join('') +
      '</tbody></table></div>' + (edit ? '<div class="form"><button class="btn primary" type="button" id="rateSave">Save rates</button><span class="msg" id="rateMsg"></span></div>' : '');
    $('setupBody').innerHTML = h;
  }
  function bbgStateText() {
    if (BBG.on) return 'live';
    return { checking: 'checking', nomcp: 'not available in this view', absent: IN_APP ? 'connector not running in this app' : 'browser: desktop app only', ready: 'found, not live', error: 'error' }[BBG.state] || BBG.state;
  }

  // ---------------------------------------------------------------- writes (editors only)
  function saveConfig(id, data, msgId) {
    if (!S.db) return;
    var m = $(msgId); if (m) { m.className = 'msg'; m.textContent = 'Saving'; }
    S.db.collection('config').doc(id).set(data).then(function () { if (m) m.textContent = 'Saved'; }).catch(function (e) { if (m) { m.className = 'msg err'; m.textContent = 'Not saved (' + ((e && e.code) || 'error') + '). Only editors of this dashboard can change settings.'; } });
  }
  function clone(o) { return JSON.parse(JSON.stringify(o || {})); }

  document.addEventListener('click', function (ev) {
    var t = ev.target;
    if (!(t instanceof Element)) return;
    var b = t.closest('button');
    if (!b) return;
    if (b.id === 'exOn') { S.example = true; render(); return; }
    if (b.id === 'exOff') { S.example = false; $('main').innerHTML = ''; render(); return; }
    if (b.dataset.tab) { if (location.hash !== '#' + b.dataset.tab) location.hash = b.dataset.tab; return; }
    if (b.dataset.stcase || b.dataset.stsc) {
      var at = b.dataset.stcase ? '[data-stcase="' + b.dataset.stcase + '"]' : '[data-stsc="' + b.dataset.stsc + '"]';
      if (b.dataset.stcase) prefs.stCase = b.dataset.stcase; else prefs.stSc = b.dataset.stsc;
      savePrefs(); if (!S.rep) return;
      renderStress(S.rep, currentRaw().stress);
      var nb = document.querySelector(at); if (nb) nb.focus({ preventScroll: true });
      if (b.dataset.stsc) $('stPosP').scrollIntoView({ block: 'nearest' });
      return;
    }
    if (b.dataset.mode) { prefs.mode = b.dataset.mode; savePrefs(); render(); return; }
    if (b.dataset.attrp) { prefs.attrP = b.dataset.attrp; savePrefs(); if (S.rep) renderAttribution(S.rep); return; }
    if (b.dataset.attrby) { prefs.attrBy = b.dataset.attrby; savePrefs(); if (S.rep) renderAttribution(S.rep); return; }
    if (b.dataset.pbp) { prefs.pbpUnit = b.dataset.pbp; savePrefs(); if (S.rep) renderByPosition(S.rep); return; }
    if (b.id === 'bbgBtn') { if (BBG.on) stopLive(true); else if (BBG.state === 'absent' || BBG.state === 'nomcp') testConnection(); else startLive(); return; }
    if (b.id === 'bbgTest') { testConnection(); return; }
    if (b.id === 'bbgHist') { loadHistory(true); return; }
    if (b.id === 'bbgCopy') { copyLog(); return; }
    if (b.id === 'csvBtn') { downloadCsv(); return; }
    if (b.id === 'bookSave') {
      var book = clone(S.raw.book); book.securities = book.securities || {};
      document.querySelectorAll('#setupBody input[data-sec]').forEach(function (inp) { var s = inp.dataset.sec; book.securities[s] = book.securities[s] || {}; book.securities[s].group = inp.value.trim() || E.tickerOf(s); });
      document.querySelectorAll('#setupBody select[data-sec]').forEach(function (sel) { var s = sel.dataset.sec; book.securities[s] = book.securities[s] || {}; book.securities[s].strategy = sel.value; });
      book.updatedAt = new Date().toISOString();
      saveConfig('book', book, 'bookMsg'); return;
    }
    if (b.id === 'xAdd') {
      var amt = E.num($('xAmt').value), basis = $('xBasis').value, msg = $('xMsg');
      if (!isNum(amt) || amt <= 0) { msg.className = 'msg err'; msg.textContent = 'Enter a yearly amount, or a yearly % of NAV.'; return; }
      var ex = clone(S.raw.expenses); ex.items = ex.items || [];
      var it = { category: $('xCat').value, basis: basis, ccy: ($('xCcy').value || 'USD').trim().toUpperCase(), start: $('xFrom').value || null, end: $('xTo').value || null, name: EXP_LABEL[$('xCat').value] };
      if (basis === 'pct_nav') it.rate = amt; else it.amount = amt;
      ex.items.push(it); ex.updatedAt = new Date().toISOString();
      saveConfig('expenses', ex, 'xMsg'); return;
    }
    if (b.dataset.del !== undefined) {
      var ex2 = clone(S.raw.expenses); ex2.items = (ex2.items || []).filter(function (x, i) { return i !== +b.dataset.del; }); ex2.updatedAt = new Date().toISOString();
      saveConfig('expenses', ex2, 'xMsg'); return;
    }
    if (b.id === 'rateSave') {
      var rates = clone(S.raw.rates); rates.fallback = rates.fallback || {};
      document.querySelectorAll('#setupBody input[id^="fr"]').forEach(function (inp) { var c = inp.dataset.ccy, v = E.num(inp.value); rates.fallback[c] = rates.fallback[c] || {}; rates.fallback[c].pct = isNum(v) ? v : null; });
      document.querySelectorAll('#setupBody input[id^="fd"]').forEach(function (inp) { var c = inp.dataset.ccy; rates.fallback[c] = rates.fallback[c] || {}; rates.fallback[c].asOf = inp.value || null; });
      rates.updatedAt = new Date().toISOString();
      saveConfig('rates', rates, 'rateMsg'); return;
    }
  });
  document.addEventListener('change', function (ev) {
    var t = ev.target;
    if (t.id === 'valSel') {
      var keep = prefs.val; prefs.val = 'auto';
      var autoVal = S.M ? pickVal(S.M, valOptions(S.M)) : null;
      prefs.val = t.value === autoVal ? 'auto' : t.value;
      if (keep === prefs.val) return;
      savePrefs(); render();
    }
    else if (t.id === 'stSel') { prefs.stSc = t.value; savePrefs(); if (S.rep) renderStress(S.rep, currentRaw().stress); var again = $('stSel'); if (again) again.focus(); }
    else if (t.id === 'showClosed') { prefs.showClosed = t.checked; savePrefs(); render(); }
    else if (t.id === 'bbgEvery') { prefs.every = +t.value; savePrefs(); if (BBG.on) watchLive(true); }
  });

  function copyLog() {
    var text = BBG.log.join('\n');
    try { navigator.clipboard.writeText(text).then(function () { flash('bbgCopy', 'Copied'); }, function () { selectLog(); }); } catch (e) { selectLog(); }
  }
  function selectLog() { var el = $('bbgLog'); if (!el) return; var r = document.createRange(); r.selectNodeContents(el); var s = window.getSelection(); s.removeAllRanges(); s.addRange(r); flash('bbgCopy', 'Selected: press Ctrl+C'); }
  function flash(id, txt) { var b = $(id); if (!b) return; var o = b.textContent; b.textContent = txt; setTimeout(function () { b.textContent = o; }, 1800); }

  // ---------------------------------------------------------------- CSV export
  function downloadCsv() {
    var rep = S.rep; if (!rep || !S.downloads) return;
    var P = rep.periods.filter(function (p) { return p.r; }), L = [];
    function q(v) { var s = String(v == null ? '' : v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
    function r2(v) { return isNum(v) ? Math.round(v * 100) / 100 : ''; }
    L.push(['Sargasso Fund', rep.live ? 'Live ' + E.iso(rep.vN) : 'Cantor close ' + E.iso(rep.vN)].map(q).join(','));
    L.push(''); L.push(['Profit and loss'].concat(P.map(function (p) { return p.label + ' from ' + E.iso(p.a); })).map(q).join(','));
    var lines = [['Trading PnL incl. dividends', function (r) { return r.lines.trading; }], ['FX on cash and swap balances', function (r) { return r.lines.fxBalances; }], ['FX conversions', function (r) { return r.lines.fxConversions; }],
      ['Interest on credit balances', function (r) { return r.income.credit_interest; }], ['Short credit rebate', function (r) { return r.income.short_rebate; }], [E.LABELS.mmf_income, function (r) { return r.income.mmf_income; }], ['Gross PnL', function (r) { return r.gross; }]];
    COST_ROWS.forEach(function (k) { lines.push([E.LABELS[k], function (r) { return -(r.costs[k] || 0); }]); });
    lines.push(['Total fund costs', function (r) { return -r.totalCosts; }], ['Net PnL', function (r) { return r.net; }], ['Gross return %', function (r) { return r.grossRet * 100; }], ['Net return %', function (r) { return r.netRet * 100; }]);
    lines.forEach(function (l) { L.push([l[0]].concat(P.map(function (p) { return r2(l[1](p.r)); })).map(q).join(',')); });
    L.push(''); L.push(['Gross PnL attribution by source'].concat(P.map(function (p) { return p.label + ' from ' + E.iso(p.a); })).map(q).join(','));
    [['Price moves, local currency', 'price'], ['FX on positions', 'fxPos'], ['Dividends', 'div'], ['FX on cash and swap balances', 'fxBal'], ['Interest on credit balances', 'credit'], ['Short credit rebate', 'rebate'], [E.LABELS.mmf_income, 'mmf'], ['Before the Cantor book, not itemised', 'unitemised']].forEach(function (l) {
      L.push([l[0]].concat(P.map(function (p) { return r2(p.r.attr[l[1]]); })).map(q).join(','));
    });
    L.push(''); L.push(['Balance sheet'].concat(rep.cols.map(function (c) { return c.label + ' ' + E.iso(c.n); })).map(q).join(','));
    [['Long equities', 'longMV'], ['Unlisted investments', 'privateMV'], ['FX forwards fair value', 'fwdMV'], ['Short equities', 'shortMV'], ['Swaps fair value', null], ['Money market fund', 'mmfMV'], ['Cash credit', 'cashCredit'], ['Cash debit', 'cashDebit'], ['Outside Cantor, net', 'fundBal'], ['Accrued income', 'accIncome'], ['Accrued costs', 'accCost'], ['NAV', 'nav'], ['Units', 'units'], ['NAV per unit', 'navpu']].forEach(function (l) {
      L.push([l[0]].concat(rep.cols.map(function (c) { return l[1] ? (l[1] === 'navpu' ? (isNum(c.V.navpu) ? c.V.navpu.toFixed(6) : '') : r2(c.V[l[1]])) : r2(c.V.swapMV + c.V.swapBal); })).map(q).join(','));
    });
    L.push(''); L.push(['Position', 'Strategy', 'Quantity', 'Price', 'Price source', 'Market value'].concat(P.map(function (p) { return p.label + ' gross PnL'; })).map(q).join(','));
    var M = rep.M, gsP = P.map(function (p) { return bySec(M, p.r, false); });
    var secs = {}; Object.keys(rep.V.pos).forEach(function (s) { secs[s] = 1; }); gsP.forEach(function (o) { Object.keys(o).forEach(function (s) { secs[s] = 1; }); });
    Object.keys(secs).sort().forEach(function (s) { var m = M.meta[s], p = rep.V.pos[s]; L.push([m.ticker, m.strategy, p ? p.q : 0, p ? p.px : '', p ? p.pxSrc : '', p ? r2(p.mv) : 0].concat(gsP.map(function (o) { return r2(o[s] || 0); })).map(q).join(',')); });
    fundRows(M, P[0].r).forEach(function (row, j) { L.push([row.label, 'Fund level', '', '', '', ''].concat(P.map(function (pp) { return r2(fundRows(M, pp.r)[j].v); })).map(q).join(',')); });
    L.push(['Gross PnL', '', '', '', '', ''].concat(P.map(function (pp) { return r2(pp.r.gross); })).map(q).join(','));
    var blob = new Blob([L.join('\r\n')], { type: 'text/csv' });
    S.downloads.save({ filename: 'Sargasso Fund ' + E.iso(rep.vN) + '.csv', data: blob }).catch(function () {});
  }

  // ---------------------------------------------------------------- Bloomberg, through the connector on the Bloomberg PC
  function log(line) { var t = new Date(); BBG.log.push(clock(t.getTime()) + '  ' + line); if (BBG.log.length > 200) BBG.log.shift(); var el = $('bbgLog'); if (el) el.textContent = BBG.log.slice(-40).join('\n'); }
  function payloadOf(res) {
    var p = res && (res.payload !== undefined ? res.payload : res.structuredContent);
    if (typeof p === 'string') { try { p = JSON.parse(p); } catch (e) {} }
    if (p && typeof p === 'object' && p.result && !p.data && !p.quotes && !('connected' in p)) p = p.result;
    return p;
  }
  function toolMessage(e) { return String((e && e.message) || '').replace(/^Error executing tool \w+:\s*/, ''); }
  function explain(e) {
    var c = e && e.code;
    if (c === 'server_not_connected' || c === 'server_not_found' || c === 'selection_required') return IN_APP ? 'The Bloomberg connector is not running in this Claude app. In Settings, Developer, "bloomberg" should show as running; if not, quit Claude from the tray and reopen it.' : 'Live prices work only in the Claude desktop app on the Bloomberg PC.';
    if (c === 'not_in_manifest') return 'Bloomberg is switched off for this dashboard. Turn it back on in the dashboard\'s permissions.';
    if (c === 'approval_required') return 'Bloomberg needs your approval: click Live prices.';
    if (c === 'cancelled') return 'The Bloomberg request was not approved.';
    if (c === 'blocked_by_policy') return 'Your organisation\'s settings block the Bloomberg connector.';
    if (c === 'needs_reauth') return 'Reconnect the Bloomberg connector in the Claude app settings.';
    if (c === 'not_granted' || c === 'capability_disabled' || c === 'capability_removed') return 'Bloomberg is not available in this view.';
    if (c === 'tool_error') return 'Bloomberg: ' + (toolMessage(e) || 'the connector reported an error.');
    return 'Bloomberg did not answer' + (BBG.liveAt ? '; showing prices from ' + clock(BBG.liveAt) : '') + '.';
  }
  function hasTool(t) { return BBG.tools.indexOf(t) >= 0; }
  function call(tool, input, opts) {
    return BBG.mcp.callTool(BBG.server, tool, input, opts || { cache: false }).then(payloadOf, function (e) {
      if (e && e.retryable) return new Promise(function (res) { setTimeout(res, (e.retryAfterMs || 700) + Math.random() * 800); }).then(function () { return BBG.mcp.callTool(BBG.server, tool, input, opts || { cache: false }).then(payloadOf); });
      throw e;
    });
  }
  function bbgInit() {
    Promise.all([use('mcp'), use('permissions')]).then(function (res) {
      BBG.mcp = res[0]; BBG.perms = res[1];
      if (!BBG.mcp) { BBG.state = 'nomcp'; log('Connector access is not available in this view.'); renderSources(); return; }
      BBG.mcp.listTools(BBG.server).then(function (r) {
        var srv = ((r && r.servers) || []).filter(function (x) { return x.server === BBG.server; })[0];
        BBG.tools = srv && srv.tools ? srv.tools.map(function (t) { return t.name; }) : [];
        BBG.state = BBG.tools.length ? 'ready' : 'absent';
        log(BBG.tools.length ? 'Connector listed with tools: ' + BBG.tools.join(', ') : 'Connector not listed in this view' + (IN_APP ? ' (desktop app)' : ' (browser)') + '.');
        renderSources(); schedule(true);
        if (!BBG.tools.length || !prefs.bbgWant) return;
        var p = BBG.perms ? Promise.resolve(BBG.perms.state('mcp:' + BBG.server)).catch(function () { return 'unavailable'; }) : Promise.resolve('unavailable');
        p.then(function (st) { if (st === 'granted') { var go = function () { if (S.M) startLive(); else setTimeout(go, 600); }; go(); } });
      }).catch(function (e) { BBG.state = 'absent'; log('Listing failed: ' + ((e && e.code) || 'error')); renderSources(); });
    });
  }
  function testConnection() {
    if (!BBG.mcp) return;
    var tool = hasTool('status') ? 'status' : hasTool('bloomberg_status') ? 'bloomberg_status' : 'status';
    log('Test: calling ' + tool);
    call(tool, {}).then(function (p) {
      log('Test: ' + tool + ' answered: connected=' + (p && p.connected) + (p && p.message ? ', ' + p.message : '') + (p && p.connectorVersion ? ', connector ' + p.connectorVersion : ''));
      if (p && p.connectorVersion) BBG.version = p.connectorVersion + (p.blpapiVersion ? ', blpapi ' + p.blpapiVersion : '');
      if (BBG.state !== 'ready') { BBG.mcp.listTools(BBG.server).then(function (r) { var srv = ((r && r.servers) || []).filter(function (x) { return x.server === BBG.server; })[0]; BBG.tools = srv && srv.tools ? srv.tools.map(function (t) { return t.name; }) : BBG.tools; BBG.state = 'ready'; schedule(true); }).catch(function () {}); }
      schedule(true);
    }, function (e) { log('Test: ' + ((e && e.code) || 'error') + ': ' + ((e && e.message) || '')); BBG.msg = explain(e); schedule(true); });
  }
  function openSecs(M) {
    if (!M) return [];
    var st = E.stateAt(M, E.todayN());
    return Object.keys(st.q).filter(function (s) { return Math.abs(st.q[s]) > 1e-9 && / Equity$/.test(s) && !(M.meta[s] && (M.meta[s].instrument === 'mmf' || M.meta[s].instrument === 'private')); }).sort();
  }
  function fxSecs(M, all) {
    var ccys = {};
    var st = E.stateAt(M, E.todayN());
    Object.keys(st.q).forEach(function (s) { if (all || Math.abs(st.q[s]) > 1e-9) { var m = M.meta[s]; if (m && m.ccy) ccys[m.ccy] = 1; if (m && m.native) ccys[m.native.ccy] = 1; } });
    Object.keys(st.b).forEach(function (k) { ccys[k.split(':')[1]] = 1; });
    if (all) { Object.keys(M.meta).forEach(function (s) { if (M.meta[s].ccy) ccys[M.meta[s].ccy] = 1; }); Object.keys(M.fxS).forEach(function (c) { ccys[c] = 1; }); }
    var out = [];
    Object.keys(ccys).forEach(function (c) { var t = E.fxTicker(c); if (t && c !== M.base) { BBG.fxMap[t] = c; out.push(t); } });
    return out.sort();
  }
  function liveSecurities() { var M = S.M; if (!M) return []; return openSecs(M).concat(fxSecs(M, false)).slice(0, 600); }
  function applyQuotes(res) {
    var p = payloadOf(res);
    if (!p || typeof p.quotes !== 'object') return false;
    var live = {}, fx = {};
    Object.keys(p.quotes).forEach(function (sec) {
      var q = p.quotes[sec] || {}, px = isNum(q.LAST_PRICE) ? q.LAST_PRICE : (isNum(q.BID) && isNum(q.ASK) ? (q.BID + q.ASK) / 2 : null);
      if (!isNum(px)) return;
      if (BBG.fxMap[sec]) { var v = E.fxFromQuote(BBG.fxMap[sec], px); if (v) fx[BBG.fxMap[sec]] = v; }
      else live[sec] = px;
    });
    B.live = live; B.liveFx = fx; BBG.errors = p.errors || {};
    BBG.liveAt = res && res.cache && res.cache.storedAt ? res.cache.storedAt : Date.now();
    BBG.stale = false;
    var miss = Object.keys(BBG.errors);
    BBG.msg = miss.length ? miss.length + ' without a price' : '';
    if (miss.length) log('No live price for: ' + miss.map(function (s) { return s + ' (' + BBG.errors[s] + ')'; }).join('; '));
    return true;
  }
  function startLive() {
    if (!BBG.mcp || BBG.starting || !S.M) return;
    BBG.starting = true; BBG.msg = ''; renderSources();
    var secs = liveSecurities();
    log('Connecting: ' + secs.length + ' securities');
    var pre = hasTool('status') || hasTool('bloomberg_status') ? call(hasTool('status') ? 'status' : 'bloomberg_status', {}).then(function (p) {
      if (p && p.connectorVersion) BBG.version = p.connectorVersion + (p.blpapiVersion ? ', blpapi ' + p.blpapiVersion : '');
      log('Status: connected=' + (p && p.connected) + (p && p.message ? ', ' + p.message : ''));
      if (p && p.connected === false) throw { code: 'tool_error', message: p.message || 'The Bloomberg Terminal is not reachable on this PC.' };
    }) : Promise.resolve();
    pre.then(function () {
      if (!secs.length) return null;
      return BBG.mcp.callTool(BBG.server, 'quotes', { securities: secs }, { cache: { staleTime: 25000 } });
    }).then(function (res) {
      BBG.starting = false;
      if (res && !applyQuotes(res)) { BBG.state = 'error'; BBG.msg = 'The Bloomberg connector sent an answer this page could not read.'; log(BBG.msg); renderSources(); return; }
      BBG.on = true; BBG.state = 'ready'; prefs.bbgWant = true; savePrefs();
      log('Live prices on' + (res ? ': ' + Object.keys(B.live).length + ' prices, ' + Object.keys(B.liveFx).length + ' FX rates' : ''));
      if (prefs.val !== 'auto' && /^\d{4}-/.test(prefs.val)) { /* keep the chosen close */ } else prefs.val = 'auto';
      schedule(true); watchLive(true); loadHistory(false);
    }).catch(function (e) {
      BBG.starting = false; BBG.state = 'error'; BBG.msg = explain(e); log('Failed: ' + ((e && e.code) || 'error') + ': ' + ((e && e.message) || ''));
      if (e && (e.code === 'server_not_connected' || e.code === 'server_not_found')) BBG.state = 'absent';
      renderSources();
    });
  }
  function stopWatch() { if (BBG.unsub) { try { BBG.unsub(); } catch (e) {} BBG.unsub = null; } }
  function watchLive(force) {
    if (!BBG.mcp || !BBG.on) return;
    var secs = liveSecurities(), key = secs.join('|');
    if (!force && BBG.unsub && key === BBG.secsKey) return;
    stopWatch(); BBG.secsKey = key;
    if (!secs.length) return;
    BBG.unsub = BBG.mcp.watchTool(BBG.server, 'quotes', { securities: secs }, function (ev) {
      if (!BBG.on) return;
      if (ev.type === 'data') { if (applyQuotes(ev.result)) schedule(); }
      else {
        var c = ev.error && ev.error.code;
        log('Live update failed: ' + (c || 'error'));
        if (c === 'needs_reauth' || c === 'server_not_connected' || c === 'blocked_by_policy' || c === 'approval_required' || c === 'not_in_manifest') { BBG.msg = explain(ev.error); stopLive(false); BBG.state = 'error'; }
        else { BBG.stale = true; BBG.msg = explain(ev.error); }
        schedule();
      }
    }, { refetchInterval: prefs.every * 1000, cache: { staleTime: 25000 } });
  }
  function stopLive(byUser) {
    stopWatch(); BBG.on = false; B.live = {}; B.liveFx = {}; BBG.liveAt = null; BBG.stale = false;
    if (byUser) { prefs.bbgWant = false; savePrefs(); BBG.msg = ''; log('Live prices off'); }
    schedule(true);
  }
  function loadHistory(force) {
    var M = S.M;
    if (!M || !hasTool('bdh') || BBG.histBusy || M.incN === null) return;
    var eq = M.secs.filter(function (s) { return / Equity$/.test(s) && M.meta[s].instrument !== 'mmf' && M.meta[s].instrument !== 'private'; });
    var fx = fxSecs(M, true);
    var rates = [], rateMap = {}, bm = (M.rates && M.rates.benchmarks) || {};
    Object.keys(bm).forEach(function (c) { if (bm[c] && bm[c].ticker) { rates.push(bm[c].ticker); rateMap[bm[c].ticker] = c; } });
    var all = eq.concat(fx).concat(rates);
    var start = E.iso((M.bookN !== null ? M.bookN : M.incN) - 10), end = E.iso(E.todayN());
    var key = all.join('|') + start + end;
    if (!force && key === BBG.histKey) return;
    BBG.histBusy = true; log('Loading daily closes for ' + all.length + ' securities from ' + start);
    var chunks = []; for (var i = 0; i < all.length; i += 90) chunks.push(all.slice(i, i + 90));
    var hist = {}, histFx = {}, histRate = {}, errs = [];
    var seq = Promise.resolve();
    chunks.forEach(function (ch) {
      seq = seq.then(function () {
        return call('bdh', { securities: ch, fields: ['PX_LAST'], start_date: start, end_date: end, periodicity: 'DAILY', adjustment: 'ACTUAL', fill: 'PREVIOUS_VALUE', non_trading: 'NON_TRADING_WEEKDAYS' }, { cache: { staleTime: 300000 } }).then(function (p) {
          var data = (p && p.data) || {};
          Object.keys(data).forEach(function (sec) {
            var d = data[sec] || {}, dates = d.date || [], vals = d.PX_LAST || [], arr = [];
            for (var j = 0; j < dates.length; j++) { var n = E.dn(dates[j]), v = vals[j]; if (n !== null && isNum(v)) arr.push([n, v]); }
            if (!arr.length) return;
            if (BBG.fxMap[sec]) histFx[BBG.fxMap[sec]] = arr.map(function (x) { return [x[0], E.fxFromQuote(BBG.fxMap[sec], x[1])]; }).filter(function (x) { return x[1]; });
            else if (rateMap[sec]) histRate[rateMap[sec]] = arr;
            else hist[sec] = arr;
          });
          (p && p.errors || []).forEach(function (er) { errs.push((er.security || '') + ': ' + (er.message || '')); });
        });
      });
    });
    seq.then(function () {
      BBG.histBusy = false; BBG.histKey = key; BBG.histAt = Date.now();
      B.hist = hist; B.histFx = histFx; B.histRate = histRate;
      log('Closes loaded: ' + Object.keys(hist).length + ' securities, ' + Object.keys(histFx).length + ' FX, ' + Object.keys(histRate).length + ' benchmark rates' + (errs.length ? '; not found: ' + errs.slice(0, 8).join('; ') : ''));
      schedule(true);
    }).catch(function (e) { BBG.histBusy = false; log('Closes failed: ' + ((e && e.code) || 'error') + ': ' + toolMessage(e)); schedule(true); });
  }

  // ---------------------------------------------------------------- example book, made up, for previewing the layout
  var EX = (function () {
    var cached = null;
    function build() {
      var raw = {
        fund: { name: 'Example fund', baseCcy: 'USD', inception: '2026-05-29', initialCapital: 20000000, initialUnits: 200000 },
        rates: { spreads: { debitBp: 150, shortRebateBp: -100, creditBp: -70 }, swap: { GBP: { longBp: 120, shortBp: -80 } },
          benchmarks: { USD: { ticker: 'OBFR01 Index', name: 'OBFR' }, GBP: { ticker: 'SONIO/N Index', name: 'SONIA' }, EUR: { ticker: 'ESTRON Index', name: 'ESTR' } },
          fallback: { USD: { pct: 3.6, asOf: '2026-04-03' }, GBP: { pct: 3.7, asOf: '2026-04-01' }, EUR: { pct: 1.9, asOf: '2026-04-01' } },
          commission: { UK: { lowBp: 8, min: 20, minCcy: 'GBP' }, USA: { cps: 2, min: 20, minCcy: 'USD' }, Ireland: { lowBp: 9, min: 20, minCcy: 'EUR' } } },
        book: { securities: { 'EXA LN Equity': { group: 'Example A / Bidder', strategy: 'Merger Arbitrage', name: 'Example A plc' }, 'EXB US Equity': { group: 'Example B ADR / ordinary', strategy: 'Share Class Arbitrage', name: 'Example B ADR' }, 'EXB ID Equity': { group: 'Example B ADR / ordinary', strategy: 'Share Class Arbitrage', name: 'Example B ordinary' }, 'EXC LN Equity': { group: 'Example C', strategy: 'Special Situations', name: 'Example C plc' } } },
        expenses: { items: [{ category: 'admin_fee', basis: 'fixed', amount: 48000, ccy: 'USD', start: '2026-06-01', name: 'Administration' }] },
        trades: [
          { _id: 'x1', tradeDate: '2026-06-10', security: 'EXA LN Equity', priceCcy: 'GBp', qty: 50000, price: 310, fx: 1.35 },
          { _id: 'x2', tradeDate: '2026-06-19', security: 'EXA LN Equity', priceCcy: 'GBp', qty: -15000, price: 330, fx: 1.34, commission: 30 },
          { _id: 'x3', tradeDate: '2026-08-26', security: 'EXB US Equity', priceCcy: 'USD', qty: 6000, price: 40, commission: 120 },
          { _id: 'x4', tradeDate: '2026-08-26', security: 'EXB ID Equity', priceCcy: 'EUR', qty: -6000, price: 35.2, fx: 1.12 },
          { _id: 'x5', tradeDate: '2026-09-21', security: 'EXC LN Equity', priceCcy: 'GBp', qty: 40000, price: 145, instrument: 'swap', fx: 1.33, commission: 30 }
        ],
        cash: [
          { _id: 'e1', date: '2026-10-02', ccy: 'USD', amount: 40000, type: 'credit_interest', period: '2026-09' },
          { _id: 'e2', date: '2026-10-02', ccy: 'GBP', amount: -700, type: 'debit_interest', period: '2026-09' },
          { _id: 'e3', date: '2026-09-15', ccy: 'GBP', amount: 1200, type: 'dividend', security: 'EXA LN Equity' },
          { _id: 'e4', date: '2026-10-05', ccy: 'USD', amount: -12000, type: 'admin_fee' }
        ],
        stress: { scenarios: [
            { id: 'x1', name: 'Example market fall', short: 'Example 1', from: '2020-02-19', to: '2020-03-23', us: -0.3, eu: -0.35, fx: { GBP: -0.1, EUR: -0.02 }, f: { a: -0.4, b: -0.45 } },
            { id: 'x2', name: 'Example rate shock', short: 'Example 2', from: '2022-01-03', to: '2022-10-12', us: -0.25, eu: -0.15, fx: { GBP: -0.15, EUR: -0.12 }, est: true }],
          factors: { a: { label: 'Example peer', desc: 'A listed peer', beta: 1.2 }, b: { label: 'Example B', desc: 'Own share price history', beta: 1.4 } },
          holdings: { 'EXA LN Equity': { factor: 'a', deal: { status: 'open', offer: 372, breakPx: 290 } }, 'EXB US Equity': { factor: 'b', riskCcy: 'EUR', parity: { sec: 'EXB ID Equity', ratio: 1 } }, 'EXB ID Equity': { factor: 'b' }, 'EXC LN Equity': { factor: 'a' } },
          breakSource: 'made-up figures', sources: ['Made-up moves that show how the tab reads.'] },
        statements: [], sync: { runAt: new Date().toISOString(), status: 'example' }
      };
      var last = E.prevBiz(E.todayN());
      var marks = [
        ['2026-06-30', { 'EXA LN Equity': 322 }, { GBP: 1.36, EUR: 1.15 }],
        ['2026-07-31', { 'EXA LN Equity': 335 }, { GBP: 1.33, EUR: 1.14 }],
        ['2026-08-31', { 'EXA LN Equity': 345, 'EXB US Equity': 39.2, 'EXB ID Equity': 34.6 }, { GBP: 1.34, EUR: 1.13 }],
        ['2026-09-30', { 'EXA LN Equity': 352, 'EXB US Equity': 37.8, 'EXB ID Equity': 33, 'EXC LN Equity': 149 }, { GBP: 1.335, EUR: 1.125 }],
        [E.iso(E.prevBiz(last)), { 'EXA LN Equity': 357, 'EXB US Equity': 37.3, 'EXB ID Equity': 32.4, 'EXC LN Equity': 151 }, { GBP: 1.334, EUR: 1.124 }],
        [E.iso(last), { 'EXA LN Equity': 360, 'EXB US Equity': 36.9, 'EXB ID Equity': 32.1, 'EXC LN Equity': 152 }, { GBP: 1.3336, EUR: 1.125 }]
      ];
      var pre = E.prepare(raw);
      marks.forEach(function (mk) {
        var n = E.dn(mk[0]);
        var st = E.stateAt(pre, n, true), positions = [], cash = [];
        Object.keys(st.q).forEach(function (sec) {
          if (!st.q[sec]) return;
          var m = pre.meta[sec], p = { security: sec, qty: st.q[sec], price: mk[1][sec], priceCcy: m.quote, instrument: m.instrument };
          if (m.instrument === 'swap') p.costLocal = -(st.b['swap:' + m.ccy] || 0);
          positions.push(p);
        });
        Object.keys(st.b).forEach(function (k) { if (k.indexOf('cash:') === 0) cash.push({ ccy: k.slice(5), balance: Math.round(st.b[k] * 100) / 100 }); });
        raw.statements.push({ _id: mk[0], date: mk[0], positions: positions, cash: cash, fx: mk[2], capturedAt: new Date().toISOString() });
      });
      return raw;
    }
    return { raw: function () { if (!cached) cached = build(); return cached; } };
  })();

  // ---------------------------------------------------------------- start
  window.addEventListener('hashchange', function () { if ($('kpis')) render(); });
  renderSources();
  startDb();
  bbgInit();
  setInterval(function () { if (S.M && !BBG.on) schedule(); }, 15 * 60000);
})();
