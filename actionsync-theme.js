/* ActionSync appearance: Auto (follows the phone), Light or Dark, one setting for every app.
 *
 *   <script src="/actionsync-theme.js"></script>   // in <head>, before the page's CSS paints: no flash
 *   ASTheme.get()          // 'auto' | 'light' | 'dark'
 *   ASTheme.resolved()     // 'light' | 'dark' (Auto worked out from the phone's setting)
 *   ASTheme.chosen()       // true once the person picked one
 *   ASTheme.set('dark')    // or 'light' / 'auto'
 *   ASTheme.onChange(fn)   // fn(theme) after a change here, or in another tab or app; also window 'astheme' event
 *
 * It sets <html data-theme="light|dark"> (none for Auto), which is what every app's CSS already keys on.
 * Stored in a cookie on .actionsync.com, so every app address shares it (localStorage is per address), with a
 * localStorage copy for vercel.app and localhost. It also keeps the old per-site fc_theme in step, so a page that
 * still has its own inline fc_theme line paints right too; on first load an existing fc_theme moves into the cookie.
 * It's the same as_theme cookie the calendar already reads and writes (251d478), so both always agree. The header
 * loads this file too if a page didn't.
 */
(function () {
  if (window.ASTheme) return;
  var KEY = 'as_theme', OLD = 'fc_theme', SHARED = /(^|\.)actionsync\.com$/i.test(location.hostname);
  function ok(v) { return v === 'auto' || v === 'light' || v === 'dark' ? v : null; }
  function readCookie() { var m = document.cookie.match(/(?:^|; )as_theme=(auto|light|dark)/); return m ? m[1] : null; }
  function readLocal(k) { try { return ok(localStorage.getItem(k)); } catch (e) { return null; } }
  function writeCookie(v) {
    if (SHARED) document.cookie = KEY + '=' + v + '; Domain=actionsync.com; Path=/; Max-Age=' + 60 * 60 * 24 * 400 + '; SameSite=Lax; Secure';
  }
  function store(v) {
    try { localStorage.setItem(KEY, v); if (v === 'auto') localStorage.removeItem(OLD); else localStorage.setItem(OLD, v); } catch (e) {}
    writeCookie(v);
  }
  function apply(v) {
    var r = document.documentElement;
    if (v === 'light' || v === 'dark') r.setAttribute('data-theme', v); else r.removeAttribute('data-theme');
  }

  var cur = readCookie() || readLocal(KEY), auto = !cur;
  if (!cur) {   // first load with this file: move over the old per-site choice, if there is one
    var old = readLocal(OLD);
    if (old && old !== 'auto') { cur = old; auto = false; store(cur); } else cur = 'auto';
  } else store(cur);   // keep this site's copies (and fc_theme) in step with the shared one
  apply(cur);

  var subs = [];
  function fire() {
    apply(cur);
    subs.forEach(function (fn) { try { fn(cur); } catch (e) {} });
    try { window.dispatchEvent(new CustomEvent('astheme', { detail: cur })); } catch (e) {}
  }
  function set(v) {
    v = ok(v) || 'auto';
    auto = false;
    store(v);
    if (v !== cur) { cur = v; fire(); }
  }
  // Picked in another tab (localStorage event) or another app address (cookie, seen when this tab comes back).
  window.addEventListener('storage', function (e) { if (e.key === KEY) { var v = readLocal(KEY); if (v && v !== cur) { cur = v; auto = false; fire(); } } });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState !== 'visible') return;
    var v = readCookie(); if (v && v !== cur) { cur = v; auto = false; store(v); fire(); }
  });
  function resolved() {
    if (cur === 'light' || cur === 'dark') return cur;
    return window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  window.ASTheme = {
    get: function () { return cur; },
    resolved: resolved,
    chosen: function () { return !auto; },
    set: set,
    onChange: function (fn) { if (typeof fn === 'function') subs.push(fn); }
  };
})();
