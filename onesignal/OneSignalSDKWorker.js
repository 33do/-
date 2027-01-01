importScripts("https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.sw.js");

/* ---------- 홈 화면 앱 아이콘 미확인 알림 배지 (Badging API) ----------
   알림이 도착할 때마다 미확인 개수를 IndexedDB(`sports-note-badge` > `meta` > `unread`)에 1 더해 저장하고,
   지원하는 기기에서는 앱 아이콘 배지 숫자를 갱신합니다.
   IndexedDB는 출처(https://33do.github.io) 단위로 공유되므로 index.html에서도 같은 값을 읽어 0으로 되돌립니다.
   모든 오류는 조용히 무시해 OneSignal의 알림 표시를 절대 방해하지 않습니다. */
(function () {
  var BADGE_DB_NAME = 'sports-note-badge';
  var BADGE_STORE_NAME = 'meta';
  var BADGE_UNREAD_KEY = 'unread';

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

  function readUnread(db) {
    return new Promise(function (resolve) {
      try {
        var tx = db.transaction(BADGE_STORE_NAME, 'readonly');
        var req = tx.objectStore(BADGE_STORE_NAME).get(BADGE_UNREAD_KEY);
        req.onsuccess = function () {
          var v = req.result;
          resolve((typeof v === 'number' && isFinite(v) && v > 0) ? Math.floor(v) : 0);
        };
        req.onerror = function () { resolve(0); };
      } catch (e) {
        resolve(0);
      }
    });
  }

  function writeUnread(db, value) {
    return new Promise(function (resolve) {
      try {
        var tx = db.transaction(BADGE_STORE_NAME, 'readwrite');
        tx.objectStore(BADGE_STORE_NAME).put(value, BADGE_UNREAD_KEY);
        tx.oncomplete = function () { resolve(true); };
        tx.onerror = function () { resolve(false); };
        tx.onabort = function () { resolve(false); };
      } catch (e) {
        resolve(false);
      }
    });
  }

  function applyAppBadge(count) {
    try {
      var n = (typeof count === 'number' && isFinite(count) && count > 0) ? Math.floor(count) : 0;
      var p = null;
      if (self.registration && typeof self.registration.setAppBadge === 'function') {
        p = self.registration.setAppBadge(n);
      } else if (self.navigator && typeof self.navigator.setAppBadge === 'function') {
        p = self.navigator.setAppBadge(n);
      }
      if (p && typeof p.catch === 'function') p.catch(function () {});
    } catch (e) {}
  }

  function bumpUnreadBadge() {
    return openBadgeDb().then(function (db) {
      return readUnread(db).then(function (current) {
        var next = current + 1;
        return writeUnread(db, next).then(function () {
          try { db.close(); } catch (e) {}
          applyAppBadge(next);
        });
      });
    }).catch(function () {});
  }

  try {
    self.addEventListener('push', function (event) {
      try {
        if (event && typeof event.waitUntil === 'function') {
          event.waitUntil(bumpUnreadBadge());
        } else {
          bumpUnreadBadge();
        }
      } catch (e) {}
    });
  } catch (e) {}
})();
