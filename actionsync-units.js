/* ActionSync units: metric (km, m, °C, km/h) or imperial (mi, ft, °F, mph), one setting for every app.
 *
 *   <script src="/actionsync-units.js"></script>
 *   ASUnits.get()          // 'metric' | 'imperial'
 *   ASUnits.imperial()     // true when imperial
 *   ASUnits.chosen()       // true once the person picked one (otherwise it's the default for their device)
 *   ASUnits.set('imperial')  // or 'metric'; ASUnits.toggle()
 *   ASUnits.onChange(fn)   // fn(units) after a change here, or in another tab or app; also window 'asunits' event
 *
 *   Formatting (input is always metric, the way our data stores it):
 *   ASUnits.dist(metres)   // '850 m' / '2.8 km' / '24 km'  ·  '0.5 mi' / '1.7 mi' / '15 mi'  (short ones: '500 ft')
 *   ASUnits.height(metres) // elevation or gain: '1,234 m' / '4,049 ft'
 *   ASUnits.temp(celsius)  // '12°C' / '54°F'
 *   ASUnits.speed(kmh)     // '25 km/h' / '16 mph'
 *   ASUnits.depth(cm)      // snow / rain: '30 cm' / '12 in'
 *   ASUnits.distUnit() / heightUnit() / tempUnit() / speedUnit() / depthUnit()   // 'km'|'mi', 'm'|'ft', '°C'|'°F', 'km/h'|'mph', 'cm'|'in'
 *
 * Stored in a cookie on .actionsync.com, so every app address shares it (localStorage is per address), with a
 * localStorage copy for vercel.app and localhost. Signed in, it's also saved on your profile (profiles.units, SQL 122;
 * actionsync-auth.js does that), so a new device gets it: the profile's value wins on sign-in. Default before anyone picks: imperial if the device's language is
 * US English (en-US), metric otherwise. The header's app menu has the switch.
 */
(function () {
  if (window.ASUnits) return;
  var KEY = 'as_units', SHARED = /(^|\.)actionsync\.com$/i.test(location.hostname);
  function readCookie() { var m = document.cookie.match(/(?:^|; )as_units=(metric|imperial)/); return m ? m[1] : null; }
  function readLocal() { try { var v = localStorage.getItem(KEY); return v === 'metric' || v === 'imperial' ? v : null; } catch (e) { return null; } }
  function guess() {
    var l = (navigator.languages && navigator.languages[0]) || navigator.language || '';
    return /-(US|LR|MM)$/i.test(l) ? 'imperial' : 'metric';
  }
  var cur = readCookie() || readLocal(), auto = !cur; if (!cur) cur = guess();
  var subs = [];
  function fire() {
    subs.forEach(function (fn) { try { fn(cur); } catch (e) {} });
    try { window.dispatchEvent(new CustomEvent('asunits', { detail: cur })); } catch (e) {}
  }
  function set(u) {
    u = u === 'imperial' ? 'imperial' : 'metric';
    auto = false;
    try { localStorage.setItem(KEY, u); } catch (e) {}
    if (SHARED) document.cookie = KEY + '=' + u + '; Domain=actionsync.com; Path=/; Max-Age=' + 60 * 60 * 24 * 400 + '; SameSite=Lax; Secure';
    if (u !== cur) { cur = u; fire(); }
  }
  // Picked in another tab (localStorage event) or another app address (cookie, seen when this tab comes back).
  window.addEventListener('storage', function (e) { if (e.key === KEY) { var v = readLocal(); if (v && v !== cur) { cur = v; auto = false; fire(); } } });
  document.addEventListener('visibilitychange', function () { if (document.visibilityState !== 'visible') return; var v = readCookie(); if (v && v !== cur) { cur = v; auto = false; fire(); } });

  function imp() { return cur === 'imperial'; }
  function n(x, d) { return Number(x).toLocaleString('en-US', { maximumFractionDigits: d || 0, minimumFractionDigits: d || 0 }); }
  function dist(m) {
    m = +m; if (!isFinite(m)) return '';
    if (imp()) {
      var mi = m / 1609.344;
      if (mi < 0.2) return Math.max(10, Math.round(m * 3.28084 / 10) * 10) + ' ft';
      return (mi < 10 ? n(mi, 1) : n(mi)) + ' mi';
    }
    return m < 1000 ? Math.max(10, Math.round(m / 10) * 10) + ' m' : (m < 10000 ? n(m / 1000, 1) : n(m / 1000)) + ' km';
  }
  function height(m) { m = +m; if (!isFinite(m)) return ''; return imp() ? n(m * 3.28084) + ' ft' : n(m) + ' m'; }
  function temp(c) { c = +c; if (!isFinite(c)) return ''; return imp() ? Math.round(c * 9 / 5 + 32) + '°F' : Math.round(c) + '°C'; }
  function speed(k) { k = +k; if (!isFinite(k)) return ''; return imp() ? Math.round(k / 1.609344) + ' mph' : Math.round(k) + ' km/h'; }
  function depth(cm) { cm = +cm; if (!isFinite(cm)) return ''; return imp() ? (cm < 25 ? n(cm / 2.54, 1).replace(/\.0$/, '') : n(cm / 2.54)) + ' in' : Math.round(cm) + ' cm'; }

  window.ASUnits = {
    get: function () { return cur; },
    imperial: imp,
    chosen: function () { return !auto; },
    set: set,
    toggle: function () { set(imp() ? 'metric' : 'imperial'); },
    onChange: function (fn) { if (typeof fn === 'function') subs.push(fn); },
    dist: dist, height: height, temp: temp, speed: speed, depth: depth,
    distUnit: function () { return imp() ? 'mi' : 'km'; },
    heightUnit: function () { return imp() ? 'ft' : 'm'; },
    tempUnit: function () { return imp() ? '°F' : '°C'; },
    speedUnit: function () { return imp() ? 'mph' : 'km/h'; },
    depthUnit: function () { return imp() ? 'in' : 'cm'; }
  };
})();
