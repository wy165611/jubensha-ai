#!/usr/bin/env python3
"""Verify the import kept every line of source text. Usage: python3 tools/check-import.py <zis-clone> <rookiecoder-clone>"""
import json, os, sys, glob
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ZIS, RK = sys.argv[1], sys.argv[2]
def blob(sid):
    d = json.load(open(os.path.join(ROOT, 'src', 'scripts', sid + '.json'), encoding='utf-8'))
    return d, json.dumps(d, ensure_ascii=False) + '\n' + '\n'.join(_strings(d))
def _strings(o):
    if isinstance(o, str): yield o
    elif isinstance(o, dict):
        for v in o.values(): yield from _strings(v)
    elif isinstance(o, list):
        for v in o: yield from _strings(v)
def check(sid, files):
    d, text = blob(sid)
    miss = 0; total = 0; chars = 0
    for f in files:
        src = open(f, encoding='utf-8').read(); chars += len(src)
        for line in src.split('\n'):
            l = line.strip()
            if not l: continue
            total += 1
            if l not in text and l.lstrip('#').strip() not in text: miss += 1; print('  MISSING', os.path.basename(f), l[:70])
    print(f'{sid}: {total - miss}/{total} source lines present ({chars} source chars)')
    return miss
z = lambda *p: os.path.join(ZIS, *p)
bad = 0
bad += check('shouyan', [z('archive/shouyan-v1/script', f) for f in sorted(os.listdir(z('archive/shouyan-v1/script')))] + [z('archive/shouyan-v1/spec.md')])
p7 = ['README.md', 'player-guide.md', 'host-manual.md', 'evidence.md', 'stations.md', 'workbook.md', 'recollection.md', 'endings.md', 'scene-board.md', 'opening.md', 'story-overview.md', 'design.md', 'prototype.md']
bad += check('proofseven', [z('proof-seven', f) for f in p7] + sorted(glob.glob(z('proof-seven/characters/*.md'))))
for f in sorted(glob.glob(os.path.join(RK, 'backend/app/content/stories/ad60c7e0-*.json'))):
    src = json.load(open(f, encoding='utf-8'))
    sid = {'1': 'rk-yuye', '2': 'rk-bailu', '3': 'rk-wugang', '4': 'rk-huafang', '5': 'rk-chaoxi', '6': 'rk-fanchang'}[f[-6]]
    d, text = blob(sid)
    vals = [v for v in _strings(src['archive']) if v and len(v) > 1 and v not in ('scene', 'physical', 'document', 'testimony')]
    miss = [v for v in vals if v not in text and v not in (src['archive']['id'], src['archive']['created_at'])]
    for m in miss: print('  MISSING', sid, m[:70])
    print(f'{sid}: {len(vals) - len(miss)}/{len(vals)} source strings present')
    bad += len(miss)
sys.exit(1 if bad else 0)
