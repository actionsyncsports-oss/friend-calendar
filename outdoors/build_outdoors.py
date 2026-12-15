# Builds the Outdoors map's own BC dataset from a Geofabrik .osm.pbf extract.
# Output: <out>/p/<i>_<j>.json  places in each 0.5-degree tile (what the feed and pins need)
#         <out>/g/<i>_<j>.json  simplified shapes of trails/routes/parks, by place id (loaded on tap)
#         <out>/index.json      which tiles exist + build date
# Usage: python build_outdoors.py bc.osm.pbf outdir
import sys, os, json, math, time
import osmium

SRC, OUT = sys.argv[1], sys.argv[2]
TILE = 0.5
KEEP = ['name','dog','dog:conditional','fee','charge','opening_hours','website','contact:website','url','phone','contact:phone','operator','description','ele','capacity','reservation','access','surface','sac_scale','distance','network','climbing:routes','climbing:grade:yds_class:max','climbing:grade:yds_class:min','indoor','shelter_type','tourism','leisure','natural','route','highway','landuse','sport','climbing','boundary','protect_class','tents','toilets','drinking_water','fireplace','bbq','reservation:website','fenced','barrier','seasonal','temperature','building','amenity']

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
    if g('type') == 'route' and g('route') in ('hiking', 'foot', 'mtb') and g('name'): return 'trail'
    if g('leisure') == 'slipway': return 'launch'
    if g('natural') == 'beach' and g('name'): return 'beach'
    if g('tourism') == 'viewpoint': return 'view'
    if g('tourism') == 'picnic_site': return 'picnic'
    if g('leisure') == 'disc_golf_course': return 'discgolf'
    if (g('boundary') in ('protected_area', 'national_park') or g('leisure') == 'nature_reserve') and g('name'): return 'park'
    if g('dog') in ('yes', 'leashed', 'unleashed', 'designated', 'no') and g('name'):
        return 'trail' if g('highway') else 'dog'
    return None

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
places, shapes, wgeo = [], {}, {}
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
        if not c and not want: return
        try: pts = [(round(nd.location.lat, 5), round(nd.location.lon, 5)) for nd in w.nodes if nd.location.valid()]
        except Exception: return
        if not pts: return
        if want: wgeo[w.id] = pts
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
    json.dump(v, open('%s/p/%s.json' % (OUT, k), 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
for k, v in gtiles.items():
    json.dump(v, open('%s/g/%s.json' % (OUT, k), 'w', encoding='utf-8'), separators=(',', ':'))
from collections import Counter
cnt = Counter(p['cat'] for p in places)
json.dump({'built': time.strftime('%Y-%m-%d'), 'tile': TILE, 'tiles': sorted(tiles), 'shapes': sorted(gtiles), 'counts': cnt}, open(OUT + '/index.json', 'w'), separators=(',', ':'))
print('tiles', len(tiles), 'shape tiles', len(gtiles), 'places', len(places), dict(cnt), round(time.time() - t0), 's')
