# Builds the Outdoors map's own BC dataset from a Geofabrik .osm.pbf extract.
# Output: <out>/p/<i>_<j>.json  places in each 0.5-degree tile (what the feed and pins need)
#         <out>/g/<i>_<j>.json  simplified shapes of trails/routes/parks, by place id (loaded on tap)
#         <out>/index.json      which tiles exist + build date
#         <out>/major.json      the big places for all of BC (ski hills, hot springs, huts, campsites, parks...),
#                               shown when the map is zoomed out too far to load tiles
# Named trails, bike paths, ski runs and lifts come in as many short OSM ways; ways with the same name
# that touch (or sit in the same ~5 km cell) are joined into one place with its length and whole line.
# Usage: python build_outdoors.py bc.osm.pbf outdir
import sys, os, json, math, time
import osmium

SRC, OUT = sys.argv[1], sys.argv[2]
TILE = 0.5
KEEP = ['name','dog','dog:conditional','fee','charge','opening_hours','website','contact:website','url','phone','contact:phone','operator','description','ele','capacity','reservation','access','surface','sac_scale','distance','network','climbing:routes','climbing:grade:yds_class:max','climbing:grade:yds_class:min','indoor','shelter_type','tourism','leisure','natural','route','highway','landuse','sport','climbing','boundary','protect_class','tents','toilets','drinking_water','fireplace','bbq','reservation:website','fenced','barrier','seasonal','temperature','building','amenity','mtb:scale','mtb:scale:imba','piste:type','piste:difficulty','piste:grooming','aerialway','aerialway:occupancy','bicycle','foot','horse','trail_visibility','wheelchair','unisex','incline']

def classify(t):
    g = t.get
    if g('leisure') == 'dog_park': return 'dog'
    if g('natural') == 'hot_spring': return 'hotspring'
    if g('tourism') in ('alpine_hut', 'wilderness_hut') or (g('amenity') == 'shelter' and any(x in (g('shelter_type') or '') for x in ('hut', 'lean_to'))): return 'cabin'
    if g('tourism') in ('camp_site', 'caravan_site'): return 'camp'
    if g('landuse') == 'winter_sports' and g('name'): return 'ski'
    if g('climbing') in ('route', 'route_bottom', 'route_top', 'boulder'): return None
    if g('sport') == 'climbing' or g('climbing'): return 'climb'
    if g('highway') == 'trailhead': return 'trailhead'
    if g('type') == 'route' and g('route') in ('hiking', 'foot', 'mtb', 'bicycle') and g('name'): return 'trail'
    if g('type') == 'route' and g('route') in ('piste', 'ski') and g('name'): return 'run'
    if g('amenity') == 'toilets' and g('access') not in ('private', 'customers', 'no', 'permit'): return 'wc'
    if g('amenity') == 'drinking_water' and g('access') not in ('private', 'no'): return 'water'
    if any(x in (g('sport') or '') for x in ('mtb', 'bmx')) and (g('leisure') in ('track', 'pitch', 'sports_centre', 'park') or g('landuse') == 'recreation_ground'): return 'bike'
    if g('leisure') == 'slipway': return 'launch'
    if g('natural') == 'beach' and g('name'): return 'beach'
    if g('tourism') == 'viewpoint': return 'view'
    if g('tourism') == 'picnic_site': return 'picnic'
    if g('leisure') == 'disc_golf_course': return 'discgolf'
    if (g('boundary') in ('protected_area', 'national_park') or g('leisure') == 'nature_reserve') and g('name'): return 'park'
    if g('dog') in ('yes', 'leashed', 'unleashed', 'designated', 'no') and g('name') and not g('highway'): return 'dog'
    return None

