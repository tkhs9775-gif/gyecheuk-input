'use strict';
// 일정 [🚗 동선](2026-12-14): 그날 일정을 차(담당자, 같이 타면 여럿)별로 묶어 사무실 출발 → 현장 순서를 카카오지도에 그린다.
// 폰(web)과 PC(pc-app-rs/ui) 공용 — 두 곳 파일이 같아야 한다. 제안만 보여 주고 일정은 바꾸지 않는다.
// 판단은 Rust(routeState.rs): 들를 곳 고르기(공지 빼기·담당 떼기·같은 현장 합치기)와 들르는 순서. 폰은 wasm(RustCore), PC 는 Tauri 명령.
// 도로 거리·시간·통행료: 카카오 길찾기(중계 서버 /bldg kind=route, 키는 서버에만). 추천·빠른(TIME)·경제(거리 짧게·유료도로 피함).
// 현장 좌표: [주변] 탭과 같은 nearGuess(현장 이름 → 주소) + nearPoint(주소 → 좌표). 지도 화면 키(KAKAO_JS_KEY)는 원래 웹에 드러나는 키이고 카카오 콘솔 도메인 등록으로 막는다.

const KAKAO_JS_KEY = '6cdb57d79a54c1b93529efbe21fefa2a';
const ROUTE_OFFICE = { name: '사무실', lat: 37.50814, lng: 127.03085 };   // 서울 강남구 논현로113길 30(카카오 주소 검색 2026-12-14)
const ROUTE_KINDS = [['RECOMMEND', '추천'], ['TIME', '빠른 길'], ['DISTANCE', '경제(유료도로 피함)']];
const ROUTE_COLORS = { RECOMMEND: '#2f6cf6', TIME: '#0aa57a', DISTANCE: '#7b5cf0' };   // 길 종류마다 선 색(추천 파랑·빠른 초록·경제 보라)
const ROUTE_MAX_STOPS = 11;   // 출발 + 11곳(중계 서버 한도 12점)
const ROUTE_WAIT_MS = 15000;
const ROUTE_PT_KEY = 'routePt:';

// back: [🏢 사무실로] 를 누르면 { lat, lng, kinds: { 길 종류: 결과 } } — 차를 고르면 null 로 돌아간다
const routeState = { date: '', stops: [], cars: [], sel: 0, merging: false, extra: new Map(), kind: 'RECOMMEND', res: new Map(), map: null, drawn: [], seq: 0, back: null };
const routeOnPc = () => !!window.pywebview?.api;
const ROUTE_GPS = { enableHighAccuracy: true, timeout: ROUTE_WAIT_MS, maximumAge: 60000 };
const routeEl = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };

// ---------- Rust 판단 ----------

async function routeStops(items) {
  const flat = items.map((it) => ({ title: String(it.title || ''), memo: String(it.memo || '') }));
  if (routeOnPc()) return (await callBackend('route_stops', flat.flatMap((it) => [it.title, it.memo]))).map((s) => { const [site, person] = s.split('\t'); return { site, person }; });
  await window.RustCore?.ensure?.();
  const r = window.RustCore?.routeStops?.(flat);
  if (!r) throw new Error('계산 엔진을 준비하지 못했습니다. 앱을 닫았다 다시 열어 주세요.');
  return r;
}

async function routeOrder(pts) {
  const start = [ROUTE_OFFICE.lat, ROUTE_OFFICE.lng];
  if (routeOnPc()) return (await callBackend('route_order', start.join(','), pts.map((p) => p.join(',')).join('\n'))).map(Number);
  const r = window.RustCore?.routeOrder?.(start, pts);
  if (!r) throw new Error('계산 엔진을 준비하지 못했습니다.');
  return r;
}

// ---------- 입출력 ----------

async function routePoint(site) {
  const cached = localStorage.getItem(ROUTE_PT_KEY + site);
  if (cached) { try { return JSON.parse(cached); } catch { localStorage.removeItem(ROUTE_PT_KEY + site); } }
  const p = await nearPoint(await nearGuess(site));
  const pt = { lat: Number(p.lat), lng: Number(p.lng) };
  localStorage.setItem(ROUTE_PT_KEY + site, JSON.stringify(pt));
  return pt;
}

