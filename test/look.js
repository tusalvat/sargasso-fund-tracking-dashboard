// One rendering pass: mock runtime, desktop dark and phone light, console errors and horizontal overflow.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const mock = fs.readFileSync(path.join(__dirname, process.env.DB || 'mock_db.json'), 'utf8');
const init = `
  (function(){ var DB = ${mock};
    function coll(name){ return { limit: function(){ return this; }, onSnapshot: function(cb){ setTimeout(function(){ cb({ docs: (DB[name]||[]).map(function(x){ return { id: x._id, exists: true, data: function(){ return x.d; } }; }) }); }, 30); return function(){}; }, doc: function(id){ return { set: function(){ return Promise.resolve(); } }; } }; }
    window.claude = { use: function(n){ if (n==='db') return Promise.resolve({ collection: coll }); if (n==='user') return Promise.resolve({ canEdit: function(){ return Promise.resolve(true); }, isOwner: function(){ return Promise.resolve(true); } }); return Promise.resolve(null); } };
  })();`;
(async () => {
  const browser = await chromium.launch();
  const out = path.join(__dirname, 'shots');
  fs.mkdirSync(out, { recursive: true });
  for (const v of [{ name: 'desktop-dark', w: 1440, h: 900, scheme: 'dark' }, { name: 'phone-light', w: 390, h: 844, scheme: 'light' }]) {
    const ctx = await browser.newContext({ viewport: { width: v.w, height: v.h }, colorScheme: v.scheme });
    const page = await ctx.newPage();
    const errs = [];
    page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
    page.on('pageerror', e => errs.push('pageerror: ' + e.message));
    await page.addInitScript(init);
    await page.goto('file://' + path.join(__dirname, '../site/index.html'));
    await page.waitForSelector('#kpis .kpi', { timeout: 15000 }).catch(() => errs.push('no kpis rendered'));
    await page.waitForTimeout(600);
    const ov = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
    await page.screenshot({ path: path.join(out, (process.env.TAG || '') + v.name + '.png'), fullPage: true });
    console.log(v.name, 'overflow', ov.sw > ov.cw ? 'YES ' + ov.sw + '>' + ov.cw : 'no', 'errors', JSON.stringify(errs.filter(e => !/fonts\.g/.test(e))));
    await ctx.close();
  }
  await browser.close();
})();
