# sargasso-fund-tracking-dashboard

A one-page dashboard that values the fund each day from its prime broker's records and sets the result against the administrator's NAV.

This repository holds the code only. Fund data, reports, rates and working notes are kept elsewhere and must not be committed. Every figure in the code and the tests is made up.

## Layout

- `src/engine.js`: the valuation engine. Holdings, balances, accruals, NAV, PnL by period and reconciliation.
- `src/app.js` and `src/page.html`: the page. It has two tabs, the fund and its stress tests.
- `build.py`: puts the three together in `site/index.html`.
- `tools/import_cantor.py`, `tools/import_velocity.py`, `tools/import_opus.py`: turn one day's reports from Cantor, Velocity and Opus into database documents.
- `tools/snapshot.py`: turns exported database collections into the snapshot folder that the import, check and estimate tools read.
- `tools/check_import.js`: checks an import before it is written. Positions, balances and PnL must reconcile.
- `tools/check_admin.js`: compares the administrator's NAV with the dashboard's.
- `tools/fetch_prices.py`: reads market prices from two public sources and marks each one as checked, mismatched, single source or stale. `tools/markets.json` lists the instruments.
- `tools/cross_asset.py`: works out performance and yield changes for a cross-asset table from those prices.
- `tools/day_prices.py`: puts a day's checked prices in the form the estimate reads.
- `tools/estimate_day.js`: estimates the fund's latest day, by position, from closing prices before the prime broker's reports arrive, with the net exposure to each currency.
- `tools/market_tables.py`: turns all of these into plain tables for an email: futures, closing prices, cross-asset, the fund's day by position, and currencies.
- `tools/morning_tables.sh` and `tools/evening_tables.sh`: run the steps above for the two daily emails, from the price check to the finished tables.
- `test/`: engine checks on a made-up book, and a rendering check.

## Stress tests

The stress tests tab revalues the current book under past market falls, in three cases: announced deals hold, deals break, and everything goes wrong at once. The scenarios, sensitivities and break prices come from the `config/stress` document in the database. Without it the tab is hidden.

## Build and test

```
python3 build.py
node test/engine_test.js
node test/fwd_test.js
node test/stress_test.js
python3 -I test/tools_test.py
node test/make_mock.js && node test/look.js
```

The three engine tests and the tools test end with `check PASS`. The rendering check needs Playwright and writes screenshots to `test/shots/`.
