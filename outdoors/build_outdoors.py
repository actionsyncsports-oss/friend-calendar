# Builds the Outdoors map's own Canada dataset from Geofabrik .osm.pbf extracts (one per province / territory).
# Output: <out>/p/<i>_<j>.json  places in each 0.5-degree tile (what the feed and pins need)
#         <out>/g/<i>_<j>.json  simplified shapes of trails/routes/parks, by place id (loaded on tap)
#         <out>/index.json      which tiles exist + build date
#         <out>/major.json      the big places for all of Canada (ski hills, hot springs, huts, campsites, parks...),
#                               shown when the map is zoomed out too far to load tiles
# Named trails, bike paths, ski runs and lifts come in as many short OSM ways; ways with the same name
# that touch (or sit in the same ~5 km cell) are joined into one place with its length and whole line.
# Usage: python build_outdoors.py bc.osm.pbf,alberta.osm.pbf,...  outdir  [--reuse]
# Next to each <name>.osm.pbf: <name>.towns.json, <name>.gazetteer.json, <name>.parking.json (from towns.py,
# gazetteer.py, parking.py) and <name>.stage.pkl (this script's first stage, kept for --reuse).
import sys, os, json, math, time, hashlib
import osmium

PBFS, OUT = sys.argv[1].split(','), sys.argv[2]
WORK = os.path.dirname(os.path.abspath(PBFS[0]))   # logs and the download cache live here
def base(f): return os.path.basename(f).split('.')[0]
def side(f, kind): return os.path.join(os.path.dirname(os.path.abspath(f)), base(f) + '.' + kind)
PROV = {'bc': 'British Columbia', 'british-columbia': 'British Columbia', 'alberta': 'Alberta', 'saskatchewan': 'Saskatchewan', 'manitoba': 'Manitoba',
        'ontario': 'Ontario', 'quebec': 'Quebec', 'new-brunswick': 'New Brunswick', 'nova-scotia': 'Nova Scotia', 'prince-edward-island': 'Prince Edward Island',
        'newfoundland-and-labrador': 'Newfoundland and Labrador', 'yukon': 'Yukon', 'northwest-territories': 'Northwest Territories', 'nunavut': 'Nunavut'}
def in_bc(p): return PROV.get(p.get('pv')) == 'British Columbia'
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
    if g('piste:type') in ('downhill', 'nordic', 'skitour', 'sled', 'hike', 'snowshoe'):
        if hw not in PATHS: return ('run', '')
        OK0 = ('yes', 'designated', 'permissive')
        return ('run', ('h' if g('foot') in OK0 else '') + ('b' if g('bicycle') in OK0 or any(k in t for k in ('mtb:scale', 'mtb:scale:imba')) else ''))
    OK = ('yes', 'designated', 'permissive')
    closed = g('access') in ('private', 'no')   # private land is still in if the owner lets walkers or bikes through (Rossland's KCTS trails)
    if hw not in PATHS or (closed and g('foot') not in OK and g('bicycle') not in OK): return None
    if hw == 'footway' and g('footway') in ('sidewalk', 'crossing', 'access_aisle', 'traffic_island'): return None
    mtb = any(k in t for k in ('mtb:scale', 'mtb:scale:imba', 'mtb:type', 'mtb:name'))
    # Named dirt tracks are often bike/hike trails (Rossland's "Pale Ale"); named forest roads are not.
    if hw == 'track' and not (mtb or g('sac_scale') or g('foot') == 'designated' or g('bicycle') == 'designated' or g('trail_visibility') or g('motor_vehicle') == 'no' or g('motorcar') == 'no'):
        if ROADY.search(n) or g('tracktype') == 'grade1' or g('motor_vehicle') in ('yes', 'designated', 'forestry'): return None
        return ('trail', 'bh') if not closed else None
    f = ''
    if (hw != 'cycleway' and g('foot') != 'no' and not closed) or g('foot') in OK: f += 'h'
    if ((hw == 'cycleway' or mtb) and g('bicycle') != 'no' and not closed) or g('bicycle') in OK: f += 'b'
    return ('trail', f) if f else None
