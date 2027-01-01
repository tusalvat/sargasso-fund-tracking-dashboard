#!/usr/bin/env python3
"""Works out the cross-asset table (price, performance, yields) from checked prices.
usage: python3 -I tools/cross_asset.py <layout.json> <prices.json> <YYYY-MM-DD> <out.json>

prices.json is the output of fetch_prices.py. layout.json holds:
  {"asOf": "2020-12-31", "divTax": 0.2,
   "rows": [{"section", "name", "key", "kind": "price" | "yield" | "spread", "tax", "last": {...}, "bases": {...}, "valuation": {...}}]}
  key        the name of the row in prices.json; leave it out for a row that has no public source
  last       the last good reading, {"value", "date", "quarter", "yearEnd", "year", "tenYears"}: the whole row is carried
             forward, with its date, when there is no newer price
  bases      earlier closes that are known, by date, used when the price source has none for that day
  valuation  {"peCurrent", "peForward", "divYield", "date"}: carried forward with its date
Performance: last quarter is against the close three months before the date; LTM against a year before; year to date against
the last close of the previous year; ten years is annualised. Changes in yields and spreads are in basis points.
A figure that cannot be worked out is null. Nothing is estimated.
"""
import datetime as dt, json, sys


def back(day, months):
    y, m = divmod(day.year * 12 + day.month - 1 - months, 12)
    m += 1
    last = (dt.date(y + (m == 12), m % 12 + 1, 1) - dt.timedelta(days=1)).day
    return dt.date(y, m, min(day.day, last))


def same_close(base, d):
    """True when no market day lies between a known close and the date asked for."""
    x = base
    while x < d:
        x += dt.timedelta(days=1)
        if x.weekday() < 5 and (x.month, x.day) not in ((1, 1), (12, 25), (12, 26)):
            return False
    return base <= d


def main():
    if len(sys.argv) != 5:
        sys.exit(__doc__)
    L, P, day = json.load(open(sys.argv[1])), json.load(open(sys.argv[2])), dt.date.fromisoformat(sys.argv[3])
    need = {'quarter': back(day, 3), 'yearEnd': dt.date(day.year - 1, 12, 31), 'year': back(day, 12), 'tenYears': back(day, 120)}
    out, ref = [], {}
    for r in L['rows']:
        p, o = P.get(r.get('key') or ''), {k: r.get(k) for k in ('section', 'name', 'ticker', 'kind', 'tax')}
        last = r.get('last') or {}
        fresh = p and p.get('price') is not None and p['date'] >= last.get('date', '')
        if not fresh and not last:
            o.update(value=None, date=None, status='no data', stale=True, **{k: None for k in need}); out.append(o); continue
        o['value'], o['date'] = (p['price'], p['date']) if fresh else (last['value'], last['date'])
        o['status'] = p['status'] if fresh else 'carried forward'
        o['stale'] = o['date'] < day.isoformat()
        known = [(dt.date.fromisoformat(x), y) for x, y in (r.get('bases') or {}).items()]
        for k, d in need.items():
            b = next((y for x, y in known if same_close(x, d)), None)
            x = (p or {}).get('base', {}).get(k)
            if b is None and x and (d - dt.date.fromisoformat(x['date'])).days <= 7:
                b = x['price']
            if not fresh:
                o[k] = last.get(k)
            elif b is None:
                o[k] = None
            elif r['kind'] == 'price':
                o[k] = (o['value'] / b) ** (0.1 if k == 'tenYears' else 1) - 1
            else:
                o[k] = (o['value'] - b) * (1 if r['kind'] == 'spread' else 100)
        v = r.get('valuation')
        if v:
            o['valuation'] = dict(v, postTaxYield=v['divYield'] * (1 - L.get('divTax', 0)) if v.get('divYield') is not None else None)
        if r['kind'] == 'yield':
            o['netYield'] = o['value'] * (1 - (r.get('tax') or 0))
            ref[r['name']] = o
        if r['kind'] == 'spread':
            b = ref.get(r.get('over'))
            o['allIn'] = o['value'] / 100 + b['value'] if b else None
            o['netYield'] = o['allIn'] * (1 - (r.get('tax') or 0)) if b else None
        out.append(o)
    json.dump({'date': day.isoformat(), 'baseDates': {k: v.isoformat() for k, v in need.items()}, 'rows': out}, open(sys.argv[4], 'w'), indent=1)
    f = lambda x, k: '-' if x is None else ('%+.2f%%' % (x * 100) if k == 'price' else '%+.1fbp' % x)
    for o in out:
        print('%-28s %10s %s %-16s %s' % (o['name'], '-' if o['value'] is None else '%.2f' % o['value'], o['date'], o['status'], ' '.join(f(o[k], o['kind']) for k in need)))


main()