import re
ROADY = re.compile(r'\b(fsr|f\.s\.r|road|rd|forest service|mainline|main line|branch|spur|highway|hwy|street|avenue|ave|drive|lane|access|logging|haul|power ?line|pipeline|right of way|row)\b', re.I)
PATHS = ('path', 'footway', 'track', 'cycleway', 'bridleway')
LIFTS = ('chair_lift', 'gondola', 'cable_car', 'mixed_lift', 'drag_lift', 't-bar', 'j-bar', 'platter', 'rope_tow', 'magic_carpet', 'zip_line')
# Named lines: trails / bike paths (flags h = hiking, b = biking), ski runs, lifts. -> (cat, flags) or None
def linear(t):
    g = t.get; n = g('name') or g('mtb:name')
    if not n: return None
    if g('aerialway') in LIFTS: return ('lift', '')
    hw = g('highway')
    if g('piste:type') in ('downhill', 'nordic', 'skitour', 'sled') and hw not in PATHS: return ('run', '')
    OK = ('yes', 'designated', 'permissive')
    closed = g('access') in ('private', 'no')   # private land is still in if the owner lets walkers or bikes through (Rossland's KCTS trails)
    if hw not in PATHS or (closed and g('foot') not in OK and g('bicycle') not in OK): return None
    if hw == 'footway' and g('footway') in ('sidewalk', 'crossing', 'access_aisle', 'traffic_island'): return None
    mtb = any(k in t for k in ('mtb:scale', 'mtb:scale:imba', 'mtb:type', 'mtb:name'))
    # Named dirt tracks are often bike/hike trails (Rossland's "Pale Ale"); named forest roads are not.
    if hw == 'track' and not (mtb or g('sac_scale') or g('foot') == 'designated' or g('bicycle') == 'designated' or g('trail_visibility')):
        if ROADY.search(n) or g('tracktype') == 'grade1' or g('motor_vehicle') in ('yes', 'designated', 'forestry'): return None
        return ('trail', 'bh') if not closed else None
    f = ''
    if (hw != 'cycleway' and g('foot') != 'no' and not closed) or g('foot') in OK: f += 'h'
    if ((hw == 'cycleway' or mtb) and g('bicycle') != 'no' and not closed) or g('bicycle') in OK: f += 'b'
    return ('trail', f) if f else None
# Points along a line every ~150 m (max 60), so the app can tell a trail passes through a small circle
# even when its middle is outside it. Flat [lat,lng,lat,lng...] at ~10 m precision.
def samples(lines):
    out, last = [], None
    for l in lines:
        for q in l:
            if last is None or dist(last, q) >= 150: out.append(q); last = q
    if len(out) > 60: step = len(out) / 60.0; out = [out[int(i * step)] for i in range(60)]
    return [round(v, 4) for q in out for v in q]
def relflags(t): return 'b' if t.get('route') in ('mtb', 'bicycle') else ('h' if t.get('route') in ('hiking', 'foot') else '')
def dist(a, b):
    r = math.pi / 180; x = (b[0] - a[0]) * r; y = (b[1] - a[1]) * r * math.cos(a[0] * r)
    return 6371000 * math.sqrt(x * x + y * y)

def dogrule(t):
    if t.get('leisure') == 'dog_park': return 'park'
    return {'unleashed': 'off', 'designated': 'off', 'leashed': 'leash', 'yes': 'yes', 'no': 'no'}.get(t.get('dog'))

def tags(o): return {k: v for k, v in o.tags}
def slim(t): return {k: t[k] for k in KEEP if k in t}

# Douglas-Peucker on lat/lng (degrees); good enough for drawing a trail at hiking zooms.
def simplify(pts, eps=0.00015):
    if len(pts) < 3: return pts
    a, b = pts[0], pts[-1]; dx, dy = b[0] - a[0], b[1] - a[1]; L = dx * dx + dy * dy
    best, bi = -1, 0
    for i in range(1, len(pts) - 1):
        p = pts[i]
        if L == 0: d = (p[0] - a[0]) ** 2 + (p[1] - a[1]) ** 2
        else:
            u = max(0, min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L))
            d = (p[0] - a[0] - u * dx) ** 2 + (p[1] - a[1] - u * dy) ** 2
        if d > best: best, bi = d, i
    if best <= eps * eps: return [a, b]
    return simplify(pts[:bi + 1], eps)[:-1] + simplify(pts[bi:], eps)

t0 = time.time()
# Pass 1: relations we want, and which ways they need.
class Rels(osmium.SimpleHandler):
    def __init__(s): super().__init__(); s.rels = {}; s.need = set()
    def relation(s, r):
        t = tags(r); c = classify(t)
        if not c: return
        ways = [m.ref for m in r.members if m.type == 'w']
        if not ways: return
        s.rels[r.id] = (c, t, ways); s.need.update(ways)
