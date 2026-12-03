'use strict';
// [주변] 탭(2026-12-03): 현장에서 500m 안 주차장을 2D 지도와 목록으로 보여 준다. 폰(web)과 PC(pc-app-rs/ui) 공용 — 두 곳 파일이 같아야 한다.
// 판단(반경 거르기·현장 이름 → 주소 짐작)은 Rust(nearby.rs): 폰은 wasm(RustCore), PC 는 Tauri 명령. 여기는 지도·목록·입출력만.
// 현장 좌표: PC 는 인접 건물과 같은 Rust site_point, 폰은 VWorld 주소 검색(JSONP — VWorld 가 CORS 를 안 열어 둠). 키는 중계 서버(/bldg vkey)가 접속 코드를 보고 준다.
// 주차장 자료: ① 카카오 장소 검색(중계 서버 /bldg kind=parking, 민영까지 위치·이름) ② parking.json(전국주차장정보표준데이터 + 서울시 공영주차장, 반기 갱신, 요금).
// 둘을 Rust pair 로 짝지어 요금을 붙인다. 길찾기는 카카오맵 도보 길찾기로 넘긴다.

const NEAR_RADIUS_M = 500;
const NEAR_ADDR_KEY = 'nearAddr:';
const NEAR_LEAFLET_JS = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
const NEAR_LEAFLET_JS_SRI = 'sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo=';
const NEAR_LEAFLET_CSS = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
const NEAR_LEAFLET_CSS_SRI = 'sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY=';
const NEAR_WAIT_MS = 15000;
// parking.json 한 줄의 칸 순서(만드는 프로그램 pc-app-rs/src/bin/parking_data.rs 와 같아야 한다)
const PK = { lat: 0, lng: 1, name: 2, se: 3, type: 4, addr: 5, fee: 6, basic: 7, add: 8, day: 9, hours: 10, spaces: 11, tel: 12, url: 13 };   // url 은 카카오 결과에만(화면에서 붙인다)
// michelin.json 한 줄의 칸 순서(pc-app-rs/src/bin/michelin_data.rs 와 같아야 한다)
const MK = { lat: 0, lng: 1, name: 2, star: 3, food: 4, addr: 5, tel: 6, url: 7, en: 8, green: 9 };
const NEAR_PAIR_M = 30;   // 카카오 주차장과 공공자료 주차장이 이 거리 안이면 같은 곳으로 보고 요금을 붙인다

const near = { map: null, layer: null, center: null, data: null, food: null, mode: 'park', seq: 0, vkey: '' };
const nearOnPc = () => !!window.pywebview?.api;
const nearSites = () => (typeof state === 'undefined' ? [] : state.sites || state.config?.sites || []);
const nearEl = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };

function nearMsg(text, isErr = false) {
  const p = $('nearMsg');
  p.textContent = text;
  p.classList.toggle('err-text', isErr);
}

let nearLeafletLoading = null;
function nearEnsureLeaflet() {
  if (window.L) return Promise.resolve();
  if (!document.querySelector(`link[href="${NEAR_LEAFLET_CSS}"]`)) {
    document.head.appendChild(Object.assign(document.createElement('link'), { rel: 'stylesheet', href: NEAR_LEAFLET_CSS, integrity: NEAR_LEAFLET_CSS_SRI, crossOrigin: 'anonymous' }));
  }
  nearLeafletLoading ??= new Promise((ok, fail) => {
    document.head.appendChild(Object.assign(document.createElement('script'), {
      src: NEAR_LEAFLET_JS, integrity: NEAR_LEAFLET_JS_SRI, crossOrigin: 'anonymous', onload: ok,
      onerror: () => { nearLeafletLoading = null; fail(new Error('지도 프로그램을 받지 못했습니다. 인터넷을 확인해 주세요.')); },
    }));
  });
  return nearLeafletLoading;
}

// ---------- 플랫폼별 입출력 ----------

async function nearVkey() {
  if (near.vkey) return near.vkey;
  if (typeof PUSH_URL === 'undefined' || !PUSH_URL) throw new Error('서버 주소가 없습니다.');
  const res = await fetch(PUSH_URL + '/bldg', { method: 'POST', body: JSON.stringify({ code: state.code, kind: 'vkey' }), signal: AbortSignal.timeout?.(NEAR_WAIT_MS) });
  const j = await res.json().catch(() => ({}));
  if (!j.ok) throw new Error(j.error === 'bad_code' ? '접속 코드가 맞지 않습니다.' : '지도 키를 받지 못했습니다. 잠시 후 다시 해 주세요.');
  near.vkey = j.data.key;
  return near.vkey;
}

