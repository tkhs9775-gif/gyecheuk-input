// 회사차 도착 알림 (2026-11-30, 화면 버전 1.31 · Pro 앱 1.36 부터). Pro 앱에서만 보인다.
// 운전자: 정보 탭 [운행 시작] → 앱의 운행 서비스(CarService)가 위치를 읽고, 회사 반경에 들어오면 사무실 기기에 알린다.
//         언제 알릴지·언제 끝낼지는 Rust(android/rust-core/src/car.rs)가 정한다. 이 화면은 시작·종료와 상태 표시만 한다.
// 사무실: 정보 탭에서 '이 기기로 도착 알림 받기'를 켜고 [사무실 화면]을 띄워 둔다 — 지도·남은 거리·도착 기록·연결 끊김.
// 서버(중계 서버 /car, /car/office)에는 도착 기록과 회사 위치만 있다. 이동 중 위치는 서버도 이 화면도 저장하지 않는다.

const CAR_TICK_MS = 3000;               // 운행 상태·마지막 푸시를 다시 읽는 간격
const CAR_SERVER_MS = 60 * 1000;        // 사무실 화면이 서버에서 기록·설정을 다시 받는 간격
const CAR_RETRY_MS = 10 * 1000;         // 서버에 못 닿았을 때 다시 해 보는 간격
const CAR_STALE_MS = 2 * 60 * 1000;     // 이만큼 새 위치가 없으면 '신호 없음'으로 본다
const CAR_NOTE_MS = 15 * 1000;          // 카드의 안내 한 줄이 남아 있는 시간
const CAR_END_SHOW_MS = 10 * 60 * 1000; // 운행이 끝난 까닭을 카드에 보여 주는 시간
const CAR_HOME_M = 150;                 // 이 안이면 '도착'으로 적는다(car.rs HOME_M 과 같다)
const CAR_PLACE_MAX_ACC_M = 200;        // 회사 위치를 정할 때 이보다 부정확하면 다시 하게 한다
const CAR_LOG_ROWS = 20;
const CAR_SCREEN_KEY = 'car:screen';    // 사무실 화면을 띄워 둔 기기는 앱을 다시 열어도 그 화면으로 연다
const CAR_END_TEXT = {
  manual: '운행을 끝냈습니다',
  arrived: '회사에 도착해 운행이 끝났습니다',
  timeout: '12시간이 지나 운행이 끝났습니다',
  denied: '접속 코드가 바뀌어 운행이 멈췄습니다. 앱을 다시 열어 주세요',
  no_location: '위치를 읽을 수 없어 시작하지 못했습니다. 휴대폰 위치(GPS)를 켜 주세요',
  error: '운행을 시작하지 못했습니다. 앱을 다시 열고 눌러 주세요',
  killed: '휴대폰이 앱을 꺼서 운행이 멈췄습니다. [배터리 절약에서 이 앱 빼기]를 눌러 주세요',
};

const carState = {
  office: null,       // { lat, lng, radius, devices } — 서버에서 받은 회사 위치
  log: [],            // 도착 기록 [{ t, user, dist, eta }]
  joined: false,      // 이 기기가 도착 알림을 받는 사무실 기기인지
  serverOk: true,
  serverAt: 0,
  note: '',
  noteAt: 0,
  busy: false,
  open: false,
  auto: false,
  map: null,
  viewKey: '',
  arriveTs: 0,
};

// Pro 앱 1.36 부터 있는 다리. 없으면(직원용 앱·브라우저·옛 Pro 앱) 이 기능은 꺼져 있다
const carBridge = () => (typeof window !== 'undefined' && window.AndroidPro && typeof window.AndroidPro.carStart === 'function' ? window.AndroidPro : null);
const carKm = (m) => (Math.round(m) >= 1000 ? `${(m / 1000).toFixed(1)}km` : `${Math.round(m)}m`);
function carParse(text) {
  try { return JSON.parse(text || 'null'); } catch { return null; }
}
function carClock(t) {
  const d = new Date(t);
  const p2 = (n) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}

// ---------- 순수 함수: 화면에 적을 글 ----------

// 운전자 카드의 상태 [글, 색]. t = 앱이 적어 둔 운행 상태
function carTripText(t, now) {
  if (!t.running) return [t.why && CAR_END_TEXT[t.why] && now - t.at < CAR_END_SHOW_MS ? '운행 끝' : '운행 전', ''];
  if (t.dist < 0) return ['운행 중 · 위치 찾는 중', 'warn'];
  if (now - t.at > CAR_STALE_MS) return ['운행 중 · 위치를 못 받는 중', 'warn'];
  return [`운행 중 · 회사까지 ${carKm(t.dist)}`, 'ok'];
}

