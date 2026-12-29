/* ============================================================
   ActionSync — shared header bar (every app)
   ------------------------------------------------------------
   One top bar for every ActionSync app: the logo (tap it for the app
   switcher), the app's name, a slot for the app's own controls (search,
   buttons), and your photo, which goes to your ActionSync profile.

   Usage (load after /actionsync-auth.js):

     <div id="as-header"></div>
     <script src="/actionsync-header.js"></script>
     <script>
       ASHeader.mount('#as-header', {
         app: 'map',                      // calendar | map | gear | conditions | spots | messenger | profile | business
         title: 'Outdoors',               // optional, defaults to the app's name
         slot: [document.getElementById('my-search')],   // optional: your own controls, moved into the bar
         menu: [{ icon:'🗂', label:'Your stuff around here', onClick: fn }],  // optional extra switcher items
         onSignIn: fn,                    // optional: signed out, the avatar calls this (default: profile page)
         theme: 'dark'                    // 'dark' (default) | 'light' | 'auto' (follows html[data-theme] / system)
       });
     </script>

   Links: on *.actionsync.com every app is on its own address (map.actionsync.com…);
   anywhere else (vercel.app, localhost) they're paths on the same site.
   ASHeader.url('gear', '?l=5') gives an app's address the same way.
   ============================================================ */