// VWorld 는 브라우저 fetch 를 막아서(CORS 없음) JSONP 로 부른다. 응답 = VWorld getcoord JSON
function nearJsonp(url) {
  return new Promise((ok, fail) => {
    const cb = `nearCb${Date.now()}${Math.floor(Math.random() * 1e6)}`;
    const s = document.createElement('script');
    const done = () => { delete window[cb]; s.remove(); clearTimeout(t); };
    const t = setTimeout(() => { done(); fail(new Error('주소 검색이 응답하지 않습니다.')); }, NEAR_WAIT_MS);
    window[cb] = (v) => { done(); ok(v); };
    s.onerror = () => { done(); fail(new Error('주소 검색 서버에 닿지 못했습니다.')); };
    s.src = `${url}&callback=${cb}`;
    document.head.appendChild(s);
  });
}

async function nearGeocodePhone(address) {
  const key = await nearVkey();
  for (const type of ['parcel', 'road']) {
    const q = new URLSearchParams({ service: 'address', request: 'getcoord', version: '2.0', crs: 'epsg:4326', type, address, format: 'json', errorformat: 'json', key });
    const v = await nearJsonp(`https://api.vworld.kr/req/address?${q}`);
    const r = v?.response;
    if (r?.status === 'OK') return { lat: Number(r.result.point.y), lng: Number(r.result.point.x), address: r.refined?.text || address };
  }
  return null;
}

async function nearPoint(address) {
  if (nearOnPc()) {
    const res = await callBackend('site_point', address, state.code);
    if (!res?.ok) throw new Error(res?.message || '주소를 찾지 못했습니다.');
    return res;
  }
  const p = await nearGeocodePhone(address);
  if (!p) throw new Error('주소를 찾지 못했습니다. 지번까지 넣어 주세요. 예: 강남구 청담동 59');
  return p;
}

// pts = [[위도, 경도], ...] → 반경 안 [{ i, m }] 가까운 순(Rust)
async function nearFilter(c, pts, radius = NEAR_RADIUS_M) {
  if (nearOnPc()) {
    const r = await callBackend('near_filter', c.lat, c.lng, radius, pts.map((p) => `${p[0]},${p[1]}`).join('\n'));
    return r.map((s) => { const [i, m] = s.split(':'); return { i: Number(i), m: Number(m) }; });
  }
  const r = window.RustCore?.nearFilter(c.lat, c.lng, radius, pts);
  if (!r) throw new Error('계산 엔진을 준비하지 못했습니다. 앱을 닫았다 다시 열어 주세요.');
  return r;
}

// 카카오 주차장마다 짝 공공자료 순번(Rust nearby.rs pair)
async function nearPair(kakaoPts, publicPts) {
  if (nearOnPc()) {
    const enc = (pts) => pts.map((p) => `${p[0]},${p[1]}`).join('\n');
    return (await callBackend('near_pair', enc(kakaoPts), enc(publicPts), NEAR_PAIR_M)).map((s) => (s === '' ? null : Number(s)));
  }
  return window.RustCore?.nearPair(kakaoPts, publicPts, NEAR_PAIR_M) ?? kakaoPts.map(() => null);
}

// 카카오 장소 검색 '주차장'(중계 서버가 키를 붙인다). 못 받으면 null — 공공자료만 보여 준다
async function nearKakao(c) {
  try {
    if (nearOnPc()) {
      const res = await callBackend('kakao_parking', c.lat, c.lng, NEAR_RADIUS_M, state.code);
      return res?.ok ? res.data : null;
    }
    const res = await fetch(PUSH_URL + '/bldg', { method: 'POST', body: JSON.stringify({ code: state.code, kind: 'parking', lat: c.lat, lng: c.lng, radius: NEAR_RADIUS_M }), signal: AbortSignal.timeout?.(NEAR_WAIT_MS) });
    const j = await res.json().catch(() => ({}));
    return j.ok ? j.data : null;
  } catch {
    return null;
  }
}

async function nearGuess(site) {
  if (!site) return '';
  if (nearOnPc()) return callBackend('site_address_guess', site).catch(() => site);
  await window.RustCore?.ensure?.();
  return window.RustCore?.siteAddress?.(site) ?? site;
}

async function nearParking() {
  if (near.data) return near.data;
  const res = await fetch('parking.json', { cache: 'no-cache' });
  if (!res.ok) throw new Error('주차장 자료가 아직 없습니다.');
  near.data = await res.json();
  return near.data;
}