// 사무실 화면의 큰 글 [글, 색]. p = 마지막으로 받은 회사차 푸시
function carNowText(p, now) {
  if (!p) return ['운행 중인 차가 없습니다', ''];
  if (p.kind === 'carend') return [`${p.who} · 운행 종료 (${carClock(p.ts)})`, ''];
  if (now - p.ts > CAR_STALE_MS) return [`${p.who} · ${Math.round((now - p.ts) / 60000)}분 전 위치 · 새 신호 없음`, 'warn'];
  if (!(p.dist > CAR_HOME_M)) return [`${p.who} · 도착`, 'ok'];
  return [`${p.who} · 회사까지 ${carKm(p.dist)} · 약 ${p.eta}분`, p.kind === 'car' ? 'alert' : 'ok'];
}

// ---------- 앱·서버에서 읽기 ----------

function carTrip() {
  return carParse(carBridge()?.carState()) || { running: false, dist: -1, eta: 0, at: 0, why: '' };
}

// 사무실 기기가 마지막으로 받은 푸시(앱이 적어 둔 것, 값이 모두 글자다)
function carLastPush() {
  const o = carParse(carBridge()?.carLast());
  if (!o || !o.kind) return null;
  return { kind: o.kind, who: o.who || '회사차', lat: Number(o.lat), lng: Number(o.lng), dist: Number(o.dist), eta: Number(o.eta) || 0, ts: Number(o.ts) || 0 };
}

function carTakeServer(r) {
  carState.office = r.office || null;
  carState.log = Array.isArray(r.log) ? r.log : [];
  carState.joined = !!r.joined;
  carState.serverOk = true;
  carState.serverAt = Date.now();
}

async function carServer(body) {
  const r = await pushPost('/car/office', { token: pushToken(), ...body }).catch(() => null);
  if (!r || !r.ok) {
    carState.serverOk = false;
    carState.serverAt = Date.now() - CAR_SERVER_MS + CAR_RETRY_MS;   // 곧 다시 해 본다
    return r;
  }
  carTakeServer(r);
  return r;
}

function carNote(text) {
  carState.note = text;
  carState.noteAt = Date.now();
}

// ---------- 정보 탭 카드 ----------

function renderCarCard() {
  const card = $('carCard');
  if (!card) return;
  const pro = typeof isProApp === 'function' && isProApp();
  show(card, pro);
  if (!pro) return;
  const bridge = carBridge();
  show($('carNeedApk'), !bridge);
  show($('carBody'), !!bridge);
  if (!bridge) {
    $('carStatus').textContent = '새 앱 필요';
    $('carApkLink').href = APK_URLS.pro;
    return;
  }
  const now = Date.now();
  const t = carTrip();
  const [text, tone] = carTripText(t, now);
  $('carStatus').textContent = text;
  $('carStatus').dataset.tone = tone;
  $('carTrip').textContent = t.running ? '운행 종료' : '🚗 운행 시작';
  const ended = !t.running && now - t.at < CAR_END_SHOW_MS ? CAR_END_TEXT[t.why] : '';
  const note = now - carState.noteAt < CAR_NOTE_MS ? carState.note : '';
  $('carHint').textContent = note || ended || (t.running
    ? '화면을 꺼도, 다른 앱을 봐도 됩니다. 회사에 도착하면 저절로 끝납니다.'
    : '운전할 때 [운행 시작]을 누르면, 회사 근처에 왔을 때 사무실에 알립니다. 운행 중에만 위치를 읽습니다.');
  $('carJoin').checked = carState.joined;
  show($('carBattery'), !bridge.batteryFree());
}

async function carToggleTrip() {
  const bridge = carBridge();
  if (!bridge || carState.busy) return;
  if (carTrip().running) {
    if (confirm('운행을 끝낼까요?\n위치 읽기를 멈춥니다.')) bridge.carStop();
    renderCarCard();
    return;
  }
  carState.busy = true;
  try {
    const r = await carServer({ op: 'get' });
    if (!r || !r.ok) {
      carNote('서버에 닿지 못해 시작하지 못했습니다. 신호를 확인하고 다시 눌러 주세요.');
    } else if (r.office.lat == null) {
      alert('회사 위치가 아직 정해지지 않았습니다.\n사무실에 둔 기기에서 정보 탭 > [사무실 화면] > [회사 위치 정하기]를 먼저 눌러 주세요.');
    } else {
      const started = bridge.carStart(state.code, PUSH_URL, store.get('user') || '', r.office.lat, r.office.lng, r.office.radius);
      if (started === 'ok') flash('🚗 운행 시작 · 회사 근처에 오면 사무실에 알립니다');
      else if (started === 'need_location') carNote('위치 권한을 "정확한 위치"로 허용한 뒤 [운행 시작]을 다시 눌러 주세요. 창이 안 뜨면 휴대폰 설정 > 앱 > 키움 Pro > 권한 > 위치에서 허용합니다.');
      else carNote(CAR_END_TEXT.error);
    }
  } finally {
    carState.busy = false;
    renderCarCard();
  }
}

