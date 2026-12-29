/* ============================================================
   ActionSync — shared auth module
   ------------------------------------------------------------
   ONE source of truth for "is someone signed in, and who are they".

   Every page previously loaded Supabase on its own setTimeout, built its
   own client, and never checked whether the stored session still matched a
   real profile. That produced three separate symptoms:

     - code running before the client existed saw "no session"
     - a deleted profile left a live session, so the next signup skipped
       the password step and logged straight into the dead account
     - each page invented its own redirect rules

   This module replaces all of that. Usage:

     await AS.auth.ready();            // client + session resolved
     const user = AS.auth.user();      // auth user or null
     const prof = AS.auth.profile();   // profiles row or null

   ready() is safe to call from anywhere, any number of times — the work
   happens once and every caller awaits the same promise.
   ============================================================ */

window.AS = window.AS || {};

(function () {
  'use strict';

  var SUPABASE_URL = 'https://wtbgmzxnkraghdghdhjd.supabase.co';
  var SUPABASE_KEY = 'sb_publishable_a02VCZ_JkJnfBwULZvfziA_aGQPXUR_';
  var SDK_SRC = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.110.0';

  var _client = null;
  var _user = null;
  var _profile = null;
  var _ready = null;
  var _listeners = [];
  // Set when someone arrives via a password-reset email link -- Supabase
  // fires a distinct PASSWORD_RECOVERY auth event for that, separate from
  // a normal sign-in, so a page can tell "you're signed in" apart from
  // "you just clicked a reset link and need to pick a new password" even
  // though both leave _user set to a real, authenticated user.
  var _recovery = false;
  var _recoveryListeners = [];

  // ---- SDK loading -------------------------------------------------
  function loadSdk() {
    return new Promise(function (resolve, reject) {
      if (typeof supabase !== 'undefined' && supabase.createClient) return resolve();
      var existing = document.querySelector('script[data-as-supabase]');
      if (existing) {
        existing.addEventListener('load', function () { resolve(); });
        existing.addEventListener('error', function () { reject(new Error('SDK failed')); });
        return;
      }
      var s = document.createElement('script');
      s.src = SDK_SRC;
      s.setAttribute('data-as-supabase', '1');
      s.onload = function () { resolve(); };
      s.onerror = function () { reject(new Error('Supabase SDK failed to load')); };
      document.head.appendChild(s);
    });
  }

  // ---- Session validation -----------------------------------------
  // A session whose profiles row no longer exists is ORPHANED: the account
  // was deleted, or the profile write failed during signup. Keeping it
  // signed in is what made a fresh signup skip the password step. We sign
  // out so the next attempt starts genuinely clean.
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  // A query error or thrown exception here is NOT proof the profile is
  // missing — it's usually a cold connection (first load on a new device,
  // a mobile network still settling) racing the query. Treating that the
  // same as "no row" signed a real account out or, worse, sent a caller's
  // needsProfile check straight to onboarding for someone who already has
  // a complete profile. So this retries a genuine error a couple of times
  // before giving up — only an actual empty result (query succeeded, zero
  // rows) is treated as confirmed-missing, immediately, no retry.
  function queryProfile(user, attempt) {
    return _client
      .from('profiles').select('id, name, display_name, first_name, last_name, photo_url, kind')
      .eq('id', user.id).maybeSingle()
      .then(function (res) {
        if (res.error) {
          if (attempt < 2) return sleep(400).then(function () { return queryProfile(user, attempt + 1); });
          console.warn('[auth] profile check failed after retries (kept session):', res.error.message);
          return { confirmed: false, data: null };
        }
        return { confirmed: true, data: res.data };
      })
      .catch(function (e) {
        if (attempt < 2) return sleep(400).then(function () { return queryProfile(user, attempt + 1); });
        console.warn('[auth] profile check threw after retries (kept session):', e && e.message);
        return { confirmed: false, data: null };
      });
  }

  function validate(user) {
    if (!user) return Promise.resolve(null);
    return queryProfile(user, 0).then(function (result) {
      if (!result.confirmed) return null;   // inconclusive — keep the session, assume they have one
      if (!result.data) {
        console.warn('[auth] orphaned session (no profile row) — signing out');
        return _client.auth.signOut().then(function () {
          _user = null;
          clearDeviceIdentity();
          return null;
        });
      }
      return result.data;
    });
  }

  // Signup already sends the chosen name in auth.signUp()'s own
  // options.data, which Supabase stores unconditionally in
  // user_metadata -- unlike the profiles-table write that was
  // supposed to copy it over, which depended on a session existing
  // yet (missing for anyone requiring email confirmation, so it ran
  // as anon and was silently rejected by RLS). This self-heals it on
  // every real sign-in from here on: if the profile is still
  // genuinely nameless but the metadata has a name sitting right
  // there, copy it over now that there's definitely a real session.
  // Never touches a profile that already has ANY name field set.
  function backfillNameIfMissing(user, prof) {
    if (!user || !prof) return;
    if (prof.name || prof.display_name || prof.first_name || prof.last_name) return;
    var meta = user.user_metadata || {};
    var patch = {};
    if (meta.name) patch.name = meta.name;
    if (meta.display_name) patch.display_name = meta.display_name;
    if (meta.first_name) patch.first_name = meta.first_name;
    if (meta.last_name) patch.last_name = meta.last_name;
    if (!Object.keys(patch).length) return;
    _client.from('profiles').update(patch).eq('id', user.id).then(function (r) {
      if (r.error) { console.warn('[auth] name backfill failed:', r.error.message); return; }
      Object.assign(prof, patch);
    });
  }

  function clearDeviceIdentity() {
    // Identity only. Content (areas, logs, photos) is deliberately left
    // alone so signing out doesn't destroy someone's work.
    ['actionsync_sb_session', 'actionsync_my_profile', 'actionsync_identity']
      .forEach(function (k) { try { localStorage.removeItem(k); } catch (e) {} });
  }

  // ---- One sign-in across *.actionsync.com ------------------------
  // calendar.actionsync.com and map.actionsync.com are different sites to the browser, so each would keep
  // its own session in localStorage and you'd sign in twice. On actionsync.com the session lives in
  // cookies for .actionsync.com instead (split into chunks: a cookie holds ~4 KB), which both share.
  // A session already in this site's localStorage is moved over once, so nobody is signed out by the switch.
  // Everywhere else (the vercel.app address, localhost) nothing changes.
  var SHARED_DOMAIN = /(^|\.)actionsync\.com$/i.test(location.hostname) ? '.actionsync.com' : null;
  var CHUNK = 3000, MAX_CHUNKS = 8;
  function readCookie(name) {
    var m = document.cookie.match(new RegExp('(?:^|; )' + name.replace(/[.$?*|{}()[\]\\/+^-]/g, '\\$&') + '=([^;]*)'));
    return m ? decodeURIComponent(m[1]) : null;
  }
  function writeCookie(name, val, maxAge) {
    document.cookie = name + '=' + encodeURIComponent(val) + '; Domain=' + SHARED_DOMAIN + '; Path=/; Max-Age=' + maxAge + '; SameSite=Lax; Secure';
  }
  var cookieStorage = {
    getItem: function (key) {
      var n = parseInt(readCookie(key + '.n') || '0', 10), out = '';
      if (!n) return readCookie(key);
      for (var i = 0; i < n; i++) { var part = readCookie(key + '.' + i); if (part == null) return null; out += part; }
      return out;
    },
    setItem: function (key, value) {
      cookieStorage.removeItem(key);
      var enc = encodeURIComponent(value), parts = [];
      // Split on the encoded string so a chunk never cuts a %XX escape in half.
      for (var i = 0; i < enc.length && parts.length < MAX_CHUNKS; ) {
        var end = Math.min(i + CHUNK, enc.length);
        while (end < enc.length && (enc.charAt(end - 1) === '%' || enc.charAt(end - 2) === '%')) end--;
        parts.push(enc.slice(i, end)); i = end;
      }
      var year = 400 * 86400;
      parts.forEach(function (p, j) { document.cookie = key + '.' + j + '=' + p + '; Domain=' + SHARED_DOMAIN + '; Path=/; Max-Age=' + year + '; SameSite=Lax; Secure'; });
      writeCookie(key + '.n', String(parts.length), year);
    },
    removeItem: function (key) {
      var n = parseInt(readCookie(key + '.n') || '0', 10);
      for (var i = 0; i < Math.max(n, MAX_CHUNKS); i++) if (readCookie(key + '.' + i) != null) writeCookie(key + '.' + i, '', 0);
      writeCookie(key + '.n', '', 0); writeCookie(key, '', 0);
    }
  };
  function clientOptions() {
    if (!SHARED_DOMAIN) return undefined;
    try {
      Object.keys(localStorage).forEach(function (k) {
        if (/^sb-.*-auth-token/.test(k)) {
          if (cookieStorage.getItem(k) == null) cookieStorage.setItem(k, localStorage.getItem(k));
          localStorage.removeItem(k);
        }
      });
    } catch (e) {}
    return { auth: { storage: cookieStorage } };
  }

  // ---- Init --------------------------------------------------------
  function init() {
    if (_ready) return _ready;
    _ready = loadSdk()
      .then(function () {
        _client = supabase.createClient(SUPABASE_URL, SUPABASE_KEY, clientOptions());
        window._sb = _client;   // back-compat: existing pages read window._sb
        window._sbReady = true;

        _client.auth.onAuthStateChange(function (event, session) {
          if (event === 'PASSWORD_RECOVERY') {
            _recovery = true;
            _recoveryListeners.forEach(function (fn) { try { fn(); } catch (e) {} });
          }
          _user = session ? session.user : null;
          window._meId = _user ? _user.id : null;
          _listeners.forEach(function (fn) { try { fn(_user); } catch (e) {} });
        });

        return _client.auth.getSession();
      })
      .then(function (res) {
        _user = (res && res.data && res.data.session) ? res.data.session.user : null;
        window._meId = _user ? _user.id : null;
        return validate(_user);
      })
      .then(function (prof) {
        _profile = prof;
        backfillNameIfMissing(_user, _profile);
        syncUnits(_user);
        return { user: _user, profile: _profile };
      })
      .catch(function (e) {
        console.warn('[auth] init failed:', e && e.message);
        return { user: null, profile: null };
      });
    return _ready;
  }

  // ---- Units (SQL 122): miles/feet or km/m saved on the profile ------
  // So a new phone gets your pick too. On sign-in a saved value wins over this device's cookie; if the profile has
  // none yet but you picked on this device, that pick is saved. Flipping the Units switch (ASUnits.set) writes it back.
  // Its own small query on purpose: if the column isn't there yet, the profile check above is never affected.
  var _unitsHooked = false, _unitsApplying = false;
  function saveUnits(u) {
    if (!_user || !_client) return;
    _client.from('profiles').update({ units: u }).eq('id', _user.id).then(function () {}, function () {});
  }
  function syncUnits(user) {
    if (!user || !_client) return;
    function go() {
      if (!window.ASUnits) return;
      if (!_unitsHooked) {
        _unitsHooked = true;
        ASUnits.onChange(function (u) { if (!_unitsApplying) saveUnits(u); });
      }
      _client.from('profiles').select('units').eq('id', user.id).maybeSingle().then(function (res) {
        if (!res || res.error || !res.data || !_user || _user.id !== user.id) return;
        var v = res.data.units;
        if (v === 'metric' || v === 'imperial') {
          _unitsApplying = true;
          try { ASUnits.set(v); } finally { _unitsApplying = false; }
        } else if (ASUnits.chosen()) saveUnits(ASUnits.get());
      }, function () {});
    }
    if (window.ASUnits) go(); else window.addEventListener('load', go);
  }

  // ---- Public API --------------------------------------------------
  AS.auth = {
    ready: init,
    client: function () { return _client; },
    user: function () { return _user; },
    profile: function () { return _profile; },
    isSignedIn: function () { return !!_user; },

    onChange: function (fn) { if (typeof fn === 'function') _listeners.push(fn); },

    signIn: function (email, password) {
      return init().then(function () {
        return _client.auth.signInWithPassword({
          email: String(email || '').trim(),
          password: String(password || '')
        });
      }).then(function (res) {
        if (res.error) return { ok: false, error: res.error.message };
        _user = res.data.user;
        window._meId = _user ? _user.id : null;
        return validate(_user).then(function (prof) {
          _profile = prof;
          backfillNameIfMissing(_user, prof);
          syncUnits(_user);
          // Signed in but no profile row: let the caller send them to
          // onboarding to finish, rather than into a half-built account.
          return { ok: true, user: _user, profile: prof, needsProfile: !prof };
        });
      });
    },

    // Creates the auth user AND the profile row. If the profile write
    // fails the caller is told, so we never leave an auth user with no
    // profile (the exact state that caused the orphaned-session bug).
    signUp: function (email, password, profileFields) {
      return init().then(function () {
        return _client.auth.signUp({
          email: String(email || '').trim(),
          password: String(password || ''),
          options: { data: profileFields || {} }
        });
      }).then(function (res) {
        if (res.error) return { ok: false, error: res.error.message };
        var user = res.data.user;
        if (!user) return { ok: false, error: 'No user returned' };
        _user = user;
        window._meId = user.id;

        var row = Object.assign({ id: user.id, updated_at: new Date().toISOString() },
                                profileFields || {});
        row.created_at = row.created_at || new Date().toISOString();

        return _client.from('profiles').upsert(row, { onConflict: 'id' })
          .then(function (pr) {
            if (pr.error) {
              return { ok: true, user: user, profileError: pr.error.message,
                       needsConfirm: !res.data.session };
            }
            _profile = row;
            return { ok: true, user: user, needsConfirm: !res.data.session };
          });
      });
    },

    signOut: function () {
      return init().then(function () {
        return _client.auth.signOut();
      }).then(function () {
        _user = null; _profile = null; window._meId = null;
        clearDeviceIdentity();
        return { ok: true };
      }).catch(function (e) {
        return { ok: false, error: e && e.message };
      });
    },

    // ---- Password reset -------------------------------------------
    // Two-step, both self-serve, no dashboard access needed: request a
    // reset email, then (once the emailed link lands back on this same
    // page and Supabase fires PASSWORD_RECOVERY) set a new password.
    // isPasswordRecovery()/onPasswordRecovery() let a page tell "you just
    // clicked a reset link" apart from an ordinary signed-in visit, even
    // though both leave user()/isSignedIn() looking the same.
    isPasswordRecovery: function () { return _recovery; },
    onPasswordRecovery: function (fn) { if (typeof fn === 'function') _recoveryListeners.push(fn); },

    requestPasswordReset: function (email) {
      return init().then(function () {
        return _client.auth.resetPasswordForEmail(String(email || '').trim(), {
          redirectTo: window.location.origin + window.location.pathname
        });
      }).then(function (res) {
        return res.error ? { ok: false, error: res.error.message } : { ok: true };
      });
    },

    // Only meaningful while isPasswordRecovery() is true -- updateUser()
    // acts on whatever session is currently active, which during recovery
    // is the short-lived one Supabase created from the emailed link.
    completePasswordReset: function (newPassword) {
      return init().then(function () {
        return _client.auth.updateUser({ password: String(newPassword || '') });
      }).then(function (res) {
        if (res.error) return { ok: false, error: res.error.message };
        _recovery = false;
        return { ok: true };
      });
    },

    // Diagnostic: reports exactly why sharing is or isn't working.
    check: function () {
      return init().then(function () {
        var out = [];
        function line(label, ok, detail) {
          out.push((ok === true ? '\u2713 ' : ok === false ? '\u2717 ' : '\u2013 ') +
                   label + (detail ? ' \u2014 ' + detail : ''));
        }
        line('Supabase client', !!_client, _client ? 'ready' : 'not created');
        line('Signed in', !!_user, _user ? _user.id : 'no session');
        line('Profile row', !!_profile, _profile ? 'exists' : 'missing (orphaned session)');
        if (!_user) { console.log(out.join('\n')); return out; }

        var tables = [
          ['events', 'meetups'], ['field_logs', 'field logs'],
          ['profile_photos', 'photos'], ['sessions', 'sessions/crumbs'],
          ['areas', 'areas'], ['event_signups', 'meetup signups']
        ];
        return tables.reduce(function (chain, t) {
          return chain.then(function () {
            return _client.from(t[0]).select('*', { count: 'exact', head: true })
              .then(function (r) {
                if (r.error) {
                  var m = (r.error.message || '').toLowerCase();
                  if (m.indexOf('does not exist') >= 0 || r.error.code === '42P01')
                    line(t[1], false, 'TABLE MISSING (' + t[0] + ')');
                  else if (m.indexOf('permission') >= 0 || m.indexOf('policy') >= 0 || r.error.code === '42501')
                    line(t[1], false, 'RLS BLOCKING ' + t[0]);
                  else line(t[1], false, t[0] + ': ' + r.error.message);
                } else {
                  line(t[1], true, (typeof r.count === 'number' ? r.count : '?') + ' row(s) readable');
                }
              });
          });
        }, Promise.resolve()).then(function () {
          console.log('%c[ActionSync sharing check]', 'font-weight:bold;font-size:13px');
          console.log(out.join('\n'));
          return out;
        });
      });
    }
  };

  // Back-compat for existing pages that call checkSharing()
  window.checkSharing = function () { return AS.auth.check(); };

  // Business analytics (SQL 123): counts how often a business, its event, bounty or official spot is seen or tapped.
  // Fire-and-forget, counts only (no user id stored; the server keeps one person to once a day). Fails silently.
  window.ASBizLog = function (kind, type, id, source, hour, dow) {
    try { var c = AS.auth.client(); if (!c || !id) return;
      c.rpc('as_biz_log', { p_kind:kind, p_type:type, p_id:String(id), p_source:source || 'app',
        p_hour:hour == null ? null : hour, p_dow:dow == null ? null : dow }).then(function () {}, function () {}); } catch (e) {}
  };
  window.ASBizLog.many = function (kind, type, ids, source) {
    try { var c = AS.auth.client(); if (!c || !ids || !ids.length) return;
      c.rpc('as_biz_log_many', { p_kind:kind, p_type:type, p_ids:ids.slice(0, 50).map(String), p_source:source || 'app' }).then(function () {}, function () {}); } catch (e) {}
  };

  // ---- Report button (SQL 135) --------------------------------------------------------------------------------------
  // ASReport.open(kind, id, opts): one bottom sheet every app uses. kind: photo, note (Hometown notes and spot updates),
  // gear, maker, spot, profile, message, event, special, bounty. opts.label: the item's name for the title;
  // opts.quote / opts.msgKey: a chat message's words and its one-message key (Chat); opts.onSignIn: open the page's
  // sign-in; opts.onDone(): called after a report went in. Returns a Promise of true (sent) or false (closed).
  // Calls as_report(p_kind, p_id, p_reason, p_detail, p_quote, p_msg_key); the server does the limits and the wording
  // of its errors.
  var REPORT_REASONS = [
    ['spam', 'Spam'], ['scam', 'Scam or fraud'], ['harassment', 'Harassment or hate'],
    ['dangerous', 'Dangerous or wrong safety info'], ['private_info', 'Private info about someone'],
    ['sexual', 'Sexual content'], ['impersonation', 'Pretending to be someone'], ['illegal', 'Stolen or illegal'],
    ['wrong', 'Out of date or wrong'], ['other', 'Something else']
  ];
  var REPORT_FIT = {
    photo:   ['spam', 'harassment', 'sexual', 'private_info', 'dangerous', 'illegal', 'wrong', 'other'],
    note:    ['spam', 'scam', 'harassment', 'dangerous', 'private_info', 'sexual', 'wrong', 'other'],
    gear:    ['scam', 'spam', 'illegal', 'wrong', 'sexual', 'other'],
    maker:   ['scam', 'spam', 'illegal', 'impersonation', 'wrong', 'other'],
    spot:    ['wrong', 'dangerous', 'private_info', 'spam', 'illegal', 'other'],
    profile: ['impersonation', 'spam', 'scam', 'harassment', 'sexual', 'other'],
    message: ['harassment', 'spam', 'scam', 'sexual', 'dangerous', 'private_info', 'other'],
    event:   ['spam', 'scam', 'dangerous', 'wrong', 'sexual', 'other'],
    special: ['spam', 'scam', 'wrong', 'other'],
    bounty:  ['scam', 'spam', 'dangerous', 'wrong', 'other']
  };
  var REPORT_WHAT = { photo:'this photo', note:'this post', gear:'this listing', maker:'this maker listing', spot:'this spot',
    profile:'this profile', message:'this message', event:'this event', special:'this special', bounty:'this bounty' };
  function reportEsc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function reportCss() {
    if (document.getElementById('asr-css')) return;
    var st = document.createElement('style'); st.id = 'asr-css';
    st.textContent = '.asr-bg{position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:100000;display:flex;align-items:flex-end;justify-content:center}'
      + '.asr{background:#141b2b;color:#e8edf5;width:100%;max-width:480px;max-height:88vh;overflow:auto;border-radius:18px 18px 0 0;padding:18px 18px 22px;box-sizing:border-box;font:14px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;box-shadow:0 -8px 30px rgba(0,0,0,.4)}'
      + '.asr h3{margin:2px 0 4px;font-size:18px}.asr .asr-s{color:#9aa7bd;font-size:13px}'
      + '.asr .asr-r{display:flex;flex-wrap:wrap;gap:6px;margin-top:12px}'
      + '.asr .asr-r button{border:1px solid #2c3850;background:#0e1422;color:#e8edf5;border-radius:999px;padding:7px 12px;font:inherit;font-size:13.5px;cursor:pointer}'
      + '.asr .asr-r button.on{background:#f59e0b;border-color:#f59e0b;color:#111}'
      + '.asr textarea{width:100%;box-sizing:border-box;margin-top:12px;padding:10px;border-radius:10px;border:1px solid #2c3850;background:#0e1422;color:#e8edf5;font:inherit;resize:vertical}'
      + '.asr .asr-p{margin-top:12px;padding:10px 12px;border-radius:10px;background:#0e1422;border:1px solid #2c3850;font-size:12.5px;color:#c4cdda}'
      + '.asr .asr-e{color:#fca5a5;font-size:13px;min-height:1em;margin-top:8px}'
      + '.asr .asr-a{display:flex;gap:8px;margin-top:10px}.asr .asr-a button{flex:1;padding:11px;border-radius:10px;border:1px solid #2c3850;background:#1c2538;color:#e8edf5;font:inherit;font-weight:600;cursor:pointer}'
      + '.asr .asr-a button.go{background:#f59e0b;border-color:#f59e0b;color:#111}.asr .asr-a button:disabled{opacity:.6}'
      + '.asr-t{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:#1c2538;color:#e8edf5;padding:10px 16px;border-radius:999px;z-index:100001;font:14px system-ui,-apple-system,Segoe UI,Roboto,sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.4)}';
    document.head.appendChild(st);
  }
  function reportToast(msg) {
    var t = document.createElement('div'); t.className = 'asr-t'; t.textContent = msg; document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, 3200);
  }
  window.ASReport = {
    reasons: function (kind) { var fit = REPORT_FIT[kind] || REPORT_FIT.note; return REPORT_REASONS.filter(function (r) { return fit.indexOf(r[0]) !== -1; }); },
    open: function (kind, id, opts) {
      opts = opts || {};
      return new Promise(function (resolve) {
        reportCss();
        var bg = document.createElement('div'); bg.className = 'asr-bg';
        var what = REPORT_WHAT[kind] || 'this', why = null, sent = false;
        function close() { bg.remove(); document.removeEventListener('keydown', onKey); resolve(sent); }
        function onKey(e) { if (e.key === 'Escape') close(); }
        var signedIn = !!(AS.auth.isSignedIn() && AS.auth.client());
        var h = '<div class="asr" role="dialog" aria-modal="true" aria-label="Report">'
          + '<div class="asr-s">⚑ Report</div><h3>' + reportEsc(opts.label ? opts.label : 'What’s up with ' + what + '?') + '</h3>';
        if (!signedIn) {
          h += '<div class="asr-s">Sign in to report. It keeps reports honest, and nobody you report is told it was you.</div>'
            + '<div class="asr-a">' + (opts.onSignIn ? '<button class="go" data-asr="signin">Sign in</button>' : '') + '<button data-asr="x">Close</button></div>';
        } else {
          h += '<div class="asr-s">' + (opts.label ? 'What’s wrong with ' + what + '?' : 'Pick what fits.') + ' Whoever posted it isn’t told who reported it.</div>'
            + '<div class="asr-r">' + ASReport.reasons(kind).map(function (r) { return '<button type="button" data-why="' + r[0] + '">' + r[1] + '</button>'; }).join('') + '</div>'
            + '<textarea id="asr-d" rows="3" maxlength="300" placeholder="Anything we should know? (optional)"></textarea>'
            + (kind === 'message' ? '<div class="asr-p"><b>The reason we can see this message is that you’re sharing it with us by reporting it.</b> Chats are end-to-end encrypted, so ActionSync can’t read them. When you report, your phone sends us the key to this one message only, nothing else in the chat. Nobody in the chat is told who reported it.</div>' : '')
            + '<div class="asr-e" id="asr-e"></div>'
            + '<div class="asr-a"><button data-asr="x">Cancel</button><button class="go" data-asr="go">Report</button></div>';
        }
        bg.innerHTML = h + '</div>';
        document.body.appendChild(bg); document.addEventListener('keydown', onKey);
        bg.addEventListener('click', function (e) {
          if (e.target === bg) { close(); return; }
          var c = e.target.closest('[data-why]');
          if (c) { why = c.dataset.why; bg.querySelectorAll('[data-why]').forEach(function (x) { x.classList.toggle('on', x === c); });
            var d = bg.querySelector('#asr-d'); if (d) d.placeholder = why === 'other' ? 'What’s wrong? A few words, please.' : 'Anything we should know? (optional)'; return; }
          var a = e.target.closest('[data-asr]'); if (!a) return;
          if (a.dataset.asr === 'x') { close(); return; }
          if (a.dataset.asr === 'signin') { close(); opts.onSignIn(); return; }
          var err = bg.querySelector('#asr-e'), detail = (bg.querySelector('#asr-d').value || '').trim();
          if (!why) { err.textContent = 'Pick what’s wrong first.'; return; }
          if (why === 'other' && !detail) { err.textContent = 'Say a few words about what’s wrong.'; return; }
          a.disabled = true; a.textContent = 'Sending…'; err.textContent = '';
          AS.auth.client().rpc('as_report', { p_kind:kind, p_id:String(id), p_reason:why, p_detail:detail || null,
            p_quote:kind === 'message' ? (opts.quote || null) : null, p_msg_key:kind === 'message' ? (opts.msgKey || null) : null })
            .then(function (r) {
              var res = r.data || {};
              if (r.error || !res.ok) {
                a.disabled = false; a.textContent = 'Report';
                err.textContent = r.error ? (/as_report|schema cache|does not exist/i.test(r.error.message || '') ? 'Reporting is getting an update. Try again in a bit.' : 'Couldn’t send it: ' + r.error.message) : (res.error || 'Couldn’t send it.');
                return;
              }
              sent = true; close(); reportToast('Thanks, we’ll take a look.');
              if (typeof opts.onDone === 'function') { try { opts.onDone(); } catch (e2) {} }
            }, function () { a.disabled = false; a.textContent = 'Report'; err.textContent = 'Couldn’t send it. Check your connection.'; });
        });
      });
    }
  };

  // Start immediately — pages await AS.auth.ready() rather than racing it.
  init();
})();