# Unnamed trails. They aren't places (nothing to list or name), but they're still trails, so they're drawn
# as lines. Forest/logging roads (plain unnamed tracks), sidewalks and paved town paths are left out.
NATSURF = ('dirt', 'ground', 'earth', 'gravel', 'fine_gravel', 'compacted', 'grass', 'mud', 'sand', 'rock', 'pebblestone', 'woodchips', 'unpaved', 'stone')
PAVED = ('asphalt', 'concrete', 'paving_stones', 'sett', 'concrete:plates', 'concrete:lanes', 'paved', 'metal', 'bricks', 'unhewn_cobblestone', 'cobblestone')
def minor(t):
    g = t.get; hw = g('highway')
    if hw not in ('path', 'footway', 'cycleway', 'bridleway', 'track'): return None
    if g('area') == 'yes' or g('indoor') == 'yes' or g('piste:type'): return None
    OK = ('yes', 'designated', 'permissive')
    if g('access') in ('private', 'no') and g('foot') not in OK and g('bicycle') not in OK: return None
    if g('footway') in ('sidewalk', 'crossing', 'access_aisle', 'traffic_island') or g('cycleway') in ('crossing', 'sidewalk'): return None
    mtb = any(k in t for k in ('mtb:scale', 'mtb:scale:imba', 'mtb:type'))
    hik = bool(g('sac_scale') or g('trail_visibility'))
    nat = g('surface') in NATSURF
    if hw == 'footway' and not (nat or mtb or hik): return None
    if hw == 'cycleway' and not (nat or mtb): return None
    if hw == 'path' and g('surface') in PAVED and not (mtb or hik): return None
    if hw == 'track' and not (mtb or hik or g('motor_vehicle') == 'no' or g('motorcar') == 'no' or g('foot') == 'designated' or g('bicycle') == 'designated'): return None
    f = ''
    if g('foot') != 'no' and (hw != 'cycleway' or g('foot') in OK): f += 'h'
    if g('bicycle') != 'no' and (hw in ('cycleway', 'track') or mtb or g('bicycle') in OK): f += 'b'
    if not f: return None
    return (f, g('mtb:scale:imba') or '')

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
import pickle
def osm_stage(SRC):
    STAGE = side(SRC, 'stage.pkl')
    REUSE = '--reuse' in sys.argv and os.path.exists(STAGE)
    if REUSE:
        _st = pickle.load(open(STAGE, 'rb'))
        places, shapes, parkgeo = _st[:3]; minors = _st[3] if len(_st) > 3 else []
        print(base(SRC), 'reusing OSM stage', len(places), 'unnamed trail lines', len(minors), flush=True)
    else:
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
        places, shapes, wgeo, lin, parkgeo, minors = [], {}, {}, {}, {}, []
        trail_nodes, tracks = set(), []   # unnamed plain tracks count when they touch a trail (Rossland's double-track loops)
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
                mi = minor(t) if (t and not c and not li and not (t.get('name') or t.get('mtb:name'))) else None
                tk = (t.get('highway') == 'track' and not mi and not li and not c and not t.get('name') and (t.get('tracktype') not in ('grade1', 'grade2') or t.get('smoothness') in ('bad', 'very_bad', 'horrible', 'very_horrible', 'impassable'))
                      and t.get('motor_vehicle') not in ('yes', 'designated', 'forestry', 'agricultural', 'destination') and t.get('access') not in ('private', 'no')
                      and t.get('foot') != 'no')
                if li and li[0] == 'trail' or mi: trail_nodes.update(nd.ref for nd in w.nodes)
                if not c and not li and not mi and not tk and not want: return
                try: pts = [(round(nd.location.lat, 5), round(nd.location.lon, 5)) for nd in w.nodes if nd.location.valid()]
                except Exception: return
                if not pts: return
                if want: wgeo[w.id] = pts
                if mi and len(pts) > 1: minors.append((mi[0], mi[1], simplify(pts, 0.00008)))
                if tk and len(pts) > 1: tracks.append(([nd.ref for nd in w.nodes], pts))
                if li:
                    mid = pts[len(pts) // 2]
                    key = (li[0], (t.get('name') or t.get('mtb:name')).strip().lower(), math.floor(mid[0] / 0.05), math.floor(mid[1] / 0.05))
                    lin.setdefault(key, []).append((w.id, [nd.ref for nd in w.nodes], None, pts, t, li[1]))
                if c:
                    lat = sum(p[0] for p in pts) / len(pts); lng = sum(p[1] for p in pts) / len(pts)
                    pid = 'w%d' % w.id
                    places.append({'id': pid, 'type': 'way', 'osm': w.id, 'lat': round(lat, 5), 'lng': round(lng, 5), 'cat': c, 'dog': dogrule(t), 'name': t.get('name', ''), 't': slim(t)})
                    if c in ('trail', 'park', 'ski', 'dog', 'beach', 'camp', 'discgolf'): shapes[pid] = [simplify(pts)]
                    if c == 'park' and len(pts) > 3 and pts[0] == pts[-1]: parkgeo[pid] = [pts]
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
            if c == 'park': parkgeo[pid] = lines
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
        nt = 0
        for refs, pts in tracks:
            if any(r in trail_nodes for r in refs) and sum(dist(pts[i], pts[i + 1]) for i in range(len(pts) - 1)) < 3000:
                minors.append(('bh', 't', simplify(pts, 0.00008))); nt += 1
        del tracks, trail_nodes
        print('unnamed trail lines', len(minors), 'incl. tracks touching trails', nt, flush=True)
        pickle.dump((places, shapes, parkgeo, minors), open(STAGE, 'wb'))
    return places, shapes, parkgeo, minors

from collections import Counter
# Each province file is read on its own (memory), then merged. Extracts overlap a little at the borders:
# a place already taken from an earlier file is skipped.
places, shapes, parkgeo, minors = [], {}, {}, []
_seen, _mseen = set(), set()
for _f in PBFS:
    _pl, _sh, _pg, _mi = osm_stage(_f)
    for p in _pl:
        if p['id'] in _seen: continue
        _seen.add(p['id']); p['pv'] = base(_f); places.append(p)
        if p['id'] in _sh: shapes[p['id']] = _sh[p['id']]
        if p['id'] in _pg: parkgeo[p['id']] = _pg[p['id']]
    for m in _mi:
        k = (tuple(m[2][0]), tuple(m[2][-1]))
        if k in _mseen: continue
        _mseen.add(k); minors.append(m)
    del _pl, _sh, _pg, _mi
    # Extra unnamed paths (paths.py side file): footpaths with no surface listed, paved park paths ('p'), short tracks ('t').
    _pf = side(_f, 'paths.json')
    if os.path.exists(_pf):
        _np = 0
        for fl, kind, pts in json.load(open(_pf)):
            pts = [tuple(q) for q in pts]
            k = (pts[0], pts[-1])
            if k in _mseen or (pts[-1], pts[0]) in _mseen: continue
            _mseen.add(k); minors.append((fl, kind, pts)); _np += 1
        print('extra paths', base(_f), _np, flush=True)
    print('merged', base(_f), len(places), round(time.time() - t0), 's', flush=True)
del _seen, _mseen
# ---- Paddling, whitewater, surf (water.py side files: <name>.water.json) ----
# A beach or boat launch that's also a surf spot / put-in keeps its own category and gets x = the water one.
_byid = {p['id']: p for p in places}; _nw = Counter()
for _f in PBFS:
    _wf = side(_f, 'water.json')
    if not os.path.exists(_wf): continue
    _w = json.load(open(_wf, encoding='utf-8'))
    for p in _w['places']:
        q = _byid.get(p['id'])
        if q:
            if q['cat'] in ('beach', 'launch', 'park', 'camp') and not q.get('x'): q['x'] = p['cat']; q['k'] = p['k']; _nw['x:' + p['cat']] += 1
            continue
        p['pv'] = base(_f); p['dog'] = None; places.append(p); _byid[p['id']] = p; _nw[p['cat']] += 1
        if p['id'] in _w['shapes']: shapes[p['id']] = _w['shapes'][p['id']]
    del _w
# Official paddling routes (paddle_gov.py -> paddle_gov.json next to the first .pbf): BC kayaking routes, Ontario Trail Network.
_gf = os.path.join(WORK, 'paddle_gov.json')
if os.path.exists(_gf):
    _g = json.load(open(_gf, encoding='utf-8'))
    for p in _g['places']:
        if p['id'] in _byid: continue
        p['pv'] = 'gov'; p['dog'] = None; places.append(p); _byid[p['id']] = p; _nw['gov:' + p['type']] += 1
        shapes[p['id']] = _g['shapes'][p['id']]
    del _g
# Climbing kinds (climb.py -> <name>.climb.json): t.cl on crags and gyms, plus ice climbs, via ferratas and climbing walls.
_nc = Counter()
for _f in PBFS:
    _cf = side(_f, 'climb.json')
    if not os.path.exists(_cf): continue
    _c = json.load(open(_cf, encoding='utf-8'))
    for p in places:
        if p['cat'] == 'climb' and p['id'] in _c['tags']: p['t']['cl'] = _c['tags'][p['id']]; _nc['tagged'] += 1
    for p in _c['places']:
        if p['id'] in _byid: continue
        p['pv'] = base(_f); p['dog'] = None; places.append(p); _byid[p['id']] = p; _nc['new'] += 1
    del _c
print('climbing kinds', dict(_nc), flush=True)
# Skateparks & roller rinks (skate.py -> <name>.skate.json). A place classify() already has (e.g. a BMX + skate
# park filed as a bike park) keeps its spot; the map reads its sport tag for the skate filters.
_ns = 0
for _f in PBFS:
    _sf = side(_f, 'skate.json')
    if not os.path.exists(_sf): continue
    for p in json.load(open(_sf, encoding='utf-8'))['places']:
        if p['id'] in _byid: continue
        p['pv'] = base(_f); p['dog'] = None; places.append(p); _byid[p['id']] = p; _ns += 1
print('skateparks', _ns, flush=True)
del _byid
print('water places', dict(_nw), flush=True)

# ---- Skiing kinds ----
# Skiing is an umbrella: alpine (resort runs and lifts), cross-country (nordic), ski touring (skin tracks /
# touring routes) and backcountry (ungroomed, off-piste descents). Snowshoeing is its own thing. A trail
# that's really a ski trail (mapped with piste:type, or named "Nordic", "XC Ski", "Cross Country Ski")
# is a ski trail -- it stays under Hiking / Biking only when walkers or bikes are explicitly allowed.
XC_NAME = re.compile(r'\b(nordic|x-?c ski|cross[- ]?country ski|cross[- ]?country trail|ski trails?|ski loop|biathlon)\b', re.I)
NOT_XC = re.compile(r'\b(ski (jump|out|in|hill|road|lodge|village)|road)\b', re.I)
SHOE_NAME = re.compile(r'\bsnow ?shoe', re.I)
OKU = ('yes', 'designated', 'permissive')
def explicit_flags(t):
    return ('h' if t.get('foot') in OKU else '') + ('b' if t.get('bicycle') in OKU or any(k in t for k in ('mtb:scale', 'mtb:scale:imba')) else '')
# Lift sample points on a ~1 km grid, to tell lift-served (in-resort) runs from backcountry ones.
LIFT_GRID = {}
for _p in places:
    if _p['cat'] == 'lift':
        _q = _p.get('pts') or [_p['lat'], _p['lng']]
        for _i in range(0, len(_q), 2): LIFT_GRID.setdefault((int(_q[_i] * 100), int(_q[_i + 1] * 70)), []).append((_q[_i], _q[_i + 1]))
def lift_served(p, within=1200):
    q = p.get('pts') or [p['lat'], p['lng']]
    for i in range(0, len(q), 2):
        a = (q[i], q[i + 1]); gy, gx = int(a[0] * 100), int(a[1] * 70)
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                for b in LIFT_GRID.get((gy + dy, gx + dx), ()):
                    if dist(a, b) <= within: return True
    return False
def ski_kind(p):
    t = p['t']; pt = t.get('piste:type'); n = p.get('name') or ''
    if p['cat'] == 'lift': return 'alpine'
    if p['cat'] == 'ski':
        if re.search(r'nordic|cross[- ]?country|biathlon|\bxc\b', n + ' ' + (t.get('sport') or ''), re.I): return 'xc'
        return 'alpine'
    if p['cat'] != 'run': return None
    if pt in ('hike', 'snowshoe'): return 'shoe'
    if pt == 'nordic': return 'xc'
    if pt == 'skitour': return 'tour'
    if pt == 'sled': return None
    # Backcountry means no lift access. Anything lift-served is in-resort (alpine), even ungroomed freeride
    # terrain. (Terrain just outside a resort that you still hike to is "slack-country" -- not split out yet.)
    if (t.get('piste:grooming') == 'backcountry' or t.get('piste:difficulty') in ('freeride', 'extreme')) and not lift_served(p): return 'bc'
    return 'alpine'
n_re = 0
for p in places:
    t = p['t']; n = p.get('name') or ''
    if p['cat'] == 'trail' and not t.get('route'):
        pt = t.get('piste:type')
        if pt in ('nordic', 'skitour', 'downhill', 'hike', 'snowshoe') or (XC_NAME.search(n) and not NOT_XC.search(n) and not t.get('mtb:scale') and not t.get('mtb:scale:imba')):
            if not pt: t['piste:type'] = 'nordic'
            p['cat'] = 'run'; p['f'] = explicit_flags(t); n_re += 1
        elif SHOE_NAME.search(n):
            t['piste:type'] = 'snowshoe'; p['cat'] = 'run'; p['f'] = explicit_flags(t); n_re += 1
    elif p['cat'] == 'park' and re.search(r'nordic|cross[- ]?country (ski|trails?)', n, re.I):
        p['cat'] = 'ski'; n_re += 1
for p in places:
    k = ski_kind(p)
    if k: p['sk'] = k
    else: p.pop('sk', None)
print('ski reclass', n_re, Counter(p.get('sk') for p in places if p.get('sk')), flush=True)

# ---- Dog rules from official sources, where OpenStreetMap has none ----
# BC Parks API (Open Government Licence - BC): each park's "Pets on leash" text. Parks Canada: leash rule
# in national parks. City of Vancouver open data (OGL - Vancouver): off-leash parks with their details.
# A place inside a park takes the park's rule; a tag on the place itself in OSM always wins.
import urllib.request, re as _re, html as _html
CACHE = os.path.join(WORK, 'dogsrc'); os.makedirs(CACHE, exist_ok=True)
def getjson(url, name):
    f = os.path.join(CACHE, name)
    if not os.path.exists(f) or time.time() - os.path.getmtime(f) > 7 * 86400:
        req = urllib.request.Request(url, headers={'User-Agent': 'ActionSync-Outdoors-build/1.0'})
        open(f, 'wb').write(urllib.request.urlopen(req, timeout=60).read())
    return json.load(open(f, encoding='utf-8'))
def plain(h):
    h = _re.sub(r'</(p|h\d|li|blockquote)>', '\n', h or ''); h = _re.sub(r'<[^>]+>', ' ', h)
    return '\n'.join(_re.sub(r'\s+', ' ', _html.unescape(x)).strip() for x in h.split('\n') if x.strip())
def nkey(n):
    n = _html.unescape(n or '').lower().replace('’', "'")
    n = _re.sub(r'\b(provincial|park|parks|protected area|ecological reserve|conservancy|recreation area|marine|site|the|and|&)\b', ' ', n)
    return _re.sub(r'[^a-z0-9]+', '', n)
RULES = {}
try:
    rows = []
    for st in (0, 250, 500, 750):
        rows += getjson('https://bcparks.api.gov.bc.ca/api/park-activities?filters%5BactivityType%5D%5BactivityCode%5D=pets-on-leash'
                        '&populate%5BprotectedArea%5D%5Bfields%5D%5B0%5D=protectedAreaName&populate%5BprotectedArea%5D%5Bfields%5D%5B1%5D=orcs'
                        '&populate%5BprotectedArea%5D%5Bfields%5D%5B2%5D=slug&pagination%5Bstart%5D=' + str(st) + '&pagination%5Blimit%5D=250', 'bcparks_pets_%d.json' % st)['data']
    for r in rows:
        pa = r.get('protectedArea')
        if not pa or not r.get('isActive', True): continue
        txt = plain(r.get('description'))
        RULES['bcp%s' % pa['orcs']] = {'src': 'BC Parks', 'park': pa['protectedAreaName'], 'url': 'https://bcparks.ca/%s/' % pa['slug'], 'text': txt,
                                       'rule': 'leash', 'beach': bool(_re.search(r'not (allowed|permitted)[^.]*beach', txt, _re.I)), '_k': nkey(pa['protectedAreaName'])}
    print('BC Parks pet rules', len(RULES), flush=True)
except Exception as e: print('BC Parks rules skipped:', e, flush=True)
RULES['pc'] = {'src': 'Parks Canada', 'park': 'National parks', 'url': 'https://parks.canada.ca/voyage-travel/regles-rules/chien-dog',
               'text': 'In Parks Canada places, dogs must be on a leash 3 metres or shorter and under control at all times — it’s the law. Some parks keep dogs off certain beaches or trails, seasonally or for wildlife; check the park’s page and posted signs.', 'rule': 'leash', 'beach': False, '_k': ''}
bykey = {}
for k, r in RULES.items():
    if r['_k']: bykey.setdefault(r['_k'], k)
def rule_for_park(p):
    n = p.get('name') or ''
    if _re.search(r'national park', n, _re.I): return 'pc'
    return bykey.get(nkey(n)) if in_bc(p) else None
# Point-in-polygon by even-odd over all of a park's boundary pieces (they close up, so order doesn't matter).
parks = []
for p in places:
    if p['cat'] != 'park' or p['id'] not in parkgeo: continue
    rk = rule_for_park(p)
    if not rk: continue
    lines = [simplify(l, 0.0002) for l in parkgeo[p['id']]]
    edges = [(l[i], l[i + 1]) for l in lines for i in range(len(l) - 1)]
    la = [q[0] for l in lines for q in l]; lo = [q[1] for l in lines for q in l]
    parks.append((min(la), max(la), min(lo), max(lo), edges, rk, (max(la) - min(la)) * (max(lo) - min(lo))))
    if not p.get('dog'): p['dog'] = RULES[rk]['rule']; p['dr'] = rk
    elif p['cat'] == 'park': p['dr'] = rk
parks.sort(key=lambda x: x[6])   # smallest first: a site inside a park inside a bigger one takes the closest rule
def inside(lat, lng, edges):
    c = False
    for (a, b) in edges:
        if (a[0] > lat) != (b[0] > lat):
            x = a[1] + (lat - a[0]) * (b[1] - a[1]) / (b[0] - a[0])
            if lng < x: c = not c
    return c
INHERIT = ('trail', 'trailhead', 'camp', 'cabin', 'view', 'beach', 'climb', 'launch', 'picnic', 'run')
n_in = 0
for p in places:
    if p['cat'] not in INHERIT or p.get('dog'): continue
    for (a, b, c, d, edges, rk, _) in parks:
        if a <= p['lat'] <= b and c <= p['lng'] <= d and inside(p['lat'], p['lng'], edges):
            r = RULES[rk]
            p['dog'] = 'no' if (p['cat'] == 'beach' and r['beach']) else r['rule']; p['dr'] = rk; n_in += 1
            break
print('dog rules from parks', n_in, round(time.time() - t0), 's', flush=True)
# City / regional open data. Each source: where, licence, and how to read a feature into
# (name, kind, extra tags). kind: park = off-leash dog park, off = off-leash area, beach = dog beach,
# leash = park where dogs are allowed on a leash, hike = dog hiking area.
SRCS = {
  'van':  {'name': 'City of Vancouver', 'lic': 'Open Government Licence – Vancouver', 'url': 'https://vancouver.ca/parks-recreation-culture/dogs-in-parks.aspx'},
  'sur':  {'name': 'City of Surrey', 'lic': 'Open Government Licence – Surrey', 'url': 'https://www.surrey.ca/parks-recreation/parks/park-features-amenities/dog-off-leash-areas'},
  'rdco': {'name': 'Regional District of Central Okanagan', 'lic': 'RDCO Open Data Licence', 'url': 'https://www.rdco.com/'},
  'rmow': {'name': 'Resort Municipality of Whistler', 'lic': 'Open Government Licence – Whistler', 'url': 'https://www.whistler.ca/'},
}
def arcgis(url, name):
    return getjson(url + '/query?where=1%3D1&outFields=*&returnGeometry=true&outSR=4326&f=json', name)['features']
def esri_pts(g):
    if not g: return []
    if 'x' in g: return [(round(g['y'], 5), round(g['x'], 5))]
    return [(round(q[1], 5), round(q[0], 5)) for r in g.get('rings', []) for q in r]
def esri_rings(g): return [[(round(q[1], 5), round(q[0], 5)) for q in r] for r in (g or {}).get('rings', [])]
feeds = []   # (src, name, kind, pts, rings, extra)
try:
    for v in getjson('https://opendata.vancouver.ca/api/explore/v2.1/catalog/datasets/dog-off-leash-parks/exports/json', 'vancouver_offleash.json'):
        g = (v.get('geom') or {}).get('geometry') or {}
        rings = g.get('coordinates') or []
        if g.get('type') == 'MultiPolygon': rings = [r for poly in rings for r in poly]
        rings = [[(round(q[1], 5), round(q[0], 5)) for q in r] for r in rings]
        yes = lambda x: (v.get(x) or '').upper() == 'YES'
        extra = {'opening_hours': v.get('hours'), 'fenced': 'yes' if yes('fenced') else None, 'surface': (v.get('surface_type') or '').lower() or None,
                 'dog_water': 'yes' if yes('drinking_fountain_dogs') else None, 'drinking_water': 'yes' if yes('drinking_fountain_people') else None,
                 'toilets': 'yes' if yes('washroom_nearby') else None, 'operator': 'City of Vancouver', 'description': v.get('comments')}
        feeds.append(('van', (v.get('park_name') or '').strip(), 'off', [q for r in rings for q in r], rings, extra))
except Exception as e: print('Vancouver skipped:', e, flush=True)
try:
    for f in arcgis('https://services5.arcgis.com/YRpe0VKTJytZSSIB/arcgis/rest/services/Park%20Dog%20Off%20Leash%20Areas/FeatureServer/0', 'surrey_offleash.json'):
        a = f['attributes']
        if (a.get('STATUS') or '').upper().startswith(('ABAND', 'INACT', 'REMOV')): continue
        d = (a.get('DESCRIPTION') or '').split(';', 1)[-1].strip()
        nm = _re.split(r'\s{2,}|\s\d', d)[0].strip() or 'Off-leash area'
        feeds.append(('sur', nm, 'off', esri_pts(f.get('geometry')), esri_rings(f.get('geometry')),
                      {'operator': 'City of Surrey', 'opening_hours': 'dawn to dusk', 'description': a.get('LOCATION') and ('Off-leash area: ' + a['LOCATION'])}))
except Exception as e: print('Surrey skipped:', e, flush=True)
try:
    K = {'Dog Park': 'park', 'Dog Beach': 'beach', 'Hiking Area': 'hike', 'On Leash': 'leash', 'On Leash (Off Leash in Water only)': 'leash'}
    for f in arcgis('https://www.rdcogis.com/arcgis/rest/services/ShelterPro/DogAreas/MapServer/0', 'rdco_dogs.json'):
        a = f['attributes']; t = a.get('DogAreaDetails.OffLeashType'); kind = K.get(t)
        if not kind: continue
        note = '; '.join(x for x in [a.get('DogAreaDetails.LocationDescription'), 'Off-leash in the water only' if 'Water' in (t or '') else None] if x)
        feeds.append(('rdco', (a.get('DogAreaDetails.ParkName') or '').strip(), kind, esri_pts(f.get('geometry')), [],
                      {'operator': a.get('DogAreaDetails.Jurisdiction'), 'addr': a.get('DogAreaDetails.Address'), 'description': note or None}))
except Exception as e: print('RDCO skipped:', e, flush=True)
try:
    for f in arcgis('https://webmap.whistler.ca/server/rest/services/OpenData/opParksRecreation/MapServer/17', 'whistler_offleash.json'):
        a = f['attributes']
        feeds.append(('rmow', (a.get('ASSETNAME') or 'Dog off-leash area').strip(), 'off', esri_pts(f.get('geometry')), [], {'operator': 'Resort Municipality of Whistler', 'description': (a.get('NOTES') or '').strip() or None}))
except Exception as e: print('Whistler skipped:', e, flush=True)
RULE_OF = {'park': 'park', 'off': 'off', 'beach': 'off', 'hike': 'off', 'leash': 'leash'}
n_new = n_mat = 0
for (src, nm, kind, pts, rings, extra) in feeds:
    if not pts: continue
    lat = sum(q[0] for q in pts) / len(pts); lng = sum(q[1] for q in pts) / len(pts)
    extra = {k: x for k, x in extra.items() if x and x != '<Null>'}; extra['dogkind'] = kind
    k = nkey(nm)
    near = [p for p in places if p['cat'] in ('dog', 'beach', 'park') and abs(p['lat'] - lat) < 0.004 and abs(p['lng'] - lng) < 0.006
            and (p['cat'] == 'dog' or (k and nkey(p.get('name')) == k))]
    if near:
        q = near[0]; n_mat += 1
        for kk, x in extra.items(): q['t'].setdefault(kk, x)
        q['dsrc'] = src
        if q['cat'] != 'dog': q['dog'] = RULE_OF[kind]
        elif kind in ('park', 'off'): q['dog'] = 'park' if (kind == 'park' or q['t'].get('leisure') == 'dog_park') else 'off'
        elif kind == 'leash': q['dog'] = q.get('dog') or 'leash'
        else: q['dog'] = 'off'
        continue
    n_new += 1
    pid = '%s%d' % (src, n_new)
    places.append({'id': pid, 'type': src, 'osm': 0, 'lat': round(lat, 5), 'lng': round(lng, 5), 'cat': 'dog', 'dog': RULE_OF[kind], 'dsrc': src,
                   'name': nm or {'beach': 'Dog beach', 'leash': 'Park', 'hike': 'Dog hiking area'}.get(kind, 'Off-leash area'), 't': dict(extra, leisure='dog_park' if kind in ('park', 'off') else 'park')})
    if rings: shapes[pid] = rings
print('city dog data', len(feeds), 'matched', n_mat, 'new', n_new, flush=True)
for k, v in SRCS.items(): RULES['src:' + k] = dict(v, src=v['name'], park='', text='', rule='', beach=False, _k='')

# ---- ActionSync dog guide (dog_guide.tsv, compiled by ActionSync) ----
# Columns: Site, Municipality, Region, On, Off, No, notes, address. On/Off/No are Yes / Ltd / blank.
# Matched to a place by name near the town. Official rules (BC Parks, Parks Canada, city open data) stay the
# rule; the guide's notes are shown alongside. Elsewhere the guide sets the rule.
GUIDE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'dog_guide.tsv')
GUIDE_CA = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'dog_guide_ca.tsv')
if os.path.exists(GUIDE):
    towns = {}   # name -> [[lat, lng, kind, province], ...]
    for _f in PBFS:
        if os.path.exists(side(_f, 'towns.json')):
            for k, v in json.load(open(side(_f, 'towns.json'), encoding='utf-8')).items():
                L = towns.setdefault(k, [])
                for x in v:
                    e = x[:3] + [PROV.get(base(_f), '')]
                    if e not in L: L.append(e)
    AREA_TOWN = {'Boundary Country': 'Grand Forks', 'Comox Valley': 'Courtenay', 'Bowen Island': 'Snug Cove', 'Kelowna (Big White)': 'Big White', 'Lakeside': 'Lake Country'}
    # Islands and areas with no single town point in the map data (approximate centres).
    AREA_AT = {'Galiano Island': (48.93, -123.43), 'Hornby Island': (49.52, -124.67), 'Denman Island': (49.55, -124.80), 'Salt Spring Island': (48.80, -123.50),
               'Mayne Island': (48.84, -123.29), 'North Pender Island': (48.79, -123.28), 'South Pender Island': (48.75, -123.22), 'Saturna Island': (48.78, -123.16),
               'Juan de Fuca': (48.42, -124.05), 'Jordan River': (48.42, -124.05), 'Highlands': (48.51, -123.50), 'Kelowna (Big White)': (49.72, -118.93)}
    def town_at(m, prov='British Columbia'):
        if m in AREA_AT and prov == 'British Columbia': return AREA_AT[m]
        for cand in (AREA_TOWN.get(m, m) if prov == 'British Columbia' else m, m, _re.sub(r'\s*\(.*?\)', '', m).strip(), _re.sub(r'^(City|District|Village|Town) of ', '', m)):
            v = [x for x in towns.get(cand, []) if x[3] == prov]
            if v:
                v = sorted(v, key=lambda x: ['city', 'town', 'municipality', 'village', 'island', 'hamlet', 'suburb', 'locality', 'neighbourhood'].index(x[2]) if x[2] in ('city', 'town', 'municipality', 'village', 'island', 'hamlet', 'suburb', 'locality', 'neighbourhood') else 9)
                return (v[0][0], v[0][1])
        return None
    DOGWORDS = r'\b(dog|dogs|doggie|off[- ]?leash|leash[- ]optional|area|areas|enclosure|fenced|zone|pilot|core|general park|foreshore)\b'
    def keys(n):
        out = []
        for v in [n, _re.sub(r'\s*\(.*?\)', '', n)] + _re.findall(r'\((.*?)\)', n) + [x for x in _re.split(r'\s+/\s+|\s+-\s+', n)]:
            for k in (nkey(v), nkey(_re.sub(DOGWORDS, ' ', v, flags=_re.I))):
                if k and len(k) > 2 and k not in out: out.append(k)
        return out
    BIGCITY = {'Ottawa', 'Toronto', 'Calgary', 'Edmonton', 'Montreal', 'Halifax', 'Winnipeg', 'Greater Sudbury', 'Hamilton', 'Quebec City', 'Gatineau', 'Laval', 'Mississauga', 'Brampton', 'Saskatoon', 'Regina', 'Cape Breton', 'Levis', 'Longueuil', 'Shawinigan', 'Sherwood Park', 'Thunder Bay', 'London', 'Markham', 'Vaughan', 'Oakville', 'Burlington', 'Kingston', 'Clarington', 'Caledon', 'Sturgeon County'}
    CANDCATS = ('dog', 'park', 'beach', 'trail', 'launch', 'picnic', 'camp', 'view', 'trailhead', 'ski')
    byname = {}
    for q in places:
        if q['cat'] in CANDCATS and q.get('name'):
            for k in keys(q['name']): byname.setdefault(k, []).append(q)
    rows = [(r.split('\t') + [''] * 8)[:8] + ['British Columbia'] for r in open(GUIDE, encoding='utf-8').read().split('\n')[1:] if r.strip()]
    # Canada list: every row is marked Off; the notes say when it's really limited (Ltd, set hours, seasons),
    # leashed only, or closed.
    def ca_row(r):
        site, muni, prov, region, _on, _off, _no, note, addr = [x.strip() for x in (r.split('\t') + [''] * 9)[:9]]
        note = _re.sub(r';?\s*[\d,]+ Google reviews', '', note)
        note = _re.sub(r'\b[Ff]ence not recorded;?\s*', '', note).strip(' ;')
        on = off = no = ''; n = note.lower(); both = (site + ' ' + note).lower()
        ltd = n.startswith('ltd')
        if ltd: note = note[3:].lstrip(' ;')
        if n.startswith('closed'): note = 'TEMPORARILY CLOSED' + (' — ' + note[6:].lstrip(' ;') if note[6:].strip(' ;') else '')
        if _re.search(r'leashed on (most )?trails', n): on = 'Yes'; off = 'Ltd' if 'off-leash' in n else ''
        elif _re.search(r'\bon[- ]leash\b|\bleashed\b', n) and not _re.search(r'off[- ]?leash', both) and (ltd or _re.search(r'^on leash|dogs welcome', n)): on = 'Yes'
        elif ltd or _re.search(r'service dogs only|seasonal|winter only|summer use only|[ap]\.m\. and|\bonly\b|closed noon|no dogs mon|off[- ]leash (nov|before|after|\d)|on leash (mon|apr|may|noon|\d)', n): off = 'Ltd'
        else: off = 'Yes'
        if 'prohibited in some areas' in n: no = 'Yes'
        return [site, muni, region, on, off, no, note, addr, prov]
    if os.path.exists(GUIDE_CA):
        provs = set(PROV.get(base(f)) for f in PBFS)
        rows += [x for x in (ca_row(r) for r in open(GUIDE_CA, encoding='utf-8').read().split('\n')[1:] if r.strip()) if x[8] in provs and x[8] != 'British Columbia']
    n_g = n_set = n_gnew = 0; unmatched = []; used = set(); gused = set()
    TRAILY = _re.compile(r'\b(trails?|greenway|dyke|dike|rail|hike|loop)\b', _re.I)
    FENCED = r'(?<!un)fenced|dog park|enclosure'
    gaz = {}
    for _f in PBFS:
        if os.path.exists(side(_f, 'gazetteer.json')):
            for e in json.load(open(side(_f, 'gazetteer.json'), encoding='utf-8')):
                for k in keys(e[0]): gaz.setdefault(k, []).append(e)
    CORESTOP = set('park parks regional nature provincial community neighbourhood municipal reserve the and of at dog dogs doggie doggy off leash optional area areas enclosure fenced zone pilot general foreshore space open site marine recreation rec memorial centennial'.split())
    WEAK = set('lagoon beach beaches lake river creek trail trails point road street mount north south east west upper lower hill hills bay greenway island falls cove harbour pond ponds dike dyke waterfront city view valley meadow meadows grove fields field'.split())
    SUB = set('beach beaches trail trails north south east west westerly easterly side upper lower pop up popup berm launch boat grounds foreshore loop loops waterfront'.split())
    BADX = set('pool skate skatepark bike bmx tennis museum centre center campground school elementary lookout avenue golf cemetery hall plaza church library'.split())
    def core(n):
        n = _re.sub(r"[\u2019']", '', n.lower()); n = _re.sub(r'\bmt\.?\b', 'mount', n)
        n = _re.sub(r'\bst\.?\s*$', 'street', n); n = _re.sub(r'\bst\.?\b', 'saint', n)
        return set(w for w in _re.findall(r'[a-z0-9]+', n) if w not in CORESTOP)
    ptok = {}; gtok = {}
    for q in places:
        if q['cat'] in CANDCATS and q.get('name'):
            for w in core(q['name']): ptok.setdefault(w, []).append(q)
    for lst in gaz.values():
        for e in lst:
            for w in core(e[0]):
                L = gtok.setdefault(w, [])
                if not L or L[-1] is not e: L.append(e)
    fuzzy_log = []; placed = []
    for r in rows:
        site, muni, region, on, off, no, note, addr, prov = [x.strip() for x in r]
        if not site or _re.search(r'\b(patio|espresso|cafe|country roads)\b', site, _re.I): continue
        here = town_at(muni, prov)
        big = muni in BIGCITY
        best = None
        for k in keys(site):
            c = [q for q in byname.get(k, []) if q['id'] not in used and (q['cat'] != 'trail' or TRAILY.search(site))]
            if here: c = [q for q in c if dist(here, (q['lat'], q['lng'])) < (45000 if muni in AREA_TOWN or muni in AREA_AT or big else 25000)]
            elif len(set(q['id'] for q in c)) > 1: c = []
            if not c: continue
            want_dog = bool(off) and _re.search(r'dog park|fenced|enclosure|off-leash (area|park)', site + ' ' + note, _re.I)
            c.sort(key=lambda q: (0 if (q['cat'] == 'dog') == bool(want_dog) else 1, 0 if q['cat'] in ('dog', 'park', 'beach') else 1, dist(here, (q['lat'], q['lng'])) if here else 0))
            best = c[0]; break
        if not best and here and gaz:
            # Not on the map yet: add it from OpenStreetMap's named parks / beaches / trails near the town.
            g = None
            for k in keys(site):
                c = [e for e in gaz.get(k, []) if id(e) not in gused and (e[1] != 'trail' or TRAILY.search(site)) and dist(here, (e[2], e[3])) < (45000 if muni in AREA_TOWN or muni in AREA_AT or big else 25000)]
                if c:
                    pref = ('dog_park', 'park', 'beach', 'nature_reserve', 'protected', 'recreation_ground', 'common', 'trail', 'launch', 'marina', 'view', 'garden', 'pitch', 'sports_centre', 'playground', 'community_centre', 'animal_shelter')
                    c.sort(key=lambda e: (pref.index(e[1]) if e[1] in pref else 99, -e[4], dist(here, (e[2], e[3]))))
                    if _re.search(r'dog park|enclosure|fenced', site, _re.I):
                        c.sort(key=lambda e: 0 if e[1] == 'dog_park' else 1)
                    g = c[0]; gused.add(id(g)); break
            if g:
                dk = ('park' if g[1] == 'dog_park' or _re.search(FENCED, site + ' ' + note, _re.I) and off == 'Yes'
                      else 'beach' if g[1] == 'beach' or _re.search(r'beach', site, _re.I) and off
                      else 'hike' if (g[1] == 'trail' or _re.search(r'\btrails?\b|greenway|dyke|dike', site, _re.I)) and off
                      else 'leash' if on == 'Yes' and not off else 'off')
                n_gnew += 1; pid = 'asg' + hashlib.md5((site + '|' + muni + ('' if prov == 'British Columbia' else '|' + prov)).encode('utf-8')).hexdigest()[:8]   # stable, so updates stay attached across builds
                nodog = no == 'Yes' and not on and not off
                best = {'id': pid, 'type': 'asg', 'osm': 0, 'lat': g[2], 'lng': g[3], 'cat': 'park' if nodog else 'dog', 'dog': None, 'dsrc': None, 'name': site,
                        't': {'dogkind': dk, 'leisure': 'dog_park' if dk == 'park' else 'park'}, '_gname': g[0]}
                places.append(best)
        if not best and here:
            # Looser match: compare the distinctive words of the name (dropping "park", "regional", "dog area"...),
            # also trying each part of names like "X at Y", "X, Y Park", "X & Y". Either name may hold the other.
            R = 45000 if muni in AREA_TOWN or muni in AREA_AT else 35000 if big else 15000
            towntok = core(muni) | core(AREA_TOWN.get(muni, ''))
            parts = [site] + [x for x in _re.split(r'\s+at\s+|,\s*|\s+&\s+|\s+/\s+|\s+-\s+', _re.sub(r'\s*\(.*?\)', '', site)) if x.strip()] + _re.findall(r'\((.*?)\)', site)
            hit = None
            for part in parts:
                sc = core(part)
                strong = set(w for w in sc if len(w) >= 4 and w not in WEAK and w not in towntok)
                if not strong: continue
                cands = []
                for w in sc:
                    cands += [('p', q) for q in ptok.get(w, []) if q['id'] not in used and (q['cat'] != 'trail' or TRAILY.search(site))]
                    cands += [('g', e) for e in gtok.get(w, []) if id(e) not in gused and (e[1] != 'trail' or TRAILY.search(site))]
                ok = []
                for kind, x in cands:
                    nm, la, lo = (x['name'], x['lat'], x['lng']) if kind == 'p' else (x[0], x[2], x[3])
                    cc = core(nm)
                    if not cc: continue
                    diff = sc ^ cc
                    # Extra words on the guide's side may name a part of the park (beach, trails, north side...).
                    if not strong <= cc or len(diff) > 2 or (cc - sc) & (WEAK | BADX) or ((sc - cc) - SUB) & (WEAK | BADX): continue
                    # A "dog park" row must land on a dog park, not on another park that shares the name.
                    if _re.search(r'dog (park|run)', part, _re.I) and not (_re.search(r'\bdog', nm, _re.I) or (x['cat'] == 'dog' if kind == 'p' else x[1] == 'dog_park')): continue
                    d = dist(here, (la, lo))
                    if d < R: ok.append((len(sc ^ cc), 0 if kind == 'p' else 1, d, kind, x))
                if ok:
                    ok.sort(key=lambda o: o[:3]); hit = ok[0]; break
            if hit:
                kind, x = hit[3], hit[4]
                fuzzy_log.append(site + ' (' + muni + ')  ->  ' + (x['name'] if kind == 'p' else x[0]))
                if kind == 'p': best = x
                else:
                    gused.add(id(x)); n_gnew += 1
                    dk = ('park' if x[1] == 'dog_park' or _re.search(FENCED, site + ' ' + note, _re.I) and off == 'Yes'
                          else 'beach' if x[1] == 'beach' or _re.search(r'beach', site, _re.I) and off
                          else 'hike' if (x[1] == 'trail' or _re.search(r'\btrails?\b|greenway|dyke|dike', site, _re.I)) and off
                          else 'leash' if on == 'Yes' and not off else 'off')
                    pid = 'asg' + hashlib.md5((site + '|' + muni + ('' if prov == 'British Columbia' else '|' + prov)).encode('utf-8')).hexdigest()[:8]
                    nodog = no == 'Yes' and not on and not off
                    best = {'id': pid, 'type': 'asg', 'osm': 0, 'lat': x[2], 'lng': x[3], 'cat': 'park' if nodog else 'dog', 'dog': None, 'dsrc': None, 'name': site,
                            't': {'dogkind': dk, 'leisure': 'dog_park' if dk == 'park' else 'park'}, '_gname': x[0]}
                    places.append(best)
        if not best: unmatched.append((site, muni if prov == 'British Columbia' else muni + ', ' + prov, on, off, no, note, here)); continue
        n_g += 1; used.add(best['id']); placed.append((best, site, muni if prov == 'British Columbia' else muni + ', ' + prov))
        if off == 'Yes' and on: rule = 'ltd' if best['cat'] != 'dog' else ('park' if best['t'].get('leisure') == 'dog_park' else 'off')
        elif off == 'Yes': rule = 'park' if (best['cat'] == 'dog' and _re.search(FENCED, site + ' ' + note, _re.I)) else 'off'
        elif off == 'Ltd': rule = 'ltd'
        elif on == 'Yes': rule = 'leash'
        elif no == 'Yes': rule = 'no'
        else: rule = None
        t = best['t']
        t['dg_note'] = note
        t['dg_rule'] = ', '.join(x for x in ['on leash' if on == 'Yes' else '', 'off-leash' if off == 'Yes' else 'off-leash at set times or places' if off == 'Ltd' else '', ('some areas no dogs' if (on or off) else 'no dogs') if no == 'Yes' else ''] if x)
        if addr: t.setdefault('addr', addr)
        if best.get('type') == 'asg' and best['t']['dogkind'] == 'leash': rule = 'leash'
        # The guide beats a rule inherited from the surrounding park (e.g. a designated dog beach inside a park
        # that bans dogs on its beaches), but not city open data or a park's own official rule.
        if rule and not best.get('dsrc') and (not best.get('dr') or best['cat'] != 'park'):
            best['dog'] = rule; best['dg'] = 1; best.pop('dr', None); n_set += 1
    # Rows naming part of a park that is already placed ("Topaz Park North ...", "Mount Douglas Park Beach",
    # "Hyacinth Park Pop-Up Dog Park") are added to that park's entry as extra lines rather than dropped.
    def pieces(n): return [n] + [x for x in _re.split(r'\s+at\s+|,\s*|\s+&\s+|\s*/\s*|\s+-\s+', _re.sub(r'\s*\(.*?\)', '', n)) if x.strip()] + _re.findall(r'\((.*?)\)', n)
    still = []; n_more = 0
    for (site, muni, on, off, no, note, here) in unmatched:
        host = None
        if here:
            R = 45000 if muni in AREA_TOWN or muni in AREA_AT else 35000 if muni.split(', ')[0] in BIGCITY else 15000
            towntok = core(muni.split(', ')[0]) | core(AREA_TOWN.get(muni, ''))
            sc = set().union(*[core(x) for x in pieces(site)])
            for (pl, psite, pmuni) in placed:
                if pmuni != muni or dist(here, (pl['lat'], pl['lng'])) > R: continue
                full = [core(pl.get('name') or ''), core(psite), core(pl.get('_gname', ''))]
                for nm in pieces(pl.get('name') or '') + pieces(psite) + (pieces(pl['_gname']) if pl.get('_gname') else []):
                    pc = core(nm)
                    if not pc or not pc <= sc or not (pc - WEAK - towntok): continue
                    left = sc - pc
                    if (left and left <= SUB) or (not left and sc in full):
                        host = pl; break
                if host: break
        if not host: still.append(site + ' (' + muni + ')'); continue
        rl = ', '.join(x for x in ['on leash' if on == 'Yes' else '', 'off-leash' if off == 'Yes' else 'off-leash at set times or places' if off == 'Ltd' else '', ('some areas no dogs' if (on or off) else 'no dogs') if no == 'Yes' else ''] if x)
        host['t'].setdefault('dg_more', []).append({'site': site, 'rule': rl, 'note': note})
        fuzzy_log.append('  + ' + site + ' (' + muni + ')  added to  ' + (host.get('name') or '')); n_more += 1
    unmatched = still
    for (pl, _, _) in placed: pl.pop('_gname', None)
    print('dog guide added to a placed park', n_more, flush=True)
    open(os.path.join(WORK, 'dog_guide_fuzzy.txt'), 'w', encoding='utf-8').write('\n'.join(fuzzy_log))
    print('dog guide fuzzy', len(fuzzy_log), flush=True)
    print('dog guide', len(rows), 'matched', n_g, '(new from OSM', n_gnew, ') set rule', n_set, 'unmatched', len(unmatched), flush=True)
    open(os.path.join(WORK, 'dog_guide_unmatched.txt'), 'w', encoding='utf-8').write('\n'.join(unmatched))

