#!/bin/bash
# Builds the tables of the evening email: the day's closes, the fund's estimated day by position, and its currencies.
# usage: tools/evening_tables.sh <maps dir> <snapshot dir> <YYYY-MM-DD> <out dir>
# The maps dir holds holdings-map.json and names.json; the snapshot comes from snapshot.py. Every weekday after the last
# statement gets its own prices. official.json is the last day with a statement; day.json is the day asked for.
set -e
maps=$1 snap=$2 day=$3 out=$4 t=$(cd "$(dirname "$0")" && pwd)
[ -n "$out" ] || { sed -n 2,5p "$0"; exit 2; }
mkdir -p "$out"
last=$(ls "$snap/statements" | sort | tail -1 | cut -c1-10)
days=$(python3 -I -c "
import datetime as d, sys
x, end = (d.date.fromisoformat(a) for a in sys.argv[1:])
while x < end:
    x += d.timedelta(1)
    if x.weekday() < 5: print(x)" "$last" "$day")
echo "last statement $last; days to estimate: $(echo ${days:-none})"
specs=""
for d in ${days:-$day}; do
  python3 -I "$t/fetch_prices.py" "$t/markets.json" "$d" "$out/markets-$d.json" > "$out/markets-$d.txt"
  python3 -I "$t/fetch_prices.py" "$maps/holdings-map.json" "$d" "$out/holdings-$d.json" > "$out/holdings-$d.txt"
  specs="$specs $d:$out/markets-$d.json:$out/holdings-$d.json"
done
python3 -I -c "
import json, sys
m = json.load(open(sys.argv[1]))
for k, n in (('SPX', 'New York'), ('UKX', 'London')): print(n, 'traded' if (m.get(k) or {}).get('date') == sys.argv[2] else 'NO CLOSE for ' + sys.argv[2])" "$out/markets-$day.json" "$day"
node "$t/estimate_day.js" "$snap" - "$out/official.json" > /dev/null
if [ -n "$days" ]; then
  python3 -I "$t/day_prices.py" "$out/prices.json" $specs
  node "$t/estimate_day.js" "$snap" "$out/prices.json" "$out/day.json" > /dev/null
else cp "$out/official.json" "$out/day.json"; fi
python3 -I "$t/market_tables.py" closes "$out/markets-$day.json" "$out/closes.html" > /dev/null
python3 -I "$t/market_tables.py" fund "$out/day.json" "$out/fund.html" "$maps/names.json" > /dev/null
python3 -I "$t/market_tables.py" currencies "$out/day.json" "$out/currencies.html" "$out/markets-$day.json" "$maps/names.json" > /dev/null
echo "-- markets"; cat "$out/markets-$day.txt"
python3 -I - "$out/day.json" "$out/official.json" "$maps" "$snap" <<'P'
import json, sys
mapped = {r['key'] for r in json.load(open(sys.argv[3] + '/holdings-map.json'))}
for f, n in ((sys.argv[1], 'day'), (sys.argv[2], 'last official day')):
    d = json.load(open(f))
    print('-- %s %s%s: NAV %.2f, net %.2f (%.3f%%), month net %.2f, costs %.2f' % (n, d['date'], ' estimate' if d['estimate'] else '', d['nav'], d['net'], d['netRet'] * 100, d['mtd']['net'], d['costs']))
    for x in d['problems']: print('   problem:', x)
    for x in d['held']: print('   not priced, last value kept:', x['security'])
for p in json.load(open(sys.argv[1]))['positions']:
    if p['instrument'] in ('equity', 'swap') and p['security'] not in mapped and p['price']: print('   NOT IN holdings-map.json:', p['security'], p['name'])
P
