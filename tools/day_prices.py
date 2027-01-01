#!/usr/bin/env python3
"""Puts checked prices in the form that estimate_day.js reads, one entry for each business day.
usage: python3 -I tools/day_prices.py <out.json> <YYYY-MM-DD>:<markets prices.json>:<holdings prices.json> [...]

The two price files are outputs of fetch_prices.py for that day. Currencies take the 16:00 London rate. A holding with no
price at all is left out, so the estimate keeps its last value and says so; a price older than the day is used and listed.
"""
import json, sys

if len(sys.argv) < 3:
    sys.exit(__doc__)
out = {}
for spec in sys.argv[2:]:
    day, markets, holdings = spec.split(':', 2)
    M, H = json.load(open(markets)), json.load(open(holdings))
    fx = {k: M[k]['fix'] for k in ('GBP', 'EUR', 'AUD', 'SEK') if M.get(k, {}).get('fix')}
    px = {k: r['price'] for k, r in H.items() if r.get('price') is not None}
    out[day] = {'fx': fx, 'prices': px}
    print(day, 'rates', fx)
    for k in ('GBP', 'EUR', 'AUD', 'SEK'):
        if k not in fx:
            print('  no 16:00 rate for', k)
        elif M[k].get('fixDate') != day:
            print('  16:00 rate for', k, 'is from', M[k].get('fixDate'))
    for k, r in H.items():
        print('  %-20s %s %s %s' % (k, r.get('price'), r.get('date'), r['status'] + (', STALE' if r.get('stale') else '')))
json.dump(out, open(sys.argv[1], 'w'), indent=1)