R = Rels(); R.apply_file(SRC)
print('relations', len(R.rels), 'member ways', len(R.need), round(time.time() - t0), 's', flush=True)

# Pass 2: nodes and ways (with node locations), and member-way geometry for those relations.
places, shapes, wgeo, lin = [], {}, {}, {}
class Main(osmium.SimpleHandler):
    def node(s, n):
        if not n.tags: return
        t = tags(n); c = classify(t)
        if not c: return
        places.append({'id': 'n%d' % n.id, 'type': 'node', 'osm': n.id, 'lat': round(n.location.lat, 5), 'lng': round(n.location.lon, 5), 'cat': c, 'dog': dogrule(t), 'name': t.get('name', ''), 't': slim(t)})
    def way(s, w):
        want = w.id in R.need
        t = tags(w) if w.tags else {}
        c = classify(t) if t else None
        li = linear(t) if (t and not c) else None
        if not c and not li and not want: return
        try: pts = [(round(nd.location.lat, 5), round(nd.location.lon, 5)) for nd in w.nodes if nd.location.valid()]
        except Exception: return
        if not pts: return
        if want: wgeo[w.id] = pts
        if li:
            mid = pts[len(pts) // 2]
            key = (li[0], (t.get('name') or t.get('mtb:name')).strip().lower(), math.floor(mid[0] / 0.05), math.floor(mid[1] / 0.05))
            lin.setdefault(key, []).append((w.id, [nd.ref for nd in w.nodes], None, pts, t, li[1]))
        if c:
            lat = sum(p[0] for p in pts) / len(pts); lng = sum(p[1] for p in pts) / len(pts)
            pid = 'w%d' % w.id
            places.append({'id': pid, 'type': 'way', 'osm': w.id, 'lat': round(lat, 5), 'lng': round(lng, 5), 'cat': c, 'dog': dogrule(t), 'name': t.get('name', ''), 't': slim(t)})
            if c in ('trail', 'park', 'ski', 'dog', 'beach', 'camp', 'discgolf'): shapes[pid] = [simplify(pts)]
Main().apply_file(SRC, locations=True, idx='flex_mem')
print('nodes+ways done', len(places), round(time.time() - t0), 's', flush=True)

for rid, (c, t, ways) in R.rels.items():
    lines = [wgeo[w] for w in ways if w in wgeo]
    if not lines: continue
    allp = [p for l in lines for p in l]
    lat = (min(p[0] for p in allp) + max(p[0] for p in allp)) / 2; lng = (min(p[1] for p in allp) + max(p[1] for p in allp)) / 2
    pid = 'r%d' % rid
    places.append({'id': pid, 'type': 'relation', 'osm': rid, 'lat': round(lat, 5), 'lng': round(lng, 5), 'cat': c, 'dog': dogrule(t), 'name': t.get('name', ''), 't': slim(t)})
    eps = 0.0003 if c == 'park' else 0.00015
    shapes[pid] = [simplify(l, eps) for l in lines]
    if c in ('trail', 'run'):
        places[-1]['pts'] = samples(lines); places[-1]['len'] = round(sum(dist(l[i], l[i + 1]) for l in lines for i in range(len(l) - 1)))

# Join same-named touching pieces into one trail / run / lift.
def find(par, x):
    while par[x] != x: par[x] = par[par[x]]; x = par[x]
    return x
ngroups = 0
for (cat, _nm, _a, _b), segs in lin.items():
    # Same-named pieces belong together if they share any node, or an end comes within ~150 m of the other
    # (trails broken by a road crossing or a bridge).
    par = list(range(len(segs)))
    def join(i, j):
        a, b = find(par, i), find(par, j)
        if a != b: par[a] = b
    owner = {}
    for i, sg in enumerate(segs):
        for ref in sg[1]:
            if ref in owner: join(i, owner[ref])
            else: owner[ref] = i
    if len(segs) > 1 and len(segs) < 400:
        for i, a in enumerate(segs):
            for j in range(i + 1, len(segs)):
                if find(par, i) == find(par, j): continue
                b = segs[j]
                if any(dist(e, q) < 150 for e in (a[3][0], a[3][-1]) for q in b[3][::3] + [b[3][-1]]) or any(dist(e, q) < 150 for e in (b[3][0], b[3][-1]) for q in a[3][::3] + [a[3][-1]]):
                    join(i, j)
    groups = {}
    for i, sg in enumerate(segs): groups.setdefault(find(par, i), []).append(sg)
    for gs in groups.values():
        ngroups += 1
        lines = [s[3] for s in gs]; allp = [p for l in lines for p in l]
        clat = (min(p[0] for p in allp) + max(p[0] for p in allp)) / 2; clng = (min(p[1] for p in allp) + max(p[1] for p in allp)) / 2
        pt = min(allp, key=lambda p: (p[0] - clat) ** 2 + ((p[1] - clng) * 0.65) ** 2)   # a point ON the line
        main = max(gs, key=lambda s: len(s[3]))
        length = sum(dist(l[i], l[i + 1]) for l in lines for i in range(len(l) - 1))
        flags = ''.join(sorted(set(''.join(s[5] for s in gs))))
        t = dict(main[4]); t['name'] = t.get('name') or t.get('mtb:name')
        for s in gs:   # the first segment that has a rule fills a gap
            for k in ('dog', 'sac_scale', 'mtb:scale', 'mtb:scale:imba', 'piste:difficulty', 'surface'):
                if k not in t and k in s[4]: t[k] = s[4][k]
        pid = 'w%d' % gs[0][0]
        places.append({'id': pid, 'type': 'way', 'osm': gs[0][0], 'lat': pt[0], 'lng': pt[1], 'cat': cat, 'f': flags, 'len': round(length), 'pts': samples(lines), 'dog': dogrule(t), 'name': t['name'], 't': slim(t)})
        shapes[pid] = [simplify(l, 0.00008) for l in lines]
print('linear groups', ngroups, round(time.time() - t0), 's', flush=True)
for p in places:
    if p['type'] == 'relation' and p['cat'] == 'trail': p['f'] = relflags(p['t']) or p.get('f', '')

# Write tiles.
tiles, gtiles = {}, {}
for p in places:
    k = '%d_%d' % (math.floor(p['lat'] / TILE), math.floor(p['lng'] / TILE))
    tiles.setdefault(k, []).append(p)
    if p['id'] in shapes: gtiles.setdefault(k, {})[p['id']] = shapes[p['id']]
os.makedirs(OUT + '/p', exist_ok=True); os.makedirs(OUT + '/g', exist_ok=True)
for k, v in tiles.items():
    for p in v:
        if not p['dog']: del p['dog']
        if not p['name']: del p['name']
        if not p.get('f'): p.pop('f', None)
        if not p.get('pts') or len(p['pts']) <= 2: p.pop('pts', None)
    json.dump(v, open('%s/p/%s.json' % (OUT, k), 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
for k, v in gtiles.items():
    json.dump(v, open('%s/g/%s.json' % (OUT, k), 'w', encoding='utf-8'), separators=(',', ':'))
MAJOR = ('ski', 'hotspring', 'cabin', 'camp', 'trailhead', 'dog', 'climb', 'beach', 'park', 'discgolf', 'bike')
MK = ('name', 'fee', 'website', 'contact:website', 'ele', 'operator', 'tourism', 'leisure', 'boundary', 'natural', 'sport', 'climbing', 'indoor', 'building', 'reservation', 'toilets', 'drinking_water', 'route')
major = [dict({k: v for k, v in p.items() if k != 'pts'}, t={k: p['t'][k] for k in MK if k in p['t']}) for p in places if p['cat'] in MAJOR and (p.get('name') or p['cat'] in ('hotspring', 'cabin', 'ski'))]
json.dump(major, open(OUT + '/major.json', 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
print('major', len(major))
from collections import Counter
cnt = Counter(p['cat'] for p in places)
json.dump({'built': time.strftime('%Y-%m-%d'), 'tile': TILE, 'tiles': sorted(tiles), 'shapes': sorted(gtiles), 'counts': cnt}, open(OUT + '/index.json', 'w'), separators=(',', ':'))
print('tiles', len(tiles), 'shape tiles', len(gtiles), 'places', len(places), dict(cnt), round(time.time() - t0), 's')
