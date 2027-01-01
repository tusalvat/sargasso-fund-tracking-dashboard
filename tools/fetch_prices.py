#!/usr/bin/env python3
"""Reads prices from two public sources and says how far each one can be trusted.
usage: python3 -I tools/fetch_prices.py <map.json> <YYYY-MM-DD> <out.json>

map.json is a list of {"key", "name", "yahoo", "ft", "tol", "kind"}:
  key    the name used in the output (for holdings, the security as it is written in the database)
  yahoo  the Yahoo Finance symbol
  ft     the Financial Times markets page after /data/, for example indices/tearsheet/summary?s=INX:IOM
  tol    the largest accepted difference between the sources, in % (default 0.5); for yields, in % points
  kind   price (default), fx (also reads the rate at 16:00 London) or yield
  govt   a country in the Financial Times table of 10-year government yields, for example Germany
  roll   true for futures and anything else that trades after the close: the second source may be a day later
  settle true to take the daily close (the settlement, for futures) rather than the last trade
  near   {"key", "max"}: for a future with no second source, the row of its cash index and the largest accepted difference
         in %; within it the status becomes "in line with cash" if the index itself is checked
  base   true to add the closes that performance is measured from: three months, one year and ten years before the
         date, and the end of last year
For each key the output gives the last price on or before the date, the one before it, both dates, the second source's
figure and its date, and a status:
  checked        both sources agree within the tolerance
  mismatch       they differ by more
  single source  only one of them answered, or the second source shows another date
  no data        neither answered
and "stale": true when the last price is older than the date asked for. Nothing is estimated or filled in.
"""
import concurrent.futures as cf, datetime as dt, html, json, re, subprocess, sys, urllib.parse
from zoneinfo import ZoneInfo

LON = ZoneInfo('Europe/London')


def get(url):
    r = subprocess.run(['curl', '-s', '-L', '-m', '20', '-A', 'Mozilla/5.0', url], capture_output=True, text=True)
    return r.stdout


def chart(sym, query):
    try:
        d = json.loads(get('https://query1.finance.yahoo.com/v8/finance/chart/' + urllib.parse.quote(sym) + '?' + query))
        x = d['chart']['result'][0]
        q = x['indicators']['quote'][0].get('close') or []
        return x['meta'], [(t, c) for t, c in zip(x.get('timestamp') or [], q) if c is not None]
    except Exception:
        return None, []


def yahoo(m, day):
    a = dt.datetime.combine(day - dt.timedelta(days=45), dt.time(), dt.timezone.utc)
    b = dt.datetime.combine(day + dt.timedelta(days=2), dt.time(), dt.timezone.utc)
    meta, pts = chart(m['yahoo'], 'interval=1d&period1=%d&period2=%d' % (a.timestamp(), b.timestamp()))
    if meta is None:
        return None
    tz = ZoneInfo(meta.get('exchangeTimezoneName') or 'UTC')
    rows = {}
    for t, c in pts:
        rows[dt.datetime.fromtimestamp(t, tz).date()] = c
    rt, rp = meta.get('regularMarketTime'), meta.get('regularMarketPrice')
    when = dt.datetime.fromtimestamp(rt, tz) if rt else None
    if when and rp is not None and when.date() <= day:
        last_known = max([d for d in rows if d <= day], default=None)
        if last_known is None or when.date() >= last_known:
            rows[when.date()] = rows.get(when.date(), rp) if m.get('settle') else rp
        # a series can repeat an old price on days without a trade: the last trade decides the date
        rows = {d: c for d, c in rows.items() if d <= when.date()}
    ds = sorted(d for d in rows if d <= day)
    if not ds:
        return None
    o = {'price': rows[ds[-1]], 'date': ds[-1].isoformat(), 'currency': meta.get('currency'), 'contract': meta.get('shortName'),
         'time': when.astimezone(LON).strftime('%H:%M') if when and when.date() == ds[-1] else None}
    if len(ds) > 1:
        o['previous'], o['previousDate'] = rows[ds[-2]], ds[-2].isoformat()
    if m.get('kind') == 'fx':
        _, hp = chart(m['yahoo'], 'interval=60m&period1=%d&period2=%d' % ((dt.datetime.combine(day - dt.timedelta(days=5), dt.time(), dt.timezone.utc)).timestamp(), b.timestamp()))
        fix = {}
        for t, c in hp:
            w = dt.datetime.fromtimestamp(t, LON)
            if w.hour == 15:
                fix[w.date()] = c          # the bar from 15:00 closes at 16:00
        f = sorted(d for d in fix if d <= day)
        if f:
            o['fix'], o['fixDate'] = fix[f[-1]], f[-1].isoformat()
        if len(f) > 1:
            o['previousFix'], o['previousFixDate'] = fix[f[-2]], f[-2].isoformat()
        end = [(t, c) for t, c in hp if dt.datetime.fromtimestamp(t, LON).date() <= day and dt.datetime.fromtimestamp(t, LON).hour <= 21]
        if end:
            o['price'], o['date'] = end[-1][1], dt.datetime.fromtimestamp(end[-1][0], LON).date().isoformat()
    return o


