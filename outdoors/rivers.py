# Named rivers and creeks from one province .osm.pbf -> <name>.rivers.json (for Conditions' river runs and the map).
#   river  named waterway=river / stream / creek lines. Ways with the same name that touch end to end are joined
#          into one river; each joined river is one place: cat 'river', name, len (m), pts (samples), shape in g/.
# Also counts what OSM has for paddlers in the file (whitewater sections, canoe routes, put-ins / take-outs),
# printed as a coverage report. Those places themselves already come from water.py.
# Usage: python rivers.py bc.osm.pbf bc.rivers.json
import sys, json, math, re
from collections import Counter, defaultdict
import osmium

SRC, OUT = sys.argv[1], sys.argv[2]
KINDS = ('river', 'stream', 'creek')
TKEEP = ('waterway', 'whitewater', 'whitewater:section_grade', 'whitewater:section_name', 'whitewater:maximum_grade', 'canoe', 'boat',
         'wikidata', 'wikipedia', 'name:en', 'alt_name')

def dist(a, b):
    r = math.pi / 180; x = (b[0] - a[0]) * r; y = (b[1] - a[1]) * r * math.cos(a[0] * r)
    return 6371000 * math.sqrt(x * x + y * y)
def simplify(pts, eps):
    # Douglas-Peucker, iterative (long rivers are too deep for recursion)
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

cov = Counter()
ways = []   # (id, name, kind, first node, last node, pts, tags)
class H(osmium.SimpleHandler):
    def node(s, n):
        ww = n.tags.get('whitewater')
        if ww in ('put_in', 'egress', 'put_in;egress', 'egress;put_in', 'put_in_egress'): cov['whitewater ' + ww] += 1
        elif ww in ('rapid', 'hazard', 'playspot'): cov['whitewater ' + ww] += 1
        if n.tags.get('canoe') in ('put_in', 'egress', 'put_in;egress'): cov['canoe ' + n.tags.get('canoe')] += 1
    def way(s, w):
        t = w.tags; wk = t.get('waterway')
        if 'whitewater:section_grade' in t or 'whitewater:section_name' in t or t.get('whitewater') == 'section': cov['whitewater section ways'] += 1
        if wk not in KINDS: return
        nm = t.get('name')
        cov['%s ways' % wk] += 1
        if not nm: return
        cov['%s ways, named' % wk] += 1
        try: pts = [(n.location.lat, n.location.lon) for n in w.nodes]
        except osmium.InvalidLocationError: return
        if len(pts) < 2: return
        ways.append((w.id, nm, wk, w.nodes[0].ref, w.nodes[-1].ref, simplify(pts, 0.0001), {k: t[k] for k in TKEEP if k in t}))
    def relation(s, r):
        t = r.tags
        if t.get('type') == 'route' and t.get('route') in ('canoe', 'kayak', 'paddle'): cov['canoe route relations'] += 1
        if t.get('type') == 'waterway' and t.get('waterway') in KINDS: cov['waterway relations (%s)' % t.get('waterway')] += 1
H().apply_file(SRC, locations=True, idx='flex_mem')

# Join same-named ways that share an end node (a river is mapped as many ways).
par = list(range(len(ways)))
def find(x):
    while par[x] != x: par[x] = par[par[x]]; x = par[x]
    return x
ends = defaultdict(list)
for i, w in enumerate(ways): ends[(w[1], w[3])].append(i); ends[(w[1], w[4])].append(i)
for ids in ends.values():
    for j in ids[1:]: par[find(j)] = find(ids[0])
groups = defaultdict(list)
for i in range(len(ways)): groups[find(i)].append(i)

# Chain each group's ways into as few lines as possible (end to end), so the drawn river is continuous.
def chain(ws):
    segs = [list(ways[i][5]) for i in ws]; nodes = [(ways[i][3], ways[i][4]) for i in ws]; lines = []
    used = [False] * len(segs)
    for s0 in range(len(segs)):
        if used[s0]: continue
        used[s0] = True; line = segs[s0][:]; a, b = nodes[s0]; grew = True
        while grew:
            grew = False
            for k in range(len(segs)):
                if used[k]: continue
                x, y = nodes[k]
                if x == b: line += segs[k][1:]; b = y
                elif y == b: line += segs[k][::-1][1:]; b = x
                elif y == a: line = segs[k] + line[1:]; a = x
                elif x == a: line = segs[k][::-1] + line[1:]; a = y
                else: continue
                used[k] = True; grew = True
        lines.append(line)
    return lines

out = []
for g, ws in groups.items():
    lines = chain(ws); length = sum(dist(l[i], l[i + 1]) for l in lines for i in range(len(l) - 1))
    kinds = Counter(ways[i][2] for i in ws); kind = 'river' if kinds['river'] else kinds.most_common(1)[0][0]
    t = {}
    for i in ws:
        for k, v in ways[i][6].items(): t.setdefault(k, v)
    t['waterway'] = kind
    allp = [q for l in lines for q in l]; mid = allp[len(allp) // 2]
    out.append({'id': 'rv%d' % min(ways[i][0] for i in ws), 'ways': len(ws), 'name': ways[ws[0]][1], 'kind': kind, 'len': round(length),
                'lat': round(mid[0], 5), 'lng': round(mid[1], 5), 't': t, 'lines': [[[round(a, 5), round(b, 5)] for a, b in l] for l in lines]})
json.dump({'places': out, 'coverage': cov}, open(OUT, 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
lens = sorted(p['len'] for p in out if p['kind'] != 'river')
print(OUT, 'rivers', sum(1 for p in out if p['kind'] == 'river'), 'creeks', len(lens),
      'creeks >=2km', sum(1 for x in lens if x >= 2000), '>=5km', sum(1 for x in lens if x >= 5000), '>=10km', sum(1 for x in lens if x >= 10000), flush=True)
print('coverage', json.dumps(cov, indent=1), flush=True)
