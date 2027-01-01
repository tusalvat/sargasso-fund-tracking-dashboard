"""Checks cross_asset.py on made-up prices. usage: python3 -I test/tools_test.py"""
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
print('check PASS' if all(ok) else 'check FAIL ' + str(ok))
sys.exit(0 if all(ok) else 1)
