importScripts("https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.sw.js");

/* ---------- 홈 화면 앱 아이콘 미확인 알림 배지 + 앱 안 갱신 요약 (v11) ----------
   - iOS WebKit/Safari 표준인 navigator.setAppBadge(count)를 먼저 쓰고, 없을 때만 registration.setAppBadge로 폴백합니다.
   - v11: setAppBadge가 돌려주는 Promise를 applyAppBadge가 그대로 반환하고, bumpUnreadBadge가 그 Promise를
     포함한 작업을 반환해 push의 event.waitUntil이 배지 IPC가 끝날 때까지 기다립니다(iOS가 워커를 먼저 잠그지 않도록).
   - 알림이 도착할 때마다 미확인 개수를 IndexedDB(`sports-note-badge` > `meta` > `unread`)에 1 더해 저장하고,
     최근 알림 요약을 `meta` > `lastUpdates`(최신순, 최대 10건)에 저장해 index.html이 앱 안 `!` 표시에 씁니다.
   - 열려 있는 창에는 { type: 'sports-note-push', update: summary } 메시지를 보냅니다.
   - 새 워커가 곧바로 활성화되도록 install에서 skipWaiting, activate에서 clients.claim을 호출합니다.
   - 모든 오류는 조용히 무시해 이 SDK의 알림 표시를 절대 방해하지 않습니다(이벤트 기본 동작을 막지 않음). */
