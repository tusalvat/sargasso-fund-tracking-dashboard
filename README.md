# sargasso-fund-tracking-dashboard

A one-page dashboard that values the fund each day from its prime broker's records and sets the result against the administrator's NAV.

This repository holds the code only. Fund data, reports, rates and working notes are kept elsewhere and must not be committed. Every figure in the code and the tests is made up.

## Layout

- `src/engine.js`: the valuation engine. Holdings, balances, accruals, NAV, PnL by period and reconciliation.
- `src/app.js` and `src/page.html`: the page.
- `build.py`: puts the three together in `site/index.html`.
- `tools/import_cantor.py`, `tools/import_velocity.py`, `tools/import_opus.py`: turn one day's reports from Cantor, Velocity and Opus into database documents.
- `tools/check_import.js`: checks an import before it is written. Positions, balances and PnL must reconcile.
- `tools/check_admin.js`: compares the administrator's NAV with the dashboard's.
- `test/`: engine checks on a made-up book, and a rendering check.

## Build and test

```
python3 build.py
node test/engine_test.js
node test/fwd_test.js
node test/make_mock.js && node test/look.js
```

The two engine tests end with `check PASS`. The rendering check needs Playwright and writes screenshots to `test/shots/`.
