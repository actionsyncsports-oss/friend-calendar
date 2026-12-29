import osmium, json, sys
out = []
class H(osmium.SimpleHandler):
    def node(s, n):
        pl = n.tags.get('place')
        if pl in ('city', 'town', 'village', 'hamlet') and n.tags.get('name'):
            out.append([n.tags['name'], round(n.location.lat, 4), round(n.location.lon, 4), pl])
H().apply_file(sys.argv[1])
json.dump(out, open(sys.argv[2], 'w', encoding='utf-8'), ensure_ascii=False)
print(sys.argv[1], len(out))