const ROUTE_ERRORS = { bad_code: '접속 코드가 맞지 않습니다.', no_route: '이 순서로는 길을 찾지 못했습니다.', not_configured: '길찾기 키가 서버에 없습니다.', invalid: '현장 위치가 이상합니다.' };
async function routeDrive(pts, priority) {
  if (routeOnPc()) {
    const res = await callBackend('kakao_route', pts, priority, state.code);
    if (!res?.ok) throw new Error(res?.message || '길찾기가 응답하지 않습니다.');
    return res.data;
  }
  const res = await fetch(PUSH_URL + '/bldg', { method: 'POST', body: JSON.stringify({ code: state.code, kind: 'route', pts, priority }), signal: AbortSignal.timeout?.(ROUTE_WAIT_MS) });
  const j = await res.json().catch(() => ({}));
  if (!j.ok) throw new Error(ROUTE_ERRORS[j.error] || '길찾기가 응답하지 않습니다. 잠시 후 다시 해 주세요.');
  return j.data;
}

let routeSdkLoading = null;
function routeEnsureKakao() {
  if (window.kakao?.maps?.LatLng) return Promise.resolve();
  routeSdkLoading ??= new Promise((ok, fail) => {
    const s = routeEl('script', { src: `https://dapi.kakao.com/v2/maps/sdk.js?appkey=${KAKAO_JS_KEY}&autoload=false` });
    s.onload = () => window.kakao.maps.load(ok);
    s.onerror = () => { routeSdkLoading = null; fail(new Error('카카오지도를 받지 못했습니다. 인터넷을 확인해 주세요.')); };
    document.head.appendChild(s);
  });
  return routeSdkLoading;
}

// ---------- 차 묶기 ----------

const routeCarName = (car) => car.join('·');
const routeCarStops = (i) => routeState.stops.filter((s) => routeState.cars[i]?.includes(s.person) || routeState.extra.get(s.site) === i);

function routeMakeCars() {
  routeState.cars = [...new Set(routeState.stops.map((s) => s.person).filter(Boolean))].sort().map((p) => [p]);
  routeState.sel = 0;
  routeState.extra.clear();
  routeState.res.clear();
}

function routeTapCar(i) {
  routeState.back = null;
  if (routeState.merging && i !== routeState.sel) {
    const keep = routeState.cars[routeState.sel];
    keep.push(...routeState.cars[i]);
    routeState.cars.splice(i, 1);
    const kept = routeState.cars.indexOf(keep);
    for (const [site, c] of routeState.extra) routeState.extra.set(site, c === i ? kept : c > i ? c - 1 : c);
    routeState.sel = kept;
    routeState.merging = false;
  } else routeState.sel = i;
  routeRender();
}

function routeSplit() {
  const car = routeState.cars[routeState.sel];
  if (!car || car.length < 2) return;
  routeState.back = null;
  routeState.cars.splice(routeState.sel, 1, ...car.map((p) => [p]));
  for (const [site, c] of routeState.extra) if (c > routeState.sel) routeState.extra.set(site, c + car.length - 1);
  routeRender();
}

// ---------- 화면 ----------

const routeFmtTime = (s) => { const m = Math.round(s / 60); return m >= 60 ? `${Math.floor(m / 60)}시간 ${m % 60}분` : `${m}분`; };
const routeFmtKm = (m) => `${(m / 1000).toFixed(1)}km`;

