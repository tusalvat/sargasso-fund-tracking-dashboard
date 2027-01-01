"""Checks cross_asset.py, the contract roll in fetch_prices.py and the fund table on made-up prices. usage: python3 -I test/tools_test.py"""
import json, os, subprocess, sys, tempfile

here = os.path.dirname(os.path.abspath(__file__))
d = tempfile.mkdtemp()
L = {'asOf': '2020-12-31', 'divTax': 0.25, 'rows': [
    {'section': 'A', 'name': 'Index', 'key': 'X', 'kind': 'price', 'valuation': {'peCurrent': 10, 'peForward': 9, 'divYield': 0.04, 'date': '2020-12-31'},
     'bases': {'2010-12-31': 50, '2019-12-31': 80, '2020-09-30': 125}},
    {'section': 'B', 'name': 'Gov', 'key': 'Y', 'kind': 'yield', 'tax': 0.5, 'bases': {'2019-12-31': 1.5}},
    {'section': 'C', 'name': 'Credit', 'kind': 'spread', 'tax': 0.5, 'over': 'Gov', 'last': {'value': 150, 'date': '2020-12-30', 'quarter': 5, 'yearEnd': -7, 'year': -7, 'tenYears': None}},
    {'section': 'C', 'name': 'None', 'key': 'Z', 'kind': 'price'}]}
P = {'X': {'price': 100, 'date': '2020-12-31', 'status': 'checked'}, 'Y': {'price': 2.0, 'date': '2020-12-31', 'status': 'mismatch'}}
json.dump(L, open(d + '/l.json', 'w')); json.dump(P, open(d + '/p.json', 'w'))
subprocess.run([sys.executable, '-I', here + '/../tools/cross_asset.py', d + '/l.json', d + '/p.json', '2020-12-31', d + '/o.json'], check=True, stdout=subprocess.DEVNULL)
a, b, c, e = json.load(open(d + '/o.json'))['rows']
near = lambda x, y: abs(x - y) < 1e-9
ok = [near(a['quarter'], -0.2), near(a['yearEnd'], 0.25), near(a['year'], 0.25), near(a['tenYears'], 2 ** 0.1 - 1), near(a['valuation']['postTaxYield'], 0.03),
      near(b['yearEnd'], 50), b['quarter'] is None, near(b['netYield'], 1.0), b['status'] == 'mismatch',
      c['status'] == 'carried forward' and c['stale'] and c['yearEnd'] == -7, near(c['allIn'], 3.5), near(c['netYield'], 1.75), e['status'] == 'no data' and e['value'] is None]

# a front-month series that jumps from one contract to the next: the change must be that of the new contract
import datetime as dt, importlib.util
spec = importlib.util.spec_from_file_location('fp', here + '/../tools/fetch_prices.py'); fp = importlib.util.module_from_spec(spec); spec.loader.exec_module(fp)
ts = lambda *a: dt.datetime(*a, 18, tzinfo=dt.timezone.utc).timestamp()
book = {'XXF20.NYM': [(ts(2020, 1, 7), 60.0), (ts(2020, 1, 8), 60.1)], 'XXG20.NYM': [(ts(2020, 1, 7), 50.0), (ts(2020, 1, 8), 55.0)], 'XXH20.NYM': [(ts(2020, 1, 7), 48.0), (ts(2020, 1, 8), 52.0)]}
fp.chart = lambda sym, q: ({'exchangeTimezoneName': 'UTC'}, book[sym]) if sym in book else (None, [])
y = {'price': 55.0, 'date': '2020-01-08', 'previous': 60.0, 'previousDate': '2020-01-07'}
fp.same_contract({'yahoo': 'XX=F', 'exchange': 'NYM'}, y, dt.date(2020, 1, 8))
m = {'key': 'XX', 'roll': True}
g = lambda price, change: fp.finish(m, dt.date(2020, 1, 8), dict(y), {'price': price, 'change': change, 'date': '2020-01-08'})
ok += [y['month'] == 'G20', y['previous'] == 50.0, y['seriesPrevious'] == 60.0, g(55.1, 5.1)['status'] == 'checked', g(55.1, 9.0)['status'] == 'mismatch', g(52.0, 4.0)['status'] == 'single source', g(70.0, 1.0)['status'] == 'mismatch']

# the fund table adds up to the net figure and nets a two-leg group
D = {'date': '2020-01-08', 'estimate': True, 'previousNav': 1000.0, 'nav': 1010.0, 'net': 10.0, 'netRet': 0.01, 'held': [], 'costs': -2.0, 'fxBalances': 0.0, 'attribution': {'credit': 1.0},
     'positions': [{'security': s, 'name': s, 'group': 'Pair', 'strategy': 'S', 'instrument': 'equity', 'ccy': 'USD', 'qty': 1, 'price': 10, 'previousPrice': 9, 'value': v, 'change': c} for s, v, c in (('L', 100, 15), ('M', -90, -4))]}
json.dump(D, open(d + '/f.json', 'w')); json.dump({'Pair': 'two legs'}, open(d + '/n.json', 'w'))
subprocess.run([sys.executable, '-I', here + '/../tools/market_tables.py', 'fund', d + '/f.json', d + '/f.html', d + '/n.json'], check=True, stdout=subprocess.DEVNULL)
h = open(d + '/f.html').read()
ok += ['Net, two legs' in h, '<b>$11</b>' in h, '<b>$10</b>' in h, '(e)' in h]

# the holdings table shows prices and changes only
json.dump({'L LN Equity': {'name': 'L plc', 'price': 110.0, 'previous': 100.0, 'date': '2020-01-08', 'currency': 'GBp', 'status': 'checked'}}, open(d + '/p.json', 'w'))
subprocess.run([sys.executable, '-I', here + '/../tools/market_tables.py', 'holdings', d + '/p.json', d + '/p.html'], check=True, stdout=subprocess.DEVNULL)
h = open(d + '/p.html').read()
ok += ['L plc' in h, '110.00p' in h, '+10.00%' in h, 'Checked' in h]
print('check PASS' if all(ok) else 'check FAIL ' + str(ok))
sys.exit(0 if all(ok) else 1)
