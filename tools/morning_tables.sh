#!/bin/bash
# Builds the tables of the morning email: futures now, cash closes where futures have no public source, the cross-asset
# table and the holdings at the last close.
# usage: tools/morning_tables.sh <maps dir> <YYYY-MM-DD, today> <out dir>
# The maps dir holds layout.json, holdings-map.json and names.json. tables.txt in the out dir has everything in one file.
set -e
maps=$1 day=$2 out=$3 t=$(cd "$(dirname "$0")" && pwd)
[ -n "$out" ] || { sed -n 2,5p "$0"; exit 2; }
mkdir -p "$out"
last=$(python3 -I -c "
import datetime as d, sys
x = d.date.fromisoformat(sys.argv[1]) - d.timedelta(1)
while x.weekday() > 4: x -= d.timedelta(1)
print(x)" "$day")
python3 -I "$t/fetch_prices.py" "$t/markets.json" "$day" "$out/now.json" > "$out/now.txt" & a=$!
python3 -I "$t/fetch_prices.py" "$t/markets.json" "$last" "$out/close.json" > "$out/close.txt" & b=$!
python3 -I "$t/fetch_prices.py" "$maps/holdings-map.json" "$last" "$out/hold.json" > "$out/hold.txt" & c=$!
wait $a; wait $b; wait $c
python3 -I "$t/cross_asset.py" "$maps/layout.json" "$out/close.json" "$last" "$out/cross.json" > "$out/cross.txt"
python3 -I "$t/market_tables.py" futures "$out/now.json" "$out/futures.html" > /dev/null
python3 -I "$t/market_tables.py" cash "$out/close.json" "$out/cash.html" > /dev/null
python3 -I "$t/market_tables.py" cross "$out/cross.json" "$out/cross.html" > /dev/null
python3 -I "$t/market_tables.py" holdings "$out/hold.json" "$out/holdings.html" "$maps/names.json" > /dev/null
{ echo "Digest market tables $day"; echo "Prepared at $(TZ=Europe/London date +%H:%M) London time on $(TZ=Europe/London date +%F); last close $last"
  for x in FUTURES:futures CASH:cash CROSS-ASSET:cross HOLDINGS:holdings; do echo; echo "${x%%:*}"; cat "$out/${x#*:}.html"; echo; done; } > "$out/tables.txt"
echo "-- futures"; grep -v STALE "$out/now.txt" || true
echo "-- closes not checked, or older than $last"; grep -E "STALE|MISMATCH|NO DATA" "$out/close.txt" || echo none
echo "-- cross-asset"; cat "$out/cross.txt"
echo "-- holdings"; cat "$out/hold.txt"
sha256sum "$out/tables.txt"