bcplaces = [p for p in places if in_bc(p)]
# ---- Recreation Sites and Trails BC (DataBC, Open Government Licence - British Columbia) ----
# Recreation sites (FTEN_REC_SITE_POINTS_SVW): campsites, day-use, launches, huts, with the official description,
# directions, closures, number of campsites and facilities. Recreation lines (FTEN_RECREATION_LINES_SVW, active
# only): the official trails. A site or trail OSM already has (same name, close by) is enriched, not duplicated.
# Operator names and phone numbers are deliberately left out.
WFS = 'https://openmaps.gov.bc.ca/geo/pub/wfs?service=WFS&version=2.0.0&request=GetFeature&outputFormat=json&srsName=EPSG:4326&typeName='
def rkey(n):
    n = _html.unescape(n or '').lower().replace('’', "'")
    n = _re.sub(r'\b(recreation|rec|site|sites|campground|campsite|camp|trails?|network|system|area|the|and|&|loop|route|ski|snowmobile|provincial|park)\b', ' ', n)
    return _re.sub(r'[^a-z0-9]+', '', n)
def tcase(n):
    n = (n or '').strip()
    if n.isupper() or n.islower(): n = _re.sub(r"[A-Za-z]+('[A-Za-z]+)?", lambda m: m.group(0).capitalize(), n.lower())
    return _re.sub(r'\s+', ' ', n)
