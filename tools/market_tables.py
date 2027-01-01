#!/usr/bin/env python3
"""Turns checked prices into plain HTML tables for an email.
usage: python3 -I tools/market_tables.py futures <prices.json> <out.html>
       python3 -I tools/market_tables.py closes <prices.json> <out.html>
       python3 -I tools/market_tables.py cross <cross-asset.json> <out.html>
       python3 -I tools/market_tables.py fund <day.json> <out.html> [<names.json>]
       python3 -I tools/market_tables.py currencies <day.json> <out.html> [<prices.json>]

futures and closes read the output of fetch_prices.py; cross reads the output of cross_asset.py; fund and currencies read the output of estimate_day.js.
names.json gives shorter names for securities and trade groups: {"ABC LN Equity": "ABC plc"}.
A figure that is not available is written n/a. Anything stale, mismatched, from one source or carried forward says so.
"""
import datetime as dt, json, sys

FUTURES = [
    ('Equities', ['ES1', 'NQ1', 'DM1', 'RTY1', 'NX1', 'VG1', 'GX1', 'Z1', 'HI1']),
    ('Fixed income', ['TU1', 'FV1', 'TY1', 'US1', 'WN1', 'RX1', 'G1', 'JB1']),
    ('Commodities', ['CL1', 'CO1', 'NG1', 'TTF', 'GC1', 'SI1', 'HG1', 'PL1', 'C1', 'W1', 'S1'])]
CLOSES = [
    ('Equities', ['SPX', 'NDX', 'CCMP', 'INDU', 'RTY', 'SX5E', 'SXXP', 'UKX', 'DAX', 'NKY', 'HSI', 'VIX']),
    ('Government bond yields', ['US2Y', 'US10Y', 'US30Y', 'DE10Y', 'UK10Y', 'FR10Y', 'IT10Y', 'JP10Y']),
    ('Commodities', ['CL1', 'CO1', 'NG1', 'TTF', 'GC1', 'SI1', 'HG1']),
    ('Currencies and crypto', ['GBP', 'EUR', 'AUD', 'SEK', 'DXY', 'BTC'])]
