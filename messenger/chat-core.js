/* ============================================================
   ActionSync Messenger — chat core (window.ASChat)
   ------------------------------------------------------------
   End-to-end encryption and chat data, shared by the Messenger app and any app that wants an unread badge.
   Byte-for-byte the same scheme the calendar has used since SQL 74, so every existing chat still opens:
     - libsodium (X25519 + XSalsa20-Poly1305). A key pair per DEVICE, private half kept only on the device
       (IndexedDB "fc_e2e", store "keys", key "id_<user id>"); public half in friend_calendar_device_keys.
     - Each message gets a random one-time key, locked separately for every device of every member:
       row.cipher = {"n","c"}, row.keys = {"<user>:<device>": {"n","k"}}, row.sender_key = sender's public key.
   One addition: keys brought over from another app on this phone ("Link this device") are kept in
   "more_<user id>" and used to open older messages. They never leave the device unlocked.
   ============================================================ */
window.ASChat = (function(){
  'use strict';
  var LIBS = [
    ['https://cdn.jsdelivr.net/npm/libsodium@0.7.15/dist/modules/libsodium.js', 'sha384-ed/t8oyh8ueUd20kj71mN50JoqVOXOMat3pwINOWdDFPvG+rqqFC+/Z3enFJ02Pc'],
    ['https://cdn.jsdelivr.net/npm/libsodium-wrappers@0.7.15/dist/modules/libsodium-wrappers.js', 'sha384-Ke/M093F2nkCtYtfjMexgZEIU3S3EqPl8ZLZC52CSafBgRHrvz5ToAuVGFrWCoGy']
  ];
  var ACTIVE_DAYS = 90, MAX_DEVICES = 10;
  var NO_COPY = '🔒 Sent before this device could read this chat';
  var FAILED = '🔒 Couldn’t unlock this message';
  var E = { state:'off', uid:null, kp:null, deviceId:null, pub:null, extra:[], keys:{}, allKeys:{}, tableOk:null, _p:null, sb:null };

  function script(src, sri){
    return new Promise(function(resolve, reject){
      var s = document.createElement('script');
      s.src = src; s.integrity = sri; s.crossOrigin = 'anonymous';
      s.onload = resolve; s.onerror = function(){ reject(new Error('could not load ' + src)); };
      document.head.appendChild(s);
    });
  }
  function loadSodium(){
    if (window.sodium && sodium.ready) return sodium.ready;
    return script(LIBS[0][0], LIBS[0][1]).then(function(){ return script(LIBS[1][0], LIBS[1][1]); }).then(function(){ return sodium.ready; });
  }
  // One IndexedDB call. fn(store) may return a request; its result is what the promise gives back.
  function idb(mode, fn){
    return new Promise(function(resolve, reject){
      var rq = indexedDB.open('fc_e2e', 1);
      rq.onupgradeneeded = function(){ rq.result.createObjectStore('keys'); };
      rq.onerror = function(){ reject(rq.error); };
      rq.onsuccess = function(){
        var db = rq.result, tx = db.transaction('keys', mode), st = tx.objectStore('keys'), out = fn(st);
        tx.oncomplete = function(){ db.close(); resolve(out && 'result' in out ? out.result : undefined); };
        tx.onerror = function(){ db.close(); reject(tx.error); };
        tx.onabort = function(){ db.close(); reject(tx.error || new Error('aborted')); };
      };
    });
  }
  function b64(b){ return sodium.to_base64(b, sodium.base64_variants.ORIGINAL); }
  function unb64(t){ return sodium.from_base64(t, sodium.base64_variants.ORIGINAL); }
  function goodRec(r){ return r && r.deviceId && r.publicKey && r.privateKey; }
  function newId(){ return (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : 'dev' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10); }
  function missingTable(err, name){ var m = String((err && (err.message || err.details)) || ''); return (err && (err.code === '42P01' || err.code === 'PGRST205')) || (m.indexOf(name) !== -1 && /does not exist|could not find/i.test(m)); }

  function readRecs(uid){
    return Promise.all([
      idb('readonly', function(st){ return st.get('id_' + uid); }),
      idb('readonly', function(st){ return st.get('more_' + uid); })
    ]).then(function(r){ return { main:goodRec(r[0]) ? r[0] : null, more:(r[1] || []).filter(goodRec) }; });
  }
  // add(), not put(): if another tab made this device's key a moment ago, keep theirs instead of overwriting it.
  function makeMain(uid){
    var kp = sodium.crypto_box_keypair();
    var rec = { deviceId:newId(), publicKey:b64(kp.publicKey), privateKey:b64(kp.privateKey) };
    return idb('readwrite', function(st){ return st.add(rec, 'id_' + uid); }).catch(function(){})
      .then(function(){ return idb('readonly', function(st){ return st.get('id_' + uid); }); });
  }
  function useRecs(main, more){
    E.kp = { publicKey:unb64(main.publicKey), privateKey:unb64(main.privateKey) };
    E.deviceId = main.deviceId; E.pub = main.publicKey;
    E.extra = more.filter(function(r){ return r.deviceId !== main.deviceId; }).map(function(r){
      return { deviceId:r.deviceId, pub:r.publicKey, priv:unb64(r.privateKey) };
    });
  }
  function listDevice(){
    if (!E.sb) return Promise.resolve();
    return E.sb.from('friend_calendar_device_keys').upsert({ user_id:E.uid, device_id:E.deviceId, public_key:E.pub, last_seen:new Date().toISOString() }, { onConflict:'user_id,device_id' })
      .then(function(r){
        if (r.error) { if (missingTable(r.error, 'friend_calendar_device_keys')) E.tableOk = false; else console.warn('[messenger] device key save failed:', r.error.message); }
        else E.tableOk = true;
      });
  }

  // Loads the library and this device's keys (making them the first time) and lists this device's public key.
  // opts.bridge(): optional promise of a key record from another app on this phone, tried before making a new key.
  function init(sb, uid, opts){
    if (E._p && E.uid === uid) return E._p;
    opts = opts || {};
    E.sb = sb; E.uid = uid; E.state = 'loading';
    E._p = loadSodium()
      .then(function(){ return readRecs(uid); })
      .then(function(r){
        if (r.main) return r;
        var tryBridge = opts.bridge ? opts.bridge().catch(function(){ return null; }) : Promise.resolve(null);
        return tryBridge.then(function(got){
          if (got && goodRec(got)) {
            return idb('readwrite', function(st){ return st.add(got, 'id_' + uid); }).then(function(){ return { main:got, more:r.more, bridged:true }; },
              function(){ return readRecs(uid); });
          }
          return makeMain(uid).then(function(main){ return { main:main, more:r.more, fresh:true }; });
        });
      })
      .then(function(r){
        useRecs(r.main, r.more);
        E.fresh = !!r.fresh; E.bridged = !!r.bridged; E.state = 'ready';
        return listDevice();
      })
      .then(function(){ return E; }, function(e){ E.state = 'failed'; console.warn('[messenger] encryption unavailable on this device:', e && e.message); return E; });
    return E._p;
  }
  // Waits for init, but never holds the chats up for long on a slow connection.
  function settled(ms){ return Promise.race([E._p || Promise.resolve(), new Promise(function(r){ setTimeout(r, ms); })]); }

  // Every device key of these people. Locking uses recently-used devices only; checking a sender uses all.
  function loadKeys(ids){
    ids = (ids || []).filter(function(id, i){ return id && ids.indexOf(id) === i; });
    if (!E.sb || !ids.length) return Promise.resolve();
    return E.sb.from('friend_calendar_device_keys').select('user_id,device_id,public_key,last_seen').in('user_id', ids.slice(0, 300)).then(function(r){
      if (r.error) { if (missingTable(r.error, 'friend_calendar_device_keys')) E.tableOk = false; return; }
      E.tableOk = true;
      var cut = new Date(Date.now() - ACTIVE_DAYS * 86400000).toISOString(), by = {}, all = {};
      (r.data || []).forEach(function(k){
        (all[k.user_id] = all[k.user_id] || []).push(k.public_key);
        if ((k.last_seen || '') >= cut) (by[k.user_id] = by[k.user_id] || []).push(k);
      });
      ids.forEach(function(id){
        E.allKeys[id] = all[id] || [];
        E.keys[id] = (by[id] || []).sort(function(a, b){ return a.last_seen < b.last_seen ? 1 : -1; }).slice(0, MAX_DEVICES);
      });
    });
  }
  function waitingOn(memberIds){ return memberIds.filter(function(id){ return !(E.keys[id] || []).length; }); }
  function canLock(memberIds){ return E.state === 'ready' && E.tableOk === true && !waitingOn(memberIds).length; }

  function encrypt(text, memberIds){
    var msgKey = sodium.crypto_secretbox_keygen(), n = sodium.randombytes_buf(sodium.crypto_secretbox_NONCEBYTES), keys = {};
    memberIds.forEach(function(uid){
      (E.keys[uid] || []).forEach(function(d){
        var kn = sodium.randombytes_buf(sodium.crypto_box_NONCEBYTES);
        keys[uid + ':' + d.device_id] = { n:b64(kn), k:b64(sodium.crypto_box_easy(msgKey, kn, unb64(d.public_key), E.kp.privateKey)) };
      });
    });
    var mine = E.uid + ':' + E.deviceId;   // always this device too, even if its listing hasn't come back yet
    if (!keys[mine]) { var on = sodium.randombytes_buf(sodium.crypto_box_NONCEBYTES); keys[mine] = { n:b64(on), k:b64(sodium.crypto_box_easy(msgKey, on, E.kp.publicKey, E.kp.privateKey)) }; }
    return { cipher:JSON.stringify({ n:b64(n), c:b64(sodium.crypto_secretbox_easy(sodium.from_string(text), n, msgKey)) }), keys:keys, sender_key:E.pub };
  }
  function myPubs(){ return [E.pub].concat(E.extra.map(function(x){ return x.pub; })); }
  // The words, or null if they can't be worked out YET (library loading, or the sender's new device not looked up).
  // Returns NO_COPY when no device of mine was given a copy.
  function decrypt(row){
    if (E.state === 'failed') return '🔒 Can’t unlock messages on this device';
    if (E.state !== 'ready') return null;
    var slots = [{ id:E.deviceId, priv:E.kp.privateKey }].concat(E.extra.map(function(x){ return { id:x.deviceId, priv:x.priv }; }));
    var env = null, priv = null;
    for (var i = 0; i < slots.length && !env; i++) { var e = row.keys && row.keys[E.uid + ':' + slots[i].id]; if (e) { env = e; priv = slots[i].priv; } }
    if (!env) return NO_COPY;
    // The sending device has to be one of the sender's own listed devices, or anyone could pose as them.
    var known = E.allKeys[row.from_user_id];
    var selfSent = row.from_user_id === E.uid && myPubs().indexOf(row.sender_key) !== -1;
    if (!selfSent && (!known || known.indexOf(row.sender_key) === -1)) return null;
    try {
      var msgKey = sodium.crypto_box_open_easy(unb64(env.k), unb64(env.n), unb64(row.sender_key), priv);
      var c = JSON.parse(row.cipher);
      return sodium.to_string(sodium.crypto_secretbox_open_easy(unb64(c.c), unb64(c.n), msgKey));
    } catch (er) { return FAILED; }
  }

  // The unlock key of ONE message, for reporting it (the person chose to share it). Same checks as decrypt();
  // base64 ORIGINAL. Never used for any other message.
  function messageKey(row){
    if (E.state !== 'ready' || !row || !row.cipher) return null;
    var slots = [{ id:E.deviceId, priv:E.kp.privateKey }].concat(E.extra.map(function(x){ return { id:x.deviceId, priv:x.priv }; }));
    var env = null, priv = null;
    for (var i = 0; i < slots.length && !env; i++) { var e = row.keys && row.keys[E.uid + ':' + slots[i].id]; if (e) { env = e; priv = slots[i].priv; } }
    if (!env) return null;
    var known = E.allKeys[row.from_user_id];
    if (!known || known.indexOf(row.sender_key) === -1) return null;
    try { return b64(sodium.crypto_box_open_easy(unb64(env.k), unb64(env.n), unb64(row.sender_key), priv)); } catch (er) { return null; }
  }

  // ---- Link this device: move keys between apps on your own phones, locked with a one-time code ----
  var CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';   // no 0/O, 1/I/L
  function newCode(){
    var b = new Uint8Array(10), out = ''; crypto.getRandomValues(b);
    for (var i = 0; i < 10; i++) out += CODE_CHARS[b[i] % CODE_CHARS.length];   // 31^10 ≈ 2^49
    return out;
  }
  function cleanCode(c){ return String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }
  // Slow on purpose (PBKDF2, 600k rounds): the code is all that protects the parked key.
  function deriveFromCode(code, uid){
    var enc = new TextEncoder();
    return crypto.subtle.importKey('raw', enc.encode(cleanCode(code)), 'PBKDF2', false, ['deriveBits'])
      .then(function(k){ return crypto.subtle.deriveBits({ name:'PBKDF2', hash:'SHA-256', salt:enc.encode('actionsync-key-link:' + uid), iterations:600000 }, k, 320); })
      .then(function(bits){
        var a = new Uint8Array(bits), hex = '';
        for (var i = 32; i < 40; i++) hex += ('0' + a[i].toString(16)).slice(-2);
        return { key:a.slice(0, 32), lookup:hex };
      });
  }
  function exportRecs(){
    return readRecs(E.uid).then(function(r){ return (r.main ? [r.main] : []).concat(r.more); });
  }
  // Park this device's keys for 15 minutes; resolves the code to type on the other app.
  function sendKeys(){
    if (E.state !== 'ready') return Promise.reject(new Error('Encryption isn’t ready on this device yet'));
    var code = newCode();
    return Promise.all([exportRecs(), deriveFromCode(code, E.uid)]).then(function(r){
      var n = sodium.randombytes_buf(sodium.crypto_secretbox_NONCEBYTES);
      var blob = JSON.stringify({ n:b64(n), c:b64(sodium.crypto_secretbox_easy(sodium.from_string(JSON.stringify(r[0])), n, r[1].key)) });
      return E.sb.from('as_key_drop').insert({ user_id:E.uid, lookup:r[1].lookup, blob:blob }).then(function(x){
        if (x.error) throw new Error(missingTable(x.error, 'as_key_drop') ? 'Needs the database update first (section 115).' : x.error.message);
        return code;
      });
    });
  }
  // Pick up keys parked by your other app with its code; they open older messages here from now on.
  function receiveKeys(code){
    if (E.state !== 'ready') return Promise.reject(new Error('Encryption isn’t ready on this device yet'));
    if (cleanCode(code).length !== 10) return Promise.reject(new Error('The code is 10 letters and numbers'));
    return deriveFromCode(code, E.uid).then(function(d){
      return E.sb.from('as_key_drop').select('id,blob').eq('lookup', d.lookup).limit(1).then(function(x){
        if (x.error) throw new Error(x.error.message);
        var row = (x.data || [])[0];
        if (!row) throw new Error('No key waiting for that code. Check it, or make a new one (they last 15 minutes).');
        var recs;
        try { var b = JSON.parse(row.blob); recs = JSON.parse(sodium.to_string(sodium.crypto_secretbox_open_easy(unb64(b.c), unb64(b.n), d.key))); }
        catch (e) { throw new Error('That code didn’t unlock it.'); }
        E.sb.from('as_key_drop').delete().eq('id', row.id).then(function(){});
        return addRecs(recs.filter(goodRec));
      });
    });
  }
  function addRecs(recs){
    return readRecs(E.uid).then(function(r){
      var have = {}; if (r.main) have[r.main.deviceId] = 1; r.more.forEach(function(x){ have[x.deviceId] = 1; });
      var add = recs.filter(function(x){ return !have[x.deviceId]; });
      if (!add.length) return 0;
      var more = r.more.concat(add);
      return idb('readwrite', function(st){ return st.put(more, 'more_' + E.uid); }).then(function(){ useRecs(r.main, more); return add.length; });
    });
  }

  // Keeps this device on the "recently used" list (devices unseen for 90 days stop getting new messages)
  // without loading the crypto library. For apps that show chat badges but don't open chats themselves.
  function touchDevice(sb, uid){
    if (!sb || !uid || !window.indexedDB) return Promise.resolve(false);
    return idb('readonly', function(st){ return st.get('id_' + uid); }).then(function(rec){
      if (!goodRec(rec)) return false;
      return sb.from('friend_calendar_device_keys').upsert({ user_id:uid, device_id:rec.deviceId, public_key:rec.publicKey, last_seen:new Date().toISOString() }, { onConflict:'user_id,device_id' })
        .then(function(r){ return !r.error; });
    }).catch(function(){ return false; });
  }
  // How many unread messages you have across all chats (no decrypting needed).
  function unreadCount(sb, uid){
    if (!sb || !uid) return Promise.resolve(0);
    return sb.from('friend_calendar_threads').select('id').filter('member_ids', 'cs', JSON.stringify([uid])).then(function(tr){
      var ids = (tr.data || []).map(function(t){ return t.id; });
      if (!ids.length) return 0;
      return Promise.all([
        sb.from('friend_calendar_thread_state').select('thread_id,read_until,muted,cleared_at').eq('user_id', uid).in('thread_id', ids),
        sb.from('friend_calendar_messages').select('thread_id,from_user_id,created_at,sys').in('thread_id', ids).neq('from_user_id', uid).gt('created_at', new Date(Date.now() - 60 * 86400000).toISOString())
      ]).then(function(r){
        var st = {}; (r[0].data || []).forEach(function(s){ st[s.thread_id] = s; });
        return (r[1].data || []).filter(function(m){
          var s = st[m.thread_id];
          return !m.sys && (!s || !s.muted) && m.created_at > ((s && s.read_until) || '') && (!s || !s.cleared_at || m.created_at > s.cleared_at);
        }).length;
      });
    }).catch(function(){ return 0; });
  }

  return {
    NO_COPY:NO_COPY, FAILED:FAILED,
    init:init, settled:settled, loadKeys:loadKeys, waitingOn:waitingOn, canLock:canLock,
    encrypt:encrypt, decrypt:decrypt, messageKey:messageKey, sendKeys:sendKeys, receiveKeys:receiveKeys, addRecs:addRecs, exportRecs:exportRecs,
    touchDevice:touchDevice, unreadCount:unreadCount, missingTable:missingTable,
    get state(){ return E.state; }, get tableOk(){ return E.tableOk; }, get fresh(){ return E.fresh; }, get bridged(){ return E.bridged; },
    get linked(){ return E.extra.length; }, get uid(){ return E.uid; },
    _idb:idb
  };
})();
