/* ============================================================
   ActionSync — place search with suggestions as you type (every app)
   ------------------------------------------------------------
   Turns any text box into "type a few letters, pick from the list".
   Suggestions come from your own app first (local spots, if you give a
   `local` function), then from Photon (photon.komoot.io, OpenStreetMap
   data, made for search-as-you-type). Nominatim is NOT used for this: its
   usage policy forbids autocomplete.

   Usage:

     <input id="where" type="search" placeholder="Go to a town or park" autocomplete="off">
     <script src="/actionsync-place-search.js"></script>
     <script>
       ASPlaceSearch.attach(document.getElementById('where'), {
         onPick: function (p) { ... },   // p = { name, sub, lat, lng, kind, source:'local'|'osm', id?, data? }
         near: function () { return { lat:49.7, lng:-123.15 }; },   // optional: rank results near here
         local: function (q) { return [ { name, sub, lat, lng, id, icon } ]; },  // optional, sync or Promise
         limit: 6,              // optional, OSM results (default 6)
         countries: ['CA','US'], // optional, keep OSM results to these countries (default CA + US)
         country: 'CA',          // optional (town mode): rank this country's towns first (default: first of countries)
         keepText: false        // optional: true leaves the picked name in the box (default clears it)
       });
     </script>

   Town boxes (calendar area, profile town, Gear pickup area, trips…) save a
   "Town, PROV" label — "Squamish, BC", "Bellingham, WA" — which time zones,
   "friends in your town" and trip matching all key off:

     ASPlaceSearch.attach(input, { mode:'town', onPick: function (p) { p.label; } });
       // towns only; the box keeps "Squamish, BC" and fires a 'change' event

     ASPlaceSearch.attach(input, { mode:'where', onPick: fn });
       // towns AND real places, saved as "Rossland, BC · Gyro Park" so the town part still matches

   In these modes p = { label, name, town, region:'BC', state, country, countrycode, lat, lng, kind, source:'osm' }.
   ASPlaceSearch.townLabel({ state, country }, town) builds the same label anywhere.

   Keyboard: ↑ ↓ to move, Enter to pick, Esc to close. The list sits under the
   box (position: fixed, so it never gets clipped by overflow:hidden parents).
   ============================================================ */
