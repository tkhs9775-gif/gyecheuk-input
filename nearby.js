'use strict';
// [주변] 탭(2026-12-03): 현장에서 500m 안 주차장을 2D 지도와 목록으로 보여 준다. 폰(web)과 PC(pc-app-rs/ui) 공용 — 두 곳 파일이 같아야 한다.
// 판단(반경 거르기·현장 이름 → 주소 짐작)은 Rust(nearby.rs): 폰은 wasm(RustCore), PC 는 Tauri 명령. 여기는 지도·목록·입출력만.
// 현장 좌표: PC 는 인접 건물과 같은 Rust site_point, 폰은 VWorld 주소 검색(JSONP — VWorld 가 CORS 를 안 열어 둠). 키는 중계 서버(/bldg vkey)가 접속 코드를 보고 준다.
// 주차장 자료: ① 카카오 장소 검색(중계 서버 /bldg kind=parking, 민영까지 위치·이름) ② parking.json(전국주차장정보표준데이터 + 서울시 공영주차장, 반기 갱신, 요금).
// 둘을 Rust pair 로 짝지어 요금을 붙인다. 길찾기는 네이버 지도 도보 길찾기로 넘긴다(2026-12-14 사용자 요청: 직원들이 카카오맵을 잘 안 씀).

// 반경(m): 주차장 300 · 맛집 500 (2026-12-03 사용자 지시)
const NEAR_RADIUS = { park: 300, food: 500 };
const nearR = () => NEAR_RADIUS[near.mode] ?? NEAR_RADIUS.food;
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
// mobeom.json(행정안전부 모범음식점, 수도권) 한 줄의 칸 순서(pc-app-rs/src/bin/mobeom_data.rs 와 같아야 한다)
const MOB = { lat: 0, lng: 1, name: 2, type: 3, menu: 4, addr: 5, tel: 6, since: 7 };
// matzip.json(맛집여지도 방송·유튜브 맛집, 서울) 한 줄의 칸 순서(C:/Users/Public/matzip_geo 의 to_json 과 같아야 한다)
const MZ = { lat: 0, lng: 1, name: 2, cat: 3, addr: 4, tel: 5, url: 6, shows: 7, hours: 8, menu: 9, yt: 10 };
const NEAR_PAIR_M = 30;   // 카카오 주차장과 공공자료 주차장이 이 거리 안이면 같은 곳으로 보고 요금을 붙인다

const near = { map: null, layer: null, center: null, data: null, food: null, mob: null, mobHits: [], mz: null, mzHits: [], reco: null, recoHits: [], mode: 'park', seq: 0, vkey: '' };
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
async function nearFilter(c, pts, radius = nearR()) {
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
      const res = await callBackend('kakao_parking', c.lat, c.lng, NEAR_RADIUS.park, state.code);
      return res?.ok ? res.data : null;
    }
    const res = await fetch(PUSH_URL + '/bldg', { method: 'POST', body: JSON.stringify({ code: state.code, kind: 'parking', lat: c.lat, lng: c.lng, radius: NEAR_RADIUS.park }), signal: AbortSignal.timeout?.(NEAR_WAIT_MS) });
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

// 서버(Code.gs) 부르기: 폰은 api(), PC 는 gas()
const nearGas = (action, payload = {}) => (nearOnPc() ? gas(action, payload) : api(action, payload));
const nearUser = () => (nearOnPc() ? '사무실(PC)' : ($('user')?.value || ''));

// 직원 추천 맛집 전부(서버 시트 '맛집추천'). 못 받으면 빈 목록 — 미쉐린은 그대로 보인다
async function nearReco(fresh = false) {
  if (near.reco && !fresh) return near.reco;
  try { near.reco = (await nearGas('food_list')).items || []; } catch { near.reco = near.reco || []; }
  return near.reco;
}