async function nearFood() {
  if (near.food) return near.food;
  const res = await fetch('michelin.json', { cache: 'no-cache' });
  if (!res.ok) throw new Error('맛집 자료가 아직 없습니다.');
  near.food = await res.json();
  return near.food;
}

// 블루리본·레드리본: 블루리본 사이트의 '내 주변' 지도로 넘긴다(목록을 모아 오지 않는다 — 블루리본 약관 제18조)
function nearBluerUrl(c) {
  const q = new URLSearchParams({ query: '', isAround: 'true', searchMode: 'map', zone2Lat: String(c.lat), zone2Lng: String(c.lng), distance: String(NEAR_RADIUS_M) });
  return `https://www.bluer.co.kr/search?${q}`;
}

// ---------- 화면 ----------

async function renderNearTab() {
  const sel = $('nearSite');
  if (!sel) return;
  const prev = sel.value || state.site || nearSites()[0] || '';
  sel.replaceChildren(...nearSites().map((s) => new Option(s, s)));
  if (nearSites().includes(prev)) sel.value = prev;
  await nearFillAddress();
  near.map?.invalidateSize();
}

async function nearFillAddress() {
  const site = $('nearSite').value;
  const saved = localStorage.getItem(NEAR_ADDR_KEY + site) ?? localStorage.getItem('bldgAddr:' + site);   // PC 인접 건물에서 고친 주소가 있으면 같이 쓴다
  const guess = saved ?? await nearGuess(site);
  if ($('nearSite').value === site) $('nearAddr').value = guess;
}

function nearMap(c) {
  if (!near.map) {
    const base = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' });
    const sat = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, attribution: 'Esri' });
    near.map = L.map('nearMap', { layers: [base] });
    L.control.layers({ '일반 지도': base, '위성': sat }).addTo(near.map);
    near.layer = L.layerGroup().addTo(near.map);
  }
  near.layer.clearLayers();
  L.circle([c.lat, c.lng], { radius: NEAR_RADIUS_M, color: '#1E5AA8', weight: 2, fillOpacity: 0.05 }).addTo(near.layer);
  L.marker([c.lat, c.lng], { icon: L.divIcon({ className: 'near-site-pin', html: '🏗️', iconSize: [30, 30], iconAnchor: [15, 15] }) })
    .bindTooltip('현장', { permanent: false }).addTo(near.layer);
  near.map.setView([c.lat, c.lng], 16);
}

function nearFee(r) {
  const parts = [r[PK.fee]];
  if (r[PK.basic]) parts.push(r[PK.basic]);
  if (r[PK.add]) parts.push(r[PK.add]);
  return parts.filter(Boolean).join(' · ');
}

function nearRouteUrl(c, r) {
  const enc = (s) => encodeURIComponent(String(s).replace(/[,/]/g, ' '));
  return `https://map.kakao.com/link/by/walk/${enc('현장')},${c.lat},${c.lng}/${enc(r[PK.name])},${r[PK.lat]},${r[PK.lng]}`;
}

const nearStars = (r) => '★'.repeat(Number(r[MK.star]) || 0);

function nearFoodCard(c, r, m) {
  const route = nearRouteUrl(c, [r[MK.lat], r[MK.lng], r[MK.name]]);
  return nearEl('div', { className: 'near-card' },
    nearEl('b', {}, nearEl('span', { className: 'mich-badge', textContent: `MICHELIN ${nearStars(r)}` }), ` ${r[MK.name]}`),
    nearEl('div', { className: 'muted', textContent: [`${m}m`, r[MK.food], `미쉐린 ${r[MK.star]}스타`, r[MK.green] ? '그린 스타' : ''].filter(Boolean).join(' · ') }),
    nearEl('div', { textContent: r[MK.addr] || '' }),
    r[MK.tel] ? nearEl('div', { textContent: `☎ ${r[MK.tel]}` }) : '',
    nearEl('div', { className: 'near-btns' },
      nearEl('a', { className: 'btn outline small', href: route, target: '_blank', rel: 'noopener', textContent: '🚶 길찾기(카카오맵)' }),
      r[MK.url] ? nearEl('a', { className: 'btn outline small', href: r[MK.url], target: '_blank', rel: 'noopener', textContent: '상세' }) : ''),
  );
}

