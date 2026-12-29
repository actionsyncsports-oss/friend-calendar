# Adds rivers.py output (<name>.rivers.json, one per province) to the built map data in place, without a full
# rebuild: each river becomes a place in p/ (cat 'river', name, len, pts samples, t) and its simplified line goes
# in g/ under the same id. Re-running replaces earlier rivers (any cat 'river' place / 'rv' shape is dropped first).
# Creeks (waterway=stream / creek) are kept only from MIN_CREEK metres long (after joining); river pieces from 1 km, and under 5 km only when it's the longest piece of that name.
# Usage: python patch_rivers.py data_dir a.rivers.json[,b.rivers.json...] [min_creek_m]
import sys, os, json, gzip, math
from collections import Counter

DATA, SRCS = sys.argv[1], sys.argv[2].split(',')
MIN_CREEK = int(sys.argv[3]) if len(sys.argv) > 3 else 5000
TILE = 0.5
MIN_RIVER = 1000
def dist(a, b):
    r = math.pi / 180; x = (b[0] - a[0]) * r; y = (b[1] - a[1]) * r * math.cos(a[0] * r)
    return 6371000 * math.sqrt(x * x + y * y)
def simplify(pts, eps):
    if len(pts) < 3: return pts
    keep = [False] * len(pts); keep[0] = keep[-1] = True; st = [(0, len(pts) - 1)]
    while st:
        i0, i1 = st.pop(); a, b = pts[i0], pts[i1]; dx, dy = b[0] - a[0], b[1] - a[1]; L = dx * dx + dy * dy; best, bi = -1, 0
        for i in range(i0 + 1, i1):
            p = pts[i]
            if L == 0: d = (p[0] - a[0]) ** 2 + (p[1] - a[1]) ** 2
            else:
                u = max(0, min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L)); d = (p[0] - a[0] - u * dx) ** 2 + (p[1] - a[1] - u * dy) ** 2
            if d > best: best, bi = d, i
        if best > eps * eps: keep[bi] = True; st += [(i0, bi), (bi, i1)]
    return [p for p, k in zip(pts, keep) if k]
# Same sampling as build_outdoors.py: a point every ~150 m (max 60) so a river counts as "in the circle" anywhere along it.
# Long rivers get a coarser spacing so the 60 still cover the whole length.
def samples(lines, total):
    step = max(150, total / 60.0); out, last = [], None
    for l in lines:
        for q in l:
            if last is None or dist(last, q) >= step: out.append(q); last = q
    if len(out) > 60: s = len(out) / 60.0; out = [out[int(i * s)] for i in range(60)]
    return [round(v, 4) for q in out for v in q]
def key(lat, lng): return '%d_%d' % (math.floor(lat / TILE), math.floor(lng / TILE))
def rd(sub, k):
    f = os.path.join(DATA, sub, k + '.json.gz')
    return json.loads(gzip.decompress(open(f, 'rb').read())) if os.path.exists(f) else None
def wr(sub, k, v):
    raw = json.dumps(v, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    open(os.path.join(DATA, sub, k + '.json.gz'), 'wb').write(gzip.compress(raw, 9, mtime=0))

idx = json.load(open(os.path.join(DATA, 'index.json')))
add_p, add_g, n, longs = {}, {}, Counter(), []
# Long rivers (LONG_M+) also go in data/rivers.json.gz, one small file, so an app can find a river that passes near
# you even when its middle (where its place and line live) is in a tile far away: the Columbia at Revelstoke.
# Each entry: id, name, k, len, tile (where its full place and line are), tiles (every tile it crosses),
# pts (flat lat,lng about every 2 km along it; coarser on the very longest so none passes 600 points).
LONG_M = 50000
for src in SRCS:
    rs = json.load(open(src, encoding='utf-8'))['places']; longest = Counter()
    for r in rs:
        if r['kind'] == 'river': longest[r['name']] = max(longest[r['name']], r['len'])
    for r in rs:
        if r['kind'] != 'river' and r['len'] < MIN_CREEK: n['creek too short'] += 1; continue
        # Side channels and stray bits of a bigger river: a river piece under 5 km stays only if it's the longest
        # piece with that name in the file (a short river in its own right), and never under 1 km.
        if r['kind'] == 'river' and (r['len'] < MIN_RIVER or (r['len'] < 5000 and r['len'] < longest[r['name']])): n['river piece too short'] += 1; continue
        # Draw-quality line: ~25 m tolerance for creeks, ~50 m for long rivers (they're seen zoomed out).
        eps = 0.0005 if r['len'] > 50000 else 0.00025
        lines = [[tuple(q) for q in l] for l in r['lines']]
        shape = [[[round(a, 5), round(b, 5)] for a, b in simplify(l, eps)] for l in lines]
        t = dict(r['t'])
        p = {'id': r['id'], 'type': 'way', 'osm': int(r['id'][2:]), 'lat': r['lat'], 'lng': r['lng'], 'cat': 'river', 'k': r['kind'],
             'name': r['name'], 'len': r['len'], 'pts': samples(lines, r['len']), 't': t}
        k = key(p['lat'], p['lng'])
        if r['len'] >= LONG_M:
            step = max(2000, r['len'] / 600.0); lp, last = [], None
            for l in shape:
                for q in l:
                    if last is None or dist(last, q) >= step: lp.append(q); last = q
            lp.append(shape[-1][-1])
            crossed = sorted({key(a, b) for l in shape for a, b in l} | {key(a, b) for a, b in lp})
            longs.append({'id': p['id'], 'name': p['name'], 'k': p['k'], 'len': p['len'], 'tile': k, 'tiles': crossed,
                          'pts': [round(v, 4) for q in lp for v in q]})
        add_p.setdefault(k, []).append(p); add_g.setdefault(k, {})[p['id']] = shape; n[r['kind']] += 1

tiles, shapes = set(idx['tiles']), set(idx.get('shapes', []))
for k in sorted(tiles | set(add_p)):
    cur = rd('p', k) or []
    had = len(cur); cur = [p for p in cur if p.get('cat') != 'river']
    if k in add_p: cur += add_p[k]
    if k in add_p or len(cur) != had: wr('p', k, cur); tiles.add(k)
for k in sorted(shapes | set(add_g)):
    cur = rd('g', k)
    if cur is None and k not in add_g: continue
    cur = cur or {}; had = len(cur); cur = {i: v for i, v in cur.items() if not i.startswith('rv')}
    if k in add_g: cur.update(add_g[k])
    if k in add_g or len(cur) != had: wr('g', k, cur); shapes.add(k)
idx['tiles'] = sorted(tiles); idx['shapes'] = sorted(shapes)
raw = json.dumps({'built': idx.get('built'), 'min_len': LONG_M, 'rivers': longs}, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
open(os.path.join(DATA, 'rivers.json.gz'), 'wb').write(gzip.compress(raw, 9, mtime=0)); idx['rivers'] = 'rivers.json.gz'
print('long rivers', len(longs), 'rivers.json.gz', len(gzip.compress(raw, 9, mtime=0)), 'bytes')
cnt = Counter(idx.get('counts', {})); cnt['river'] = sum(len(v) for v in add_p.values()); idx['counts'] = dict(cnt)
json.dump(idx, open(os.path.join(DATA, 'index.json'), 'w'), separators=(',', ':'))
print('added', dict(n), 'tiles touched', len(add_p))