function routeDialog() {
  let d = $('routeDialog');
  if (d) return d;
  d = routeEl('dialog', { id: 'routeDialog', className: 'route-dialog' });
  d.setAttribute('aria-labelledby', 'routeTitle');
  d.innerHTML = `
    <div class="route-head"><h2 id="routeTitle"></h2><button type="button" id="routeClose" class="btn outline">닫기</button></div>
    <div id="routeCars" class="route-cars" role="group" aria-label="차"></div>
    <div class="route-carbtns"><button type="button" id="routeMerge" class="btn tonal">같이 타기</button><button type="button" id="routeSplit" class="btn outline">나눠 타기</button></div>
    <div id="routeExtra" class="route-extra"></div>
    <button type="button" id="routeBack" class="btn tonal route-back">🏢 지금 위치에서 사무실로</button>
    <div id="routeKinds" class="route-kinds" role="tablist" aria-label="길 종류"></div>
    <p id="routeMsg" class="route-msg" role="status"></p>
    <div id="routeMap" class="route-map"></div>
    <p class="route-legend"><span><i style="background:#19b35c"></i>원활</span><span><i style="background:#f5b800"></i>서행</span><span><i style="background:#f2802c"></i>지체</span><span><i style="background:#e5393b"></i>정체</span><span>· 누른 시각 교통 기준</span></p>
    <ol id="routeLegs" class="route-legs"></ol>`;
  document.body.appendChild(d);
  $('routeClose').onclick = () => d.close();
  $('routeMerge').onclick = () => { routeState.back = null; routeState.merging = !routeState.merging; routeRender(); };
  $('routeSplit').onclick = routeSplit;
  // 돌아오는 길은 현장에서 폰으로만 찾는다(PC 는 사무실에 있으니 숨김). 누른 그 시각의 교통으로 한 번만 부른다
  $('routeBack').hidden = routeOnPc();
  $('routeBack').onclick = routeBackStart;
  return d;
}

function routeMsg(text, isErr = false) {
  const p = $('routeMsg');
  p.textContent = text;
  p.classList.toggle('err-text', isErr);
}

function routeRender() {
  $('routeCars').replaceChildren(...routeState.cars.map((car, i) => {
    const on = i === routeState.sel && !routeState.back;
    const b = routeEl('button', { type: 'button', className: `route-car${on ? ' on' : ''}`, textContent: `🚗 ${routeCarName(car)} · ${routeCarStops(i).length}곳` });
    b.setAttribute('aria-pressed', String(on));
    b.onclick = () => routeTapCar(i);
    return b;
  }));
  $('routeMerge').textContent = routeState.merging ? `${routeCarName(routeState.cars[routeState.sel] || [])} 차에 태울 차를 누르세요 (취소)` : '같이 타기';
  $('routeMerge').classList.toggle('on', routeState.merging);
  $('routeMerge').disabled = routeState.cars.length < 2 && !routeState.merging;
  $('routeSplit').disabled = (routeState.cars[routeState.sel]?.length || 0) < 2;
  const loose = routeState.stops.filter((s) => !s.person);
  $('routeExtra').replaceChildren(...(loose.length ? [routeEl('p', { className: 'route-sub', textContent: '담당 표시가 없는 일정 — 태울 차를 고르세요' })] : []), ...loose.map((s) => {
    const sel = routeEl('select', { className: 'route-pick' }, routeEl('option', { value: '-1', textContent: '빼기' }), ...routeState.cars.map((car, i) => routeEl('option', { value: String(i), textContent: `${routeCarName(car)} 차` })));
    sel.value = String(routeState.extra.get(s.site) ?? -1);
    sel.setAttribute('aria-label', `${s.site} 태울 차`);
    sel.onchange = () => { routeState.back = null; const v = Number(sel.value); if (v < 0) routeState.extra.delete(s.site); else routeState.extra.set(s.site, v); routeRender(); };
    return routeEl('label', { className: 'route-loose' }, routeEl('span', { textContent: s.site }), sel);
  }));
  $('routeKinds').replaceChildren(...ROUTE_KINDS.map(([k, label]) => {
    const b = routeEl('button', { type: 'button', className: `route-kind${k === routeState.kind ? ' on' : ''}`, textContent: label });
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', String(k === routeState.kind));
    b.style.setProperty('--route-k', ROUTE_COLORS[k]);
    b.onclick = () => { routeState.kind = k; routeRender(); };
    return b;
  }));
  routeShow();
}

function routeBackStart() {
  if (!navigator.geolocation) return routeMsg('이 기기는 위치를 알 수 없습니다.', true);
  routeMsg('내 위치 찾는 중…');
  navigator.geolocation.getCurrentPosition(
    (p) => { routeState.back = { lat: p.coords.latitude, lng: p.coords.longitude, kinds: {} }; routeRender(); },
    () => routeMsg('위치를 받지 못했습니다. 위치 권한을 켜 주세요.', true),
    ROUTE_GPS,
  );
}