// 가게 이름 → 카카오 음식점 후보(현장 근처 거리순)
async function nearPlaceSearch(q, c) {
  if (nearOnPc()) {
    const res = await callBackend('kakao_place', q, c.lat, c.lng, state.code);
    if (!res?.ok) throw new Error(res?.message || '가게를 찾지 못했습니다.');
    return res.data;
  }
  const res = await fetch(PUSH_URL + '/bldg', { method: 'POST', body: JSON.stringify({ code: state.code, kind: 'place', query: q, lat: c.lat, lng: c.lng }), signal: AbortSignal.timeout?.(NEAR_WAIT_MS) });
  const j = await res.json().catch(() => ({}));
  if (!j.ok) throw new Error('가게 검색이 응답하지 않습니다. 잠시 후 다시 해 주세요.');
  return j.data;
}

async function nearFood() {
  if (near.food) return near.food;
  const res = await fetch('michelin.json', { cache: 'no-cache' });
  if (!res.ok) throw new Error('맛집 자료가 아직 없습니다.');
  near.food = await res.json();
  return near.food;
}

// 모범음식점은 없어도 미쉐린·직원 추천은 보이게 빈 목록으로 넘어간다
async function nearMobeom() {
  if (near.mob) return near.mob;
  try {
    const res = await fetch('mobeom.json', { cache: 'no-cache' });
    if (res.ok) near.mob = await res.json();
  } catch { /* 아래 빈 목록 */ }
  near.mob = near.mob || { rows: [] };
  return near.mob;
}

// 방송 맛집도 없으면 빈 목록으로 넘어간다
async function nearMatzip() {
  if (near.mz) return near.mz;
  try {
    const res = await fetch('matzip.json', { cache: 'no-cache' });
    if (res.ok) near.mz = await res.json();
  } catch { /* 아래 빈 목록 */ }
  near.mz = near.mz || { rows: [] };
  return near.mz;
}