def cap(txt, n):
    txt = (txt or '').strip()
    return txt if len(txt) <= n else txt[:n].rsplit(' ', 1)[0] + '…'
FAC = [('Toilet', 'Toilets'), ('Table', 'Picnic tables'), ('Fire Ring', 'Fire rings'), ('Boat Launch', 'Boat launch'), ('Dock', 'Dock'),
       ('Shelter (Cabins', 'Cabin / shelter'), ('Wheelchair', 'Wheelchair-accessible toilet'), ('Bridge - Foot', 'Footbridge'), ('Corral', 'Horse corral'), ('Bear', 'Bear-proof food cache')]
ACC = {'2 Wheel Drive': '2WD road', '4 Wheel Drive': '4WD road', 'Motorhome': 'RV / motorhome', 'Non-Motorized': 'Trail (non-motorized)', 'Multi-Use': 'Trail (multi-use)', 'Motorized': 'Boat-in (motorboat)', 'Fly-in': 'Fly-in'}
n_rs_new = n_rs_mat = 0
try:
    sites = getjson(WFS + 'WHSE_FOREST_TENURE.FTEN_REC_SITE_POINTS_SVW', 'rstbc_sites.json')['features']
    for f in sites:
        a = f['properties']; g = f.get('geometry') or {}
        if g.get('type') != 'Point': continue
        lng, lat = g['coordinates'][:2]; rid = a['FOREST_FILE_ID']
        acts = [a.get('ACTIVITY_DESC%d' % i) for i in (1, 2, 3) if a.get('ACTIVITY_DESC%d' % i)]
        structs = [a.get('STRUCTURE_DESC%d' % i) or '' for i in range(1, 11)]
        fac = [nice for key, nice in FAC if any(key in x for x in structs)]
        acc = [ACC.get(a.get('SUB_ACCESS_DESC%d' % i)) or (a.get('ACCESS_DESC%d' % i) or '').split(' (')[0] for i in (1, 2, 3) if a.get('ACCESS_DESC%d' % i)]
        ncamp = a.get('NUM_CAMP_SITES') or 0
        if _re.search(r'nordic|cross[- ]?country|\bski (area|hill|trails?)\b', a.get('PROJECT_NAME') or '', _re.I) and not ncamp: cat = 'ski'
        elif ncamp or 'Camping' in acts: cat = 'camp'
        elif 'Cabin / shelter' in fac: cat = 'cabin'
        elif 'Hiking' in acts or any(x.startswith('Trail') for x in acc): cat = 'trailhead'
        elif 'Boat launch' in fac or 'Boating' in acts: cat = 'launch'
        elif 'Picnicking' in acts: cat = 'picnic'
        elif 'Viewing' in acts: cat = 'view'
        else: cat = 'camp'
        closed = plain(a.get('CLOSURE_DESCRIPTION'))
        t = {k: v for k, v in {
            'rs': rid, 'rs_desc': cap(plain(a.get('PROJECT_DESCRIPTION')), 700), 'rs_dir': cap(plain(a.get('DRIVING_DIRECTIONS')), 600),
            'rs_closed': cap(closed, 300), 'rs_maint': a.get('MAINTAIN_STD_DESC'), 'rs_act': ', '.join(acts), 'rs_fac': ', '.join(fac),
            'rs_access': ', '.join(dict.fromkeys(x for x in acc if x)), 'capacity': str(ncamp) if ncamp else None,
            'toilets': 'yes' if 'Toilets' in fac else None}.items() if v}
        nm = tcase(a.get('PROJECT_NAME')); k = rkey(nm)
        near = [p for p in bcplaces if p['cat'] in ('camp', 'picnic', 'launch', 'trailhead', 'cabin', 'view', 'beach', 'park') and abs(p['lat'] - lat) < 0.005 and abs(p['lng'] - lng) < 0.007
                and ((k and rkey(p.get('name')) == k) or (p['cat'] == cat == 'camp' and dist((p['lat'], p['lng']), (lat, lng)) < 200))]
        if near:
            q = min(near, key=lambda p: dist((p['lat'], p['lng']), (lat, lng))); n_rs_mat += 1
            for kk, x in t.items(): q['t'].setdefault(kk, x)
            q['name'] = q.get('name') or nm
            continue
        n_rs_new += 1
        places.append({'id': 'rs' + rid, 'type': 'rstbc', 'osm': 0, 'lat': round(lat, 5), 'lng': round(lng, 5), 'cat': cat, 'dog': None, 'name': nm or 'Recreation site', 't': t, 'sk': 'xc' if cat == 'ski' else None})
    print('Rec Sites BC', len(sites), 'matched', n_rs_mat, 'new', n_rs_new, flush=True)