// 지금 위치 → 사무실: 고른 길 종류만 구한다(다른 종류 탭을 누르면 그때 그 종류만 더 구함)
async function routeShowBack(seq) {
  const b = routeState.back, k = routeState.kind;
  try {
    if (!b.kinds[k]) {
      routeMsg('사무실 가는 길을 찾는 중…');
      b.kinds[k] = await routeDrive([[b.lat, b.lng], [ROUTE_OFFICE.lat, ROUTE_OFFICE.lng]], k).catch((e) => ({ err: e.message }));
    }
    if (seq !== routeState.seq || b !== routeState.back) return;
    await routeDraw({ from: { name: '지금 위치', lat: b.lat, lng: b.lng, label: '지금' }, stops: [{ site: ROUTE_OFFICE.name, lat: ROUTE_OFFICE.lat, lng: ROUTE_OFFICE.lng, person: '-', label: '사무실' }], missed: [], kinds: b.kinds });
  } catch (err) {
    if (seq === routeState.seq) routeMsg(err.message || '길찾기에 실패했습니다.', true);
  }
}

// 고른 차의 길을 구해(이미 구했으면 그대로) 지도·목록에 그린다
async function routeShow() {
  const seq = ++routeState.seq;
  $('routeBack').classList.toggle('on', !!routeState.back);
  const d = routeState.date;
  $('routeTitle').textContent = `🚗 ${Number(d.slice(5, 7))}월 ${Number(d.slice(8, 10))}일 동선 (${routeState.back ? '지금 위치 → 사무실' : '사무실 출발'})`;
  if (routeState.back) { $('routeLegs').replaceChildren(); return routeShowBack(seq); }
  const stops = routeCarStops(routeState.sel);
  $('routeLegs').replaceChildren();
  if (!routeState.cars.length) return routeMsg('이 날은 담당 표시(예: 현장 이름 끝 (윤))가 붙은 일정이 없습니다.', true);
  if (!stops.length) return routeMsg('이 차가 들를 현장이 없습니다.');
  if (stops.length > ROUTE_MAX_STOPS) return routeMsg(`한 차에 ${ROUTE_MAX_STOPS}곳까지만 길을 찾습니다. 나눠 타기 해 주세요.`, true);
  const key = stops.map((s) => s.site).join('|');
  try {
    let r = routeState.res.get(key);
    if (!r) {
      routeMsg('현장 위치를 찾는 중…');
      const found = [], missed = [];
      for (const s of stops) {
        try { found.push({ ...s, ...(await routePoint(s.site)) }); } catch { missed.push(s.site); }
        if (seq !== routeState.seq) return;
      }
      if (!found.length) throw new Error(`현장 위치를 찾지 못했습니다: ${missed.join(', ')}`);
      const order = await routeOrder(found.map((p) => [p.lat, p.lng]));
      const seqStops = order.map((i) => found[i]);
      const pts = [[ROUTE_OFFICE.lat, ROUTE_OFFICE.lng], ...seqStops.map((p) => [p.lat, p.lng])];
      routeMsg('길을 찾는 중…');
      const kinds = await Promise.all(ROUTE_KINDS.map(([k]) => routeDrive(pts, k).then((v) => [k, v], (e) => [k, { err: e.message }])));
      r = { stops: seqStops, missed, kinds: Object.fromEntries(kinds) };
      routeState.res.set(key, r);
    }
    if (seq !== routeState.seq) return;
    await routeDraw(r);
  } catch (err) {
    if (seq === routeState.seq) routeMsg(err.message || '길찾기에 실패했습니다.', true);
  }
}