// 블루리본·레드리본: 블루리본 사이트의 '내 주변' 지도로 넘긴다(목록을 모아 오지 않는다 — 블루리본 약관 제18조)
function nearBluerUrl(c) {
  const q = new URLSearchParams({ query: '', isAround: 'true', searchMode: 'map', zone2Lat: String(c.lat), zone2Lng: String(c.lng), distance: String(NEAR_RADIUS.food) });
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
  L.circle([c.lat, c.lng], { radius: nearR(), color: '#1E5AA8', weight: 2, fillOpacity: 0.05 }).addTo(near.layer);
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

// 네이버 지도 도보 길찾기. 네이버 주소는 위경도가 아니라 웹 메르카토르(EPSG:3857) 미터 좌표를 쓴다(2026-12-14 브라우저로 열어 확인)
const nearMerc = (lat, lng) => [lng * 20037508.34 / 180, Math.log(Math.tan((90 + lat) * Math.PI / 360)) * 20037508.34 / Math.PI];
function nearRouteUrl(c, r) {
  const enc = (s) => encodeURIComponent(String(s).replace(/[,/]/g, ' '));
  const [sx, sy] = nearMerc(c.lat, c.lng), [dx, dy] = nearMerc(r[PK.lat], r[PK.lng]);
  return `https://map.naver.com/p/directions/${sx},${sy},${enc('현장')},,/${dx},${dy},${enc(r[PK.name])},,/-/walk`;
}

function nearMzCard(c, r, m) {
  const route = nearRouteUrl(c, [r[MZ.lat], r[MZ.lng], r[MZ.name]]);
  const gu = String(r[MZ.addr]).split(' ').slice(1, 2).join(' ');
  const detail = `https://map.naver.com/p/search/${encodeURIComponent(`${r[MZ.name]} ${gu}`)}`;
  const yt = String(r[MZ.yt] || '').split(',')[0];
  return nearEl('div', { className: 'near-card' },
    nearEl('b', {}, nearEl('span', { className: 'mz-badge', textContent: '📺 방송 맛집' }), ` ${r[MZ.name]}`),
    nearEl('div', { className: 'muted', textContent: [`${m}m`, r[MZ.cat]].filter(Boolean).join(' · ') }),
    nearEl('div', { textContent: `📺 ${String(r[MZ.shows]).split(',').join(' · ')}` }),
    nearEl('div', { textContent: r[MZ.addr] || '' }),
    r[MZ.hours] ? nearEl('div', { textContent: `🕘 ${r[MZ.hours]}` }) : '',
    r[MZ.menu] ? nearEl('div', { textContent: `🍲 ${r[MZ.menu]}` }) : '',
    r[MZ.tel] ? nearEl('div', { textContent: `☎ ${r[MZ.tel]}` }) : '',
    nearEl('div', { className: 'near-btns' },
      nearEl('a', { className: 'btn outline small', href: route, target: '_blank', rel: 'noopener', textContent: '🚶 길찾기(네이버)' }),
      nearEl('a', { className: 'btn outline small', href: detail, target: '_blank', rel: 'noopener', textContent: '상세' }),
      yt ? nearEl('a', { className: 'btn outline small', href: `https://youtu.be/${encodeURIComponent(yt)}`, target: '_blank', rel: 'noopener', textContent: '▶ 방송 영상' }) : ''),
  );
}

const nearStars = (r) => '★'.repeat(Number(r[MK.star]) || 0);
const nearIsBib = (r) => Number(r[MK.star]) === 0;   // 빕 구르망(michelin_data.rs 에서 B → 0)

function nearFoodCard(c, r, m) {
  const route = nearRouteUrl(c, [r[MK.lat], r[MK.lng], r[MK.name]]);
  return nearEl('div', { className: 'near-card' },
    nearEl('b', {}, nearEl('span', { className: 'mich-badge', textContent: nearIsBib(r) ? 'MICHELIN 빕 구르망' : `MICHELIN ${nearStars(r)}` }), ` ${r[MK.name]}`),
    nearEl('div', { className: 'muted', textContent: [`${m}m`, r[MK.food], nearIsBib(r) ? '빕 구르망(가성비)' : `미쉐린 ${r[MK.star]}스타`, r[MK.green] ? '그린 스타' : ''].filter(Boolean).join(' · ') }),
    nearEl('div', { textContent: r[MK.addr] || '' }),
    r[MK.tel] ? nearEl('div', { textContent: `☎ ${r[MK.tel]}` }) : '',
    nearEl('div', { className: 'near-btns' },
      nearEl('a', { className: 'btn outline small', href: route, target: '_blank', rel: 'noopener', textContent: '🚶 길찾기(네이버)' }),
      r[MK.url] ? nearEl('a', { className: 'btn outline small', href: r[MK.url], target: '_blank', rel: 'noopener', textContent: '상세' }) : ''),
  );
}

function nearMobCard(c, r, m) {
  const route = nearRouteUrl(c, [r[MOB.lat], r[MOB.lng], r[MOB.name]]);
  const kakao = `https://map.kakao.com/link/search/${encodeURIComponent(`${r[MOB.name]} ${String(r[MOB.addr]).split(' ').slice(1, 3).join(' ')}`)}`;
  return nearEl('div', { className: 'near-card' },
    nearEl('b', {}, nearEl('span', { className: 'mob-badge', textContent: '모범음식점' }), ` ${r[MOB.name]}`),
    nearEl('div', { className: 'muted', textContent: [`${m}m`, r[MOB.type], r[MOB.menu]].filter(Boolean).join(' · ') }),
    nearEl('div', { textContent: r[MOB.addr] || '' }),
    r[MOB.tel] ? nearEl('div', { textContent: `☎ ${r[MOB.tel]}` }) : '',
    nearEl('div', { className: 'near-btns' },
      nearEl('a', { className: 'btn outline small', href: route, target: '_blank', rel: 'noopener', textContent: '🚶 길찾기(네이버)' }),
      nearEl('a', { className: 'btn outline small', href: kakao, target: '_blank', rel: 'noopener', textContent: '상세' })),
  );
}

// 같은 가게(카카오ID, 없으면 이름) 추천을 한 묶음으로: 평균 별점·사람 수·한줄평들
function nearRecoGroups(items) {
  const by = new Map();
  for (const it of items) {
    const k = it.placeId || it.name;
    if (!by.has(k)) by.set(k, { ...it, list: [] });
    by.get(k).list.push(it);
  }
  const has = (g, k) => g.list.some((x) => x.ribbon === k || x.ribbon === 'both');
  return [...by.values()].map((g) => ({ ...g, avg: g.list.reduce((s, x) => s + x.stars, 0) / g.list.length, blue: has(g, 'blue'), red: has(g, 'red') }));
}

function nearRecoCard(c, g, m) {
  const me = nearUser();
  const route = nearRouteUrl(c, [g.lat, g.lng, g.name]);
  const btn = (text, fn) => Object.assign(nearEl('button', { type: 'button', className: 'btn outline small', textContent: text }), { onclick: (e) => { e.stopPropagation(); fn(); } });
  return nearEl('div', { className: 'near-card' },
    nearEl('b', {}, nearEl('span', { className: 'reco-badge', textContent: '👍 직원 추천' }), g.blue ? nearEl('span', { className: 'ribbon blue', title: '블루리본 스티커(직원 확인)' }) : '', g.red ? nearEl('span', { className: 'ribbon red', title: '레드리본 스티커(직원 확인)' }) : '', ` ${g.name}`),
    g.blue || g.red ? nearEl('div', { className: 'muted', textContent: `🎀 ${[g.blue ? '블루리본' : '', g.red ? '레드리본' : ''].filter(Boolean).join('·')} 스티커 있음(직원이 가게에서 확인)` }) : '',
    nearEl('div', { className: 'muted', textContent: [`${m}m`, g.food, `★ ${g.avg.toFixed(1)} (${g.list.length}명)`].filter(Boolean).join(' · ') }),
    nearEl('div', { textContent: g.addr || '' }),
    ...g.list.map((x) => nearEl('div', { className: 'reco-note' },
      `${'★'.repeat(x.stars)} ${x.user}${x.note ? `: ${x.note}` : ''} `,
      x.user === me ? Object.assign(nearEl('button', { type: 'button', className: 'linkish', textContent: '지우기' }), { onclick: (e) => { e.stopPropagation(); nearRecoDelete(x.id); } }) : '')),
    nearEl('div', { className: 'near-btns' },
      nearEl('a', { className: 'btn outline small', href: route, target: '_blank', rel: 'noopener', textContent: '🚶 길찾기(네이버)' }),
      g.url ? nearEl('a', { className: 'btn outline small', href: g.url, target: '_blank', rel: 'noopener', textContent: '상세' }) : '',
      btn('나도 평가', () => nearRecoOpen(g))),
  );
}

async function nearRecoDelete(id) {
  if (!confirm('내 평가를 지울까요?')) return;
  try {
    await nearGas('food_delete', { user: nearUser(), id });
    await nearReco(true);
    nearFind(near.center);
  } catch (err) { nearMsg(err.message || '지우지 못했습니다.', true); }
}

// 추천하기 창: ① 가게 이름 검색 → 고르기 ② 별점·한줄평 → 저장. pick 을 주면 ①을 건너뛴다(나도 평가)
function nearRecoOpen(pick = null) {
  if (!near.center) { nearMsg('먼저 [🔎 찾기]로 현장을 정해 주세요.', true); return; }
  if (!nearUser()) { nearMsg('홈에서 측정자를 먼저 골라 주세요.', true); return; }
  let chosen = pick ? { name: pick.name, lat: pick.lat, lng: pick.lng, addr: pick.addr, food: pick.food, placeId: pick.placeId, url: pick.url } : null;
  let stars = 0, ribbon = '';
  const dlg = nearEl('dialog', { className: 'reco-dialog', id: 'recoDialog' });
  const q = nearEl('input', { type: 'search', id: 'recoQuery', placeholder: '가게 이름 (예: 칼국수, ○○식당)', enterkeyhint: 'search' });
  const results = nearEl('ul', { className: 'reco-results', id: 'recoResults' });
  const pickedLine = nearEl('p', { className: 'muted' });
  const starRow = nearEl('div', { className: 'reco-stars', role: 'radiogroup' });
  const note = nearEl('textarea', { id: 'recoNote', rows: 2, maxLength: 200, placeholder: '한줄평 (선택) 예: 점심 빨리 나옴, 국물 진함' });
  const msg = nearEl('p', { className: 'muted', role: 'status' });
  const save = nearEl('button', { type: 'button', id: 'recoSave', className: 'btn primary', textContent: '저장', disabled: true });
  // 🎀 가게 문·벽에 붙은 리본 스티커를 직원이 직접 봤을 때만(블루리본 목록을 가져오지 않는다)
  const ribbonRow = nearEl('div', { className: 'reco-ribbons' }, nearEl('span', { className: 'label', textContent: '🎀 가게에 리본 스티커가 있었나요? (직접 본 것만)' }));
  for (const [k, text] of [['blue', '블루리본'], ['red', '레드리본']]) {
    const b = nearEl('button', { type: 'button', className: 'reco-rb', id: `recoRibbon_${k}` }, nearEl('span', { className: `ribbon ${k}` }), ` ${text}`);
    b.setAttribute('aria-pressed', 'false');
    b.onclick = () => {
      b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true'));
      const on = (id) => ribbonRow.querySelector(`#recoRibbon_${id}`).getAttribute('aria-pressed') === 'true';
      ribbon = on('blue') && on('red') ? 'both' : on('blue') ? 'blue' : on('red') ? 'red' : '';
    };
    ribbonRow.append(b);
  }
  const ready = () => { save.disabled = !(chosen && stars); pickedLine.textContent = chosen ? `고른 가게: ${chosen.name} · ${chosen.addr || ''}` : '가게를 검색해서 골라 주세요.'; };
  for (let n = 1; n <= 5; n++) {
    const b = nearEl('button', { type: 'button', textContent: '★' });
    b.setAttribute('aria-label', `${n}점`);
    b.onclick = () => { stars = n; [...starRow.children].forEach((x, i) => x.classList.toggle('on', i < n)); ready(); };
    starRow.append(b);
  }
  const search = async () => {
    const text = q.value.trim();
    if (!text) return;
    msg.textContent = '찾는 중…';
    try {
      const list = await nearPlaceSearch(text, near.center);
      results.replaceChildren(...list.map((p) => {
        const li = nearEl('li', {}, nearEl('b', { textContent: p.name }), nearEl('span', { className: 'muted', textContent: ` ${p.food || ''} · ${p.dist}m · ${p.addr}` }));
        li.onclick = () => { chosen = { name: p.name, lat: p.lat, lng: p.lng, addr: p.addr, food: p.food, placeId: p.id, url: p.url }; [...results.children].forEach((x) => x.classList.toggle('on', x === li)); ready(); };
        return li;
      }));
      msg.textContent = list.length ? '가게를 눌러 고르세요.' : '찾는 가게가 없습니다. 이름을 바꿔 보세요.';
    } catch (err) { msg.textContent = err.message; }
  };
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); search(); } });
  save.onclick = async () => {
    save.disabled = true;
    msg.textContent = '저장 중…';
    try {
      await nearGas('food_save', { user: nearUser(), food: { ...chosen, stars, ribbon, note: note.value.trim(), clientId: crypto.randomUUID() } });
      dlg.close();
      await nearReco(true);
      nearFind(near.center);
    } catch (err) { msg.textContent = err.message || '저장하지 못했습니다.'; save.disabled = false; }
  };
  const close = nearEl('button', { type: 'button', className: 'btn outline', textContent: '닫기', onclick: () => dlg.close() });
  dlg.append(nearEl('div', { className: 'reco-body' },
    nearEl('h2', { textContent: pick ? `👍 ${pick.name} 평가` : '👍 맛집 추천하기' }),
    pick ? '' : nearEl('div', { className: 'row' }, q, nearEl('button', { type: 'button', id: 'recoSearch', className: 'btn outline', textContent: '검색', onclick: search })),
    pick ? '' : results, pickedLine, nearEl('div', { className: 'label', textContent: '별점' }), starRow, ribbonRow, note, msg,
    nearEl('div', { className: 'row near-actions' }, close, save)));
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  ready();
  dlg.showModal();
  if (!pick) q.focus();
}

