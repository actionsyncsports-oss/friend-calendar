# Skateparks, roller rinks and other concrete/wheel spots from one province .osm.pbf -> <name>.skate.json
# {places: [...]} with cat 'skate'. build_outdoors.py (and the tile patch) add them as places.
# Kept: leisure=skatepark; pitches/tracks/sports centres/parks whose sport is skateboard, roller_skating,
# inline_skates, roller_hockey, scooter or bmx-in-a-skatepark. Shops and single features (ramps) are left out.
# Usage: python skate.py in.osm.pbf out.json
import sys, json, re, osmium

SRC, OUT = sys.argv[1], sys.argv[2]
WHEEL = re.compile(r'skateboard|roller_skating|inline_skat|roller_hockey|scooter|quad_skating|roller_derby')
HOLD = ('pitch', 'track', 'sports_centre', 'park', 'skatepark', 'recreation_ground', 'sports_hall', 'ice_rink')
def tags(o): return {k: v for k, v in o.tags}
def keep(t):
    g = t.get
    if g('shop') or g('craft') or g('disused:leisure') or g('abandoned:leisure'): return False
    if g('leisure') == 'skatepark': return True
    sp = (g('sport') or '').lower()
    if not WHEEL.search(sp): return False
    return g('leisure') in HOLD or g('landuse') == 'recreation_ground' or g('amenity') == 'community_centre'
KEEP = ['name', 'sport', 'leisure', 'surface', 'lit', 'indoor', 'building', 'covered', 'opening_hours', 'website', 'contact:website', 'url', 'operator',
        'fee', 'access', 'bicycle', 'scooter', 'inline_skates', 'skateboard', 'description', 'phone', 'contact:phone', 'wheelchair', 'skatepark:type']
out, wneed = [], {}
def place(kind, oid, lat, lng, t):
    out.append({'id': kind[0] + str(oid), 'type': kind, 'osm': oid, 'lat': round(lat, 5), 'lng': round(lng, 5), 'cat': 'skate',
                'name': t.get('name') or ('Roller rink' if re.search(r'roller', t.get('sport') or '') and t.get('indoor') == 'yes' else 'Skatepark'),
                't': {k: t[k] for k in KEEP if k in t}})
class A(osmium.SimpleHandler):
    def node(s, n):
        if n.tags and n.location.valid():
            t = tags(n)
            if keep(t): place('node', n.id, n.location.lat, n.location.lon, t)
    def way(s, w):
        if w.tags:
            t = tags(w)
            if keep(t): wneed[w.id] = (t, [nd.ref for nd in w.nodes])
A().apply_file(SRC)
need = set(x for _t, refs in wneed.values() for x in refs)
loc = {}
if need:
    class B(osmium.SimpleHandler):
        def node(s, n):
            if n.id in need: loc[n.id] = (n.location.lat, n.location.lon)
    B().apply_file(SRC)
for wid, (t, refs) in wneed.items():
    pts = [loc[x] for x in refs if x in loc]
    if pts: place('way', wid, sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts), t)
# A skatepark is often mapped twice (a node and its outline, or a park plus a pitch inside it): one pin per ~150 m.
out.sort(key=lambda p: (p['type'] != 'way', p['name'] in ('Skatepark', 'Roller rink')))
seen, res = [], []
for p in out:
    if any(abs(p['lat'] - q['lat']) < 0.0015 and abs(p['lng'] - q['lng']) < 0.002 for q in seen): continue
    seen.append(p); res.append(p)
json.dump({'places': res}, open(OUT, 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
from collections import Counter
print(OUT, 'places', len(res), dict(Counter(x.strip() for p in res for x in (p['t'].get('sport') or '-').split(';'))), flush=True)