TD = {'left': '<td>%s</td>', 'right': '<td align="right">%s</td>'}
MONTHS = dict(zip('FGHJKMNQUVXZ', ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']))


def date(s):
    d = dt.date.fromisoformat(s)
    return '%d %s' % (d.day, d.strftime('%b'))


def num(x, n=2, sign=False):
    if x is not None and round(x, n) == 0:
        x, sign = 0, False
    return 'n/a' if x is None else ('{:+,.%df}' % n if sign else '{:,.%df}' % n).format(x)


def pct(x, n=1, sign=True):
    if x is not None and round(x * 100, n) == 0:
        x, sign = 0, False
    return 'n/a' if x is None else ('{:+.%df}%%' % n if sign else '{:.%df}%%' % n).format(x * 100)


def places(p):
    return 4 if p < 10 else 2


def head(cells):
    return '<thead><tr>' + ''.join(TD['left' if i == 0 else 'right'] % ('<b>%s</b>' % c if c else '') for i, c in enumerate(cells)) + '</tr></thead>'


def line(cells, bold=False):
    f = (lambda c: '<b>%s</b>' % c if c != '' else '') if bold else (lambda c: c)
    return '<tr>' + ''.join(TD['left' if i == 0 else 'right'] % f(c) for i, c in enumerate(cells)) + '</tr>'


def table(cols, body):
    return '<table border="1" cellpadding="4" cellspacing="0" style="border-collapse:collapse">' + head(cols) + '<tbody>' + ''.join(body) + '</tbody></table>'


def check(r):
    s = {'checked': 'Checked', 'in line with cash': 'In line with cash', 'mismatch': 'MISMATCH', 'single source': 'One source', 'carried forward': 'Carried forward', 'no data': 'No data'}.get(r['status'], r['status'])
    if r['status'] == 'mismatch' and r.get('second'):
        s += ', ' + (r.get('note') or 'second source ' + num(r['second']['price'], places(r['second']['price'])))
    return s


def prices(groups, P, live):
    body = []
    for g, keys in groups:
        rows = []
        for k in keys:
            r = P.get(k)
            if not r or r.get('price') is None:
                continue
            p, q, y = r['price'], r.get('previous'), r.get('kind') == 'yield'
            name = r['name'] + (', %s %s' % (MONTHS[r['month'][0]], r['month'][1:]) if r.get('month') else '')
            if y:
                c = [name, num(p, 2) + '%', 'n/a' if q is None else num((p - q) * 100, 0, True) + 'bp', '']
            else:
                n = places(p)
                c = [name, num(p, n), 'n/a' if q is None else num(p - q, n, True), 'n/a' if not q else pct(p / q - 1, 2)]
            when = date(r['date']) + (' ' + r['time'] if live and r.get('time') else '')
            rows.append(line(c + [when, check(r)]))
        if rows:
            body += [line([g, '', '', '', '', ''], True)] + rows
    return table(['', 'Last', 'Change', '% change', 'Time (London)' if live else 'Close of', 'Check'], body)


def cross(X):
    out, R = [], X['rows']
    st = lambda o: date(o['date']) + ', ' + check(o).lower() if o.get('date') else 'No data'
    eq = [o for o in R if o['section'] == 'Equities']
    if eq:
        body = []
        for o in eq:
            v = o.get('valuation') or {}
            x = lambda k: 'n/a' if v.get(k) is None else num(v[k], 1) + 'x'
            body.append(line([o['name'], o.get('ticker') or '', num(o['value'], 2 if (o['value'] or 0) < 1000 else 0), pct(o['quarter']), pct(o['yearEnd']), pct(o['year']), pct(o['tenYears']),
                              x('peCurrent'), x('peForward'), pct(v.get('divYield'), 1, False), pct(v.get('postTaxYield'), 1, False), st(o)]))
        out.append('<p><b>Equities</b></p>' + table(['', 'Ticker', 'Price', '% Last Qtr', '% YTD', '% LTM', '% L10 Yrs*', 'P/E Current', 'P/E FY1', 'Div Yield', 'Post-tax Div Yield**', 'Price as of'], body))
    bp = lambda x: 'n/a' if x is None else num(x, 0, True)
    for sec in ('Fixed Income', 'Credit'):
        rows = [o for o in R if o['section'] == sec]
        if not rows:
            continue
        if sec == 'Fixed Income':
            body = [line([o['name'], num(o['value']) + '%', pct(o['tax'], 1, False), num(o.get('netYield')) + '%', bp(o['quarter']), bp(o['yearEnd']), bp(o['year']), bp(o['tenYears']), st(o)]) for o in rows]
            cols = ['', 'Yield', 'Tax Rate', 'Net Yield', 'Last Qtr (bps)', 'YTD (bps)', 'LTM (bps)', 'L10 Yrs (bps)', 'As of']
        else:
            body = [line([o['name'], num(o['value'], 0), num(o.get('allIn')) + '%', pct(o['tax'], 1, False), num(o.get('netYield')) + '%', bp(o['quarter']), bp(o['yearEnd']), bp(o['year']), bp(o['tenYears']), st(o)]) for o in rows]
            cols = ['', 'Spread', 'All-in Yield', 'Tax Rate', 'Net Yield', 'Last Qtr (bps)', 'YTD (bps)', 'LTM (bps)', 'L10 Yrs (bps)', 'As of']
        out.append('<p><b>%s</b></p>' % sec + table(cols, body))
    rest = [o for o in R if o['section'] not in ('Equities', 'Fixed Income', 'Credit')]
    done = []
    for o in rest:
        if o['section'] in done:
            continue
        done.append(o['section'])
        body = [line([a['name'], a.get('ticker') or '', num(a['value'], 2 if (a['value'] or 0) < 1000 else 0), pct(a['quarter']), pct(a['yearEnd']), pct(a['year']), pct(a['tenYears']), st(a)]) for a in rest if a['section'] == o['section']]
        out.append('<p><b>%s</b></p>' % o['section'] + table(['', 'Ticker', 'Price', '% Last Qtr', '% YTD', '% LTM', '% L10 Yrs*', 'As of'], body))
    return ''.join(out)


def usd(x):
    return '$0' if round(x) == 0 else ('-' if x < 0 else '') + '${:,.0f}'.format(abs(x))


def quote(p, r):
    if p is None or p == 0:
        return ''
    return '{:,.2f}p'.format(p) if r['security'].endswith(' LN Equity') else '%s %s' % (r['ccy'], '{:,.2f}'.format(p))


def fund(D, names):
    """One line for each position, a net line for each group with more than one leg, then income, costs, currency and the total."""
    e, nav, att = ' (e)' if D['estimate'] else '', D['previousNav'], D.get('attribution') or {}
    held = {h['security'] for h in D['held']}
    bp = lambda x: num(x / nav * 1e4, 1, True)
    groups = {}
    for p in D['positions']:
        p = dict(p)
        if p['instrument'] == 'mmf':
            p['change'] += att.get('mmf') or 0
        groups.setdefault(p['group'] or p['security'], []).append(p)
    order = sorted(groups.items(), key=lambda g: (all(p['instrument'] == 'mmf' for p in g[1]), -abs(sum(p['change'] for p in g[1]))))
    body = []
    for g, ps in order:
        for p in ps:
            name = names.get(p['security']) or p['name'] or p['security']
            if p['security'] in names:
                pass
            elif p['instrument'] == 'fxfwd':
                name = 'FX forward, %s %s %s' % ('sold' if p['qty'] < 0 else 'bought', p['security'][:3], '{:,.0f}'.format(abs(p['qty'])))
            elif p['instrument'] == 'swap' and 'swap' not in name:
                name += ', swap'
            px, pv = p['price'], p['previousPrice']
            move = 'not priced' if p['security'] in held else pct(px / pv - 1, 2) if px and pv and p['instrument'] != 'mmf' else ''
            body.append(line([name, p['strategy'] or '', quote(px, p) if p['instrument'] != 'mmf' else '', move, usd(p['value']), usd(p['change']), bp(p['change'])]))
        if len([p for p in ps if abs(p['value']) >= 50 or abs(p['change']) >= 0.5]) > 1:
            c = sum(p['change'] for p in ps)
            body.append(line(['Net, ' + names.get(g, g), '', '', '', usd(sum(p['value'] for p in ps)), usd(c), bp(c)], True))
    for n, v in (('Credit interest and stock loan rebate', (att.get('credit') or 0) + (att.get('rebate') or 0)), ('Currency on cash and swap balances', D['fxBalances']), ('Fund costs', D['costs'])):
        body.append(line([n, '', '', '', '', usd(v), bp(v)]))
    body.append(line(['Net performance', '', '', '', '', usd(D['net']), bp(D['net'])], True))
    top = [line([n, a, b]) for n, a, b in (
        ('Net asset value' + e, usd(D['nav']), ''), ('1 day, net' + e, usd(D['net']), pct(D['netRet'], 2)),
        *((n + e, usd(D[k]['net']), pct(D[k]['netRet'], 2)) for n, k in (('Month to date, net', 'mtd'), ('Year to date, net', 'ytd'), ('Since inception, net', 'itd')) if D.get(k)))]
    return table(['Fund, ' + date(D['date']), 'USD', 'Return'], top) + '<p></p>' + table(['Position', 'Strategy', 'Price', 'Price move', 'Value or exposure', '1-day PnL' + e, 'Basis points of NAV'], body)


def currencies(D, P):
    """The 4pm London rates the fund is valued at, the evening rate if given, and what a 1% move is worth."""
    e, body = ' (e)' if D['estimate'] else '', []
    for c in sorted(D['currencies'], key=lambda c: -abs(c['usd'])):
        now = P.get(c['ccy']) or {}
        body.append(line([c['ccy'] + '-USD', num(c['rate'], 4), num(c['previous'], 4), pct(c['rate'] / c['previous'] - 1, 2), num(now.get('price'), 4),
                          'n/a' if not now.get('price') else pct(now['price'] / c['rate'] - 1, 2), usd(c['usd']), usd(abs(c['usd']) / 100)]))
    return table(['', '4pm London, ' + date(D['date']), '4pm, ' + date(D['previous']), 'Change', 'Evening rate', 'Since 4pm', 'Net fund exposure' + e, 'PnL of a 1% move'], body)


def main():
    if len(sys.argv) not in (4, 5) or sys.argv[1] not in ('futures', 'closes', 'cross', 'fund', 'currencies'):
        sys.exit(__doc__)
    d = json.load(open(sys.argv[2]))
    extra = json.load(open(sys.argv[4])) if len(sys.argv) > 4 else {}
    h = cross(d) if sys.argv[1] == 'cross' else fund(d, extra) if sys.argv[1] == 'fund' else currencies(d, extra) if sys.argv[1] == 'currencies' else prices(FUTURES if sys.argv[1] == 'futures' else CLOSES, d, sys.argv[1] == 'futures')
    open(sys.argv[3], 'w').write(h)
    print(len(h), 'characters')


main()
