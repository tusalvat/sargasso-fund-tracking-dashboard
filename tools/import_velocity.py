"""Reads one Velocity daily statement (CSV) and prepares the dashboard's forward marks.

python3 -I tools/import_velocity.py <statement.csv> <snapshot dir> <output dir> <yyyy-mm-dd>

Writes <output dir>/marks/VEL-<date>-<trade ref>.json for each open forward that matches a booked trade, and
<output dir>/velocity.json with the cash balance check, the margin position and anything unclear. The statement's mtm is
used, not its market rate, because Velocity discounts the mark. Client codes and transaction numbers are never written.
"""
import csv, json, os, sys
from datetime import datetime

src, snap, out, day = sys.argv[1:5]
rows = [[c.strip() for c in r] for r in csv.reader(open(src, encoding='utf-8-sig'))]


def num(x):
    x = (x or '').replace(',', '').strip()
    try:
        return float(x)
    except ValueError:
        return None


def iso(x):
    return datetime.strptime(x, '%d-%b-%y').strftime('%Y-%m-%d')


def load(c):
    d = os.path.join(snap, c)
    return {f[:-5]: json.load(open(os.path.join(d, f), encoding='utf-8')) for f in sorted(os.listdir(d))} if os.path.isdir(d) else {}


issues, cash, spots, opens, deposits, margin = [], {}, {}, [], [], {}
section, total = '', None
SECTIONS = ('Financial Summary', 'Collateral Movements', 'FX Trades Dealt Today', 'FX Trades - Open Positions', 'FX Trades - Maturing Positions', 'Net Exposure (By Currency)')
for r in rows:
    if r and r[0] in SECTIONS:
        section = r[0]
        continue
    if section == 'Financial Summary':
        if len(r) > 13 and len(r[0]) == 3 and r[0] != 'Ccy':
            cash[r[0]], spots[r[0]] = num(r[8]), num(r[13])
        for i, c in enumerate(r):
            if c in ('Total NET Equity (USD)', 'Margin Requirement (USD)', 'Credit Line (USD)', 'Total Available Funds (USD)'):
                margin[c] = next((num(x) for x in r[i + 1:] if num(x) is not None), None)
    elif section == 'Collateral Movements' and len(r) > 5 and num(r[3]) is not None:
        deposits.append({'date': iso(r[1]), 'ccy': r[2], 'amount': num(r[3]), 'type': r[5]})
    elif section == 'FX Trades - Maturing Positions' and len(r) > 9 and num(r[6]) is not None and r[0]:
        issues.append('A forward matures on this statement: settlement is not modelled yet, ask before booking it.')
    elif section == 'FX Trades - Open Positions':
        if len(r) > 11 and r[0] and r[3] in ('Buy', 'Sell'):
            opens.append({'trade': iso(r[0]), 'value': iso(r[1]), 'ccy': r[5], 'qty': num(r[6]), 'ccy2': r[7], 'rate': num(r[9]), 'market': num(r[10]), 'mtm': num(r[11])})
        elif any(c.startswith('TOTAL UNREALISED') for c in r):
            total = next((num(x) for x in reversed(r) if num(x) is not None), None)

if not cash or not margin:
    sys.exit('Not a Velocity daily statement, or its layout has changed: nothing written.')
if total is not None and abs(total - sum(o['mtm'] for o in opens)) > 0.02:
    issues.append('Open positions add up to %.2f but the statement total is %.2f.' % (sum(o['mtm'] for o in opens), total))

trades = {k: t for k, t in load('trades').items() if t.get('instrument') == 'fxfwd' and t['tradeDate'] <= day}
marks, used = {}, set()
for o in opens:
    hit = [k for k, t in trades.items() if k not in used and t['fwd']['ccy'] == o['ccy'] and t['priceCcy'] == o['ccy2'] and t['tradeDate'] == o['trade']
           and t['fwd']['valueDate'] == o['value'] and abs(t['qty'] - o['qty']) < 0.01 and abs(t['price'] - o['rate']) < 1e-6]
    if len(hit) != 1:
        issues.append('Velocity forward %s %s at %s, value %s, does not match a booked trade: not loaded.' % (o['ccy'], o['qty'], o['rate'], o['value']))
        continue
    used.add(hit[0])
    t = trades[hit[0]]
    marks['VEL-%s-%s' % (day, t['sourceRef'].replace('VEL-FXFWD-', ''))] = {
        'date': day, 'security': t['security'], 'mtm': o['mtm'], 'spot': spots.get(o['ccy']), 'marketRate': o['market'],
        'source': 'Velocity statement', 'notes': 'Unrealised PnL in USD from the Velocity daily statement of ' + day + '; the market rate is before discounting.'}
for k in trades:
    if k not in used:
        issues.append('Booked forward ' + k + ' is not on the Velocity statement.')

book = {}
for k, c in load('cash').items():
    if k.startswith('C-VEL') and c['date'] <= day:
        book[c['ccy']] = round(book.get(c['ccy'], 0) + c['amount'], 2)
diff = {c: round((cash.get(c) or 0) - book.get(c, 0), 2) for c in sorted(set(cash) | set(book))}
for c, d in diff.items():
    if abs(d) > 0.005:
        issues.append('Velocity cash %s %.2f against %.2f on the dashboard: difference %.2f.' % (c, cash.get(c) or 0, book.get(c, 0), d))

os.makedirs(os.path.join(out, 'marks'), exist_ok=True)
for k, m in marks.items():
    json.dump(m, open(os.path.join(out, 'marks', k + '.json'), 'w'), indent=1)
res = {'date': day, 'marks': sorted(marks), 'cash': cash, 'dashboardCash': book, 'movements': deposits, 'netEquity': margin.get('Total NET Equity (USD)'),
       'marginRequired': margin.get('Margin Requirement (USD)'), 'creditLine': margin.get('Credit Line (USD)'), 'available': margin.get('Total Available Funds (USD)'), 'issues': issues}
json.dump(res, open(os.path.join(out, 'velocity.json'), 'w'), indent=1)
print(json.dumps(res, indent=1))