except Exception as e: print('Rec Sites skipped:', e, flush=True)
try:
    rows = []
    for st in range(0, 30000, 5000):
        got = getjson(WFS + 'WHSE_FOREST_TENURE.FTEN_RECREATION_LINES_SVW&CQL_FILTER=LIFE_CYCLE_STATUS_CODE%3D%27ACTIVE%27&sortBy=OBJECTID&count=5000&startIndex=' + str(st), 'rstbc_lines_%d.json' % st)['features']
        rows += got
        if len(got) < 5000: break
    proj = {}
    for f in rows:
        a = f['properties']; g = f.get('geometry') or {}
        cs = g.get('coordinates') or []
        ls = [cs] if g.get('type') == 'LineString' else cs if g.get('type') == 'MultiLineString' else []
        pr = proj.setdefault(a['FOREST_FILE_ID'], {'name': tcase(a.get('PROJECT_NAME')), 'type': a.get('PROJECT_TYPE'), 'lines': []})
        for l in ls:
            if len(l) > 1: pr['lines'].append([(round(q[1], 5), round(q[0], 5)) for q in l])
    n_lt_new = n_lt_mat = 0
    trails = [p for p in places if p['cat'] in ('trail', 'run') and p.get('name')]
    for rid, pr in proj.items():
        lines = pr['lines']
        if not lines: continue
        allp = [q for l in lines for q in l]
        la0, la1 = min(q[0] for q in allp), max(q[0] for q in allp); lo0, lo1 = min(q[1] for q in allp), max(q[1] for q in allp)
        nm = pr['name']; k = rkey(nm); low = nm.lower()
        mats = [p for p in trails if k and len(k) > 3 and la0 - 0.01 < p['lat'] < la1 + 0.01 and lo0 - 0.015 < p['lng'] < lo1 + 0.015 and (rkey(p['name']) == k or (len(k) > 6 and k in rkey(p['name'])))]
        if mats:
            for p in mats: p['t'].setdefault('rs', rid)
            n_lt_mat += 1; continue
        cat, f, use = 'trail', '', None
        if _re.search(r'snowmobil|sled', low): f, use = 'x', 'Snowmobile'
        elif _re.search(r'\b(atv|ohv|orv|4x4|motori[sz]ed|dirt ?bike|trail bike|quad|jeep)\b', low): f, use = 'x', 'Motorized'
        elif _re.search(r'snow ?shoe', low): cat, use = 'run', 'Snowshoe'
        elif _re.search(r'\b(nordic|x-?c|cross[- ]country|ski)\b', low) and not _re.search(r'hik|bike', low): cat, use = 'run', 'Cross-country ski'
        elif _re.search(r'equestrian|horse|riding', low): f, use = 'h', 'Horse / hiking'
        elif _re.search(r'\b(mtb|mountain bike|bike|biking|cycl)', low): f = 'bh'
        clat = (la0 + la1) / 2; clng = (lo0 + lo1) / 2
        pt = min(allp, key=lambda q: (q[0] - clat) ** 2 + ((q[1] - clng) * 0.65) ** 2)
        t = {'rs': rid, 'rs_type': pr['type']}
        if use: t['rs_use'] = use
        if cat == 'run': t['piste:type'] = 'snowshoe' if use == 'Snowshoe' else 'nordic'
        pid = 'rt' + rid; n_lt_new += 1
        if cat == 'run': f = ''
        places.append({'id': pid, 'type': 'rstbc', 'osm': 0, 'lat': pt[0], 'lng': pt[1], 'cat': cat, 'f': f, 'dog': None, 'name': nm or 'Recreation trail', 'sk': ('shoe' if use == 'Snowshoe' else 'xc') if cat == 'run' else None,
                       'len': round(sum(dist(l[i], l[i + 1]) for l in lines for i in range(len(l) - 1))), 'pts': samples(lines), 't': t})
        shapes[pid] = [simplify(l, 0.00008) for l in lines]
    print('Rec Trails BC', len(rows), 'segments', len(proj), 'trails, matched', n_lt_mat, 'new', n_lt_new, flush=True)
