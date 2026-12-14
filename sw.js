// 서비스 워커: 앱 화면 파일을 폰에 저장해 두어 신호가 없는 곳에서도 앱이 열리게 한다.
// 서버 통신(Apps Script, 날씨)은 건드리지 않는다. 등록할 때 붙인 ?v=번호가 바뀌면 이 파일이 새로 설치되고 옛 저장분은 지워진다.
const V = new URL(self.location.href).searchParams.get('v') || '0';
const CACHE = `shell-${V}`;
const NET_WAIT_MS = 3000;   // 화면 파일(index.html)을 이만큼 기다려도 안 오면 폰에 저장해 둔 것으로 연다
// 핵심 파일: 앱이 열리는 데 꼭 필요하다(index.html이 부르고 app.js가 바로 쓰는 것). 하나라도 못 받으면 설치를 멈춘다 → 옛 화면이 그대로 남는다.
const CORE = [
  './', 'index.html',
  `style.css?v=${V}`, `theme.css?v=${V}`, `brand.css?v=${V}`, `config.js?v=${V}`, `rust-core.js?v=${V}`, `weather.js?v=${V}`, `entries.js?v=${V}`, `push.js?v=${V}`,
  `outbox.js?v=${V}`, `sitesort.js?v=${V}`, `settle.js?v=${V}`, `drawing.js?v=${V}`, `phonecopy.js?v=${V}`, `pinhistory.js?v=${V}`, `perf.js?v=${V}`, `busy.js?v=${V}`,
  `gps.js?v=${V}`, `gallery.js?v=${V}`, `camera.js?v=${V}`, `app.js?v=${V}`,
];
// 나머지: 못 받아도 설치는 진행한다(파일 하나 때문에 전원이 옛 화면에 묶이지 않게). 안 받아진 것은 처음 쓸 때 받아 저장한다(아래 fetch).
// 앱이 이 파일들 없이도 열리게 만들어져 있다(app.js가 typeof 로 확인). 목록은 tests/sw-shell.test.js 가 index.html 과 맞는지 검사한다
const LATER = [
  'logo.png', 'mark.png', 'manifest.json',
  `search.js?v=${V}`, `errlog.js?v=${V}`, `pdf-worker.js?v=${V}`, `cad-engine.js?v=${V}`, `cad.js?v=${V}`, `cadfiles.js?v=${V}`, `cad-worker.js?v=${V}`,
  `ocr-kit.js?v=${V}`, `schedule-parse.js?v=${V}`, `schedule.js?v=${V}`, `card-enhance.js?v=${V}`, `card-crop.js?v=${V}`, `card-detect.js?v=${V}`, `card-live.js?v=${V}`, `card-live-worker.js?v=${V}`, `contacts.js?v=${V}`,
  `voice.js?v=${V}`, `nearby.js?v=${V}`, `route.js?v=${V}`,
];
const SHELL = [...CORE, ...LATER];

// 설치할 때는 브라우저 캐시를 거치지 않고 새로 받는다: 묵은 index.html이 옛 ?v= 파일을 가리키면 오프라인에서 앱이 열리지 않는다
// cache.add 는 404 같은 실패 응답이면 거절한다. 핵심은 하나라도 거절되면 설치 실패, 나머지는 결과를 기다리되 실패는 넘어간다
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => {
        const add = (u) => cache.add(new Request(u, { cache: 'reload' }));
        return Promise.all(CORE.map(add)).then(() => Promise.allSettled(LATER.map(add)));
      })
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;

  // vendor/(pdf.js 등 큰 라이브러리)는 SHELL에 넣지 않는다: 설치 때 다 받으면 첫 설치가 무거워진다.
  // ?v= 가 붙은 파일은 번호가 바뀌면 주소가 달라지므로 저장분을 먼저 쓴다. 설치 때 못 받은 LATER 파일도 여기서 처음 쓸 때 받는다.
  // 둘 다 저장분이 없으면 받아서 저장해 두고(지연 캐시), 그 뒤로는 저장분을 먼저 쓴다
  if (url.pathname.includes('/vendor/') || url.searchParams.has('v')) {
    const got = caches.match(req).then((hit) => (hit ? { res: hit, fresh: false } : fetch(req).then((res) => ({ res, fresh: true }))));
    event.waitUntil(got.then(({ res, fresh }) => {
      if (!fresh || !res.ok || res.headers.get('X-Offline-Copy')) return undefined;   // 앱(APK)이 대신 준 사본은 저장하지 않는다(아래 index.html과 같은 이유)
      const copy = res.clone();   // 화면이 본문을 읽기 전에 복사해 둔다
      return caches.open(CACHE).then((cache) => cache.put(req, copy));
    }).catch(() => {}));
    event.respondWith(got.then(({ res }) => res));
    return;
  }
  // 나머지(index.html, 로고 등)는 인터넷이 되면 항상 최신을 받고, 안 되면 저장분을 쓴다.
  // 신호가 약해 NET_WAIT_MS 안에 안 오면 저장분으로 먼저 열고(지하 현장에서 하얀 화면으로 오래 멈추지 않게), 받는 것은 뒤에서 마저 받아 다음에 쓴다
  // (주소 문자열로 다시 요청: 화면 이동(navigate) 요청 객체에 옵션을 얹으면 일부 브라우저가 예외를 던진다)
  // 저장분으로 연 경우에는 늦게 온 새 index.html을 저장하지 않는다: 새 index.html은 이 저장 묶음에 없는 새 ?v= 파일을 가리켜서,
  // 그 뒤 신호 없이 열면 하얀 화면이 된다. 다음에 신호가 좋을 때 새로 받아 서비스 워커째 바뀐다
  const net = fetch(req.url, { cache: 'no-cache' });
  net.catch(() => {});   // 저장분으로 이미 열었으면 실패해도 알릴 곳이 없다
  const late = new Promise((resolve) => setTimeout(() => resolve(null), NET_WAIT_MS));
  // 신호가 없으면 APK 가 앱 안 옛 사본(X-Offline-Copy, APK 만든 때의 화면)으로 바로 답한다. 그걸 띄우면 옛 판(예: 80판)이 열리므로
  // 그때는 이 폰에 저장해 둔 최신 화면을 먼저 쓴다(2026-11-17 가상 폰 시험에서 발견). 저장분이 없을 때만 옛 사본을 쓴다
  const shown = Promise.race([net, late]).then((res) => (res && !res.headers.get('X-Offline-Copy')
    ? { res, fresh: true }
    : caches.match(req).then((hit) => (hit ? { res: hit, fresh: false } : (res ? { res, fresh: true } : net.then((r) => ({ res: r, fresh: true })))))));   // 저장분이 없으면 끝까지 기다린다
  event.waitUntil(shown.then(({ res, fresh }) => {
    if (!fresh || !res.ok || res.headers.get('X-Offline-Copy')) return undefined;   // 신호가 없어 앱(APK)이 대신 준 옛 사본은 저장하지 않는다
    const copy = res.clone();   // 화면이 본문을 읽기 전에 복사해 둔다
    return caches.open(CACHE).then((cache) => cache.put(req, copy));
  }).catch(() => {}));
  event.respondWith(
    shown.then(({ res }) => res)
      .catch(() => caches.match(req).then((hit) => hit || caches.match('index.html'))),
  );
});
