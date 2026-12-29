# Builds /actionsync-towns.json: every OSM city/town/village/hamlet in Canada and the western US.
import json, glob, os, sys
OLD = r'C:/Users/Actio/AppData/Local/Temp/claude/75e59d75b7126ca9/fdfdd62e-9411-44b2-b848-0dfd447e49c4/scratchpad'
HERE = os.path.dirname(os.path.abspath(__file__))
CA = {'bc':'BC','alberta':'AB','saskatchewan':'SK','manitoba':'MB','ontario':'ON','quebec':'QC','new-brunswick':'NB','nova-scotia':'NS',
      'prince-edward-island':'PE','newfoundland-and-labrador':'NL','yukon':'YT','northwest-territories':'NT','nunavut':'NU'}
US = {'washington':'WA','oregon':'OR','california':'CA','idaho':'ID','nevada':'NV','montana':'MT','wyoming':'WY','utah':'UT','colorado':'CO','arizona':'AZ','new-mexico':'NM'}
K = {'city':0,'town':1,'village':2,'hamlet':3}
rows, seen = [], set()
def add(name, lat, lng, pl, reg):
    if pl not in K: return
    key = (name.lower(), reg, round(lat, 1), round(lng, 1))
    if key in seen: return
    seen.add(key); rows.append([name, round(lat, 4), round(lng, 4), K[pl], reg])
for slug, reg in CA.items():
    p = OLD + ('/bcpbf/bc.towns.json' if slug == 'bc' else '/capbf/%s.towns.json' % slug)
    for name, pts in json.load(open(p, encoding='utf-8')).items():
        for lat, lng, pl in pts: add(name, lat, lng, pl, reg)
for slug, reg in US.items():
    for name, lat, lng, pl in json.load(open(os.path.join(HERE, slug + '.json'), encoding='utf-8')): add(name, lat, lng, pl, reg)
rows.sort(key=lambda r: (r[3], r[0]))
out = {'built':'2026-12-29', 'src':'© OpenStreetMap contributors (ODbL)', 't':rows}
txt = json.dumps(out, ensure_ascii=False, separators=(',', ':'))
open(sys.argv[1], 'w', encoding='utf-8', newline='').write(txt)
from collections import Counter
print(len(rows), 'towns', len(txt) // 1024, 'KB', Counter(r[4] for r in rows).most_common())