except Exception as e: print('Rec Trails skipped:', e, flush=True)
# ---- Parking (OpenStreetMap amenity=parking; outdoor lots only) ----
# Kept when it's a trailhead / park / beach / lake / ski lot by name, or within ~300 m of a trailhead, beach,
# boat launch, ski area, campsite, hot spring, climbing area, cabin, bike park, or inside a park / protected area.
# Malls, shops, schools, churches, hospitals, apartments and private lots are left out.
PARKFS = [side(f, 'parking.json') for f in PBFS if os.path.exists(side(f, 'parking.json'))]
if PARKFS and not any(p['cat'] == 'parking' for p in places):
    OUTDOORS = ('trailhead', 'beach', 'launch', 'ski', 'camp', 'hotspring', 'climb', 'cabin', 'bike')
    NAMEOK = re.compile(r'trail|trailhead|park|beach|lake|recreation|rec site|ski|hike|regional|provincial|launch|marina|campground|day use|day-use|viewpoint|lookout|falls|canyon|river|creek|mountain|summit|dog|nordic|staging', re.I)
    NAMENO = re.compile(r'mall|plaza|centre|center|store|shop|market|church|school|elementary|secondary|college|university|hospital|clinic|hotel|motel|inn\b|apartment|condo|tower|office|restaurant|casino|theatre|cinema|dealer|staff|employee|resident|visitor permit|ferry|airport|station|terminal|park ?(&|and) ?ride|business|industrial|warehouse|impark|easypark|diamond parking|indigo|tower|unit\b|lodge|condo|strata|suites', re.I)
    grid = {}
    for q in places:
        if q['cat'] in OUTDOORS:
            grid.setdefault((int(q['lat'] * 200), int(q['lng'] * 130)), []).append(q)
    pk = []
    for q in places:
        if q['cat'] == 'park' and q['id'] in parkgeo:
            ls = parkgeo[q['id']]; la = [x[0] for l in ls for x in l]; lo = [x[1] for l in ls for x in l]
            if (max(la) - min(la)) * (max(lo) - min(lo)) > 4: continue
            pk.append((min(la), max(la), min(lo), max(lo), [(l[i], l[i + 1]) for l in ls for i in range(len(l) - 1)], q.get('name')))
    pgrid = {}
    for e in pk:
        for gy in range(int(e[0] * 20), int(e[1] * 20) + 1):
            for gx in range(int(e[2] * 13), int(e[3] * 13) + 1): pgrid.setdefault((gy, gx), []).append(e)
    n_pk = 0
    _pk = {}
    for f in PARKFS:
        for e in json.load(open(f, encoding='utf-8')): _pk.setdefault((e[1], e[0]), e)
    for oid, typ, lat, lng, size, t in _pk.values():
        nm = t.get('name') or ''
        if NAMENO.search(nm) and not _re.search(r'trail', nm, _re.I): continue
        near = None
        gy, gx = int(lat * 200), int(lng * 130)
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                for q in grid.get((gy + dy, gx + dx), ()):
                    d = dist((lat, lng), (q['lat'], q['lng']))
                    if d < 300 and (near is None or d < near[0]): near = (d, q)
        inpark = None
        if not near:
            for e in pgrid.get((int(lat * 20), int(lng * 13)), ()):
                if e[0] <= lat <= e[1] and e[2] <= lng <= e[3] and inside(lat, lng, e[4]): inpark = e; break
        if not (near or inpark or (nm and NAMEOK.search(nm))): continue
        n_pk += 1
        tt = dict(t)
        if near and near[1].get('name'): tt['near'] = near[1]['name']
        elif inpark and inpark[5]: tt['near'] = inpark[5]
        places.append({'id': typ + str(oid), 'type': {'n': 'node', 'w': 'way', 'r': 'relation'}[typ], 'osm': oid, 'lat': lat, 'lng': lng, 'cat': 'parking', 'dog': None,
                       'name': nm or ('Parking — ' + tt['near'] if tt.get('near') else 'Parking'), 't': tt})
    print('parking', n_pk, flush=True)
