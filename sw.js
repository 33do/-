/* 스포츠 분석 & 예측 노트 — 기본 오프라인 캐시 서비스 워커
   정적 파일(HTML·매니페스트·아이콘·엠블럼·선수 사진)을 캐시해 두었다가 네트워크가 없어도 보여 줍니다.
   광고(AdSense) 같은 외부 도메인 요청은 가로채지 않습니다. */
const CACHE_NAME = 'sports-note-v29';
const CORE_ASSETS = [
  './',
  './index.html',
  './privacy.html',
  './terms.html',
  './contact.html',
  './manifest.json',
  './data.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './emblems/asan-woori-bank.png',
  './emblems/changwon-lg-sakers.png',
  './emblems/cheongju-kb-stars.png',
  './emblems/everton.svg',
  './emblems/gs-caltex-kixx.svg',
  './emblems/korean-air-jumbos.svg',
  './emblems/leeds-united.svg',
  './emblems/res-arsenal.svg',
  './emblems/res-aston-villa.svg',
  './emblems/res-bournemouth.svg',
  './emblems/res-brentford.svg',
  './emblems/res-chelsea.svg',
  './emblems/res-coventry.svg',
  './emblems/res-crystal-palace.svg',
  './emblems/res-fulham.svg',
  './emblems/res-hyundai-capital.svg',
  './emblems/res-hyundai-eandc.svg',
  './emblems/res-ipswich.svg',
  './emblems/res-jungkwanjang.svg',
  './emblems/res-kepco-expressway.svg',
  './emblems/res-kt.svg',
  './emblems/res-liverpool.svg',
  './emblems/res-man-utd.svg',
  './emblems/res-newcastle.svg',
  './emblems/res-nottingham.svg',
  './emblems/res-samsung.svg',
  './emblems/res-sono.svg',
  './emblems/res-sunderland.svg',
  './emblems/res-woricard.svg',
  './emblems/samsung-bluefangs.svg',
  './emblems/seoul-sk-knights.png',
  './emblems/soop-supers.svg',
  './emblems/ulsan-hyundai-mobis.png',
  './emblems/wonju-db-promy.png',
  './players/albano.webp',
  './players/audriana.webp',
  './players/avatar-barry.svg',
  './players/bezley.webp',
  './players/calvert-lewin.jpg',
  './players/choi-gaeun.webp',
  './players/choi-junhyeok.webp',
  './players/ha-hyejin.webp',
  './players/han-dahye.webp',
  './players/han-seonsu.webp',
  './players/han-sujin.webp',
  './players/hoki.webp',
  './players/jeong-hanyong.webp',
  './players/jeong-jiseok.webp',
  './players/jo-jaeyeong.webp',
  './players/kang-seungil.webp',
  './players/ketrzynski.webp',
  './players/kim-danbi.webp',
  './players/kim-jiwon.webp',
  './players/kim-junwoo.webp',
  './players/kim-minjae.webp',
  './players/ko-yerim.webp',
  './players/kwon-minji.webp',
  './players/lee-sangwook.webp',
  './players/lee-woojin.webp',
  './players/marey.webp',
  './players/oh-seyeon.webp',
  './players/park-chanwoong.webp',
  './players/park-eunseo.webp',
  './players/park-jisu.webp',
  './players/park-subin.webp',
  './players/silva.webp',
  './players/song-myeonggeun.webp',
  './players/thanacha.webp',
  './players/wang-bin.webp',
  './players/warney.webp',
  './players/xue.webp',
  './players/yoo-gwangwoo.webp'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(CORE_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  /* v28: 실시간 스코어(Cloudflare Worker · sports-scores.l990young7.workers.dev)처럼 외부 도메인 요청은
     캐시하지 않고 항상 네트워크로 직통 통과 — 오프라인이면 실패를 돌려주고 앱은 조용히 무시한다. */
  if (url.origin !== self.location.origin) return;

  /* 페이지 이동: 네트워크 우선, 실패하면 캐시된 index.html */
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
          return res;
        })
        .catch(() => caches.match(req).then((hit) => hit || caches.match('./index.html')))
    );
    return;
  }

  /* data.json(경기·배당·결과 데이터): 항상 네트워크 우선(network-first) — 최신 데이터를 받고,
     실패(오프라인)할 때만 캐시된 data.json으로 대체한다. */
  if (url.pathname.endsWith('/data.json')) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('./data.json', copy));
          }
          return res;
        })
        .catch(() => caches.match('./data.json', { ignoreSearch: true })
          .then((hit) => hit || new Response('{"error":"offline"}', { status: 503, headers: { 'Content-Type': 'application/json' } })))
    );
    return;
  }

  /* 이미지·매니페스트 등 정적 자산: 캐시 우선, 없으면 네트워크에서 받아 캐시 */
  event.respondWith(
    caches.match(req).then((hit) => {
      if (hit) return hit;
      return fetch(req).then((res) => {
        if (res && res.ok && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
        }
        return res;
      });
    })
  );
});