function nearShowFood(c, hits) {
  const rows = near.food.rows;
  const list = $('nearList');
  list.replaceChildren();
  for (const { i, m } of hits) {
    const r = rows[i];
    const pin = L.marker([r[MK.lat], r[MK.lng]], { icon: L.divIcon({ className: 'mich-pin', html: nearIsBib(r) ? '<b>Bib</b>' : `<b>M</b><i>${nearStars(r)}</i>`, iconSize: [40, 34], iconAnchor: [20, 17] }) })
      .bindPopup(() => nearFoodCard(c, r, m)).addTo(near.layer);
    const li = nearEl('li', {}, nearFoodCard(c, r, m));
    li.addEventListener('click', (e) => { if (!e.target.closest('a')) { near.map.setView([r[MK.lat], r[MK.lng]], 18); pin.openPopup(); } });
    list.append(li);
  }
  for (const { g, m } of near.recoHits) {
    const pin = L.marker([g.lat, g.lng], { icon: L.divIcon({ className: 'reco-pin', html: `${g.blue ? '<s class="ribbon blue"></s>' : ''}${g.red ? '<s class="ribbon red"></s>' : ''}👍<i>${g.avg.toFixed(1)}</i>`, iconSize: [40, 30], iconAnchor: [20, 15] }) })
      .bindPopup(() => nearRecoCard(c, g, m)).addTo(near.layer);
    const li = nearEl('li', {}, nearRecoCard(c, g, m));
    li.addEventListener('click', (e) => { if (!e.target.closest('a,button')) { near.map.setView([g.lat, g.lng], 18); pin.openPopup(); } });
    list.append(li);
  }
  for (const { i, m } of near.mobHits) {
    const r = near.mob.rows[i];
    const pin = L.marker([r[MOB.lat], r[MOB.lng]], { icon: L.divIcon({ className: 'mob-pin', html: '모', iconSize: [24, 24], iconAnchor: [12, 12] }) })
      .bindPopup(() => nearMobCard(c, r, m)).addTo(near.layer);
    const li = nearEl('li', {}, nearMobCard(c, r, m));
    li.addEventListener('click', (e) => { if (!e.target.closest('a')) { near.map.setView([r[MOB.lat], r[MOB.lng]], 18); pin.openPopup(); } });
    list.append(li);
  }
  for (const { i, m } of near.mzHits) {
    const r = near.mz.rows[i];
    const pin = L.marker([r[MZ.lat], r[MZ.lng]], { icon: L.divIcon({ className: 'mz-pin', html: '📺', iconSize: [26, 26], iconAnchor: [13, 13] }) })
      .bindPopup(() => nearMzCard(c, r, m)).addTo(near.layer);
    const li = nearEl('li', {}, nearMzCard(c, r, m));
    li.addEventListener('click', (e) => { if (!e.target.closest('a')) { near.map.setView([r[MZ.lat], r[MZ.lng]], 18); pin.openPopup(); } });
    list.append(li);
  }
  list.prepend(nearEl('li', { className: 'near-bluer-li' }, Object.assign(nearEl('button', { type: 'button', id: 'recoOpen', className: 'btn primary wide', textContent: '👍 우리 직원 맛집 추천하기' }), { onclick: () => nearRecoOpen() })));
  const bluer = nearEl('a', { className: 'btn outline wide near-bluer', href: nearBluerUrl(c), target: '_blank', rel: 'noopener' },
    nearEl('span', { className: 'ribbon blue' }), nearEl('span', { className: 'ribbon red' }), ' 블루리본·레드리본 이 근처 보기(블루리본 사이트)');
  list.append(nearEl('li', { className: 'near-bluer-li' }, bluer));
  const recoN = near.recoHits.length, mobN = near.mobHits.length, mzN = near.mzHits.length;
  nearMsg(`반경 ${NEAR_RADIUS.food}m 안 미쉐린 ${hits.length}곳 · 직원 추천 ${recoN}곳 · 방송 맛집 ${mzN}곳 · 모범음식점 ${mobN}곳` + (hits.length + recoN + mobN + mzN ? ' · 가까운 순' : ' · 블루리본·레드리본은 아래 버튼으로 보세요.'));
  $('nearSrc').textContent = `자료: ${near.food.edition || '미쉐린 가이드'} 스타 40곳 + 빕 구르망 27곳(언론 발표로 이름이 확인된 곳만, 위치는 카카오 장소 검색). 🎀 리본은 직원이 가게에서 직접 본 스티커입니다. 모범음식점: 행정안전부 모범음식점 정보(공공데이터포털${near.mob?.updated ? `, ${near.mob.updated} 받음` : ''}, 수도권·지정 중인 곳만). 방송 맛집: 맛집여지도(matzipmap.com, 서울${near.mz?.updated ? `, ${near.mz.updated} 받음` : ''}). 블루리본·레드리본은 블루리본 사이트에서 봅니다.`;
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
      nearEl('a', { className: 'btn outline small', href: nearRouteUrl(c, r), target: '_blank', rel: 'noopener', textContent: '🚶 길찾기(네이버)' }),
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
  const hits = await nearFilter(c, out.map((r) => [r[PK.lat], r[PK.lng]]), NEAR_RADIUS.park + NEAR_PAIR_M);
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
  nearMsg(items.length ? `반경 ${NEAR_RADIUS.park}m 안 주차장 ${items.length}곳 (공영 ${pubN} · 요금 정보 ${feeN}곳) · 가까운 순` : `반경 ${NEAR_RADIUS.park}m 안에 등록된 주차장이 없습니다.`);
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
      const [, reco] = await Promise.all([nearFood(), nearReco(), nearMobeom(), nearMatzip()]);
      const hits = await nearFilter(c, near.food.rows.map((r) => [r[MK.lat], r[MK.lng]]));
      near.mobHits = near.mob.rows.length ? await nearFilter(c, near.mob.rows) : [];
      near.mzHits = near.mz.rows.length ? await nearFilter(c, near.mz.rows.map((r) => [r[MZ.lat], r[MZ.lng]])) : [];
      const groups = nearRecoGroups(reco);
      near.recoHits = (await nearFilter(c, groups.map((g) => [g.lat, g.lng]))).map(({ i, m }) => ({ g: groups[i], m }));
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
// 폰: #near 화면이 보이게 될 때마다 그린다(app.js route 와 이 파일 읽는 순서·설정 받는 때에 상관없이. 2026-12-03 시험에서 6번 중 1번 현장 목록이 비던 문제)
if (!nearOnPc() && $('near')) {
  const shown = () => !$('near').classList.contains('hidden');
  new MutationObserver(() => { if (shown() && !$('nearSite').options.length) renderNearTab(); }).observe($('near'), { attributes: true, attributeFilter: ['class'] });
  if (shown()) renderNearTab();
}