def ft(m):
    t = get('https://markets.ft.com/data/' + m['ft'])
    strip = lambda a: re.sub(r'\s+', ' ', html.unescape(re.sub('<[^>]+>', '', a))).strip()
    v = {}
    for a, b in re.findall(r'<span class="mod-ui-data-list__label"[^>]*>([^<]*)</span>\s*<span class="mod-ui-data-list__value[^"]*">(.*?)</span>', t, re.S):
        v.setdefault(strip(a), strip(b))
    p = next((x for k, x in v.items() if k.startswith('Price') or k == 'Yield'), None)
    w = re.search(r'as of ([A-Z][a-z]{2} \d{1,2} \d{4})(?: (\d\d:\d\d))?', strip(t[t.find('mod-disclaimer'):][:600]) if 'mod-disclaimer' in t else '')
    chg = re.match(r'([+-]?[\d,]*\.?\d+) /', v.get("Today's Change", ''))
    try:
        return {'price': float(p.replace(',', '').replace('%', '')), 'change': float(chg.group(1).replace(',', '')) if chg else None, 'date': dt.datetime.strptime(w.group(1), '%b %d %Y').date().isoformat() if w else None, 'time': w.group(2) if w else None,
                'yearChange': v.get('1 Year change')}
    except (AttributeError, ValueError):
        return None


def govt():
    t = get('https://markets.ft.com/data/bonds/government-bonds-spreads')
    w = re.search(r'as of ([A-Z][a-z]{2} \d{1,2} \d{4})', t)
    d = dt.datetime.strptime(w.group(1), '%b %d %Y').date().isoformat() if w else None
    rows = {}
    for r in re.findall(r'<tr.*?</tr>', t, re.S):
        c = [re.sub(r'\s+', ' ', html.unescape(re.sub('<[^>]+>', '', x))).strip() for x in re.findall(r'<td.*?</td>', r, re.S)]
        if len(c) > 1 and re.match(r'-?[\d.]+%$', c[1]):
            rows[c[0]] = {'price': float(c[1][:-1]), 'change': None, 'date': d, 'time': None, 'yearChange': None}
    return rows


def back(day, months):
    y, m = divmod(day.year * 12 + day.month - 1 - months, 12)
    m += 1
    last = (dt.date(y + (m == 12), m % 12 + 1, 1) - dt.timedelta(days=1)).day
    return dt.date(y, m, min(day.day, last))


def close_on(sym, d):
    a = dt.datetime.combine(d - dt.timedelta(days=12), dt.time(), dt.timezone.utc)
    meta, pts = chart(sym, 'interval=1d&period1=%d&period2=%d' % (a.timestamp(), (a + dt.timedelta(days=14)).timestamp()))
    if not meta:
        return None
    tz = ZoneInfo(meta.get('exchangeTimezoneName') or 'UTC')
    x = [(dt.datetime.fromtimestamp(t, tz).date(), c) for t, c in pts]
    x = [v for v in x if v[0] <= d]
    return {'price': x[-1][1], 'date': x[-1][0].isoformat()} if x else None


CODES = 'FGHJKMNQUVXZ'


