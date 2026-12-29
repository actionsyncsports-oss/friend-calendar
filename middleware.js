// Personalizes the link-preview card (iMessage, WhatsApp, etc.) for an
// invite shared from "My QR" / "Add by link", which carries ?from=<name>.
// A link-preview crawler never runs JS, so index.html's static <title>/
// og:* tags are all it ever sees -- the only way to make those reflect
// WHO shared the link is to rewrite them here, before the response
// leaves Vercel's edge. No ?from= (the bare app URL, or ?add= with no
// name attached): index.html is served untouched.
export const config = { matcher: ['/', '/outdoors', '/outdoors/', '/profile', '/profile/', '/gear', '/gear/', '/conditions', '/conditions/', '/spots', '/spots/', '/messenger', '/messenger/', '/business', '/business/'] };

// The apps' own addresses: the calendar at calendar.actionsync.com, the map at map.actionsync.com, the one
// ActionSync profile at profile.actionsync.com, Gear at gear.actionsync.com, Conditions at conditions.actionsync.com, Spots at spots.actionsync.com.
// All serve this same project; the vercel.app address keeps working as before. Each app's page, opened on another
// actionsync.com address, moves to its own. Messenger lives at chat.actionsync.com; the older messenger.actionsync.com still works and moves there.
const HOME = { 'map.actionsync.com':'/outdoors/', 'profile.actionsync.com':'/profile/', 'gear.actionsync.com':'/gear/', 'conditions.actionsync.com':'/conditions/', 'spots.actionsync.com':'/spots/', 'chat.actionsync.com':'/messenger/', 'messenger.actionsync.com':'https://chat.actionsync.com/messenger/', 'business.actionsync.com':'/business/' };
const PAGE_HOST = { outdoors:'map.actionsync.com', profile:'profile.actionsync.com', gear:'gear.actionsync.com', conditions:'conditions.actionsync.com', spots:'spots.actionsync.com', messenger:'chat.actionsync.com', business:'business.actionsync.com' };
// An app whose folder may not be deployed yet: until /conditions/ exists, its address opens the map instead of a 404.
const MAYBE = { '/conditions/':'https://map.actionsync.com/outdoors/' };
// Default for a new app: any other xxx.actionsync.com opens /xxx/ when that folder is deployed, so a new app needs no
// change here (only the DNS record and the domain added in Vercel). Anything else stays on the calendar.
// These never look for a folder: the calendar's own addresses, and folders that aren't apps.
const NOT_APP = { calendar:1, www:1, api:1, icons:1, admin:1 };

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// SEO: every app page says which address is the real one (a Link rel="canonical" header): its own actionsync.com
// address, no query string, except the few that are pages of their own (the calendar's ?e= event, ?b= business and
// ?reg= sign-up pages; Spots' ?s= spot). The vercel.app fallback points at the same actionsync.com address (and is
// kept out of search by X-Robots-Tag: noindex in vercel.json).
const KEEP_Q = { '/': ['e', 'b', 'reg'], '/spots/': ['s'] };
function canonical(url, host) {
  let path = url.pathname.endsWith('/') ? url.pathname : url.pathname + '/';
  const page = path.replace(/\//g, '');
  // An app page's own address (or this one, for an app the default rule routes); the bare address is the calendar's.
  const own = !page ? 'calendar.actionsync.com' : PAGE_HOST[page] || (host.endsWith('.actionsync.com') ? host : 'calendar.actionsync.com');
  const q = new URLSearchParams();
  (KEEP_Q[path] || []).forEach(k => { const v = url.searchParams.get(k); if (v) q.set(k, v); });
  const qs = q.toString();
  return '<https://' + own + path + (qs ? '?' + qs : '') + '>; rel="canonical"';
}
// Let the page through as it is, plus headers (what @vercel/functions' next() does).
// vercel.json's X-Robots-Tag doesn't reach pages that pass through here, so they get it here too.
function seo(url, host) { const h = { link: canonical(url, host) }; if (!host.endsWith('actionsync.com')) h['x-robots-tag'] = 'noindex'; return h; }
function pass(headers) { return new Response(null, { headers: Object.assign({ 'x-middleware-next': '1' }, headers) }); }

export default async function middleware(request) {
  const url = new URL(request.url);
  const host = url.hostname.toLowerCase();
  if (url.pathname !== '/') {
    // e.g. /outdoors/?at=… on calendar.actionsync.com → map.actionsync.com/outdoors/?at=…
    const page = url.pathname.replace(/\//g, ''), own = PAGE_HOST[page];
    if (own && host.endsWith('actionsync.com') && host !== own) return Response.redirect('https://' + own + '/' + page + '/' + url.search, 302);
    return pass(seo(url, host));
  }
  if (HOME[host]) {
    const to = HOME[host];
    if (MAYBE[to]) {
      const ok = await fetch(new URL(to + 'index.html', request.url), { method: 'HEAD' }).then(r => r.ok, () => false);
      if (!ok) return Response.redirect(MAYBE[to] + url.search, 302);
    }
    return Response.redirect(new URL(to + url.search, url), 302);
  }
  const sub = /^([a-z0-9-]+)\.actionsync\.com$/.exec(host);
  if (sub && !NOT_APP[sub[1]]) {
    const ok = await fetch(new URL('/' + sub[1] + '/index.html', request.url), { method: 'HEAD' }).then(r => r.ok, () => false);
    if (ok) return Response.redirect(new URL('/' + sub[1] + '/' + url.search, url), 302);
  }
  // The admin app has its own web address (e.g. friend-calendar-admin.vercel.app) so a phone can install it as a
  // second app: on the main address, Chrome treats /admin as part of the already-installed Friend Calendar.
  // On an admin address, the bare address goes straight to the admin page.
  if (url.hostname.indexOf('admin') !== -1) return Response.redirect(new URL('/admin/', url), 302);
  // Same for the Outdoors map (ActionSync's outdoor-rec map), which lives in /outdoors/ of this repo.
  if (url.hostname.indexOf('outdoors') !== -1) return Response.redirect(new URL('/outdoors/', url), 302);
  const from = (url.searchParams.get('from') || '').trim().slice(0, 40);
  if (!from) return pass(seo(url, host));

  const res = await fetch(new URL('/index.html', request.url));
  let html = await res.text();

  const name = esc(from);
  const title = name + ' is inviting you to see their availability';
  const desc = 'Friend Calendar — see when your friends are free, and plan something together.';

  html = html
    .replace(/<title>.*?<\/title>/, '<title>' + title + '</title>')
    .replace(/<meta property="og:title" content=".*?"\/>/, '<meta property="og:title" content="' + title + '"/>')
    .replace(/<meta property="og:description" content=".*?"\/>/, '<meta property="og:description" content="' + desc + '"/>')
    .replace(/<meta name="description" content=".*?"\/>/, '<meta name="description" content="' + desc + '"/>');

  return new Response(html, { headers: Object.assign({ 'content-type': 'text/html; charset=utf-8' }, seo(url, host)) });
}