window.ASHeader = (function () {
  'use strict';

  var APPS = [
    { k:'calendar',   label:'Calendar',   icon:'📅', host:'calendar',   path:'/' },
    { k:'map',        label:'Map',        icon:'🗺️', host:'map',        path:'/outdoors/' },
    { k:'conditions', label:'Conditions', icon:'🌤', host:'conditions', path:'/conditions/' },
    { k:'spots',      label:'Spots',      icon:'📍', host:'spots',      path:'/spots/' },
    { k:'gear',       label:'Gear',       icon:'🎒', host:'gear',       path:'/gear/' },
    { k:'messenger',  label:'Chat',       icon:'💬', host:'chat',       path:'/messenger/' },
    { k:'profile',    label:'Profile',    icon:'🧑', host:'profile',    path:'/profile/' },
    { k:'business',   label:'Business',   icon:'🏪', host:'business',   path:'/business/', check:true, bizOnly:true }   // business accounts only; a path on the calendar host for now
  ];
  var ON_AS = /(^|\.)actionsync\.com$/i.test(location.hostname);
  // The old separate map address (…outdoors….vercel.app) isn't this project: send its links to the main one.
  var BASE = ON_AS ? '' : location.hostname.indexOf('outdoors') !== -1 ? 'https://friend-calendar-five.vercel.app' : '';
  // Apps whose own address is live. spots/messenger stay on paths until their routing lands in middleware.js.
  var OWN_HOST = { calendar:1, map:1, profile:1, gear:1, conditions:1, spots:1, messenger:1, business:1 };

  function app(k) { return APPS.filter(function (a) { return a.k === k; })[0]; }
  function url(k, rest) {
    var a = app(k); if (!a) return '/';
    rest = rest || '';
    if (ON_AS && OWN_HOST[k]) return 'https://' + a.host + '.actionsync.com' + a.path + rest;
    if (ON_AS) return 'https://calendar.actionsync.com' + a.path + rest;
    return BASE + a.path + rest;
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]; }); }
  function safeImg(u) { return /^(https:|data:image\/(jpeg|png|webp|gif);)/.test(u || '') ? u : ''; }

  var CSS = ''
    + '.ash{--ash-bg:#0d1320;--ash-card:#111a2b;--ash-border:#1f2937;--ash-text:#f9fafb;--ash-soft:#9ca3af;--ash-accent:#22d3ee;'
    + 'display:flex;align-items:center;gap:8px;padding:8px 10px;padding-top:calc(env(safe-area-inset-top,0px) + 8px);background:var(--ash-bg);color:var(--ash-text);border-bottom:1px solid var(--ash-border);position:relative;z-index:1500;font-family:inherit;box-sizing:border-box}'
    + '.ash.light{--ash-bg:#ffffff;--ash-card:#f4f6f8;--ash-border:#e3e7ec;--ash-text:#14181f;--ash-soft:#5b6573;--ash-accent:#0e7490}'
    + '.ash *{box-sizing:border-box}'
    + '.ash-logo{flex:none;display:flex;align-items:center;gap:7px;background:none;border:0;padding:2px 4px 2px 0;margin:0;cursor:pointer;color:inherit;font:inherit}'
    + '.ash-mark{width:44px;height:24px;background:url(/actionsync-mark-dark.png) center/contain no-repeat}'
    + '.ash.light .ash-mark{background-image:url(/actionsync-mark.png)}'
    + '.ash-word{display:none;width:110px;height:24px;background:url(/actionsync-logo-dark.png) left center/contain no-repeat}'
    + '.ash.light .ash-word{background-image:url(/actionsync-logo-light.png)}'
    + '.ash-title{font-family:"Barlow Condensed",system-ui,sans-serif;font-weight:800;font-size:20px;line-height:1;white-space:nowrap;letter-spacing:.01em}'
    + '.ash-caret{font-size:11px;color:var(--ash-soft);margin-left:-2px}'
    + '.ash-slot{flex:1;min-width:0;display:flex;align-items:center;gap:8px}'
    + '.ash-me{flex:none;width:36px;height:36px;border-radius:50%;border:1px solid var(--ash-border);background:var(--ash-card) center/cover no-repeat;color:var(--ash-accent);display:flex;align-items:center;justify-content:center;font-weight:700;font-size:15px;text-decoration:none;cursor:pointer;padding:0}'
    + '.ash-me svg{width:18px;height:18px;stroke:var(--ash-text);fill:none;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}'
    + '.ash-menu{position:absolute;top:100%;left:8px;margin-top:4px;min-width:230px;max-width:calc(100vw - 16px);background:var(--ash-card);border:1px solid var(--ash-border);border-radius:14px;box-shadow:0 12px 32px rgba(0,0,0,.35);padding:8px;display:none;z-index:3000}'
    + '.ash-menu.on{display:block}'
    + '.ash-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:4px}'
    + '.ash-app{display:flex;flex-direction:column;align-items:center;gap:3px;padding:10px 4px;border-radius:10px;text-decoration:none;color:var(--ash-text);font-size:12px;font-weight:600}'
    + '.ash-app span{font-size:22px;line-height:1}'
    + '.ash-app:hover,.ash-app:focus{background:rgba(127,127,127,.12);outline:none}'
    + '.ash-app.on{background:rgba(34,211,238,.14);color:var(--ash-accent)}'
    + '.ash-extra{display:flex;align-items:center;gap:8px;width:100%;margin-top:6px;padding:9px 10px;border-radius:10px;border:1px solid var(--ash-border);background:none;color:var(--ash-text);font:inherit;font-size:13px;font-weight:600;cursor:pointer;text-align:left}'
    + '.ash-units{display:flex;align-items:center;gap:6px;margin-top:8px;font-size:12px;color:var(--ash-soft)}'
    + '.ash-units button{flex:1;padding:7px 6px;border-radius:9px;border:1px solid var(--ash-border);background:none;color:var(--ash-text);font:inherit;font-size:12.5px;font-weight:600;cursor:pointer}'
    + '.ash-units button.on{background:rgba(34,211,238,.14);border-color:var(--ash-accent);color:var(--ash-accent)}'
    + '.ash-uchip{flex:none;display:none;align-items:center;height:28px;padding:0 9px;border-radius:14px;border:1px solid var(--ash-border);background:var(--ash-card);color:var(--ash-text);font:inherit;font-size:12px;font-weight:700;cursor:pointer;white-space:nowrap}'
    + '.ash-uchip.on{display:flex}'
    + '.ash-uchip i{font-style:normal;color:var(--ash-soft);font-weight:600}'
    + '.ash-uchip .ash-ul{display:none}'
    + '@media (min-width:460px){.ash-uchip .ash-ul{display:inline}}'
    + '.ash-foot{font-size:11px;color:var(--ash-soft);text-align:center;margin-top:8px}'
    + '@media (min-width:700px){.ash-mark{display:none}.ash-word{display:block}}'
    + '@media (max-width:360px){.ash-title{display:none}}';

  function injectCss() {
    if (document.getElementById('ash-css')) return;
    var st = document.createElement('style'); st.id = 'ash-css'; st.textContent = CSS; document.head.appendChild(st);
  }

  var USER_SVG = '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/></svg>';

  function mount(target, opts) {
    opts = opts || {};
    injectCss();
    var el = typeof target === 'string' ? document.querySelector(target) : target;
    if (!el) return null;
    var cur = app(opts.app) || APPS[0];
    var hdr = document.createElement('header'); hdr.className = 'ash';
    function applyTheme() {
      var t = opts.theme || 'dark';
      if (t === 'auto') {
        var d = document.documentElement.getAttribute('data-theme');
        t = d === 'light' || d === 'dark' ? d : (window.matchMedia && matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
      }
      hdr.classList.toggle('light', t === 'light');
    }
    applyTheme();
    if (opts.theme === 'auto' && window.MutationObserver) new MutationObserver(applyTheme).observe(document.documentElement, { attributes:true, attributeFilter:['data-theme'] });

    hdr.innerHTML = '<button class="ash-logo" type="button" aria-haspopup="true" aria-expanded="false" aria-label="ActionSync apps">'
      + '<span class="ash-mark" aria-hidden="true"></span><span class="ash-word" aria-hidden="true"></span>'
      + '<span class="ash-title">' + esc(opts.title || cur.label) + '</span><span class="ash-caret" aria-hidden="true">▾</span></button>'
      + '<div class="ash-slot"></div>'
      + '<button class="ash-uchip" type="button"></button>'
      + '<a class="ash-me" href="' + esc(url('profile', '?from=' + cur.k)) + '" aria-label="Your ActionSync profile">' + USER_SVG + '</a>'
      + '<div class="ash-menu" role="menu"></div>';
    var slot = hdr.querySelector('.ash-slot'), menu = hdr.querySelector('.ash-menu'), logo = hdr.querySelector('.ash-logo'), me = hdr.querySelector('.ash-me'), uchip = hdr.querySelector('.ash-uchip');
    (opts.slot || []).forEach(function (n) { if (n) slot.appendChild(n); });

    var hidden = {}, checked = {};
    // An app that may not be deployed yet stays hidden until its page answers. Business-only ones are only
    // checked for business accounts, so nobody else's console shows a 404 for them.
    function check(a) {
      if (checked[a.k]) return; checked[a.k] = 1;
      fetch(a.path + 'index.html', { method:'HEAD', cache:'no-store' }).then(function (r) { if (r.ok) { delete hidden[a.k]; drawMenu(); } }, function () {});
    }
    function drawMenu() {
      var A = window.AS && AS.auth, pr = A && A.profile && A.profile(), biz = !!(pr && pr.kind === 'business');
      APPS.forEach(function (a) { if (a.check && hidden[a.k] && (!a.bizOnly || biz || a.k === cur.k)) check(a); });
      menu.innerHTML = '<div class="ash-grid">' + APPS.filter(function (a) { return !hidden[a.k] && (!a.bizOnly || biz || a.k === cur.k); }).map(function (a) {
          return '<a class="ash-app' + (a.k === cur.k ? ' on' : '') + '" role="menuitem" href="' + esc(url(a.k)) + '"><span>' + a.icon + '</span>' + esc(a.label) + '</a>';
        }).join('') + '</div>'
        + (opts.menu || []).map(function (m, i) { return '<button class="ash-extra" type="button" data-ash-x="' + i + '">' + (m.icon ? '<span>' + esc(m.icon) + '</span>' : '') + esc(m.label) + '</button>'; }).join('')
        + (window.ASUnits ? '<div class="ash-units" role="group" aria-label="Units"><span>Units</span>'
          + [['metric', 'km · °C'], ['imperial', 'mi · °F']].map(function (u) { return '<button type="button" data-ash-u="' + u[0] + '" aria-pressed="' + (ASUnits.get() === u[0]) + '"' + (ASUnits.get() === u[0] ? ' class="on"' : '') + '>' + u[1] + '</button>'; }).join('') + '</div>' : '')
        + '<div class="ash-foot">ActionSync · one sign-in for every app</div>';
    }
    // The units switch (miles/feet or km/m, for every app): the header loads the shared units file if the page didn't.
    // Plus a small chip in the bar itself ("km · °C" / "mi · °F", just "km" / "mi" on a phone) so people find it:
    // one tap switches. It steps aside when the page's own buttons need the room (the calendar on a phone);
    // the switch in the apps menu is always there.
    function drawChip() {
      var imp = ASUnits.get() === 'imperial';
      uchip.innerHTML = (imp ? 'mi' : 'km') + '<span class="ash-ul"><i>&nbsp;·&nbsp;</i>' + (imp ? '°F' : '°C') + '</span>';
      uchip.title = 'Units: ' + (imp ? 'miles, feet, °F' : 'km, metres, °C') + '. Tap to switch to ' + (imp ? 'km and °C' : 'miles and °F') + '.';
      uchip.setAttribute('aria-label', uchip.title);
      fitChip();
    }
    function fitChip() {
      uchip.classList.add('on');
      var room = slot.clientWidth, need = 0;
      for (var n = slot.firstElementChild; n; n = n.nextElementSibling) need += n.offsetWidth;
      // A search box in the bar (the map's) needs room to read: under 180px it wins and the chip steps aside.
      var box = slot.querySelector('input');
      if (need > room + 1 || (box && box.offsetWidth < 180)) uchip.classList.remove('on');
    }
    window.addEventListener('resize', function () { if (uchip.innerHTML) fitChip(); });
    uchip.addEventListener('click', function (e) { e.stopPropagation(); if (window.ASUnits) ASUnits.toggle(); });
    function unitsReady() { ASUnits.onChange(function () { drawMenu(); drawChip(); }); drawMenu(); drawChip(); }
    if (window.ASUnits) setTimeout(unitsReady, 0);
    else { var us = document.createElement('script'); us.src = '/actionsync-units.js'; us.onload = unitsReady; document.head.appendChild(us); }
    APPS.forEach(function (a) { if (a.check) hidden[a.k] = 1; });
    drawMenu();
    function open(on) { menu.classList.toggle('on', on); logo.setAttribute('aria-expanded', on ? 'true' : 'false'); }
    logo.addEventListener('click', function (e) { e.stopPropagation(); open(!menu.classList.contains('on')); });
    menu.addEventListener('click', function (e) {
      var u = e.target.closest('[data-ash-u]'); if (u) { e.stopPropagation(); ASUnits.set(u.dataset.ashU); drawMenu(); return; }
      var x = e.target.closest('[data-ash-x]'); if (!x) return;
      open(false); var m = (opts.menu || [])[+x.dataset.ashX]; if (m && m.onClick) m.onClick();
    });
    document.addEventListener('click', function (e) { if (!hdr.contains(e.target)) open(false); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') open(false); });

    // Avatar: your photo or first letter once signed in; signed out it asks you to sign in.
    var signedIn = false;
    me.addEventListener('click', function (e) { if (!signedIn && opts.onSignIn) { e.preventDefault(); opts.onSignIn(); } });
    function drawMe() {
      var A = window.AS && AS.auth, u = A && A.user && A.user(), p = A && A.profile && A.profile();
      signedIn = !!u;
      var ph = p && safeImg(p.photo_url), nm = p && (p.display_name || p.name || p.first_name || p.username) || '';
      me.style.backgroundImage = ph ? 'url("' + ph.replace(/"/g, '%22') + '")' : '';
      me.innerHTML = ph ? '' : u ? esc((nm || 'Me').charAt(0).toUpperCase()) : USER_SVG;
      me.title = u ? (nm ? nm + ' · your profile' : 'Your profile') : 'Sign in';
      drawMenu();   // business accounts also get Business in the switcher
    }
    if (window.AS && AS.auth) {
      if (AS.auth.ready) AS.auth.ready().then(drawMe, function () {});
      if (AS.auth.onChange) AS.auth.onChange(drawMe);
    }
    drawMe();

    if (opts.replace) el.parentNode.replaceChild(hdr, el); else { el.innerHTML = ''; el.appendChild(hdr); }
    return { el:hdr, slot:slot, refresh:drawMe, close:function () { open(false); } };
  }

  return { mount:mount, url:url, apps:APPS };
})();