(function () {
  var BADGE_DB_NAME = 'sports-note-badge';
  var BADGE_STORE_NAME = 'meta';
  var BADGE_UNREAD_KEY = 'unread';
  var BADGE_LAST_UPDATES_KEY = 'lastUpdates';
  var BADGE_MAX_UPDATES = 10;
  var BADGE_TIMEOUT_MS = 1500;

  try {
    self.addEventListener('install', function () {
      try {
        if (typeof self.skipWaiting === 'function') self.skipWaiting();
      } catch (e) {}
    });
  } catch (e) {}

  try {
    self.addEventListener('activate', function (event) {
      try {
        var p = null;
        if (self.clients && typeof self.clients.claim === 'function') p = self.clients.claim();
        if (p && typeof p.then === 'function' && event && typeof event.waitUntil === 'function') {
          event.waitUntil(Promise.resolve(p).catch(function () {}));
        }
      } catch (e) {}
    });
  } catch (e) {}

  function openBadgeDb() {
    return new Promise(function (resolve, reject) {
      try {
        if (typeof indexedDB === 'undefined' || !indexedDB) {
          reject(new Error('indexedDB unavailable'));
          return;
        }
        var req = indexedDB.open(BADGE_DB_NAME, 1);
        req.onupgradeneeded = function () {
          try {
            var db = req.result;
            if (db && !db.objectStoreNames.contains(BADGE_STORE_NAME)) {
              db.createObjectStore(BADGE_STORE_NAME);
            }
          } catch (e) {}
        };
        req.onsuccess = function () { resolve(req.result); };
        req.onerror = function () { reject(req.error || new Error('open failed')); };
        req.onblocked = function () { reject(new Error('open blocked')); };
      } catch (e) {
        reject(e);
      }
    });
  }

  function readMeta(db, key, fallback) {
    return new Promise(function (resolve) {
      try {
        var tx = db.transaction(BADGE_STORE_NAME, 'readonly');
        var req = tx.objectStore(BADGE_STORE_NAME).get(key);
        req.onsuccess = function () {
          var v = req.result;
          resolve(v === undefined || v === null ? fallback : v);
        };
        req.onerror = function () { resolve(fallback); };
      } catch (e) {
        resolve(fallback);
      }
    });
  }

  function writeMeta(db, key, value) {
    return new Promise(function (resolve) {
      try {
        var tx = db.transaction(BADGE_STORE_NAME, 'readwrite');
        tx.objectStore(BADGE_STORE_NAME).put(value, key);
        tx.oncomplete = function () { resolve(true); };
        tx.onerror = function () { resolve(false); };
        tx.onabort = function () { resolve(false); };
      } catch (e) {
        resolve(false);
      }
    });
  }

  /* WebKit 표준: navigator.setAppBadge 먼저 → 없을 때만 registration.setAppBadge 폴백
     v11: setAppBadge의 Promise를 그대로 반환해 호출한 쪽(event.waitUntil)이 완료까지 기다린다. */
  function applyAppBadge(count) {
    try {
      var n = (typeof count === 'number' && isFinite(count) && count > 0) ? Math.floor(count) : 0;
      var p = null;
      if (self.navigator && typeof self.navigator.setAppBadge === 'function') {
        p = self.navigator.setAppBadge(n);
      } else if (self.registration && typeof self.registration.setAppBadge === 'function') {
        p = self.registration.setAppBadge(n);
      }
      return Promise.resolve(p).catch(function () {});
    } catch (e) {
      return Promise.resolve();
    }
  }

  function cleanText(v, max) {
    if (typeof v !== 'string') return '';
    var s = v.replace(/[\r\n\t]+/g, ' ').trim();
    return s.length > max ? s.slice(0, max) : s;
  }

  function cleanIdList(v) {
    if (!Array.isArray(v)) return null;
    var out = [];
    for (var i = 0; i < v.length && out.length < 10; i++) {
      if (typeof v[i] !== 'string') continue;
      var s = cleanText(v[i], 80);
      if (s && out.indexOf(s) < 0) out.push(s);
    }
    return out;
  }

  /* 푸시 payload를 안전하게 읽어 작은 요약 객체로 만든다. 실패해도 빈 요약으로 계속 진행. */
  function parsePushSummary(event) {
    var summary = { title: '', body: '', url: '', at: Date.now() };
    try {
      var data = event && event.data;
      if (!data) return summary;
      var payload = null;
      try {
        if (typeof data.json === 'function') payload = data.json();
      } catch (e) { payload = null; }
      if (!payload && typeof data.text === 'function') {
        try { payload = JSON.parse(data.text()); } catch (e2) { payload = null; }
      }
      if (!payload || typeof payload !== 'object') return summary;
      summary.title = cleanText(payload.title || payload.heading, 120);
      summary.body = cleanText(payload.body || payload.contents || payload.message, 240);
      summary.url = cleanText(payload.url || payload.launch_url || (payload.additionalData && payload.additionalData.url), 500);
      var hints = null;
      try {
        if (payload.custom && payload.custom.a) hints = payload.custom.a;
        else if (payload.data) hints = payload.data;
        else if (payload.additionalData) hints = payload.additionalData;
        if (typeof hints === 'string') {
          try { hints = JSON.parse(hints); } catch (e3) { hints = null; }
        }
      } catch (e4) { hints = null; }
      if (hints && typeof hints === 'object') {
        var tabs = cleanIdList(hints.tabs);
        var matchIds = cleanIdList(hints.matchIds);
        if (tabs && tabs.length) summary.tabs = tabs;
        if (matchIds && matchIds.length) summary.matchIds = matchIds;
        if (!summary.url) summary.url = cleanText(hints.url, 500);
      }
    } catch (e) {}
    return summary;
  }

  function appendLastUpdate(db, summary) {
    return readMeta(db, BADGE_LAST_UPDATES_KEY, []).then(function (prev) {
      var list = Array.isArray(prev) ? prev.slice() : [];
      list.unshift(summary);
      if (list.length > BADGE_MAX_UPDATES) list.length = BADGE_MAX_UPDATES;
      return writeMeta(db, BADGE_LAST_UPDATES_KEY, list);
    });
  }

  function bumpUnreadBadge(summary) {
    var applied = false;
    var timer = null;
    var appliedPromise = null;
    function applyOnce(n) {
      if (applied) return appliedPromise || Promise.resolve();
      applied = true;
      try { if (timer !== null && typeof clearTimeout === 'function') clearTimeout(timer); } catch (e) {}
      appliedPromise = applyAppBadge(n);
      return appliedPromise;
    }
    var fallback = new Promise(function (resolve) {
      try {
        /* IndexedDB가 늦거나 실패해도 배지가 비지 않도록 잠시 뒤 최소 1을 보장하고,
           setAppBadge의 Promise가 끝난 뒤에 waitUntil이 완료되게 한다. */
        timer = setTimeout(function () {
          applyOnce(1).then(function () { resolve(1); }, function () { resolve(1); });
        }, BADGE_TIMEOUT_MS);
      } catch (e) { timer = null; }
    });
    var dbWork = openBadgeDb().then(function (db) {
      return readMeta(db, BADGE_UNREAD_KEY, 0).then(function (raw) {
        var current = (typeof raw === 'number' && isFinite(raw) && raw > 0) ? Math.floor(raw) : 0;
        var next = current + 1;
        return writeMeta(db, BADGE_UNREAD_KEY, next).then(function () {
          return appendLastUpdate(db, summary).then(function () { return true; }, function () { return true; });
        }).then(function () {
          try { db.close(); } catch (e) {}
          return applyOnce(next).then(function () { return next; });
        });
      }, function () {
        try { db.close(); } catch (e) {}
        return applyOnce(1).then(function () { return 1; });
      });
    }).catch(function () {
      return applyOnce(1).then(function () { return 1; });
    });
    return Promise.race([dbWork, fallback]);
  }

  function notifyClients(summary) {
    try {
      if (!self.clients || typeof self.clients.matchAll !== 'function') return Promise.resolve(0);
      return Promise.resolve(self.clients.matchAll({ type: 'window', includeUncontrolled: true })).then(function (list) {
        var sent = 0;
        try {
          (list || []).forEach(function (client) {
            try {
              if (client && typeof client.postMessage === 'function') {
                client.postMessage({ type: 'sports-note-push', update: summary });
                sent++;
              }
            } catch (e) {}
          });
        } catch (e) {}
        return sent;
      }).catch(function () { return 0; });
    } catch (e) {
      return Promise.resolve(0);
    }
  }

  function handlePush(event) {
    var summary = parsePushSummary(event);
    var badgeWork = bumpUnreadBadge(summary);
    var clientWork = notifyClients(summary);
    return Promise.all([badgeWork, clientWork]);
  }

  try {
    self.addEventListener('push', function (event) {
      try {
        var work = handlePush(event);
        if (event && typeof event.waitUntil === 'function') {
          event.waitUntil(work);
        }
      } catch (e) {}
    });
  } catch (e) {}
})();