// 카카오 traffic_state → 선 색(0 정보없음은 길 종류 색)
const ROUTE_TRAFFIC = { 1: '#e5393b', 2: '#f2802c', 3: '#f5b800', 4: '#19b35c' };
// roads [[막힘, 점 개수], …] → 같은 색끼리 이은 [막힘, 색, 구간 수] 목록. roads 가 없거나 개수가 안 맞으면 한 색 한 조각
function routeRuns(roads, total, base) {
  const sum = (roads || []).reduce((n, r) => n + r[1], 0);
  if (!roads?.length || sum !== total) return [[0, base, total - 1]];
  const runs = [];
  let first = true;
  for (const [state, n] of roads) {
    const c = ROUTE_TRAFFIC[state] || base;
    const segs = first ? n - 1 : n;   // 점 n 개 = 앞 조각과 이어지는 구간 n 개(첫 도로만 n-1)
    first = false;
    const last = runs[runs.length - 1];
    if (last && last[1] === c) last[2] += segs; else runs.push([state, c, segs]);
  }
  return runs.filter((r) => r[2] > 0);
}
// 진행 방향 화살표: 길 전체를 약 8 등분한 자리마다(첫·끝 제외) 그 자리의 진행 방향(도, 위쪽 0·시계방향)
function routeArrows(path, meters) {
  if (!path || path.length < 2) return [];
  const step = Math.max(300, (meters || 0) / 8);
  const out = [];
  let acc = 0, next = step;
  for (let i = 1; i < path.length; i += 1) {
    const [a1, b1] = path[i - 1], [a2, b2] = path[i];
    const dy = (a2 - a1) * 111320, dx = (b2 - b1) * 111320 * Math.cos((a1 * Math.PI) / 180);
    const d = Math.hypot(dx, dy);
    while (d > 0 && acc + d >= next && next < (meters || Infinity) - step / 3) {
      const t = (next - acc) / d;
      out.push({ lat: a1 + (a2 - a1) * t, lng: b1 + (b2 - b1) * t, deg: Math.round((Math.atan2(dx, dy) * 180) / Math.PI) });
      next += step;
    }
    acc += d;
  }
  return out;
}

async function routeDraw(r) {
  const k = r.kinds[routeState.kind];
  const miss = r.missed.length ? ` · 위치 못 찾음: ${r.missed.join(', ')}` : '';
  if (k.err) routeMsg(k.err + miss, true);
  else routeMsg(`${routeFmtTime(k.s)} · ${routeFmtKm(k.m)} · ${k.toll ? `통행료 ${k.toll.toLocaleString()}원` : '통행료 없음'}${miss}`, !!miss);
  const from = r.from || { ...ROUTE_OFFICE, label: '출발' };
  const names = [from.name, ...r.stops.map((s) => s.site)];
  $('routeLegs').replaceChildren(...r.stops.map((s, i) => {
    const leg = k.legs?.[i];
    return routeEl('li', {}, routeEl('b', { textContent: `${i + 1}. ${s.site}` }), routeEl('span', { className: 'route-sub', textContent: `${names[i]}에서${leg ? ` ${routeFmtTime(leg.s)} · ${routeFmtKm(leg.m)}` : ''}${s.person ? '' : ' · 담당 표시 없음'}` }));
  }));
  await routeEnsureKakao();
  const km = window.kakao.maps;
  if (!routeState.map) routeState.map = new km.Map($('routeMap'), { center: new km.LatLng(ROUTE_OFFICE.lat, ROUTE_OFFICE.lng), level: 7 });
  routeState.map.relayout();
  for (const o of routeState.drawn) o.setMap(null);
  routeState.drawn = [];
  const bounds = new km.LatLngBounds();
  const color = ROUTE_COLORS[routeState.kind] || ROUTE_COLORS.RECOMMEND;
  // 내비 느낌: 옅은 그림자 → 흰 테두리 → 색 길 → 가운데 밝은 줄(+끝 화살표) 네 겹
  if (k.path?.length) {
    const path = k.path.map(([a, b]) => new km.LatLng(a, b));
    path.forEach((p) => bounds.extend(p));
    const line = (p, o) => routeState.drawn.push(new km.Polyline({ map: routeState.map, path: p, strokeStyle: 'solid', ...o }));
    line(path, { strokeWeight: 14, strokeColor: '#0b1a33', strokeOpacity: 0.16, zIndex: 1 });
    line(path, { strokeWeight: 11, strokeColor: '#ffffff', strokeOpacity: 1, zIndex: 1 });
    // 막힘 정도별 색 조각(내비처럼 원활 초록·서행 노랑·지체 주황·정체 빨강, 정보 없으면 길 종류 색). 같은 색은 이어 그린다
    let at = 0;
    for (const [state, color2, n] of routeRuns(k.roads, path.length, color)) {
      line(path.slice(at, at + n + 1), { strokeWeight: 7, strokeColor: color2, strokeOpacity: 1, zIndex: 2 });
      at += n;
    }
    line(path, { strokeWeight: 2, strokeColor: '#ffffff', strokeOpacity: 0.35, zIndex: 2 });
    for (const a of routeArrows(k.path, k.m)) {
      routeState.drawn.push(new km.CustomOverlay({ map: routeState.map, position: new km.LatLng(a.lat, a.lng), content: `<div class="route-arrow" style="transform:rotate(${a.deg}deg)"></div>`, xAnchor: 0.5, yAnchor: 0.5, zIndex: 2 }));
    }
  }
  const pin = (lat, lng, label, cls) => {
    const at = new km.LatLng(lat, lng);
    bounds.extend(at);
    routeState.drawn.push(new km.CustomOverlay({ map: routeState.map, position: at, content: `<div class="route-pin ${cls}" style="--route-c:${color}">${label}</div>`, yAnchor: 0.5, zIndex: 3 }));
  };
  pin(from.lat, from.lng, from.label, 'start');
  r.stops.forEach((s, i) => pin(s.lat, s.lng, s.label || String(i + 1), ''));
  routeState.map.setBounds(bounds);
}