window.ASPlaceSearch = (function () {
  'use strict';

  var CSS = ''
    + '.asps{position:fixed;z-index:5000;background:var(--asps-bg,#111a2b);color:var(--asps-text,#f9fafb);border:1px solid var(--asps-border,#1f2937);border-radius:12px;box-shadow:0 12px 32px rgba(0,0,0,.35);overflow:hidden;display:none;font-family:inherit;max-height:60vh;overflow-y:auto}'
    + '.asps.light{--asps-bg:#fff;--asps-text:#14181f;--asps-border:#e3e7ec;--asps-soft:#5b6573}'
    + '.asps-i{display:flex;align-items:center;gap:10px;padding:9px 12px;cursor:pointer;border-bottom:1px solid var(--asps-border,#1f2937)}'
    + '.asps-i:last-of-type{border-bottom:0}'
    + '.asps-i.on,.asps-i:hover{background:rgba(34,211,238,.12)}'
    + '.asps-ic{flex:none;width:22px;text-align:center;font-size:16px}'
    + '.asps-t{min-width:0;flex:1}'
    + '.asps-n{font-size:14px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
    + '.asps-s{font-size:12px;color:var(--asps-soft,#9ca3af);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
    + '.asps-h{font-size:10.5px;letter-spacing:.06em;text-transform:uppercase;color:var(--asps-soft,#9ca3af);padding:7px 12px 3px}'
    + '.asps-f{font-size:10.5px;color:var(--asps-soft,#9ca3af);padding:6px 12px;text-align:right}'
    + '.asps-e{padding:10px 12px;font-size:13px;color:var(--asps-soft,#9ca3af)}';

  // Province / state codes for labels: "Squamish, BC", "Bellingham, WA". Same list as the calendar's REGION_ABBR.
  var REGION_ABBR = {
    'british columbia':'BC','alberta':'AB','saskatchewan':'SK','manitoba':'MB','ontario':'ON','quebec':'QC',
    'new brunswick':'NB','nova scotia':'NS','prince edward island':'PE','newfoundland and labrador':'NL',
    'yukon':'YT','northwest territories':'NT','nunavut':'NU',
    'alabama':'AL','alaska':'AK','arizona':'AZ','arkansas':'AR','california':'CA','colorado':'CO','connecticut':'CT',
    'delaware':'DE','florida':'FL','georgia':'GA','hawaii':'HI','idaho':'ID','illinois':'IL','indiana':'IN','iowa':'IA',
    'kansas':'KS','kentucky':'KY','louisiana':'LA','maine':'ME','maryland':'MD','massachusetts':'MA','michigan':'MI',
    'minnesota':'MN','mississippi':'MS','missouri':'MO','montana':'MT','nebraska':'NE','nevada':'NV','new hampshire':'NH',
    'new jersey':'NJ','new mexico':'NM','new york':'NY','north carolina':'NC','north dakota':'ND','ohio':'OH',
    'oklahoma':'OK','oregon':'OR','pennsylvania':'PA','rhode island':'RI','south carolina':'SC','south dakota':'SD',
    'tennessee':'TN','texas':'TX','utah':'UT','vermont':'VT','virginia':'VA','washington':'WA','west virginia':'WV',
    'wisconsin':'WI','wyoming':'WY','district of columbia':'DC'
  };
  // Same rule as the calendar's townLabel(): "Town, AB" with the code, else the region's name, else the country.
  function townLabel(pr, town) {
    var region = (pr && pr.state) || '', abbr = REGION_ABBR[region.toLowerCase()] || region, bits = [town];
    if (abbr) bits.push(abbr); else if (pr && pr.country) bits.push(pr.country);
    return bits.join(', ');
  }
  var TOWNISH = /^(city|town|village|hamlet|suburb|neighbourhood|borough|municipality|locality|island|quarter)$/;
  // Photon is fuzzy: "Squamis" also brings back "South Island, NY". In town mode a hit has to actually start with
  // what you typed (the name, or one of its words), accents and case ignored; islands and bare localities only
  // count when they match that way too, and real towns rank above them, nearest first.
  function fold(s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim(); }
  function startsMatch(name, q) {
    var n = fold(name), f = fold(q); if (!f) return true;
    return n.indexOf(f) === 0 || (' ' + n).indexOf(' ' + f) !== -1;
  }
  var TOWN_RANK = { city:0, town:0, municipality:0, village:1, borough:1, hamlet:2, suburb:2, quarter:2, neighbourhood:3, locality:4, island:4 };
  // Roads and house numbers only show when the search looks like an address: a number, or a street word
  // ("Revelstoke" is the town; "Revelstoke Dr" or "123 Revelstoke" is a street).
  var ADDRESSY = /\d|\b(st|street|rd|road|ave|avenue|dr|drive|way|blvd|boulevard|hwy|highway|ln|lane|cres|crescent|ct|court|pl|place|pkwy|parkway|cir|circle|terr?|terrace|sq|square)\b\.?$|\b(street|road|avenue|drive|boulevard|highway|lane|crescent|court|parkway)\b/i;
  // Trails are highway=path/footway/track/cycleway/bridleway in OSM too: those stay.
  var ROADS = /^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|service|living_street|road|busway)(_link)?$/;
  // (Photon calls every single-point place type 'house' (huts, ranger stations, airports), so that alone doesn't make
  // something an address: a house number does.)
  function isRoad(pr) { return (pr.osm_key === 'highway' && ROADS.test(pr.osm_value || '')) || (pr.osm_key === 'building' && pr.housenumber) || !!pr.housenumber; }
  function distKm(a, b, c, d) { var r = Math.PI / 180, x = (c - a) * r, y = (d - b) * r * Math.cos((a + c) / 2 * r); return 6371 * Math.sqrt(x * x + y * y); }

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]; }); }

  // What an OSM result is, in plain words, with an icon.
  var KIND = {
    city:['🏙', 'City'], town:['🏘', 'Town'], village:['🏡', 'Village'], hamlet:['🏡', 'Hamlet'], locality:['📍', 'Place'], suburb:['🏘', 'Neighbourhood'], neighbourhood:['🏘', 'Neighbourhood'],
    park:['🌲', 'Park'], nature_reserve:['🌲', 'Nature reserve'], national_park:['🏞', 'National park'], protected_area:['🌲', 'Protected area'],
    peak:['⛰', 'Peak'], volcano:['🌋', 'Volcano'], lake:['💧', 'Lake'], water:['💧', 'Water'], river:['〰️', 'River'], beach:['🏖', 'Beach'], bay:['🌊', 'Bay'], island:['🏝', 'Island'], glacier:['🧊', 'Glacier'],
    trailhead:['🪧', 'Trailhead'], camp_site:['⛺', 'Campsite'], alpine_hut:['🛖', 'Hut'], wilderness_hut:['🛖', 'Hut'], winter_sports:['🏔', 'Ski area'], viewpoint:['👁', 'Viewpoint'],
    road:['🛣', 'Road'], path:['🥾', 'Trail'], footway:['🥾', 'Trail'], track:['🥾', 'Trail'], bridleway:['🥾', 'Trail'], cycleway:['🚲', 'Bike path'], house:['🏠', 'Address'], street:['🛣', 'Street']
  };
  function kindOf(pr) {
    var v = pr.osm_value, k = pr.osm_key, t = pr.type;
    return (k === 'highway' && !ROADS.test(v || '') && KIND[v]) || (k !== 'highway' && KIND[v]) || (k === 'highway' ? KIND.road : k === 'boundary' && v === 'national_park' ? KIND.national_park : KIND[t]) || ['📍', ''];
  }
  function photonUrl(q, o) {
    var c = o.near && o.near();
    return 'https://photon.komoot.io/api/?q=' + encodeURIComponent(q) + '&limit=' + Math.min(15, (o.limit || 6) * 2) + '&lang=en' + (o.mode === 'town' ? '&osm_tag=place' : '')
      + (c && isFinite(c.lat) && isFinite(c.lng) ? '&lat=' + (+c.lat).toFixed(3) + '&lon=' + (+c.lng).toFixed(3) + '&location_bias_scale=0.3' : '');
  }
  // The search above leans hard toward where you are: half-typed "Vanc" from Nelson brings back only Nelson's
  // Vancouver Streets (hidden as roads), so the city itself never showed. A second, unbiased ask for towns and
  // cities only makes sure the big places always come back too.
  function townsUrl(q) { return 'https://photon.komoot.io/api/?q=' + encodeURIComponent(q) + '&limit=6&lang=en&osm_tag=place'; }

  // Our own towns list (/actionsync-towns.json, built from OpenStreetMap: every city, town, village and hamlet in
  // Canada and the western US). Matched on the phone, so towns are always found, even when Photon is slow or down.
  // Rows: [name, lat, lng, kind 0 city / 1 town / 2 village / 3 hamlet, region code like 'BC' or 'WA'].
  var TOWN_KIND = ['city', 'town', 'village', 'hamlet'], CA_REGIONS = /^(BC|AB|SK|MB|ON|QC|NB|NS|PE|NL|YT|NT|NU)$/;
  var REGION_NAME = {}; Object.keys(REGION_ABBR).forEach(function (k) { REGION_NAME[REGION_ABBR[k]] = k.replace(/\b\w/g, function (c) { return c.toUpperCase(); }); });
  var _towns = null, _townsP = null;
  function loadTowns() {
    if (_townsP) return _townsP;
    _townsP = fetch('/actionsync-towns.json').then(function (r) { return r.ok ? r.json() : { t:[] }; }).then(function (j) {
      _towns = (j.t || []).map(function (r) { return { r:r, f:fold(r[0]) }; });
      return _towns;
    }, function () { _townsP = null; return []; });
    return _townsP;
  }
  // Up to `max` towns whose name (or one of its words) starts with what you typed: exact first, bigger places, nearer.
  function ownTowns(q, near, max) {
    if (!_towns) return [];
    var f = fold(q); if (f.length < 2) return [];
    var out = [];
    for (var i = 0; i < _towns.length; i++) {
      var t = _towns[i], at = t.f.indexOf(f);
      if (at === 0 || (at > 0 && t.f.charAt(at - 1) === ' ')) out.push({ t:t, s:(t.f === f ? 0 : at === 0 ? 10 : 20) + t.r[3] * 3
        + (near && isFinite(near.lat) ? Math.min(distKm(near.lat, near.lng, t.r[1], t.r[2]) / 300, 8) : 0) });
    }
    return out.sort(function (a, b) { return a.s - b.s; }).slice(0, max || 5).map(function (x) { return x.t.r; });
  }

  function attach(input, opts) {
    opts = opts || {};
    if (!input || input._asps) return input && input._asps;
    if (!document.getElementById('asps-css')) { var st = document.createElement('style'); st.id = 'asps-css'; st.textContent = CSS; document.head.appendChild(st); }
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('role', 'combobox'); input.setAttribute('aria-autocomplete', 'list'); input.setAttribute('aria-expanded', 'false');
    var box = document.createElement('div'); box.className = 'asps' + (opts.light ? ' light' : ''); box.setAttribute('role', 'listbox');
    document.body.appendChild(box);
    var items = [], sel = -1, timer = null, seq = 0, ctl = null, lastQ = '', slow = false;
    var countries = (opts.countries || ['CA', 'US']).map(function (c) { return String(c).toUpperCase(); });
    var labelMode = opts.mode === 'town' || opts.mode === 'where', keepText = opts.keepText != null ? opts.keepText : labelMode;

    function place() {
      var r = input.getBoundingClientRect();
      // At least 260px wide, never past either screen edge (a narrow box near the right side shifts the list left).
      var w = Math.min(Math.max(r.width, 260), window.innerWidth - 16);
      box.style.width = w + 'px';
      box.style.left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8)) + 'px';
      box.style.top = (r.bottom + 4) + 'px';
    }
    function show(on) { box.style.display = on ? 'block' : 'none'; input.setAttribute('aria-expanded', on ? 'true' : 'false'); if (on) place(); }
    function draw(loading) {
      var loc = items.filter(function (x) { return x.source === 'local'; }), osm = items.filter(function (x) { return x.source === 'osm'; });
      function row(x) {
        var i = items.indexOf(x);
        return '<div class="asps-i' + (i === sel ? ' on' : '') + '" role="option" data-i="' + i + '"><span class="asps-ic">' + esc(x.icon || '📍') + '</span>'
          + '<div class="asps-t"><div class="asps-n">' + esc(x.name) + '</div>' + (x.sub ? '<div class="asps-s">' + esc(x.sub) + '</div>' : '') + '</div></div>';
      }
      var h = '';
      if (loc.length) h += (osm.length ? '<div class="asps-h">On the map</div>' : '') + loc.map(row).join('');
      if (osm.length) h += (loc.length ? '<div class="asps-h">Places</div>' : '') + osm.map(row).join('') + '<div class="asps-f">Search © OpenStreetMap · Photon</div>';
      if (slow) h += '<div class="asps-e">Place search is slow right now. Try again in a moment.' + (items.length ? ' Towns still work.' : '') + '</div>';
      else if (!items.length) h = '<div class="asps-e">' + (loading ? 'Looking…' : 'No matches. Try a town, park or trail name.') + '</div>';
      box.innerHTML = h; show(true);
    }
    function pick(i) {
      var x = items[i]; if (!x) return;
      show(false);
      input.value = keepText ? (x.label || x.name) : '';
      lastQ = input.value.trim();
      input.blur();
      if (opts.onPick) opts.onPick(x);
      if (labelMode) input.dispatchEvent(new Event('change', { bubbles:true }));
    }
    function run(q) {
      var my = ++seq;
      var localP = Promise.resolve(opts.local ? (function () { try { return opts.local(q); } catch (e) { return []; } })() : []);
      localP.then(function (loc) {
        if (my !== seq) return;
        items = (loc || []).slice(0, 5).map(function (x) { return { name:x.name, sub:x.sub || '', lat:+x.lat, lng:+x.lng, icon:x.icon || '📍', id:x.id, data:x.data, kind:x.kind || 'spot', source:'local' }; });
        sel = items.length ? 0 : -1; slow = false; draw(true);
        var base = items.slice(), done = false;
        if (q.length < 3) { draw(false); return; }
        if (ctl && ctl.abort) ctl.abort();
        ctl = window.AbortController ? new AbortController() : null;
        var fo = ctl ? { signal:ctl.signal } : {}, near0 = opts.near && opts.near();
        function get(u) { return fetch(u, fo).then(function (r) { return r.ok ? r.json() : { features:[] }; }); }
        var asks = [get(photonUrl(q, opts))];
        if (near0 && isFinite(near0.lat)) asks.push(get(townsUrl(q)).catch(function (e) { if (e && e.name === 'AbortError') throw e; return { features:[] }; }));
        // Photon gets 6 seconds. Too slow or down: say so, and still show towns from our own list.
        var timedOut = false, tmo = setTimeout(function () { timedOut = true; if (ctl && ctl.abort) ctl.abort(); }, 6000);
        var townsP = loadTowns();
        // Towns from our own list show right away; Photon's places join them when (if) it answers.
        townsP.then(function () { if (my === seq && !done) finish([{ features:[] }], false, true); });
        Promise.all([Promise.all(asks), townsP]).then(function (res) {
          clearTimeout(tmo);
          if (my === seq) finish(res[0], false);
        }, function (e) {
          clearTimeout(tmo);
          if (my !== seq || (e && e.name === 'AbortError' && !timedOut)) return;   // a newer search took over
          townsP.then(function () { if (my === seq) finish([{ features:[] }], true); });
        });
        function finish(js, failed, early) {
          if (!early) done = true;
          var j = { features:(js[0].features || []).concat(js[1] ? js[1].features || [] : []) };
          var seen = {}, addr = ADDRESSY.test(q);
          var osm = (j.features || []).filter(function (f) {
            var pr = f.properties || {};
            return f.geometry && pr.name && (!pr.countrycode || countries.indexOf(String(pr.countrycode).toUpperCase()) !== -1)
              && (addr || !isRoad(pr));
          }).map(function (f) {
            var pr = f.properties, k = kindOf(pr), c = f.geometry.coordinates;
            if (labelMode) {
              var isTown = pr.osm_key === 'place' && TOWNISH.test(pr.osm_value || '');
              if (opts.mode === 'town' && (!isTown || !startsMatch(pr.name, q))) return null;
              var town = isTown ? pr.name : (pr.city || pr.district || pr.locality);
              if (!town) return null;
              var tl = townLabel(pr, town), label = isTown ? tl : tl + ' · ' + pr.name;
              return { label:label, name:label, sub:isTown ? (k[1] || 'Town') + (pr.county ? ' · ' + pr.county : '') : k[1] || 'Place', town:town,
                region:REGION_ABBR[String(pr.state || '').toLowerCase()] || pr.state || '', state:pr.state || '', country:pr.country || '', countrycode:pr.countrycode || '',
                lat:c[1], lng:c[0], icon:k[0], kind:pr.osm_value || pr.type || '', extent:pr.extent || null, nm:pr.name, road:isRoad(pr), source:'osm' };
            }
            var where = [pr.city !== pr.name ? pr.city : '', pr.county, pr.state].filter(function (x, i, a) { return x && a.indexOf(x) === i; }).slice(0, 2).join(', ');
            return { name:pr.name, sub:[k[1], where].filter(Boolean).join(' · '), lat:c[1], lng:c[0], icon:k[0], kind:pr.osm_value || pr.type || '', extent:pr.extent || null, nm:pr.name, road:isRoad(pr), source:'osm' };
          }).filter(function (x) { if (!x) return false; var key = labelMode ? x.label : x.name + '|' + x.sub; if (seen[key]) return false; seen[key] = 1; return true; });
          // Towns from our own list that Photon didn't already bring back (same name within 15 km counts as the same).
          ownTowns(q, near0, 5).forEach(function (r) {
            var nf = fold(r[0]);
            if (osm.some(function (x) { return fold(x.town || x.nm) === nf && distKm(x.lat, x.lng, r[1], r[2]) < 15; })) return;
            var kind = TOWN_KIND[r[3]] || 'town', k = KIND[kind], cc = CA_REGIONS.test(r[4]) ? 'CA' : 'US';
            if (countries.indexOf(cc) === -1) return;
            var lbl = r[0] + ', ' + r[4];
            osm.push(labelMode ? { label:lbl, name:lbl, sub:k[1], town:r[0], region:r[4], state:REGION_NAME[r[4]] || r[4], country:cc === 'CA' ? 'Canada' : 'United States',
                countrycode:cc, lat:r[1], lng:r[2], icon:k[0], kind:kind, extent:null, nm:r[0], road:false, source:'osm' }
              : { name:r[0], sub:k[1] + ' · ' + (REGION_NAME[r[4]] || r[4]), lat:r[1], lng:r[2], icon:k[0], kind:kind, extent:null, nm:r[0], road:false, source:'osm' });
          });
          if (opts.mode === 'town') {
            var c0 = opts.near && opts.near(), home = (opts.country || countries[0] || '').toUpperCase();
            osm.forEach(function (x, i) {
              x._r = (fold(x.town) === fold(q) ? 0 : fold(x.town).indexOf(fold(q)) === 0 ? 1 : 2) * 10
                + (TOWN_RANK[x.kind] != null ? TOWN_RANK[x.kind] : 3) * 2
                + (home && String(x.countrycode).toUpperCase() !== home ? 3 : 0)
                + (c0 && isFinite(c0.lat) ? Math.min(distKm(c0.lat, c0.lng, x.lat, x.lng) / 500, 6) : i * 0.01);
            });
            osm.sort(function (a, b) { return a._r - b._r; });
          } else {
            // Other boxes: the exact name first, then names that start with what you typed, roads after real places, then nearest
            // (Photon's own order when the box gives no `near`).
            var c1 = opts.near && opts.near();
            osm.forEach(function (x, i) {
              x._r = (fold(x.nm) === fold(q) ? 0 : fold(x.nm).indexOf(fold(q)) === 0 ? 5 : startsMatch(x.nm, q) ? 7 : 10) + (x.road ? 4 : 0)
                + (x.kind === 'city' ? -3 : x.kind === 'town' ? -2 : 0)
                + (c1 && isFinite(c1.lat) ? Math.min(distKm(c1.lat, c1.lng, x.lat, x.lng) / 100, 8) : i * 0.01);
            });
            osm.sort(function (a, b) { return a._r - b._r; });
          }
          osm = osm.slice(0, opts.limit || 6);
          items = base.concat(osm); if (sel < 0 || sel >= items.length) sel = items.length ? 0 : -1;
          slow = failed; draw(!!early && !osm.length);
        }
      });
    }
    input.addEventListener('focus', loadTowns, { once:true });
    input.addEventListener('input', function () {
      var q = input.value.trim(); clearTimeout(timer);
      if (q.length < 2) { seq++; items = []; show(false); return; }
      if (q === lastQ && box.style.display === 'block') return;
      lastQ = q;
      timer = setTimeout(function () { run(q); }, 250);
    });
    input.addEventListener('keydown', function (e) {
      if (box.style.display !== 'block' || !items.length) { if (e.key === 'Escape') show(false); return; }
      if (e.key === 'ArrowDown') { e.preventDefault(); sel = (sel + 1) % items.length; draw(false); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); sel = (sel - 1 + items.length) % items.length; draw(false); }
      else if (e.key === 'Enter') { e.preventDefault(); pick(sel < 0 ? 0 : sel); }
      else if (e.key === 'Escape') { show(false); }
    });
    input.addEventListener('focus', function () { if (items.length && input.value.trim().length >= 2) draw(false); });
    box.addEventListener('mousedown', function (e) { e.preventDefault(); });   // keep focus in the box while tapping
    box.addEventListener('click', function (e) { var r = e.target.closest('[data-i]'); if (r) pick(+r.dataset.i); });
    document.addEventListener('click', function (e) { if (e.target !== input && !box.contains(e.target)) show(false); });
    window.addEventListener('resize', function () { if (box.style.display === 'block') place(); });
    window.addEventListener('scroll', function () { if (box.style.display === 'block') place(); }, true);

    input._asps = { close:function () { show(false); }, isOpen:function () { return box.style.display === 'block'; }, el:box };
    return input._asps;
  }

  return { attach:attach, townLabel:townLabel, regionCode:function (state) { return REGION_ABBR[String(state || '').toLowerCase()] || ''; } };
})();