async function carSetJoin(on) {
  if (!pushToken()) {
    carNote('이 기기의 알림 주소를 아직 못 받았습니다. 잠시 뒤 다시 켜 주세요.');
  } else {
    const r = await carServer({ op: on ? 'join' : 'leave', user: store.get('user') || '' });
    if (!r || !r.ok) carNote(r?.error === 'too_many' ? '사무실 기기는 10대까지 넣을 수 있습니다.' : '바꾸지 못했습니다. 신호를 확인해 주세요.');
    else if (on) flash('이 기기로 회사차 도착 알림을 받습니다');
  }
  renderCarCard();
}

// ---------- 사무실 화면 ----------

async function carEnsureMap() {
  await ensureLeaflet();
  if (carState.map) return;
  const street = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: MAP_MAX_ZOOM, attribution: '© OpenStreetMap' });
  const sat = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: MAP_MAX_ZOOM, attribution: 'Esri' });
  const map = L.map('carMapView', { layers: [street] }).setView(KOREA_CENTER, 7);
  L.control.layers({ '일반 지도': street, '위성': sat }).addTo(map);
  carState.ring = L.circle(KOREA_CENTER, { radius: 1500, color: '#2B6FB3', weight: 2, fillOpacity: 0.08 });
  carState.home = L.circleMarker(KOREA_CENTER, { radius: 7, color: '#FFFFFF', weight: 3, fillColor: '#2B6FB3', fillOpacity: 1 });
  carState.dot = L.circleMarker(KOREA_CENTER, { radius: 11, color: '#FFFFFF', weight: 3, fillColor: '#E5484D', fillOpacity: 1 });
  carState.map = map;
}

function renderCarMap(p) {
  const { map, office } = carState;
  if (!map) return;
  const hasOffice = !!office && office.lat != null;
  const live = !!p && p.kind !== 'carend' && Number.isFinite(p.lat) && Number.isFinite(p.lng);
  if (hasOffice) {
    carState.ring.setLatLng([office.lat, office.lng]).setRadius(office.radius).addTo(map);
    carState.home.setLatLng([office.lat, office.lng]).addTo(map);
  } else {
    carState.ring.remove();
    carState.home.remove();
  }
  if (live) carState.dot.setLatLng([p.lat, p.lng]).addTo(map); else carState.dot.remove();
  // 회사 위치나 차 위치가 바뀔 때만 보기를 다시 맞춘다(사람이 지도를 움직여 보는 것을 3초마다 되돌리지 않게)
  const key = `${hasOffice ? `${office.lat},${office.lng},${office.radius}` : ''}|${live ? p.ts : ''}`;
  if (key === carState.viewKey) return;
  carState.viewKey = key;
  if (hasOffice && live) map.fitBounds(L.latLngBounds([[office.lat, office.lng], [p.lat, p.lng]]).pad(0.3), { maxZoom: 16 });
  else if (hasOffice) map.fitBounds(carState.ring.getBounds().pad(0.1));
  else if (live) map.setView([p.lat, p.lng], 15);
}

function renderCarScreen() {
  if (!carState.open) return;
  const p = carLastPush();
  const [text, tone] = carNowText(p, Date.now());
  $('carBig').textContent = text;
  $('carBig').dataset.tone = tone;
  const { office } = carState;
  $('carSub').textContent = !office ? '' : office.lat == null
    ? '회사 위치가 아직 없습니다 — 오른쪽 위 [회사 위치 정하기]를 눌러 주세요'
    : `${carState.joined ? '이 기기로 도착 알림을 받는 중' : '이 기기는 알림을 받지 않습니다(정보 탭에서 켜기)'} · 알림 반경 ${carKm(office.radius)}`;
  show($('carOffline'), navigator.onLine === false || !carState.serverOk);
  if (office && document.activeElement !== $('carRadius')) $('carRadius').value = String(office.radius);
  const rows = [...carState.log].reverse().slice(0, CAR_LOG_ROWS).map((x) => {
    const li = document.createElement('li');
    li.textContent = `${carClock(x.t)} · ${x.user} · 알림 때 회사까지 ${carKm(x.dist)}`;
    return li;
  });
  if (!rows.length) rows.push(Object.assign(document.createElement('li'), { textContent: '아직 도착 기록이 없습니다', className: 'empty' }));
  $('carLog').replaceChildren(...rows);
  renderCarMap(p);
  // 새 도착 알림이 왔으면 기록을 바로 다시 받는다
  if (p && p.kind === 'car' && p.ts !== carState.arriveTs) {
    carState.arriveTs = p.ts;
    carServer({ op: 'get' }).then(renderCarScreen);
  }
}

