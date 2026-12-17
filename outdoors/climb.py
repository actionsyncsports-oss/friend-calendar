# Climbing kinds from one province .osm.pbf -> <name>.climb.json
# {tags: {place_id: 'cl' code}, places: [new places]}
# cl = letters for the kinds of climbing at a place: s sport, t trad, b bouldering, r top rope, i ice, m mixed, f via ferrata, d deep water, p multi-pitch
# New places: via ferratas, and ice / mixed climbing spots that build_outdoors.py's classify() misses
# (e.g. sport=ice_climbing, sport=climbing;ice_climbing). Node locations come with the node; ways need a 2nd pass.
# Usage: python climb.py in.osm.pbf out.json   (build_outdoors.py reads <name>.climb.json next to each .pbf)
import sys, json, re, osmium

SRC, OUT = sys.argv[1], sys.argv[2]
YES = ('yes', 'designated', 'limited', 'many', 'excellent')
def tags(o): return {k: v for k, v in o.tags}
def sports(t): return set(x.strip() for x in (t.get('sport') or '').lower().split(';'))

def is_climb(t):   # same rule as build_outdoors.classify (climbing branch)
    g = t.get
    if g('climbing') in ('route', 'route_bottom', 'route_top', 'boulder'): return False
    return g('sport') == 'climbing' or bool(g('climbing'))

def code(t):
    g = t.get; sp = sports(t); c = ''
    nm = (g('name') or '').lower()
    if g('climbing:sport') in YES or g('climbing:sport', '').isdigit() and g('climbing:sport') != '0': c += 's'
    if g('climbing:trad') in YES or g('climbing:trad', '').isdigit() and g('climbing:trad') != '0': c += 't'
    if g('climbing:boulder') in YES or g('climbing:boulder', '').isdigit() and g('climbing:boulder') != '0' or 'bouldering' in sp or re.search(r'\bboulder', nm): c += 'b'
    if g('climbing:toprope') in YES or g('climbing:toprope', '').isdigit() and g('climbing:toprope') != '0': c += 'r'
    if g('climbing:ice') in YES or 'ice_climbing' in sp or re.search(r'\bice ?(climb|fall)', nm): c += 'i'
    if g('climbing:mixed') in YES: c += 'm'
    if g('highway') == 'via_ferrata' or 'via_ferrata' in sp or g('climbing') == 'via_ferrata' or re.search(r'via ferrata', nm): c += 'f'
    if g('climbing:deepwater') in YES: c += 'd'
    if g('climbing:multipitch') in YES: c += 'p'
    return c

def is_extra(t):   # a climbing place classify() doesn't catch
    if is_climb(t): return False
    sp = sports(t); g = t.get
    if g('climbing') in ('route', 'route_bottom', 'route_top', 'boulder', 'bolt'): return g('highway') == 'via_ferrata'   # single routes aren't places
    if g('shop') or g('craft'): return False   # gear shops tagged sport=climbing
    if not (g('name') or g('highway') == 'via_ferrata'): return False
    if g('highway') == 'via_ferrata' or 'via_ferrata' in sp or g('climbing') == 'via_ferrata': return True
    if 'ice_climbing' in sp or 'climbing' in sp: return True
    return False

KEEP = ['name', 'website', 'contact:website', 'url', 'operator', 'description', 'fee', 'opening_hours', 'access', 'sport', 'climbing', 'indoor', 'building', 'leisure',
        'climbing:routes', 'climbing:grade:yds_class:min', 'climbing:grade:yds_class:max', 'ele', 'highway', 'via_ferrata_scale', 'tourism', 'phone', 'contact:phone']
tagmap, extra, wneed = {}, [], {}
class A(osmium.SimpleHandler):
    def node(s, n):
        if not n.tags: return
        t = tags(n)
        if is_climb(t):
            c = code(t)
            if c: tagmap['n%d' % n.id] = c
        elif is_extra(t) and n.location.valid():
            extra.append({'id': 'n%d' % n.id, 'type': 'node', 'osm': n.id, 'lat': round(n.location.lat, 5), 'lng': round(n.location.lon, 5), 'cat': 'climb', 'name': t.get('name', 'Via ferrata'),
                          't': dict({k: t[k] for k in KEEP if k in t}, cl=code(t) or 'i')})
    def way(s, w):
        if not w.tags: return
        t = tags(w)
        if is_climb(t):
            c = code(t)
            if c: tagmap['w%d' % w.id] = c
        elif is_extra(t):
            refs = [nd.ref for nd in w.nodes]
            if refs: wneed[w.id] = (t, refs)
    def relation(s, r):
        if not r.tags: return
        t = tags(r)
        if is_climb(t):
            c = code(t)
            if c: tagmap['r%d' % r.id] = c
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
    if not pts: continue
    lat = sum(p[0] for p in pts) / len(pts); lng = sum(p[1] for p in pts) / len(pts)
    st = pts[0]   # a via ferrata starts at its first node: pin the start, not the middle of the wall
    if t.get('highway') == 'via_ferrata': lat, lng = st
    extra.append({'id': 'w%d' % wid, 'type': 'way', 'osm': wid, 'lat': round(lat, 5), 'lng': round(lng, 5), 'cat': 'climb', 'name': t.get('name') or 'Via ferrata',
                  't': dict({k: t[k] for k in KEEP if k in t}, cl=code(t) or 'i')})
# One via ferrata is often several named ways: keep one pin per name within ~5 km.
seen, out = set(), []
for p in extra:
    k = (p['name'].lower(), round(p['lat'] / 0.05), round(p['lng'] / 0.05))
    if k in seen: continue
    seen.add(k); out.append(p)
json.dump({'tags': tagmap, 'places': out}, open(OUT, 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
from collections import Counter
print(OUT, 'tagged', len(tagmap), dict(Counter(ch for c in tagmap.values() for ch in c)), 'new', len(out), [p['name'] for p in out][:30], flush=True)