function nearShowFood(c, hits) {
  const rows = near.food.rows;
  const list = $('nearList');
  list.replaceChildren();
  for (const { i, m } of hits) {
    const r = rows[i];
    const pin = L.marker([r[MK.lat], r[MK.lng]], { icon: L.divIcon({ className: 'mich-pin', html: `<b>M</b><i>${nearStars(r)}</i>`, iconSize: [40, 34], iconAnchor: [20, 17] }) })
      .bindPopup(() => nearFoodCard(c, r, m)).addTo(near.layer);
    const li = nearEl('li', {}, nearFoodCard(c, r, m));
    li.addEventListener('click', (e) => { if (!e.target.closest('a')) { near.map.setView([r[MK.lat], r[MK.lng]], 18); pin.openPopup(); } });
    list.append(li);
  }
  const bluer = nearEl('a', { className: 'btn outline wide near-bluer', href: nearBluerUrl(c), target: '_blank', rel: 'noopener' },
    nearEl('span', { className: 'ribbon blue' }), nearEl('span', { className: 'ribbon red' }), ' 블루리본·레드리본 이 근처 보기(블루리본 사이트)');
  list.append(nearEl('li', { className: 'near-bluer-li' }, bluer));
  nearMsg(hits.length ? `반경 ${NEAR_RADIUS_M}m 안 미쉐린 스타 ${hits.length}곳 · 가까운 순` : `반경 ${NEAR_RADIUS_M}m 안에 미쉐린 스타 식당이 없습니다. 블루리본·레드리본은 아래 버튼으로 보세요.`);
  $('nearSrc').textContent = `자료: ${near.food.edition || '미쉐린 가이드'} 스타 레스토랑(발표 명단, 위치는 카카오 장소 검색). 빕 구르망은 전체 명단을 확인하지 못해 넣지 않았습니다. 블루리본·레드리본은 블루리본 사이트에서 봅니다.`;
}

const nearSeLabel = (r) => (r[PK.se] === '공영' ? '공영' : r[PK.se] === '민영' ? '민영' : '');

function nearCard(c, r, m) {
  const se = nearSeLabel(r);
  return nearEl('div', { className: 'near-card' },
    nearEl('b', { textContent: `🅿️ ${se ? se + ' ' : ''}${r[PK.name]}` }),
    nearEl('div', { className: 'muted', textContent: [`${m}m`, r[PK.type], r[PK.spaces] ? `${r[PK.spaces]}면` : ''].filter(Boolean).join(' · ') }),
    nearEl('div', { textContent: r[PK.addr] || '' }),
    nearFee(r) ? nearEl('div', { textContent: `요금: ${nearFee(r)}` }) : nearEl('div', { className: 'muted', textContent: '요금 정보 없음' }),
    r[PK.day] ? nearEl('div', { textContent: `1일 ${r[PK.day]}` }) : '',
    r[PK.hours] ? nearEl('div', { textContent: `운영: ${r[PK.hours]}` }) : '',
    r[PK.tel] ? nearEl('div', { textContent: `☎ ${r[PK.tel]}` }) : '',
    nearEl('div', { className: 'near-btns' },
      nearEl('a', { className: 'btn outline small', href: nearRouteUrl(c, r), target: '_blank', rel: 'noopener', textContent: '🚶 길찾기(카카오맵)' }),
      r[PK.url] ? nearEl('a', { className: 'btn outline small', href: r[PK.url], target: '_blank', rel: 'noopener', textContent: '상세' }) : ''),
  );
}

// 카카오 결과 + 공공자료 → 한 목록. 짝이 된 카카오 줄에는 공공자료 요금·종류를 붙이고, 짝 없는 공공자료는 그대로 더한다
async function nearMerge(c, kakao, pubHits) {
  const rows = near.data.rows;
  const pub = pubHits.map((h) => rows[h.i]);
  const out = [];
  const used = new Set();
  if (kakao?.length) {
    const pairs = await nearPair(kakao.map((k) => [k.lat, k.lng]), pub.map((r) => [r[PK.lat], r[PK.lng]]));
    kakao.forEach((k, n) => {
      const p = pairs[n] == null ? null : pub[pairs[n]];
      if (p) used.add(pairs[n]);
      const r = p ? [...p] : [k.lat, k.lng, '', /공영/.test(k.name) ? '공영' : '', '', '', '', '', '', '', '', '', ''];
      r[PK.lat] = k.lat; r[PK.lng] = k.lng; r[PK.name] = k.name;
      r[PK.addr] = k.addr || r[PK.addr]; r[PK.tel] = k.tel || r[PK.tel]; r[PK.url] = k.url || '';
      out.push(r);
    });
  }
  pub.forEach((r, n) => { if (!used.has(n)) out.push(r); });
  const hits = await nearFilter(c, out.map((r) => [r[PK.lat], r[PK.lng]]), NEAR_RADIUS_M + NEAR_PAIR_M);
  return hits.map(({ i, m }) => ({ r: out[i], m }));
}