async function carOpenOffice() {
  const bridge = carBridge();
  if (!bridge || carState.open) return;
  carState.open = true;
  show($('carScreen'), true);
  // 안드로이드 뒤로가기가 앱을 닫지 않고 이 화면만 닫게 한 칸 넣어 둔다
  try { history.pushState({ carScreen: true }, ''); } catch (err) { console.warn('history 사용 불가', err); }
  bridge.keepScreenOn(true);
  store.set(CAR_SCREEN_KEY, '1');
  renderCarScreen();
  carServer({ op: 'get' }).then(renderCarScreen);
  try {
    await carEnsureMap();
  } catch (err) {
    console.warn('지도 불러오기 실패', err);
    $('carMapView').textContent = '지도를 불러오지 못했습니다. 신호를 확인한 뒤 화면을 다시 열어 주세요. (도착 알림은 그대로 옵니다)';
    return;
  }
  if (!carState.open) return;   // 받는 사이 닫았다
  carState.map.invalidateSize();
  carState.viewKey = '';
  renderCarScreen();
}

function carCloseNow() {
  if (!carState.open) return;
  carState.open = false;
  show($('carScreen'), false);
  carBridge()?.keepScreenOn(false);
  store.set(CAR_SCREEN_KEY, '');
  renderCarCard();
}

function carClose() {
  if (history.state?.carScreen) history.back(); else carCloseNow();
}

async function carSavePlace(lat, lng) {
  const r = await carServer({ op: 'place', lat, lng, radius: Number($('carRadius').value) });
  if (!r || !r.ok) alert('저장하지 못했습니다. 신호를 확인하고 다시 해 주세요.');
  renderCarScreen();
}

// 지금 이 기기가 있는 곳을 회사 위치로 정한다(사무실에 둔 기기에서 누른다)
function carSetPlace() {
  if (!navigator.geolocation) { alert('이 기기에서는 위치(GPS)를 쓸 수 없습니다.'); return; }
  $('carSub').textContent = '지금 위치를 찾는 중…';
  navigator.geolocation.getCurrentPosition((pos) => {
    const { latitude, longitude, accuracy } = pos.coords;
    if (!(accuracy <= CAR_PLACE_MAX_ACC_M)) {
      alert(`위치가 부정확합니다(오차 약 ${Math.round(accuracy)}m).\n창가나 건물 밖에서 다시 눌러 주세요.`);
      renderCarScreen();
      return;
    }
    if (confirm(`지금 이 기기가 있는 곳을 회사 위치로 정할까요?\n(오차 약 ${Math.round(accuracy)}m)\n\n운전자 폰은 다음 [운행 시작]부터 이 위치를 씁니다.`)) carSavePlace(latitude, longitude);
    else renderCarScreen();
  }, () => {
    alert('위치를 읽지 못했습니다.\n휴대폰 위치(GPS)와 이 앱의 위치 권한을 확인해 주세요.');
    renderCarScreen();
  }, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
}

function carChangeRadius() {
  const { office } = carState;
  if (office && office.lat != null) carSavePlace(office.lat, office.lng);
}

// ---------- 주기 점검·시작 ----------

function carTick() {
  if (!carBridge() || typeof state === 'undefined' || !state.ready) return;
  if (!carState.auto) {   // 사무실 화면을 띄워 뒀던 기기는 앱을 다시 열어도 그 화면으로
    carState.auto = true;
    if (store.get(CAR_SCREEN_KEY) === '1') carOpenOffice();
  }
  const due = Date.now() - carState.serverAt > CAR_SERVER_MS;
  if (carState.open) {
    renderCarScreen();
    if (due) carServer({ op: 'get' }).then(renderCarScreen);
  } else if (!$('info').classList.contains('hidden')) {
    renderCarCard();
    if (due) carServer({ op: 'get' }).then(renderCarCard);
  }
}

function initCar() {
  if (typeof document === 'undefined' || !$('carCard')) return;
  $('carTrip').addEventListener('click', carToggleTrip);
  $('carOffice').addEventListener('click', carOpenOffice);
  $('carJoin').addEventListener('change', (e) => carSetJoin(e.target.checked));
  $('carBattery').addEventListener('click', () => carBridge()?.askBatteryFree());
  $('carClose').addEventListener('click', carClose);
  $('carPlace').addEventListener('click', carSetPlace);
  $('carRadius').addEventListener('change', carChangeRadius);
  window.addEventListener('popstate', () => { if (!history.state?.carScreen) carCloseNow(); });
  window.addEventListener('hashchange', () => setTimeout(renderCarCard, 0));
  setInterval(carTick, CAR_TICK_MS);
  renderCarCard();
}

if (typeof module !== 'undefined') module.exports = { carTripText, carNowText, carKm, carClock, CAR_END_TEXT };
else initCar();
