#!/usr/bin/env python3
"""Turns exported database collections into a snapshot folder that the other tools read.
usage: python3 -I tools/snapshot.py <out dir> <collection>=<file.jsonl> [<collection>=<file.jsonl> ...]

Each line of an export is {"id", "version", "data"}. Every document becomes <out dir>/<collection>/<id>.json, and the
versions go to <out dir>/versions.json.
"""
import json, os, sys

if len(sys.argv) < 3 or any('=' not in a for a in sys.argv[2:]):
    sys.exit(__doc__)
out, path = sys.argv[1], os.path.join(sys.argv[1], 'versions.json')
versions = json.load(open(path)) if os.path.exists(path) else {}
for spec in sys.argv[2:]:
    name, src = spec.split('=', 1)
    os.makedirs(os.path.join(out, name), exist_ok=True)
    rows = [json.loads(x) for x in open(src) if x.strip()]
    for r in rows:
        json.dump(r['data'], open(os.path.join(out, name, r['id'] + '.json'), 'w'), indent=2, sort_keys=True)
        versions[name + '/' + r['id']] = r['version']
    print(name, len(rows), 'documents, last', rows and max(r['id'] for r in rows))
json.dump(versions, open(path, 'w'), indent=1, sort_keys=True)