def same_contract(m, y, day):
    """A front-month series jumps to the next contract when one expires. Find the dated contract behind the last price and take
    the previous close from that contract, so that a change in price is never the gap between two contracts."""
    d = dt.date.fromisoformat(y['date'])
    a, b = dt.datetime.combine(d - dt.timedelta(days=9), dt.time(), dt.timezone.utc), dt.datetime.combine(d + dt.timedelta(days=1), dt.time(23), dt.timezone.utc)
    best, misses, y['months'] = None, 0, {}
    for i in range(0, 8):
        n = d.month - 1 + i
        code = CODES[n % 12] + '%02d' % ((d.year + n // 12) % 100)
        meta, pts = chart('%s%s.%s' % (m['yahoo'].split('=')[0], code, m['exchange']), 'interval=1d&period1=%d&period2=%d' % (a.timestamp(), b.timestamp()))
        if not meta or not pts:
            continue
        tz = ZoneInfo(meta.get('exchangeTimezoneName') or 'UTC')
        rows = {dt.datetime.fromtimestamp(t, tz).date(): c for t, c in pts}
        if d not in rows:
            continue
        y['months'][code] = rows[d]
        gap = abs(rows[d] / y['price'] - 1) * 100
        before = [x for x in rows if x < d]
        if gap <= 0.15 and before and (best is None or gap < best[0]):
            best = (gap, code, rows[max(before)], max(before))
        elif best:
            misses += 1
        if best and misses > 1:
            break
    if not best:
        y['previousNote'] = 'contract not identified'
        return
    y['month'] = best[1]
    if 'previous' in y and abs(best[2] / y['previous'] - 1) * 100 > 0.02:
        y['seriesPrevious'], y['previousNote'] = y['previous'], 'front contract changed, previous close is that of the same contract'
    y['previous'], y['previousDate'] = best[2], best[3].isoformat()


def one(m, day, G=None):
    y = yahoo(m, day) if m.get('yahoo') else None
    if y and m.get('exchange'):
        same_contract(m, y, day)
    f = ft(m) if m.get('ft') else None
    g = (G or {}).get(m.get('govt'))
    if g and not f:
        f = g
    elif g and not y:
        y = dict(f, second=None); y.pop('time'); y.pop('yearChange'); f = g       # two tables of one provider: see the note
        r = finish(m, day, y, f); r['source'] = 'Financial Times'
        if r['status'] == 'checked':
            r['status'], r['note'] = 'single source', 'both figures come from the Financial Times'
        return r
    r = finish(m, day, y, f)
    if m.get('base') and m.get('yahoo') and y:
        r['base'] = {'quarter': close_on(m['yahoo'], back(day, 3)), 'yearEnd': close_on(m['yahoo'], dt.date(day.year - 1, 12, 31)),
                     'year': close_on(m['yahoo'], back(day, 12)), 'tenYears': close_on(m['yahoo'], back(day, 120))}
    return r


def finish(m, day, y, f):
    o = {'key': m['key'], 'name': m.get('name'), 'kind': m.get('kind', 'price'), 'source': None, 'second': f, 'status': 'no data', 'stale': False}
    if y:
        o.update(y); o['source'] = 'Yahoo Finance'
    elif f and f['date'] and f['date'] <= (day + dt.timedelta(days=4 if m.get('roll') else 0)).isoformat():
        o.update({'price': f['price'], 'date': f['date'], 'source': 'Financial Times', 'second': None})
        if f['change'] is not None and m.get('kind') != 'yield':       # the yield pages restart their daily change at midnight
            o['previous'] = round(f['price'] - f['change'], 6)
        f = None
    if o['source'] is None:
        return o
    if 'previous' not in o and m.get('kind') != 'yield' and o['second'] and o['second']['change'] is not None and o['second']['date'] == o['date']:
        o['previous'] = round(o['second']['price'] - o['second']['change'], 6)      # the close before, from the second source
    o['stale'] = o['date'] < day.isoformat()
    o['status'] = 'single source'
    if f:
        days = (dt.date.fromisoformat(f['date']) - dt.date.fromisoformat(o['date'])).days if f['date'] else None
        a = dt.date.fromisoformat(o['date'])
        later = days is not None and 0 < days <= 4 and sum((a + dt.timedelta(days=i)).weekday() < 5 for i in range(1, days + 1)) <= 1 and f['change'] is not None and (m.get('roll') or m.get('kind') == 'fx')
        x = f['price'] - f['change'] if later else f['price']       # trading has moved on: compare with its previous close
        gap = abs(x - o['price']) if m.get('kind') == 'yield' else abs(x / o['price'] - 1) * 100
        o['gap'] = round(gap, 4)
        if days == 0 or later:
            o['status'] = 'checked' if gap <= m.get('tol', 0.5) else 'mismatch'
            if days == 0 and f['change'] is not None and o.get('previous') and m.get('kind', 'price') == 'price':
                before = f['price'] - f['change']                 # the day's change is checked too, not only the level
                if abs(before / o['previous'] - 1) * 100 > max(m.get('tol', 0.5), 1 if m.get('roll') else 0.5):
                    o['status'], o['note'] = 'mismatch', 'previous close is %s in the second source' % round(before, 4)
        else:
            o['note'] = 'second source shows ' + str(f['date'])
        other = [c for c, v in (o.get('months') or {}).items() if c != o.get('month') and abs(x / v - 1) * 100 <= 0.1]
        if o['status'] == 'mismatch' and other and gap > m.get('tol', 0.5):
            o['status'], o['note'] = 'single source', 'second source is on another contract month'
    o.pop('months', None)
    return o


def main():
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    rows, day = json.load(open(sys.argv[1])), dt.date.fromisoformat(sys.argv[2])
    G = govt() if any(m.get('govt') for m in rows) else {}
    with cf.ThreadPoolExecutor(6) as ex:
        res = list(ex.map(lambda m: one(m, day, G), rows))
    by = {r['key']: r for r in res}
    for m in rows:
        r, n = by[m['key']], m.get('near')
        c = by.get(n['key']) if n else None
        if r['status'] == 'single source' and c and c['status'] == 'checked' and abs(r['price'] / c['price'] - 1) * 100 <= n['max']:
            r['status'] = 'in line with cash'
    json.dump({r['key']: r for r in res}, open(sys.argv[3], 'w'), indent=1)
    for r in res:
        print('%-26s %12s %s prev %s | %s %s %s%s' % (r['key'], r.get('price'), r.get('date'), r.get('previous'), (r.get('second') or {}).get('price'), (r.get('second') or {}).get('date'), r['status'].upper(), ', STALE' if r['stale'] else ''))


if __name__ == '__main__':
    main()