RULES['src:rstbc'] = {'src': 'Recreation Sites and Trails BC', 'name': 'Recreation Sites and Trails BC', 'lic': 'Open Government Licence – British Columbia',
                      'url': 'https://www.sitesandtrailsbc.ca/', 'park': '', 'text': '', 'rule': '', 'beach': False, '_k': ''}
os.makedirs(OUT, exist_ok=True)
json.dump({k: {x: y for x, y in r.items() if not x.startswith('_')} for k, r in RULES.items()}, open(OUT + '/dogrules.json', 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))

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
        if not p.get('sk'): p.pop('sk', None)
        if not p.get('dg'): p.pop('dg', None)
        if not p.get('x'): p.pop('x', None)
        if not p.get('k'): p.pop('k', None)
        p.pop('pv', None)
        if not p.get('pts') or len(p['pts']) <= 2: p.pop('pts', None)
    json.dump(v, open('%s/p/%s.json' % (OUT, k), 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
for k, v in gtiles.items():
    json.dump(v, open('%s/g/%s.json' % (OUT, k), 'w', encoding='utf-8'), separators=(',', ':'))
mtiles = {}
for f, r, pts in minors:
    mid = pts[len(pts) // 2]
    mtiles.setdefault('%d_%d' % (math.floor(mid[0] / TILE), math.floor(mid[1] / TILE)), []).append([f, r, [list(q) for q in pts]])
os.makedirs(OUT + '/m', exist_ok=True)
for k, v in mtiles.items():
    json.dump(v, open('%s/m/%s.json' % (OUT, k), 'w', encoding='utf-8'), separators=(',', ':'))
print('unnamed trail tiles', len(mtiles), sum(len(v) for v in mtiles.values()), flush=True)
MAJOR = ('ski', 'hotspring', 'cabin', 'camp', 'trailhead', 'dog', 'climb', 'beach', 'park', 'discgolf', 'bike', 'skate', 'paddle', 'whitewater', 'surf')
MK = ('name', 'fee', 'website', 'contact:website', 'ele', 'operator', 'tourism', 'leisure', 'boundary', 'natural', 'sport', 'climbing', 'indoor', 'building', 'reservation', 'toilets', 'drinking_water', 'route', 'whitewater:section_grade', 'whitewater:rapid_grade', 'whitewater:maximum_grade', 'surf:break', 'route_type',
      'cl', 'boat:canoe', 'boat:kayak', 'boat:sup', 'boat:raft', 'rental', 'highway', 'bicycle', 'scooter', 'skateboard', 'inline_skates', 'lit')
major = [dict({k: v for k, v in p.items() if k != 'pts'}, t={k: p['t'][k] for k in MK if k in p['t']}) for p in places if p['cat'] in MAJOR and (p.get('name') or p['cat'] in ('hotspring', 'cabin', 'ski'))]
# Zoomed-out places come in 5-degree blocks (all of Canada in one file would be too much for a phone).
MTILE = 5; mblocks = {}
for p in major: mblocks.setdefault('%d_%d' % (math.floor(p['lat'] / MTILE), math.floor(p['lng'] / MTILE)), []).append(p)
os.makedirs(OUT + '/major', exist_ok=True)
for k, v in mblocks.items():
    json.dump(v, open('%s/major/%s.json' % (OUT, k), 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
print('major', len(major), 'blocks', len(mblocks), 'biggest', max(len(v) for v in mblocks.values()))
from collections import Counter
cnt = Counter(p['cat'] for p in places)
# Gzip the tile folders: Canada-wide JSON (~140 MB) is over Vercel Hobby's 100 MB static limit; gzipped it is
# a fraction of that. The map unzips them in the browser (getJ in index.html), told to by 'gz' in index.json.
# mtime=0 keeps the bytes the same between builds when the data hasn't changed, so git only sees real edits.
import gzip
for sub in ('p', 'g', 'm', 'major'):
    d = os.path.join(OUT, sub)
    for fn in os.listdir(d):
        if fn.endswith('.json'):
            raw = open(os.path.join(d, fn), 'rb').read()
            with open(os.path.join(d, fn + '.gz'), 'wb') as fh:
                fh.write(gzip.compress(raw, 9, mtime=0))
            os.remove(os.path.join(d, fn))
json.dump({'built': time.strftime('%Y-%m-%d'), 'gz': 1, 'tile': TILE, 'tiles': sorted(tiles), 'shapes': sorted(gtiles), 'minor': sorted(mtiles), 'mtile': MTILE, 'majors': sorted(mblocks), 'counts': cnt}, open(OUT + '/index.json', 'w'), separators=(',', ':'))
print('tiles', len(tiles), 'shape tiles', len(gtiles), 'places', len(places), dict(cnt), round(time.time() - t0), 's')