function nearShow(c, items, kakaoOk) {
  const list = $('nearList');
  list.replaceChildren();
  for (const { r, m } of items) {
    const se = nearSeLabel(r);
    const pin = L.marker([r[PK.lat], r[PK.lng]], { icon: L.divIcon({ className: `near-pin ${se === '공영' ? 'pub' : se === '민영' ? 'pri' : 'etc'}`, html: 'P', iconSize: [26, 26], iconAnchor: [13, 13] }) })
      .bindPopup(() => nearCard(c, r, m)).addTo(near.layer);
    const li = nearEl('li', {}, nearCard(c, r, m));
    li.addEventListener('click', (e) => { if (!e.target.closest('a')) { near.map.setView([r[PK.lat], r[PK.lng]], 18); pin.openPopup(); } });
    list.append(li);
  }
  const pubN = items.filter(({ r }) => nearSeLabel(r) === '공영').length;
  const feeN = items.filter(({ r }) => nearFee(r)).length;
  nearMsg(items.length ? `반경 ${NEAR_RADIUS_M}m 안 주차장 ${items.length}곳 (공영 ${pubN} · 요금 정보 ${feeN}곳) · 가까운 순` : `반경 ${NEAR_RADIUS_M}m 안에 등록된 주차장이 없습니다.`);
  $('nearSrc').textContent = `자료: ${kakaoOk ? '카카오 장소 검색(주차장, 최대 45곳) · ' : '카카오 검색을 못 받아 공공자료만 보입니다 · '}공공데이터포털 전국주차장정보표준데이터 · 서울시 공영주차장 안내 정보(${near.data.updated || '날짜 모름'} 받음). 요금·운영 시간은 실제와 다를 수 있습니다.`;
}

async function nearFind(center) {
  const seq = ++near.seq;
  nearMsg('찾는 중…');
  $('nearList').replaceChildren();
  try {
    await nearEnsureLeaflet();
    const c = center || await nearPoint($('nearAddr').value.trim());
    if (near.mode === 'food') {
      await nearFood();
      const hits = await nearFilter(c, near.food.rows.map((r) => [r[MK.lat], r[MK.lng]]));
      if (seq !== near.seq) return;
      near.center = c;
      nearMap(c);
      nearShowFood(c, hits);
      return;
    }
    await nearParking();
    const [pubHits, kakao] = await Promise.all([nearFilter(c, near.data.rows), nearKakao(c)]);
    const items = await nearMerge(c, kakao, pubHits);
    if (seq !== near.seq) return;
    near.center = c;
    nearMap(c);
    nearShow(c, items, !!kakao);
  } catch (err) {
    if (seq === near.seq) nearMsg(err.message || '찾지 못했습니다.', true);
  }
}

$('nearFind')?.addEventListener('click', () => {
  const site = $('nearSite').value;
  const addr = $('nearAddr').value.trim();
  if (!addr) { nearMsg('현장 주소를 넣어 주세요.', true); return; }
  if (site) localStorage.setItem(NEAR_ADDR_KEY + site, addr);
  nearFind();
});

$('nearHere')?.addEventListener('click', () => {
  if (!navigator.geolocation) { nearMsg('이 기기는 위치를 알 수 없습니다.', true); return; }
  nearMsg('내 위치 찾는 중…');
  navigator.geolocation.getCurrentPosition(
    (p) => nearFind({ lat: p.coords.latitude, lng: p.coords.longitude }),
    () => nearMsg('위치를 받지 못했습니다. 위치 권한을 켜 주세요.', true),
    { enableHighAccuracy: true, timeout: NEAR_WAIT_MS, maximumAge: 60000 },
  );
});

$('nearSite')?.addEventListener('change', () => { near.center = null; nearFillAddress(); });

// [🅿️ 주차장 | 🍽 맛집] 바꾸기: 이미 찾은 곳이 있으면 같은 자리에서 다시 찾는다
for (const b of document.querySelectorAll('#nearMode button')) {
  b.addEventListener('click', () => {
    near.mode = b.dataset.mode;
    for (const x of document.querySelectorAll('#nearMode button')) x.setAttribute('aria-pressed', String(x === b));
    if (near.center) nearFind(near.center);
  });
}

window.renderNearTab = renderNearTab;
// 서버 응답이 빨라 app.js 가 이 파일보다 먼저 #near 를 열었으면(그땐 renderNearTab 이 없었다) 여기서 그린다
if (!nearOnPc() && typeof state !== 'undefined' && state.ready && location.hash === '#near') renderNearTab();