// 일정 창의 [🚗 동선] 버튼: date = 'YYYY-MM-DD', items = 그날 일정 [{ title, memo }]
async function routeOpen(date, items) {
  const d = routeDialog();
  routeState.date = date;
  if (!d.open) d.showModal();
  routeState.merging = false;
  routeState.back = null;
  try {
    routeState.stops = await routeStops(items || []);
  } catch (err) {
    routeState.stops = [];
    routeMsg(err.message, true);
  }
  routeMakeCars();
  routeRender();
}

(function routeStyle() {
  if (document.getElementById('routeStyle')) return;
  const css = `
.sd-route{width:100%;margin:6px 0 2px}
.route-dialog{width:min(760px,96vw);max-height:94vh;padding:14px;border:0;border-radius:14px}
.route-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.route-head h2{font-size:1.05rem;margin:0}
.route-cars,.route-kinds,.route-carbtns{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px}
.route-car,.route-kind{padding:8px 12px;border-radius:8px;border:1px solid #c9ced6;background:#fff;color:#1d2430;font-size:.95rem}
.route-car.on,.route-kind.on{background:#1f6feb;border-color:#1f6feb;color:#fff}
#routeMerge.on{outline:2px solid #1f6feb}
.route-extra{margin-top:8px;display:grid;gap:6px}
.route-back{width:100%;margin-top:10px}
.route-back.on{outline:2px solid #1f6feb}
.route-loose{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:.9rem}
.route-pick{min-width:96px;padding:6px}
.route-sub{color:#5b6472;font-size:.85rem;margin:0}
.route-msg{margin:10px 0 6px;font-weight:600}
.route-map{width:100%;height:min(48vh,420px);border-radius:10px;background:#eef1f5}
.route-legs{margin:10px 0 0;padding-left:0;list-style:none;display:grid;gap:6px}
.route-legs li{display:grid;gap:2px}
.route-pin{min-width:28px;height:28px;padding:0 7px;border-radius:14px;background:var(--route-c,#2f6cf6);color:#fff;font:700 13px/24px sans-serif;text-align:center;border:2px solid #fff;box-shadow:0 0 0 1px rgba(11,26,51,.18),0 3px 8px rgba(11,26,51,.28);box-sizing:border-box}
.route-pin.start{background:#fff;color:#0b1a33;border-color:#0b1a33;font-size:12px;letter-spacing:-.02em}
.route-kind.on{background:var(--route-k,#2f6cf6);border-color:var(--route-k,#2f6cf6)}
.route-arrow{width:0;height:0;border-left:5px solid transparent;border-right:5px solid transparent;border-bottom:8px solid #fff;filter:drop-shadow(0 0 1px rgba(11,26,51,.55))}
.route-legend{display:flex;flex-wrap:wrap;gap:10px;margin:6px 0 0;font-size:.8rem;color:#5b6472}
.route-legend i{display:inline-block;width:18px;height:5px;border-radius:3px;margin-right:4px;vertical-align:middle}`;
  document.head.appendChild(Object.assign(document.createElement('style'), { id: 'routeStyle', textContent: css }));
})();
