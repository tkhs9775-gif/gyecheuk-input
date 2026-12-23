const OTHER = '기타';
const MAX_DECIMALS = 4;
const STATUS_MS = 3000;
const SPLASH_MIN_MS = 1500; // keep the loading page up long enough to read as intentional, not a flash
const SPLASH_FADE_MS = 300;
const PHOTO_MAX_PX = 1280;
const PHOTO_QUALITY = 0.8;
const PHOTO_MAX_BYTES = 150 * 1024;
const PHOTO_MIN_QUALITY = 0.4;
const PHOTO_QUALITY_STEP = 0.1;
const PHOTO_SHRINK = 0.85;
const PHOTO_MIN_PX = 320;  // 이보다 작게는 줄이지 않는다(알아볼 수 없음)
const MAX_PHOTOS = 50;   // 서버(Code.gs) MAX_PHOTOS와 같다
const DRAFT_DELAY_MS = 500;
const WARM_DRAWING_MS = 4000;   // 홈이 뜨고 이만큼 뒤에 pdf.js 를 미리 받는다(시작 요청들과 겹치지 않게)
const WARM_GALLERY_MS = 5500;   // 홈이 뜨고 도면 예열 뒤 갤러리 앨범 목록·표지를 조용히 미리 받아 둔다
const MIN_TIMEOUT_MS = 30 * 1000;
const MAX_TIMEOUT_MS = 10 * 60 * 1000;
const BYTES_PER_MS = 15;   // 느린 신호를 초당 약 15KB로 보고 시간 제한을 잡는다
const BUILD = new URL(document.currentScript.src).searchParams.get('v') ?? '-';
// 화면에 보이는 버전(사용자 고정 규칙 2026-11-17): 배포 횟수 101 → "버전 1.01", 123 → "버전 1.23" (?v= 는 횟수 숫자 그대로 둔다: 새 파일 받기에 쓴다)
const VERSION_LABEL = /^\d+$/.test(BUILD) ? `버전 ${(Number(BUILD) / 100).toFixed(2)}` : `버전 ${BUILD}`;
const TABBED = ['home', 'drawing', 'cad', 'shot', 'gallery', 'near', 'info'];
const TZ = 'Asia/Seoul';   // 서버(Code.gs)가 날짜를 한국 시간으로 해석하므로 폰 시간대와 무관하게 맞춘다
const SURVEY = '측량';
const ISSUE_KINDS = ['', '파손', '망실', '접근 불가', '작동 불량'];
const MAX_SURVEY_FILES = 10;
const MAX_SURVEY_BYTES = 15 * 1024 * 1024;
const MB = 1024 * 1024;
const $ = (id) => document.getElementById(id);
const openedAt = Date.now();

// localStorage can throw (private mode, blocked data): the app must still work without it.
const store = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch { /* ignore */ } },
  remove(key) { try { localStorage.removeItem(key); } catch { /* ignore */ } },
};

const state = {
  code: store.get('code') ?? '',
  config: { names: [], sites: [], types: [], instruments: [], valueCounts: {} },
  latest: {},
  site: store.get('site') ?? '',
  type: '',
  issue: '',
  clientId: crypto.randomUUID(),
  shotId: crypto.randomUUID(),
  ready: false,   // 설정을 받아 화면을 그릴 수 있게 된 뒤에만 주소(#)에 따라 화면을 바꾼다
};

const FIELD_LABELS = { date: '날짜', site: '현장', user: '측정자', type: '계측기 종류', id: '계측기 ID', place: '위치', unit: '단위', value: '측정값', issue: '이상 상태', memo: '메모', photo: '사진', files: '파일', clientId: '입력 번호', fileId: '파일', subdir: '폴더', data: '야장 메모(너무 큼)', base64: '이미지', name: '파일 이름', size: '파일 크기(80MB 이하)', offset: '이어 받을 위치', token: '올리기 번호' };
const SERVER_ERRORS = {
  bad_code: '접속 코드가 맞지 않습니다.',
  locked: '시도가 너무 많습니다. 10분 후 다시 해주세요.',
  duplicate: '이미 있습니다.',
  expired: '입력한 지 24시간이 지나 앱에서는 고칠 수 없습니다. 관리자에게 문의해 주세요.',
  forbidden: '본인이 입력한 기록만 고칠 수 있습니다.',
  not_found: '기록을 찾을 수 없습니다. 이미 삭제됐을 수 있습니다.',
  invalid: '입력 내용을 확인해 주세요.',
  server: '서버가 잠시 바쁩니다. 잠시 후 다시 시도해 주세요.',
  core_unavailable: '서버 준비가 덜 됐습니다. 입력은 이 폰에 보관했고 잠시 후 다시 보냅니다.',
  upload_expired: '올리기가 오래 멈춰 처음부터 다시 올려야 합니다. 다시 눌러 주세요.',
  bad_action: '앱과 서버 버전이 맞지 않습니다. 정보 탭에서 새로고침해 주세요.',
  confirm: '현장 이름이 맞지 않습니다. 그대로 입력해 주세요.',
  site_closed: '종료된 현장이라 저장하지 않았습니다. 현장 관리에서 다시 진행하면 입력할 수 있습니다.',
  closed_exists: '종료 현장에 같은 이름이 있습니다. 현장 관리의 종료 현장에서 다시 진행해 주세요.',
  move_failed: 'Drive 폴더를 옮기지 못해 그대로 두었습니다. 잠시 후 다시 해 주세요.',
  drive_blocked: 'Drive가 이 파일의 내려받기를 막았습니다(유해 가능 판정 등). Drive 웹에서 파일을 열어 경고 내용을 확인해 주세요.',
};

// ---------- helpers ----------

const show = (el, isOn) => el.classList.toggle('hidden', !isOn);

// 상태 줄은 칸마다(#status, #shotStatus) 따로 지워진다
const statusTimers = {};
function setStatus(text, kind, id = 'status') {
  clearTimeout(statusTimers[id]);
  const el = $(id);
  el.textContent = text;
  el.className = kind;
  if (kind === 'ok') statusTimers[id] = setTimeout(() => { el.className = ''; }, STATUS_MS);
}

// 요청이 진행되는 동안 scope 안의 버튼을 모두 잠근다: 두 번 눌러도 요청은 한 번, 눌린 상태가 눈에 보인다
async function withBusy(scope, work) {
  const buttons = [...scope.querySelectorAll('button')].filter((b) => !b.disabled);
  for (const b of buttons) b.disabled = true;
  scope.setAttribute('aria-busy', 'true');
  try {
    return await work();
  } finally {
    for (const b of buttons) b.disabled = false;
    scope.removeAttribute('aria-busy');
  }
}

// 접속 코드가 틀렸을 때: 열린 창을 닫고 코드를 지워 자동 전송(보관함)이 틀린 코드로 계속 시도해 서버를 잠그지 않게 한다
function signOut() {
  for (const d of document.querySelectorAll('dialog[open]')) d.close();
  store.remove('code');
  state.code = '';
  showGate();
}

const networkError = (message) => Object.assign(new Error(message), { network: true });

// ---------- 읽기 우회(중계 서버 캐시) ----------
// 자주 여는 목록은 중계 서버(worker)가 기억했다 바로 준다. 느리거나(WORKER_WAIT_MS) 안 되면 예전처럼 구글 서버에 직접 묻는다. 쓰기는 늘 구글 서버로 직접
const CACHED_READS = new Set(['config', 'drawing_list', 'cad_list', 'photo_albums', 'photo_page']);   // worker/src/cache.js RULES 와 같다
const SLOW_CACHED_READS = new Set(['photo_albums', 'photo_page']);   // 냉각 상태 Apps Script 첫 응답이 완료될 때까지 충분히 기다려 중복 직접 호출을 피한다
const FORGET_ALL = new Set(['add_site', 'remove_site', 'close_site', 'reopen_site', 'add_user', 'remove_user', 'add_instrument']);
const FORGET_SITE = new Set(['drawing_upload', 'drawing_rename']);
const NAS_FIRST_READS = new Set(['config', 'drawing_list', 'cad_list']);   // NAS 에 먼저 묻는다(2026-12-23: 중계 서버는 0.16~0.32초, NAS 는 0.01초). 사진 목록은 중계 서버가 미리보기 링크도 기억해서 그대로 둔다
const NAS_WAIT_MS = 2500;   // NAS 가 이 안에 답하지 않으면 중계 서버에도 묻는다
const WORKER_WAIT_MS = 2500;
const WORKER_SLOW_WAIT_MS = 22000;
const WORKER_SKIP_MS = 5 * 60 * 1000;   // 바꿨다는 알림이 실패하면 이 시간(worker 캐시 최장 보관) 동안 구글 서버로만
let workerSkipUntil = 0;
let pendingForget = Promise.resolve();
const readCacheOn = () => typeof READ_CACHE !== 'undefined' && READ_CACHE && typeof PUSH_URL !== 'undefined' && !!PUSH_URL;

async function postJson(url, body, signal) {
  const res = await fetch(url, { method: 'POST', body, signal });
  let text = '';
  let data = null;
  try { text = await res.text(); data = JSON.parse(text); } catch (e) { if (e.name === 'AbortError') throw e; data = null; }
  return { res, data, got: text.length };
}

// 중계 서버 전용 엔드포인트(/thumbs, /photo_view). 미배포(404)이거나 캐시 꺼짐이면 null 을 돌려줘 앱이 GAS 로 자연스럽게 폴백한다
async function postWorker(path, payload = {}, signal) {
  await pendingForget;
  if (!readCacheOn() || Date.now() < workerSkipUntil) return null;
  const res = await fetch(PUSH_URL + path, {
    method: 'POST',
    body: JSON.stringify({ code: state.code, ...payload }),
    signal,
  });
  if (res.status === 404 || res.status === 400 || res.status === 503) return null;
  if (!res.ok) throw new Error(`worker ${res.status}`);
  let text = '';
  let data = null;
  try { text = await res.text(); data = JSON.parse(text); } catch (e) { if (e.name === 'AbortError') throw e; data = null; }
  if (!data || typeof data !== 'object' || !data.ok) return null;
  return data;
}

// Claude 창구(worker /ai/*, 2026-11-19). 키는 worker 에만 있다. 늘 { ok, ... } 를 돌려준다(실패도 { ok:false, error } — 화면이 aiErrorText 로 사람 말로 바꿔 보인다)
const AI_WAIT_MS = 120000;   // worker 가 Anthropic 을 90초 기다리고 한 번 더 해 볼 수 있다. 이보다 늦으면 포기(계획서는 OCR 로 넘어간다)
const AI_ERRORS = { ai_limit: '오늘 AI 물어보기 횟수를 다 썼습니다', ai_spend_limit: '이번 달 AI 사용 한도를 다 썼습니다. 관리자에게 알려 주세요', ai_not_configured: 'AI 가 아직 준비되지 않았습니다', offline: '인터넷이 연결되지 않았습니다', timeout: 'AI 응답이 너무 늦었습니다' };
const aiErrorText = (code) => AI_ERRORS[code] || 'AI 에 묻지 못했습니다';
async function postAi(path, payload) {
  if (typeof PUSH_URL === 'undefined' || !PUSH_URL) return { ok: false, error: 'no_server' };
  let res;
  try {
    res = await fetch(PUSH_URL + path, { method: 'POST', body: JSON.stringify({ code: state.code, device: deviceId(), ...payload }), signal: AbortSignal.timeout?.(AI_WAIT_MS) });
  } catch (err) { return { ok: false, error: err?.name === 'TimeoutError' ? 'timeout' : 'offline' }; }
  const data = await res.json().catch(() => null);
  return data && typeof data === 'object' ? data : { ok: false, error: `http_${res.status}` };
}

// 중계 서버 바이너리 엔드포인트(/thumbs GKT1 묶음, /photo_view JPEG, /pdf PDF 바이트).
// 서버가 바이너리(octet-stream·image/*·application/pdf)로 주면 Uint8Array 를 그대로 돌려주고,
// 구버전 Worker 나 모의 시험(JSON)이 응답하면 자동으로 JSON 으로 풀어 호환성을 지킨다.
async function postWorkerBinary(path, payload = {}, signal) {
  await pendingForget;
  if (!readCacheOn() || Date.now() < workerSkipUntil) return null;
  const res = await fetch(PUSH_URL + path, {
    method: 'POST',
    headers: { Accept: 'application/octet-stream, image/*, application/pdf, application/json' },
    body: JSON.stringify({ code: state.code, ...payload }),
    signal,
  });
  if (res.status === 404 || res.status === 400 || res.status === 503) return null;
  if (!res.ok) throw new Error(`worker ${res.status}`);
  const ct = String(res.headers?.get?.('content-type') || '').toLowerCase();
  if (ct.includes('application/octet-stream') || ct.startsWith('image/') || ct.includes('application/pdf')) {
    const ab = await res.arrayBuffer();
    return {
      ok: true,
      binary: true,
      bytes: new Uint8Array(ab),
      mime: ct.split(';')[0].trim(),
      headers: res.headers,
    };
  }
  let text = '';
  let data = null;
  try { text = await res.text(); data = JSON.parse(text); } catch (e) { if (e.name === 'AbortError') throw e; data = null; }
  if (!data || typeof data !== 'object' || !data.ok) return null;
  return { ok: true, binary: false, data, headers: res.headers };
}

const READ_REQUIRED_ARRAY = { config: 'sites', drawing_list: 'files', cad_list: 'files', photo_albums: 'albums', photo_page: 'files' };

// worker 답을 waitMs 까지 기다리고, 그 안에 안 오거나 실패하면 구글 서버에 직접 묻는다(그사이 worker 답이 먼저 오면 그걸 쓴다)
async function workerFirst(body, signal, direct, waitMs = WORKER_WAIT_MS, action = '') {
  await pendingForget;   // 방금 바꾼 것을 알리는 중이면 끝난 뒤에 읽는다(내가 올린 도면이 옛 목록에 빠져 보이지 않게)
  if (Date.now() < workerSkipUntil) return direct();
  const reqField = READ_REQUIRED_ARRAY[action];
  return new Promise((resolve, reject) => {
    let gas = null;
    const toGas = () => { if (!gas) { gas = direct(); gas.then(resolve, reject); } };
    const timer = setTimeout(toGas, waitMs);
    postJson(PUSH_URL + '/read', body, signal)
      .then((r) => {
        if (!r.res.ok || !r.data || typeof r.data !== 'object') throw new Error(`worker ${r.res.status}`);
        if (r.data.ok && reqField && !Array.isArray(r.data[reqField])) throw new Error('worker incomplete');
        clearTimeout(timer);
        resolve(r);
      })
      .catch(() => { clearTimeout(timer); toGas(); });
  });
}

// NAS 에 먼저 묻고, 늦거나 안 되면 중계 서버(기억해 둔 목록)에도 묻는다. 먼저 온 제대로 된 답을 쓰고, 둘 다 안 되면 NAS 쪽 실패를 알린다
function nasFirst(body, signal, direct, action) {
  const field = READ_REQUIRED_ARRAY[action];
  return new Promise((resolve, reject) => {
    let relay = null;
    const toRelay = () => {
      relay ??= pendingForget.then(() => {
        if (Date.now() < workerSkipUntil) throw new Error('worker skip');
        return postJson(PUSH_URL + '/read', body, signal);
      }).then((r) => {
        if (!r.res.ok || !r.data?.ok || !Array.isArray(r.data[field])) throw new Error(`worker ${r.res.status}`);
        resolve(r);
      });
      return relay;
    };
    const timer = setTimeout(() => toRelay().catch(() => {}), NAS_WAIT_MS);   // 중계도 안 되면 NAS 답을 계속 기다린다
    direct().then((r) => {
      if (!r.data || typeof r.data !== 'object') throw networkError('서버 응답이 올바르지 않습니다(배포 확인).');
      clearTimeout(timer);
      if (r.data.error === 'server') return toRelay().catch(() => resolve(r));   // NAS 가 탈이 났다고 답함: 기억해 둔 목록이라도 보인다
      resolve(r);
    }).catch((err) => { clearTimeout(timer); toRelay().catch(() => reject(err)); });
  });
}

// 쓰기에 성공하면 worker 에 그 현장(또는 전부) 목록을 버리라고 알린다
function forgetReads(action, payload, data) {
  if (!readCacheOn()) return;
  let scope = null;
  if (FORGET_ALL.has(action) || (action === 'cad_upload_chunk' && data.done)) scope = {};   // CAD 조각 요청에는 현장 이름이 없어 전부 버린다(올리기 끝날 때 한 번)
  else if (FORGET_SITE.has(action)) scope = { site: payload.site };
  else if (action === 'photo_delete') scope = { site: data?.site || '현장무관', albums: true, warm: true };
  else if (action === 'photo' || (action === 'save' && payload?.photos?.length)) {
    scope = { site: payload?.entry?.site || '현장무관', albums: true, warm: true };
  }
  if (!scope) return;
  pendingForget = fetch(PUSH_URL + '/forget', { method: 'POST', body: JSON.stringify({ code: state.code, ...scope }) })
    .then((res) => { if (!res.ok) throw new Error(`forget ${res.status}`); })
    .catch((err) => { console.warn('읽기 캐시 비우기 실패, 잠시 구글 서버로만 읽습니다', err); workerSkipUntil = Date.now() + WORKER_SKIP_MS; });
}

// One POST per call. A string body keeps it a "simple" request, so the browser skips the CORS preflight Apps Script cannot answer.
// Network trouble (offline, timeout, non-JSON page) is flagged err.network so callers can keep the input and retry later.
// The time limit grows with the body size: a slow signal needs longer for photos and survey files.
// opts.timeoutMs: 응답이 큰 요청(도면 받기 등)은 보내는 양이 작아도 받는 데 오래 걸리므로 시간 제한을 따로 준다(MAX_TIMEOUT_MS 까지)
async function api(action, payload = {}, opts = {}) {
  const body = JSON.stringify({ code: state.code, device: deviceId(), action, ...payload });   // device: 서버가 맞게 들어온 적 있는 기기를 기억해, 누가 코드를 여러 번 틀려도 이 폰은 잠그지 않는다
  const ctl = new AbortController();
  const byBody = Math.max(MIN_TIMEOUT_MS, body.length / BYTES_PER_MS);
  const timer = setTimeout(() => ctl.abort(), Math.min(MAX_TIMEOUT_MS, Math.max(byBody, opts.timeoutMs || 0)));
  const t0 = performance.now();
  let data;
  let got = 0;
  try {
    const direct = () => postJson(API_URL, body, ctl.signal);
    const waitMs = SLOW_CACHED_READS.has(action) ? WORKER_SLOW_WAIT_MS : WORKER_WAIT_MS;
    let ask = direct;
    if (readCacheOn() && NAS_FIRST_READS.has(action)) ask = () => nasFirst(body, ctl.signal, direct, action);
    else if (readCacheOn() && CACHED_READS.has(action)) ask = () => workerFirst(body, ctl.signal, direct, waitMs, action);
    ({ data, got } = await ask());
    // Apps Script answers JSON even for its own errors; an HTML page (sign-in, quota, broken deployment) is not a verdict on the input.
    if (!data || typeof data !== 'object') throw networkError('서버 응답이 올바르지 않습니다(배포 확인).');
  } catch (err) {
    window.perfApi?.(action, performance.now() - t0, body.length, got, err.name === 'AbortError' ? 'timeout' : 'network');
    if (err.network) throw err;
    throw networkError(err.name === 'AbortError' ? '서버 응답이 없어 중단했습니다. 신호를 확인하세요.' : '인터넷 연결을 확인하세요.');
  } finally {
    clearTimeout(timer);
  }
  window.perfApi?.(action, performance.now() - t0, body.length, got, data.ok ? 'ok' : String(data.error || 'error'));
  if (data.ok) {
    announceSaved(action, payload, data);
    forgetReads(action, payload, data);
    return data;
  }
  const err = new Error(SERVER_ERRORS[data.error] ?? '서버 오류');
  err.isAuth = data.error === 'bad_code';
  err.code = data.error;
  err.fields = data.fields;
  throw err;
}

// An instrument with no site is shared by every site.
const siteInstruments = () => state.config.instruments.filter((i) => !i.site || i.site === state.site);
const siteTypes = () => [...new Set(siteInstruments().map((i) => i.type))];
const instrumentsOf = (type) => siteInstruments().filter((i) => i.type === type);
const selectedInstrument = () => state.config.instruments.find((i) => i.id === $('instrument').value);
const decimalsOf = (n) => Math.min((String(n).split('.')[1] ?? '').length, MAX_DECIMALS);
const shortDate = (iso) => `${iso.slice(5, 7)}/${iso.slice(8, 10)}`;
const todayKst = () => new Date().toLocaleDateString('sv-SE', { timeZone: TZ });

// ---------- loading page ----------

let splashHideTimer = null;

async function hideSplash() {
  const wait = SPLASH_MIN_MS - (Date.now() - openedAt);
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  const splash = $('splash');
  splash.classList.add('leaving');
  splashHideTimer = setTimeout(() => show(splash, false), SPLASH_FADE_MS);
}

// 접속 코드를 다시 넣거나 다시 시도할 때도 같은 로딩 화면이 보인다
function showSplashLoading() {
  clearTimeout(splashHideTimer);
  const splash = $('splash');
  splash.classList.remove('leaving');
  show(splash, true);
  show($('splashError'), false);
  show($('splashLoading'), true);
}

function showSplashError(message) {
  showSplashLoading();
  $('splashMessage').textContent = message;
  show($('splashLoading'), false);
  show($('splashError'), true);
}

// ---------- screens ----------

function showScreen(name) {
  for (const id of ['gate', 'home', 'input', 'shot', 'gallery', 'drawing', 'cad', 'near', 'info']) show($(id), id === name);
  show($('tabbar'), TABBED.includes(name));
  for (const a of $('tabbar').children) a.setAttribute('aria-current', a.dataset.screen === (name === 'gallery' ? 'shot' : name) ? 'page' : 'false');
  window.scrollTo(0, 0);
}

function route() {
  if (!state.ready) return;
  for (const d of document.querySelectorAll('dialog[open]')) d.close();   // 안드로이드 뒤로가기(주소 이동)로 화면이 바뀌면 떠 있던 창도 닫는다
  const name = { '#input': 'input', '#shot': 'shot', '#gallery': 'gallery', '#drawing': 'drawing', '#cad': 'cad', '#near': 'near', '#info': 'info' }[location.hash] ?? 'home';
  hidePhotoViewer();
  showScreen(name);
  if (name === 'drawing') loadDrawingTab();
  if (name === 'cad' && typeof loadCadTab === 'function') loadCadTab();
  if (name === 'info') { renderInfo(); window.renderPushStatus?.(); }
  if (name === 'gallery') loadGallery();
  if (name === 'near') window.renderNearTab?.();   // nearby.js
}

function showGate() {
  showScreen('gate');
  $('code').focus();
}

// ---------- recent list ----------

function renderRecent(rows, emptyText = '아직 입력한 내역이 없습니다. 아래 「계측·측량 입력」에서 시작해 주세요.') {
  for (const id of ['recentInput']) {   // 홈의 최근 입력은 캘린더로 바뀌었다(2026-11-11). 입력 화면 목록만 남는다
    const ul = $(id);
    if (rows.length === 0) {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = emptyText;
      ul.replaceChildren(li);
      continue;
    }
    ul.replaceChildren(...rows.map((r) => {
      const li = document.createElement('li');
      const meta = document.createElement('div');
      meta.className = 'meta';
      const title = document.createElement('b');
      title.textContent = r.id;
      const sub = document.createElement('small');
      const fromDrawing = r.source === 'drawing';   // 도면에 찍어 저장한 동그라미 메모: 누르면 그 도면을 연다
      sub.textContent = fromDrawing ? `📐 도면 ${r.type} · ${r.date} · 눌러서 도면 보기` : `${r.type} · ${r.date}${r.canEdit ? ' · 눌러서 수정' : ''}`;
      meta.append(title, sub);
      li.classList.add('tap');
      li.tabIndex = 0;
      li.setAttribute('role', 'button');
      const open = () => (fromDrawing ? openRecentDrawing(r) : openEdit(r));
      li.addEventListener('click', open);
      li.addEventListener('keydown', (e) => { if (e.key === 'Enter') open(); });
      const val = document.createElement('div');
      if (fromDrawing) {
        val.className = 'val memo';
        val.textContent = String(r.value ?? '');
      } else if (r.issue) {
        val.className = 'val issue';
        val.textContent = `⚠ ${r.issue}`;
      } else {
        const multi = r.values?.length > 1;
        val.className = multi ? 'val multi' : 'val';
        val.textContent = multi ? r.values.join(' / ') : String(r.value ?? '-');
      }
      li.append(meta, val);
      return li;
    }));
  }
}

// 늦게 도착한 옛 응답이 새 목록을 덮어쓰지 않도록 요청마다 번호를 매긴다(측정자를 바꾸는 사이 등)
let recentSeq = 0;
let latestSeq = 0;

async function loadRecent() {
  const user = $('user').value;
  if (!user) {
    renderRecent([], state.config.names.length ? '측정자를 먼저 골라 주세요.' : '측정자가 없습니다. ⚙ 버튼에서 측정자를 추가해 주세요.');
    return;
  }
  const seq = ++recentSeq;
  // 지난번 목록을 먼저 보여 주고(구글 서버 왕복 1.5~2초를 기다리지 않게) 새 목록이 오면 바꾼다. 2026-11-17
  const saved = recentFromStore(user);
  renderRecent(saved ?? [], '최근 입력을 불러오는 중...');   // 저장분이 없으면 다른 측정자 목록이 남지 않게 비운다
  let rows;
  try {
    ({ rows } = await api('recent', { user }));
  } catch (err) {
    if (seq !== recentSeq) return;      // 그 사이 다른 측정자로 바뀌었으면 옛 요청의 실패는 화면에 내지 않는다
    if (saved && !err.isAuth) return;   // 신호가 없으면 지난 목록을 그대로 둔다(맨 위 netBar 가 신호 상태를 알린다)
    throw err;
  }
  if (seq !== recentSeq) return;
  const fresh = Array.isArray(rows) ? rows : [];
  store.set(RECENT_KEY_PREFIX + user, JSON.stringify(fresh));
  renderRecent(fresh);
}

const RECENT_KEY_PREFIX = 'recent_';
function recentFromStore(user) {
  try {
    const rows = JSON.parse(store.get(RECENT_KEY_PREFIX + user) ?? 'null');
    return Array.isArray(rows) ? rows : null;
  } catch { return null; }
}

async function loadLatest() {
  const seq = ++latestSeq;
  const { latest } = await api('latest');
  if (seq !== latestSeq) return;
  state.latest = latest ?? {};
  store.set('latest', JSON.stringify(state.latest));
  updateValueInfo();
}

// 목록을 못 받아도 입력은 막지 않는다: 사유를 목록 자리에 보여 주고, 코드가 틀렸으면 접속 화면으로
function listError(err) {
  if (err.isAuth) signOut();
  else renderRecent([], `최근 입력을 불러오지 못했습니다. ${errorText(err)}`);
}

const reloadLists = () => Promise.all([loadRecent(), loadLatest()]).catch(listError);

function readCached(key) {
  try { return JSON.parse(store.get(key) ?? 'null'); } catch { return null; }
}

// ---------- input form ----------

function renderTypes() {
  const box = $('types');
  box.replaceChildren(...[...siteTypes(), SURVEY, OTHER].map((type) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = type;
    b.dataset.type = type;
    b.setAttribute('aria-pressed', String(type === state.type));
    b.addEventListener('click', () => selectType(type));
    return b;
  }));
}

function renderIssues() {
  const box = $('issues');
  box.replaceChildren(...ISSUE_KINDS.map((issue) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = issue ? `⚠ ${issue}` : '정상 측정';
    if (issue) b.className = 'warn';
    b.dataset.issue = issue;
    b.setAttribute('aria-pressed', String(issue === state.issue));
    b.addEventListener('click', () => selectIssue(issue));
    return b;
  }));
}

function selectIssue(issue) {
  state.issue = issue;
  for (const b of $('issues').children) b.setAttribute('aria-pressed', String(b.dataset.issue === issue));
  const isSurvey = state.type === SURVEY;
  show($('valueCard'), !isSurvey && !issue);
  $('memo').placeholder = issue ? `예: ${issue} 상세 사유 또는 현장 상황` : '예: 우천 후 측정';
}

function selectType(type) {
  state.type = type;
  for (const b of $('types').children) b.setAttribute('aria-pressed', String(b.dataset.type === type));

  const isSurvey = type === SURVEY;
  if (isSurvey && state.issue) state.issue = '';
  const list = type === OTHER || isSurvey ? [] : instrumentsOf(type);
  $('instrument').replaceChildren(...list.map(instrumentOption));
  show($('instrumentField'), list.length > 0);
  // 계측기가 많을 때만 검색 칸을 보인다. 종류를 바꾸면 검색어를 비운다(다른 종류의 검색어로 목록이 잘려 보이지 않게)
  $('instrumentSearch').value = '';
  $('instrumentSearchNote').textContent = '';
  show($('instrumentSearchRow'), list.length >= INSTRUMENT_SEARCH_MIN && typeof searchFilter === 'function');
  show($('addInstrument'), !isSurvey);
  show($('otherTypeField'), type === OTHER);
  show($('freeIdField'), list.length === 0 && !isSurvey);
  // Survey files replace the value card and the photos.
  show($('surveyBox'), isSurvey);
  show($('issueField'), !isSurvey);
  show($('valueCard'), !isSurvey && !state.issue);
  show($('photoField'), !isSurvey);
  show($('entryKeepField'), !isSurvey);
  for (const b of $('issues').children) b.setAttribute('aria-pressed', String(b.dataset.issue === state.issue));
  updateValueInfo();
}

const INSTRUMENT_SEARCH_MIN = 8;   // 계측기가 이만큼 이상이면 위치 목록 위에 검색 칸
const instrumentOption = (i) => new Option(i.place ? `${i.id} · ${i.place}` : i.id, i.id);

// 계측기 검색: 위치 목록(select)을 맞는 것만으로 다시 채운다. 맞는 게 없으면 목록은 그대로 두고 안내만(빈 목록이면 저장 때 계측기 ID 가 비게 된다).
// 고르고 있던 계측기가 결과에 있으면 그대로, 없으면 첫 결과를 고른다
function filterInstruments() {
  const all = instrumentsOf(state.type);
  const query = $('instrumentSearch').value;
  const hits = searchFilter(all, query, (i) => `${i.id} ${i.place || ''}`);
  const note = $('instrumentSearchNote');
  if (!hits.length) { note.textContent = `'${query.trim()}' 검색 결과가 없습니다.`; return; }
  note.textContent = hits.length === all.length ? '' : `${all.length}개 중 ${hits.length}개`;
  const sel = $('instrument');
  const before = sel.value;
  sel.replaceChildren(...hits.map(instrumentOption));
  if (hits.some((i) => i.id === before)) sel.value = before;
  if (sel.value !== before) updateValueInfo();
}

// Load cells report one value per axis: those types show several inputs, filled in order (no axis names).
const MULTI_IDS = ['mv0', 'mv1', 'mv2'];
const valueCount = (inst) => (inst && state.type !== OTHER ? state.config.valueCounts?.[inst.type] ?? 1 : 1);
const signed = (n, digits) => `${n > 0 ? '+' : ''}${n.toFixed(digits)}`;

function updateValueInfo() {
  const inst = selectedInstrument();
  const count = valueCount(inst);
  show($('singleRow'), count === 1);
  show($('multiRow'), count > 1);
  MULTI_IDS.forEach((id, i) => show($(id).parentElement, i < count));
  const unit = inst && state.type !== OTHER ? inst.unit : '';
  $('unit').textContent = unit;
  for (const u of document.querySelectorAll('#multiRow .unit')) u.textContent = unit;

  const last = inst && state.type !== OTHER ? state.latest[inst.id] : undefined;
  const prev = $('prev');
  if (!last) {
    prev.textContent = inst ? '전회 기록 없음' : '';
    return;
  }
  const lastValues = last.values?.length ? last.values : [last.value];
  let text = `전회 ${lastValues.slice(0, count).join(' / ')} ${unit}${last.date ? ` (${shortDate(last.date)})` : ''}`;
  const raws = count > 1 ? MULTI_IDS.slice(0, count).map((id) => $(id).value.trim()) : [$('value').value.trim()];
  if (lastValues.length >= count && raws.every((r) => r !== '' && Number.isFinite(Number(r)))) {
    const deltas = raws.map((r, i) => signed(Number(r) - lastValues[i], Math.max(decimalsOf(r), decimalsOf(lastValues[i]))));
    text += ` · 변화 ${deltas.join(' / ')} ${unit}`;
  }
  prev.textContent = text;
}

function readForm() {
  const isOther = state.type === OTHER;
  const hasList = !$('instrumentField').classList.contains('hidden');
  const raw = $('value').value.trim();
  const count = hasList ? valueCount(selectedInstrument()) : 1;
  const values = state.issue ? undefined : (count > 1 ? MULTI_IDS.slice(0, count).map((id) => ($(id).value.trim() === '' ? null : Number($(id).value))) : undefined);
  return {
    clientId: state.clientId,
    site: state.site,
    weather: weatherRecord(),
    date: $('date').value,
    user: $('user').value,
    type: isOther ? $('otherType').value.trim() : state.type,
    id: hasList ? $('instrument').value : $('freeId').value.trim(),
    value: state.issue ? null : (values ? values[0] : (raw === '' ? null : Number(raw))),
    values,
    issue: state.issue || undefined,
    memo: $('memo').value.trim(),
  };
}

// Phone photos are several MB; shrink to <= PHOTO_MAX_BYTES so a weak signal can still send them.
// Lower quality first; if still too big at the floor, shrink the pixels and start over.
// toBlob encodes off the main thread, so the screen keeps painting while many photos are processed.
const toJpeg = (canvas, quality) => new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));

// source(사진·카메라 화면)를 PHOTO_MAX_BYTES 이하 JPEG로. 사진 올리기와 앱 안 카메라(camera.js)가 같은 규칙을 쓴다. 못 만들면 null
async function shrinkToJpeg(source, width, height) {
  let scale = Math.min(1, PHOTO_MAX_PX / Math.max(width, height));
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('사진을 처리할 메모리가 부족합니다. 사진 수를 줄여 다시 해 주세요.');
  try {
    for (;;) {
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
      let blob = null;
      for (let q = PHOTO_QUALITY; q >= PHOTO_MIN_QUALITY - 1e-9; q -= PHOTO_QUALITY_STEP) {
        blob = await toJpeg(canvas, q);
        if (blob && blob.size <= PHOTO_MAX_BYTES) return blob;
      }
      // ponytail: 더 줄이면 알아볼 수 없으니 최저 품질 결과를 그대로 보낸다. 서버 상한(약 500KB)이 마지막 안전망
      if (Math.max(canvas.width, canvas.height) <= PHOTO_MIN_PX) return blob;
      scale *= PHOTO_SHRINK;
    }
  } finally {
    canvas.width = 0;
  }
}

async function compressPhoto(file) {
  // 앱 안 카메라로 찍은 사진(이미 150KB 이하 JPEG)은 다시 풀지 않고 그대로 보낸다
  if (file.type === 'image/jpeg' && file.size <= PHOTO_MAX_BYTES) return { base64: await readFileAsBase64(file) };
  let bitmap;
  try { bitmap = await createImageBitmap(file); } catch { throw new Error(`'${file.name}' 사진을 읽을 수 없습니다(HEIC 등 지원되지 않는 형식). 다른 사진을 고르세요.`); }
  try {
    const blob = await shrinkToJpeg(bitmap, bitmap.width, bitmap.height);
    if (!blob) throw new Error(`'${file.name}' 사진을 변환하지 못했습니다. 다른 사진을 고르세요.`);
    return { base64: await readFileAsBase64(blob) };
  } finally {
    bitmap.close();
  }
}

// One at a time: compressing several full-size phone photos in parallel can exhaust memory.
async function readPhotos(files, onProgress) {
  const photos = [];
  for (const [i, file] of files.entries()) {
    onProgress?.(i + 1, files.length);
    photos.push(await compressPhoto(file));
  }
  return photos;
}

// 미리보기는 작게 줄인 사본으로: 원본 사진(장당 수 MB) 50장을 그대로 띄우면 폰 메모리가 모자라 화면이 멈춘다
const THUMB_PX = 176;   // 88px 칸 × 2(고해상도 화면)
async function thumbUrl(file) {
  try {
    const bitmap = await createImageBitmap(file, { resizeWidth: THUMB_PX, resizeQuality: 'medium' });
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext('2d').drawImage(bitmap, 0, 0);
    bitmap.close();
    const blob = await toJpeg(canvas, PHOTO_QUALITY);
    if (blob) return URL.createObjectURL(blob);
  } catch (err) {
    console.warn('미리보기 줄이기 실패, 원본으로 보여 줌', err);
  }
  return URL.createObjectURL(file);
}
// 한 장씩 차례로 줄인다: 50장을 한꺼번에 풀면 그 순간 메모리가 모자란다
let thumbQueue = Promise.resolve();
const queueThumb = (file) => (thumbQueue = thumbQueue.then(() => thumbUrl(file)));

// Photo chooser: camera button + gallery/file button (many at once).
// 안드로이드 앱에서는 촬영 버튼이 연속 촬영: 찍을 때마다 카메라가 다시 열리고, 뒤로가기를 누르면 찍은 사진이 한꺼번에 들어온다(MainActivity).
// 브라우저에서는 한 번에 한 장. The browser's own picker is what asks the phone for storage/gallery access; a web page cannot request it directly.
let nativeCamOnly = false;   // 앱 안 카메라를 못 열었으면 true(makePicker의 📷 촬영)
function makePicker(box) {
  let files = [];
  const previews = new Map();   // 사진 파일 → 줄인 미리보기 주소(약속). 사진을 빼도 남은 사진은 다시 줄이지 않는다
  const thumbs = document.createElement('ul');
  thumbs.className = 'thumbs';

  const button = (text, onClick) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn outline small';
    b.textContent = text;
    b.addEventListener('click', onClick);
    return b;
  };
  const makeInput = (extra) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.hidden = true;
    Object.assign(input, extra);
    input.addEventListener('change', () => {
      add([...input.files]);
      input.value = '';
    });
    return input;
  };
  const cam = makeInput({ multiple: true });   // 연속 촬영한 여러 장을 한 번에 받는다
  cam.setAttribute('capture', 'environment');
  const gallery = makeInput({ multiple: true });

  function add(picked) {
    const room = MAX_PHOTOS - files.length;
    if (picked.length > room) alert(`사진은 한 번에 ${MAX_PHOTOS}장까지 올릴 수 있습니다.`);
    files = files.concat(picked.slice(0, Math.max(room, 0)));
    render();
  }

  function render() {
    for (const [file, url] of previews) {
      if (!files.includes(file)) { url.then((u) => URL.revokeObjectURL(u)); previews.delete(file); }
    }
    thumbs.replaceChildren(...files.map((file, i) => {
      const li = document.createElement('li');
      const img = document.createElement('img');
      img.alt = file.name;
      if (!previews.has(file)) previews.set(file, queueThumb(file));
      previews.get(file).then((u) => { img.src = u; });
      const x = document.createElement('button');
      x.type = 'button';
      x.textContent = '✕';
      x.setAttribute('aria-label', '사진 빼기');
      x.addEventListener('click', () => { files = files.filter((_, j) => j !== i); render(); });
      li.append(img, x);
      return li;
    }));
  }

  // 📷 촬영: 앱 안 카메라(camera.js, 찍는 순간 150KB). 못 열면(APK 1.29 이하는 앱이 막음, 권한 거부) 기본 카메라로 대신 연다.
  // 한 번 못 열면 앱을 다시 켤 때까지 기본 카메라만 쓴다(권한 창에서 오래 머물면 cam.click()이 안 먹으니, 다시 누르면 바로 열리게)
  let camOpen = false;   // 카메라가 뜨기 전에 또 눌러도 두 번 열지 않는다
  const shoot = async () => {
    if (!camSupported() || nativeCamOnly) { cam.click(); return; }
    if (camOpen) return;
    camOpen = true;
    try {
      await openInAppCamera({ room: MAX_PHOTOS - files.length, onShot: (file) => add([file]) });
    } catch (err) {
      console.warn('앱 안 카메라를 못 열어 기본 카메라로 엽니다', err);
      nativeCamOnly = true;
      cam.click();
    } finally {
      camOpen = false;
    }
  };
  const row = document.createElement('div');
  row.className = 'row';
  row.append(button('📷 촬영', shoot), button('🖼 갤러리·파일', () => gallery.click()));
  box.append(row, cam, gallery, thumbs);
  return { files: () => files, clear: () => { files = []; render(); } };
}

const fmtSize = (n) => (n >= MB ? `${(n / MB).toFixed(1)}MB` : `${Math.max(1, Math.round(n / 1024))}KB`);

// Survey file chooser (GPS or QGIS): any file type, several at once, each removable.
function makeFilePicker(box) {
  let files = [];
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.hidden = true;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'btn outline small';
  button.textContent = '＋ 파일 선택';
  button.addEventListener('click', () => input.click());
  const list = document.createElement('ul');
  list.className = 'files';

  function render() {
    list.replaceChildren(...files.map((file, i) => {
      const li = document.createElement('li');
      const name = document.createElement('span');
      name.className = 'nm';
      name.textContent = file.name;
      const size = document.createElement('small');
      size.textContent = fmtSize(file.size);
      const x = document.createElement('button');
      x.type = 'button';
      x.textContent = '✕';
      x.setAttribute('aria-label', `${file.name} 빼기`);
      x.addEventListener('click', () => { files = files.filter((_, j) => j !== i); render(); });
      li.append(name, size, x);
      return li;
    }));
  }

  input.addEventListener('change', () => {
    const picked = [...input.files];
    input.value = '';
    const room = MAX_SURVEY_FILES - files.length;
    if (picked.length > room) alert(`파일은 한 칸에 ${MAX_SURVEY_FILES}개까지 올릴 수 있습니다.`);
    files = files.concat(picked.slice(0, Math.max(room, 0)));
    render();
  });

  box.append(button, input, list);
  return { files: () => files, clear: () => { files = []; render(); } };
}

const readFileAsBase64 = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(',')[1]);
  reader.onerror = () => reject(new Error(`'${file.name ?? '사진'}' 파일을 읽을 수 없습니다. 파일을 다시 골라 주세요.`));
  reader.readAsDataURL(file);
});

function surveyProblem() {
  const all = [...pickers.gps.files(), ...pickers.qgis.files()];
  if (all.length === 0) return 'GPS 파일이나 QGIS 파일을 하나 이상 선택해 주세요.';
  if (all.some((f) => f.size === 0)) return '비어 있는 파일이 있습니다. 빼고 다시 저장해 주세요.';
  if (all.reduce((sum, f) => sum + f.size, 0) > MAX_SURVEY_BYTES) return `파일 합계가 ${MAX_SURVEY_BYTES / MB}MB를 넘습니다. 나눠서 저장해 주세요.`;
  return '';
}

function surveyRequest() {
  const entry = { clientId: state.clientId, site: state.site, date: $('date').value, user: $('user').value, memo: $('memo').value.trim() };
  const rawFiles = { gps: [...pickers.gps.files()], qgis: [...pickers.qgis.files()] };
  const count = rawFiles.gps.length + rawFiles.qgis.length;
  return { id: entry.clientId, action: 'survey', label: `측량 파일 ${count}개 · ${state.site}`, entry, rawFiles };
}

const pickers = {};

function clearEntryFields() {
  for (const id of ['value', 'memo', 'otherType', 'freeId', ...MULTI_IDS]) $(id).value = '';
  selectIssue('');
  pickers.entry.clear();
  pickers.gps.clear();
  pickers.qgis.clear();
  updateValueInfo();
}

// ---------- draft (this phone only) ----------

let draftTimer = null;

function persistDraft() {
  const draft = {
    type: state.type,
    issue: state.issue,
    instrument: $('instrument').value,
    otherType: $('otherType').value,
    freeId: $('freeId').value,
    value: $('value').value,
    values: MULTI_IDS.map((id) => $(id).value),
    memo: $('memo').value,
    date: $('date').value,
    dateAuto: RustCore.dateIsAuto($('date').value, autoDate),   // 앱이 넣은 '오늘'이면 다음에 되살릴 때 그날의 오늘로 바꾼다(판단은 Rust resume.rs)
  };
  store.set('draft', JSON.stringify(draft));
}

function saveDraft() {
  persistDraft();
  setStatus('임시저장됨 (이 휴대폰에만 보관, 사진 제외)', 'ok');
}

// Every edit is kept on this phone, so closing the app or losing the page never loses typed values.
function autosaveDraft() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(persistDraft, DRAFT_DELAY_MS);
}

function restoreDraft() {
  let draft;
  try { draft = JSON.parse(store.get('draft') ?? 'null'); } catch { draft = null; }
  if (!draft || ![...siteTypes(), SURVEY, OTHER].includes(draft.type)) return false;
  selectType(draft.type);
  selectIssue(ISSUE_KINDS.includes(draft.issue) ? draft.issue : '');
  if ([...$('instrument').options].some((o) => o.value === draft.instrument)) $('instrument').value = draft.instrument;
  $('otherType').value = draft.otherType ?? '';
  $('freeId').value = draft.freeId ?? '';
  $('value').value = draft.value ?? '';
  MULTI_IDS.forEach((id, i) => { $(id).value = draft.values?.[i] ?? ''; });
  $('memo').value = draft.memo ?? '';
  if (RustCore.draftKeepsDate(!!draft.date, !!draft.dateAuto)) $('date').value = draft.date;   // 사람이 고른 날짜만 되살린다(표시가 없는 옛 저장본은 전처럼, 판단은 Rust resume.rs)
  updateValueInfo();
  return true;
}

// ---------- sites, people, instruments ----------

function errorText(err) {
  if (err.fields) return '확인해 주세요: ' + err.fields.map((f) => FIELD_LABELS[f] ?? f).join(', ');
  return err.message;
}

function fillSelect(el, items, wanted) {
  el.replaceChildren(...items.map((n) => new Option(n, n)));
  el.value = items.includes(wanted) ? wanted : (items[0] ?? '');
}

function renderPeople() {
  const { names, sites, types } = state.config;
  fillSelect($('site'), sites, state.site);
  state.site = $('site').value;
  fillSelect($('user'), names, $('user').value || store.get('user'));
  $('shotSite').replaceChildren(new Option('현장 무관', ''), ...sites.map((s) => new Option(s, s)));
  $('shotSite').value = state.site;
  $('typeList').replaceChildren(...types.map((t) => new Option(t)));
}

// The add_* replies carry the refreshed lists.
function applyConfig({ sites, closedSites, names, types, instruments, valueCounts }) {
  state.config = { ...state.config, sites, closedSites: closedSites || [], names, types, instruments, valueCounts };
  store.set('cfg', JSON.stringify(state.config));
}

function changeSite(site) {
  state.site = site;
  renderPeople();                 // 목록에 없는 이름이면 첫 현장으로 바로잡힌다
  store.set('site', state.site);
  renderTypes();
  selectType(siteTypes()[0] ?? OTHER);
  refreshWeather();
}

const PEOPLE = {
  site: { label: '현장', list: () => state.config.sites, add: 'add_site', remove: 'remove_site', note: '이미 저장된 기록과 사진은 지워지지 않습니다.' },
  user: { label: '측정자', list: () => state.config.names, add: 'add_user', remove: 'remove_user', note: '이미 저장된 기록은 지워지지 않습니다.' },
};
const NAME_RULE = '이름은 100자 이하여야 하고, 쉼표(,)를 쓰거나 = + - @ 로 시작할 수 없습니다.';

function renderManage() {
  for (const [kind, p] of Object.entries(PEOPLE)) {
    const names = p.list();
    $(`${kind}List`).replaceChildren(...(names.length ? names : ['']).map((name) => {
      const li = document.createElement('li');
      if (!name) { li.className = 'empty'; li.textContent = '아직 없습니다.'; return li; }
      const text = document.createElement('span');
      text.textContent = name;
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'del';
      del.textContent = '삭제';
      del.setAttribute('aria-label', `${name} 삭제`);
      del.addEventListener('click', () => managePeople(kind, 'remove', name));
      li.append(text);
      if (kind === 'site') li.append(siteButton('종료', `${name} 종료`, () => openCloseSite(name)));
      li.append(del);
      return li;
    }));
  }
  renderClosedSites();
}

const siteButton = (label, aria, onClick) => {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'act';
  b.textContent = label;
  b.setAttribute('aria-label', aria);
  b.addEventListener('click', onClick);
  return b;
};

// ⚙ 관리창 아래 '종료 현장' 묶음: 다시 진행 버튼
function renderClosedSites() {
  const closed = state.config.closedSites || [];
  $('closedSiteSum').textContent = `종료 현장 (${closed.length})`;
  $('closedSiteList').replaceChildren(...(closed.length ? closed : ['']).map((name) => {
    const li = document.createElement('li');
    if (!name) { li.className = 'empty'; li.textContent = '종료한 현장이 없습니다.'; return li; }
    const text = document.createElement('span');
    text.textContent = name;
    li.append(text, siteButton('다시 진행', `${name} 다시 진행`, () => reopenSite(name)));
    return li;
  }));
}

// 현장 종료: 이름을 그대로 따라 써야 종료 버튼이 켜진다(판단은 Rust sites.rs, 서버도 다시 본다). wasm 이 없으면 켜지지 않는다
let closingSite = '';
function openCloseSite(name) {
  closingSite = name;
  $('closeSiteName').textContent = name;
  $('closeSiteTyped').value = '';
  $('closeSiteError').textContent = window.RustCore?.isWasmReady?.() ? '' : '계산 모듈을 불러오는 중입니다. 잠시 후 다시 열어 주세요.';
  $('closeSiteGo').disabled = true;
  $('closeSiteDialog').returnValue = '';
  $('closeSiteDialog').showModal();
}
$('closeSiteTyped').addEventListener('input', () => {
  $('closeSiteGo').disabled = window.RustCore?.siteConfirm?.(closingSite, $('closeSiteTyped').value) !== true;
});
$('closeSiteDialog').addEventListener('close', async () => {
  const dlg = $('closeSiteDialog');
  const choice = dlg.returnValue;
  dlg.returnValue = '';
  if (choice !== 'close') return;
  await changeSiteState('close_site', { name: closingSite, confirm: $('closeSiteTyped').value });
});

async function reopenSite(name) {
  if (!confirm(`'${name}' 현장을 다시 진행할까요?
Drive 폴더를 종료 폴더에서 원래 자리로 옮기고, 다시 입력할 수 있게 됩니다.`)) return;
  await changeSiteState('reopen_site', { name });
}

async function changeSiteState(action, payload) {
  $('manageError').textContent = '';
  return withBusy($('manageDialog'), async () => {
    try {
      applyConfig(await api(action, { ...payload, user: $('user').value }));
    } catch (err) {
      if (err.isAuth) { signOut(); return false; }
      $('manageError').textContent = errorText(err);
      return false;
    }
    changeSite(state.site);   // 종료한 현장을 고르고 있었으면 첫 진행 현장으로 바로잡힌다
    renderManage();
    return true;
  });
}

// Removing only takes the name off the list: saved records, photos and instruments stay in the sheet.
async function managePeople(kind, op, name) {
  const p = PEOPLE[kind];
  if (op === 'remove' && !confirm(`${p.label} '${name}'을(를) 목록에서 삭제할까요?\n${p.note}`)) return false;
  $('manageError').textContent = '';
  return withBusy($('manageDialog'), async () => {
    try {
      applyConfig(await api(p[op], { name }));
    } catch (err) {
      if (err.isAuth) { signOut(); return false; }
      $('manageError').textContent = err.fields ? NAME_RULE : errorText(err);
      return false;
    }
    if (kind === 'site') {
      changeSite(op === 'add' ? name : state.site);
    } else {
      renderPeople();
      if (op === 'add') $('user').value = name;
      store.set('user', $('user').value);
      loadRecent().catch(listError);
    }
    renderManage();
    return true;
  });
}

// Drive에 폴더만 만들고 현장 목록에 없는 이름을 찾아 눌러서 추가하게 한다
async function scanDriveSites() {
  $('manageError').textContent = '';
  $('siteFound').replaceChildren(Object.assign(document.createElement('li'), { className: 'empty', textContent: 'Drive 폴더를 확인하는 중...' }));
  let sites;
  try {
    ({ sites } = await withBusy($('manageDialog'), () => api('drive_sites')));
  } catch (err) {
    if (err.isAuth) { signOut(); return; }
    $('siteFound').replaceChildren();
    $('manageError').textContent = errorText(err);
    return;
  }
  if (!Array.isArray(sites)) sites = [];
  $('siteFound').replaceChildren(...(sites.length ? sites : ['']).map((name) => {
    const li = document.createElement('li');
    if (!name) { li.className = 'empty'; li.textContent = '새로 가져올 폴더가 없습니다.'; return li; }
    const text = document.createElement('span');
    text.textContent = name;
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'btn primary small';
    add.textContent = '추가';
    add.addEventListener('click', async () => { if (await managePeople('site', 'add', name)) scanDriveSites(); });
    li.append(text, add);
    return li;
  }));
}

function openManage() {
  $('siteFound').replaceChildren();
  $('manageError').textContent = '';
  renderManage();
  $('manageDialog').showModal();
}

function openInstrumentDialog() {
  $('instSite').textContent = state.site ? `${state.site} 현장에 추가됩니다.` : '';
  $('iType').value = state.type !== OTHER ? state.type : '';
  $('instError').textContent = '';
  $('instDialog').showModal();
}

async function addInstrument(e) {
  e.preventDefault();
  const item = {
    site: state.site,
    id: $('iId').value.trim(),
    place: $('iPlace').value.trim(),
    type: $('iType').value.trim(),
    unit: $('iUnit').value.trim(),
  };
  if (!item.id || !item.type) { $('instError').textContent = '계측기 ID와 종류를 넣어 주세요.'; return; }
  $('instError').textContent = '';
  await withBusy($('instForm'), async () => {
    try {
      applyConfig(await api('add_instrument', { item }));
    } catch (err) {
      if (err.isAuth) { signOut(); return; }
      $('instError').textContent = err.fields ? `${errorText(err)} (${NAME_RULE})` : errorText(err);
      return;
    }
    $('instDialog').close();
    for (const id of ['iId', 'iPlace', 'iUnit']) $(id).value = '';
    renderPeople();
    renderTypes();
    selectType(item.type);
    $('instrument').value = item.id;
    updateValueInfo();
  });
}

// submitOrQueue 결과별 안내
const SAVED_TEXT = {
  sent: '저장됨 ✓',
  background: '저장됨 ✓ 사진·파일은 뒤에서 올립니다(맨 위 줄에서 확인, 앱을 닫아도 다음에 열 때 이어서 보냄)',
  queued: '신호가 약해 이 폰에 보관했습니다. 잡히면 자동으로 보냅니다.',
};

// 폰 사본은 덤이라 실패해도 저장 결과를 바꾸지 않는다. 사유는 콘솔에만 남긴다
const keepCopies = (photos, site) => saveCopiesToPhone(photos, site).catch((err) => console.warn('폰 사본 저장 실패', err));

// Photo without a measurement: any site, or none.
async function saveShot(e) {
  e.preventDefault();
  if ($('shotSave').disabled) return;
  const status = (text, kind) => setStatus(text, kind, 'shotStatus');
  if (pickers.shot.files().length === 0) { status('사진을 먼저 고르거나 찍어 주세요.', 'err'); return; }
  await withBusy($('shot').querySelector('.bar-bottom'), async () => {
    status('저장 중...', 'ok');
    try {
      const files = [...pickers.shot.files()];
      const entry = { clientId: state.shotId, site: $('shotSite').value, user: $('user').value, memo: $('shotMemo').value.trim() };
      const label = `사진 ${files.length}장 · ${entry.site || '현장 무관'}`;
      const photos = await readPhotos(files, (i, n) => status(`사진 줄이는 중... (${i}/${n})`, 'ok'));   // 150KB 이하로 줄인 사진: 클라우드와 폰 사본이 같은 파일
      status('저장 중...', 'ok');
      const result = await submitOrQueue({ id: entry.clientId, action: 'photo', label, payload: { entry, photos } }, true);
      window.optimisticGalleryPhoto?.(entry.site || '현장무관', photos, entry);
      store.set('shotKeep', $('shotKeep').checked ? '1' : '0');
      if ($('shotKeep').checked) keepCopies(photos, entry.site);
      status(SAVED_TEXT[result], 'ok');
      state.shotId = crypto.randomUUID();
      pickers.shot.clear();
      $('shotMemo').value = '';
    } catch (err) {
      if (err.isAuth) { signOut(); return; }
      status(`저장 실패: ${errorText(err)} 입력한 내용은 그대로 있습니다. 다시 저장을 눌러주세요.`, 'err');
    }
  });
}

// ---------- info tab ----------

const APK_URLS = {
  staff: 'https://github.com/tkhs9775-gif/gyecheuk-input/releases/download/latest/gyecheuk-input.apk',
  pro: 'https://github.com/tkhs9775-gif/gyecheuk-input/releases/download/latest/gyecheuk-input-pro.apk',
};

// 이 폰에 깔린 앱(APK)의 판 번호. 1.27 이하는 판 번호를 알려 주는 기능이 없어 0
function apkVersion() {
  try { return Number(window.AndroidApp?.version?.()) || 0; } catch { return 0; }
}
// 같은 판 번호 안의 빌드 번호. 빌드 번호를 알려 주는 기능이 없는 앱은 0(첫 1.34 포함)
function apkBuild() {
  try { return Number(window.AndroidApp?.build?.()) || 0; } catch { return 0; }
}
const apkSameVersion = () => apkVersion() === LATEST_APK;
// 판 번호가 낮거나, 최신 판 번호인데 빌드 번호가 낮으면 옛 앱
const apkOutdated = () => !!window.AndroidGallery && (apkVersion() < LATEST_APK || (apkSameVersion() && apkBuild() < LATEST_APK_BUILD));

function renderInfo() {
  const v = apkVersion();
  $('appVersion').textContent = `${VERSION_LABEL}${window.AndroidGallery ? ` (안드로이드 앱${v ? ` 1.${v}` : ''}${isProApp() ? ' Pro' : ''})` : ''}`;
  $('adminInfo').textContent = state.config.admin || '과장 정준업(Master)';
  show($('downloadApk'), !window.AndroidGallery);
  renderApkNotice();
  renderPerfLog();
}

// 정보 탭 '속도 기록': 도면 열기·저장 단계별 시간과 서버 요청 시간(최근 20건씩, perf.js)
function renderPerfLog() {
  const box = $('perfLog');
  if (!box) return;
  box.textContent = window.perfReport?.() || '아직 기록이 없습니다. 도면을 열거나 저장하면 여기에 단계별 시간이 쌓입니다.';
}

// 옛 앱이면 새 앱 설치 안내. 1.28부터는 버튼을 누르면 휴대폰 브라우저가 내려받는다(옛 앱 안에서는 내려받기가 안 돼 글로만 안내)
function renderApkNotice() {
  const box = $('apkNotice');
  show(box, apkOutdated());
  if (!apkOutdated()) return;
  const text = document.createElement('p');
  text.textContent = apkSameVersion()
    ? `알림 모양이 바뀐 새 앱(1.${LATEST_APK})이 나왔습니다. 번호는 같으니 아래 버튼으로 내려받아 덮어 설치해 주세요. 기존 입력은 그대로 남습니다.`
    : `새 앱(1.${LATEST_APK})이 나왔습니다. 서버를 옮겨서, 새 앱을 깔아야 신호가 약한 곳에서도 저장됩니다. 기존 입력은 그대로 남습니다.`;
  if (!apkVersion()) {
    const how = document.createElement('small');
    how.textContent = '관리자에게 받은 설치 파일(APK)을 눌러 덮어 설치하세요.';
    box.replaceChildren(text, how);
    return;
  }
  const link = document.createElement('a');
  link.className = 'btn primary wide apk-link';
  link.href = isProApp() ? APK_URLS.pro : APK_URLS.staff;
  link.textContent = '📱 새 앱 내려받기';
  box.replaceChildren(text, link);
}

// ---------- 기기별 버전(2026-11-12) ----------
// 모든 폰이 앱을 열 때 "측정자·웹판·앱·기기"를 시트 '기기버전'에 한 줄로 남긴다(같은 기기는 덮어씀). 목록은 Pro 앱 정보 탭에서만 보인다
const DEVICE_PING_MS = 6 * 60 * 60 * 1000;   // 판·측정자가 그대로면 6시간에 한 번만 보낸다(서버 요청 절약)

function deviceId() {
  let id = store.get('deviceId');
  if (!RustCore.deviceIdOk(id)) {   // 서버와 같은 규칙(Rust lock.rs device_ok)
    id = globalThis.crypto?.randomUUID?.() || `d-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    store.set('deviceId', id);
  }
  return id;
}

// 안드로이드 UA 의 기종(SM-S918N 등). 크롬이 기종을 'K' 로 가리면 userAgentData 로 다시 묻는다
async function deviceModel() {
  const ua = navigator.userAgent;
  let m = (ua.match(/Android [\d.]+; (?:[a-z]{2}-[a-z]{2}; )?([^;)]+?)(?: Build|\))/i) || [])[1] || '';
  if ((!m || m === 'K') && navigator.userAgentData?.getHighEntropyValues) {
    m = (await navigator.userAgentData.getHighEntropyValues(['model']).catch(() => ({}))).model || m;
  }
  return m || (/iPad/.test(ua) ? 'iPad' : /iPhone/.test(ua) ? 'iPhone' : /Windows/.test(ua) ? 'Windows PC' : '알 수 없음');
}

const deviceAppName = () => (window.AndroidGallery ? `안드로이드 앱${apkVersion() ? ` 1.${apkVersion()}` : ''}${isProApp() ? ' Pro' : ''}` : '브라우저');

// 2026-11-23: 보관함(outbox) 전송대기 건수도 함께 보낸다 → PC 정보 탭에서 기기별로 본다.
// 앱을 열 때와, 보관함이 실제로 몇 건 보낸 뒤(outbox.js doFlush — 접속 코드가 맞다는 뜻이라 틀린 코드로 잠김을 부르지 않는다)에 보낸다
async function reportDevice() {
  try {
    const user = store.get('user') || '';
    let pending = null;
    try { pending = (await outboxAll()).length; } catch { /* IndexedDB 없음: 건수 없이 보낸다 */ }
    const key = `${BUILD}|${deviceAppName()}|${user}|${pending}`;
    const last = readCached('devicePing') || {};
    if (last.key === key && Date.now() - (last.at || 0) < DEVICE_PING_MS) return;
    await api('device_ping', { device: { id: deviceId(), user, web: VERSION_LABEL, app: deviceAppName(), model: await deviceModel(), pending } });
    store.set('devicePing', JSON.stringify({ key, at: Date.now() }));
  } catch { /* 옛 서버(bad_action)·신호 없음: 다음에 앱을 열 때 다시 보낸다 */ }
}
window.reportDevice = reportDevice;

async function renderDevices() {
  const box = $('deviceList');
  box.textContent = '불러오는 중…';
  try {
    const { devices = [] } = await api('device_list');
    box.textContent = devices.length
      ? devices.map((d) => `${d.web === VERSION_LABEL ? '✅' : '⚠️'} ${d.user || '(측정자 없음)'} · ${d.web} · ${d.app} · ${d.model}${d.pending ? ` · 📤 대기 ${d.pending}건` : ''} · ${d.at.slice(5)}`).join('\n')
      : '아직 기록이 없습니다. 직원들이 앱을 한 번씩 열면 쌓입니다.';
  } catch (err) {
    box.textContent = err.code === 'bad_action' ? '서버(Code.gs)를 새 버전으로 배포하면 보입니다.' : '불러오지 못했습니다. 신호를 확인하세요.';
  }
}

// ---------- start ----------

// 설정·전회값·내 최근 입력을 서버에서 받는다. 새 서버는 boot 한 번(요청마다 1.5초 안팎), boot를 모르는 옛 서버는 config만 받고 나머지는 따로.
// 받는 사이 측정자를 바꾸거나 저장해서 더 새 목록을 부르면 그쪽이 이기도록 순번을 미리 올려 둔다
let autoDate = '';    // 앱이 측정일 칸에 넣은 '오늘'(openApp·다시 보일 때)
let lastBootAt = 0;   // 마지막으로 boot 를 부른 시각(다시 보일 때 새로 받을지 정한다)
function fetchBoot() {
  lastBootAt = Date.now();   // 받는 중에 다시 보여도 또 부르지 않는다
  return bootOrConfig().catch((err) => { lastBootAt = 0; throw err; });   // 못 받았으면 다음에 다시 보일 때 바로 다시 받는다
}
async function bootOrConfig() {
  const user = store.get('user') || '';
  const seq = { latest: ++latestSeq, recent: ++recentSeq, user };
  try {
    const res = await api('boot', { user });
    if (res.config && Array.isArray(res.config.sites)) return { ...res, seq };
  } catch (err) {
    if (err.code !== 'bad_action') throw err;
  }
  return { config: await api('config'), seq };
}

async function applyLists({ latest, rows, seq }) {
  if (!latest || !rows) { await reloadLists(); return; }   // 옛 서버
  if (seq.latest === latestSeq) {
    state.latest = latest;
    store.set('latest', JSON.stringify(latest));
    updateValueInfo();
  }
  if (seq.recent !== recentSeq) return;
  if (seq.user === $('user').value) renderRecent(rows);
  else await loadRecent().catch(listError);
}

// 화면을 목록으로 채운다. 서버 응답 전(지난번 목록)과 후에 모두 쓰인다
function openApp() {
  state.ready = true;
  renderPeople();
  refreshWeather();
  if ($('today')) $('today').textContent = new Date().toLocaleDateString('ko-KR', { timeZone: TZ, month: 'long', day: 'numeric', weekday: 'short' });
  autoDate = todayKst();
  $('date').value = autoDate;
  renderTypes();
  renderIssues();
  if (!restoreDraft()) selectType(siteTypes()[0] ?? OTHER);
  route();
  window.schedOnOpen?.();   // 홈 캘린더(schedule.js, app.js 다음에 읽힌다 — 아직이면 그쪽이 읽힐 때 스스로 그린다)
  if (apkOutdated()) flash(`📱 새 앱(1.${LATEST_APK})이 나왔습니다 · 정보 탭에서 확인`);
  // 홈이 뜬 뒤 한가할 때 도면 엔진(pdf.js)·갤러리 목록을 미리 받아 둔다: 탭을 처음 눌러도 기다리지 않는다
  setTimeout(() => { if (typeof warmDrawing === 'function') warmDrawing(); }, WARM_DRAWING_MS);
  setTimeout(() => { window.warmGallery?.(); }, WARM_GALLERY_MS);
}

// 뒤에서 받은 목록이 지난번과 다를 때만 다시 그린다. 고르던 종류·계측기와 적던 값은 그대로 둔다
function refreshConfig(config) {
  const changed = JSON.stringify(config) !== JSON.stringify(state.config);
  state.config = config;
  store.set('cfg', JSON.stringify(config));
  if (!changed) return;
  const inst = $('instrument').value;
  renderPeople();
  renderTypes();
  selectType([...siteTypes(), SURVEY, OTHER].includes(state.type) ? state.type : siteTypes()[0] ?? OTHER);
  if ([...$('instrument').options].some((o) => o.value === inst)) {
    $('instrument').value = inst;
    updateValueInfo();
  }
}

async function start(fresh = false) {
  // 지난번 목록이 있으면 서버를 기다리지 않고 바로 연다(신호가 없어도 입력은 폰에 보관된다). 최신 목록은 뒤에서 받아 바꿔 넣는다.
  // 접속 코드를 새로 넣었을 때(fresh)는 코드가 맞는지부터 확인한다
  const cached = fresh ? null : readCached('cfg');
  if (cached) {
    state.config = cached;
    state.latest = readCached('latest') ?? {};
    openApp();
    updateValueInfo();
    renderRecent([], '최근 입력을 불러오는 중...');
    await hideSplash();
    renderOutbox();
    refreshInBackground();
    if (typeof askSiteByGps === 'function') askSiteByGps();   // 1.21: GPS 로 가까운 현장 묻기(gps.js, 앱에서 켤 때 한 번)
    return;
  }
  showSplashLoading();
  let boot;
  try {
    boot = await fetchBoot();
  } catch (err) {
    if (err.isAuth) {
      signOut();
      hideSplash();
      alert(err.message);
      $('code').select();
      return;
    }
    showSplashError(err.network ? '서버에 연결할 수 없습니다. 인터넷 연결을 확인하세요.' : err.message);
    return;
  }
  state.config = boot.config;
  store.set('cfg', JSON.stringify(boot.config));
  state.offline = false;
  registerPush();
  reportDevice();
  openApp();
  await applyLists(boot);
  await hideSplash();
  renderOutbox();
  flushOutbox();
  if (typeof askSiteByGps === 'function') askSiteByGps();
}

async function refreshInBackground() {
  try {
    const boot = await fetchBoot();
    state.offline = false;
    refreshConfig(boot.config);
    registerPush();
    reportDevice();
    await applyLists(boot);
  } catch (err) {
    if (err.isAuth) { signOut(); alert(err.message); return; }
    if (err.network) state.offline = true;
    renderRecent([], err.network ? '신호가 없어 최근 입력을 불러오지 못했습니다. 신호가 잡히면 새로고침해 주세요.' : `최근 입력을 불러오지 못했습니다. ${errorText(err)}`);
  }
  renderOutbox();
  flushOutbox();
}

// 2026-11-18: 앱을 끄지 않고 뒤로 보냈다 다시 열면 시트에서 고친 계측기 목록이 안 바뀌었다(켤 때만 받았다).
// 다시 보일 때 무엇을 할지는 Rust(resume.rs resume_plan)가 정한다: 5분 넘게 지났으면 조용히 새로 받고,
// 자정이 지났으면 앱이 넣어 둔 측정일만 오늘로 바꾼다(사람이 고른 날짜는 그대로 — 어제 날짜로 저장되던 문제). 신호가 없으면 지금 화면을 그대로 둔다(보내기 대기는 outbox.js 가 따로 한다)
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState !== 'visible' || !state.ready || !state.code) return;
  const today = todayKst();
  const plan = RustCore.resumePlan(today, autoDate, $('date').value, Date.now(), lastBootAt);
  if (plan.setField) $('date').value = today;
  if (plan.rollDay) autoDate = today;
  if (plan.sched) window.schedOnOpen?.();   // 홈 일정·오늘의 공지 판
  if (!plan.fetchBoot) return;
  try {
    const boot = await fetchBoot();
    state.offline = false;
    refreshConfig(boot.config);
    await applyLists(boot);
  } catch (err) {
    if (err.isAuth) { signOut(); alert(err.message); }
  }
});

// ---------- events ----------

$('gateForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const code = $('code').value.trim();
  if (!code) { $('code').focus(); return; }
  state.code = code;
  store.set('code', code);
  withBusy($('gateForm'), () => start(true));
});

$('retry').addEventListener('click', () => withBusy($('splashError'), start));
window.addEventListener('hashchange', route);
// 바탕(어두운 부분)을 누르면 창이 닫힌다. Esc와 포커스 이동은 <dialog>가 알아서 한다
for (const dialog of document.querySelectorAll('dialog')) dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
$('user').addEventListener('change', () => { store.set('user', $('user').value); loadRecent().catch(listError); });
$('site').addEventListener('change', () => changeSite($('site').value));
$('manage').addEventListener('click', openManage);
$('weather').addEventListener('click', pickPlace);
$('editForm').addEventListener('submit', saveEdit);
$('editDelete').addEventListener('click', removeEntry);
$('editCancel').addEventListener('click', () => $('editDialog').close());
$('openManage').addEventListener('click', openManage);
$('reloadApp').addEventListener('click', () => location.reload());
// 블랙 테마 스위치: 머리 스크립트(index.html)가 Pro 앱·저장한 선택으로 처음 모양을 정하고, 여기서는 바꾼 값을 저장하고 바로 적용한다
// 선택 카드(현장·측정자·계측기 위치·사진 현장)는 카드 어디를 눌러도 목록을 연다: 브라우저는 라벨을 누르면 초점만 주고 목록은 안 열어, 닿는 곳이 아래 30~36px 뿐이었다
document.addEventListener('click', (e) => {
  const sel = e.target.closest?.('label.pick, label.select-card')?.querySelector('select');
  if (!sel || sel.contains(e.target) || sel.disabled) return;   // 선택 칸 자체나 그 안 항목(option)을 누른 것은 브라우저가 한다(라벨이 넘겨준 클릭 포함)
  // 열었으면 라벨의 기본 동작(선택 칸에 초점·클릭 넘기기)은 막는다: 방금 연 목록을 다시 건드리지 않게. 못 열면(옛 WebView) 전처럼 초점만
  try { sel.showPicker(); e.preventDefault(); } catch { /* showPicker 없음·거절 */ }
});
$('darkTheme').checked = document.documentElement.getAttribute('data-theme') === 'dark';
$('darkTheme').addEventListener('change', (e) => {
  const dark = e.target.checked;
  store.set('theme', dark ? 'dark' : 'light');
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#0A0D14' : '#F2F5FA');
});
$('manageClose').addEventListener('click', () => $('manageDialog').close());
for (const kind of Object.keys(PEOPLE)) {
  $(`${kind}Form`).addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $(`${kind}New`);
    const name = input.value.trim();
    if (name && await managePeople(kind, 'add', name)) input.value = '';
  });
}
$('siteScan').addEventListener('click', scanDriveSites);
$('addInstrument').addEventListener('click', openInstrumentDialog);
$('instCancel').addEventListener('click', () => $('instDialog').close());
$('instForm').addEventListener('submit', addInstrument);
$('shot').addEventListener('submit', saveShot);
$('instrument').addEventListener('change', updateValueInfo);
$('perfClear').addEventListener('click', () => { window.perfClear?.(); renderPerfLog(); });
// 정보 탭 '오류 기록': 펼칠 때만 중계 서버에서 읽는다(errlog.js). 옛 앱 사본에 errlog.js 가 없으면 칸을 숨긴다
async function renderErrlog() {
  const box = $('errlogList');
  box.textContent = '불러오는 중…';
  try { box.textContent = await window.errlogFetchReport(); } catch { box.textContent = '불러오지 못했습니다. 신호를 확인하세요.'; }
}
show($('errlogBox'), typeof window.errlogFetchReport === 'function');
$('errlogBox').addEventListener('toggle', () => { if ($('errlogBox').open) renderErrlog(); });
$('errlogReload').addEventListener('click', renderErrlog);
show($('deviceBox'), isProApp());   // 직원용 앱에는 안 보인다
$('deviceBox').addEventListener('toggle', () => { if ($('deviceBox').open) renderDevices(); });
$('deviceReload').addEventListener('click', renderDevices);
// 목록 검색(search.js). 옛 앱 사본에 search.js 가 없으면 검색 칸만 숨기고 나머지는 그대로
if (typeof attachListSearch === 'function') {
  $('instrumentSearch').addEventListener('input', debounce(filterInstruments));
  for (const kind of ['site', 'user']) attachListSearch($(`${kind}Search`), $(`${kind}List`), (li) => li.querySelector('span')?.textContent || '');
} else {
  for (const id of ['siteSearch', 'userSearch']) show($(id), false);
}
$('value').addEventListener('input', updateValueInfo);
MULTI_IDS.forEach((id, i) => {
  $(id).addEventListener('input', updateValueInfo);
  // Enter jumps to the next value; on the last one it submits as usual.
  $(id).addEventListener('keydown', (e) => {
    const next = MULTI_IDS[i + 1] && $(MULTI_IDS[i + 1]);
    if (e.key !== 'Enter' || !next || next.parentElement.classList.contains('hidden')) return;
    e.preventDefault();
    next.focus();
  });
});
$('draft').addEventListener('click', saveDraft);
$('input').addEventListener('input', autosaveDraft);
$('input').addEventListener('change', autosaveDraft);

$('input').addEventListener('submit', async (e) => {
  e.preventDefault();
  if ($('save').disabled) return;   // 저장 중에 다시 눌림
  const isSurvey = state.type === SURVEY;
  const problem = isSurvey ? surveyProblem() : '';
  if (problem) { setStatus(problem, 'err'); return; }
  if (!isSurvey && !confirmUnusual()) return;
  await withBusy($('input').querySelector('.bar-bottom'), async () => {
    setStatus('저장 중...', 'ok');
    let result;
    try {
      if (isSurvey) {
        result = await submitOrQueue(surveyRequest(), true);
      } else {
        const entry = readForm();
        const photos = await readPhotos(pickers.entry.files(), (i, n) => setStatus(`사진 줄이는 중... (${i}/${n})`, 'ok'));
        setStatus('저장 중...', 'ok');
        const label = entry.issue ? `⚠ ${entry.issue} · ${entry.id}` : `${entry.date} ${entry.id}`;
        // 사진이 있으면 뒤에서 보낸다. 값만 있으면 2초 안팎이라 기다려서, 서버가 거부하면 입력을 그대로 두고 고치게 한다
        result = await submitOrQueue({ id: entry.clientId, action: 'save', label, payload: { entry, photos } }, photos.length > 0);
        if (photos.length > 0) window.optimisticGalleryPhoto?.(entry.site || '현장무관', photos, entry);
        store.set('entryKeep', $('entryKeep').checked ? '1' : '0');
        if (photos.length > 0 && $('entryKeep').checked) keepCopies(photos, entry.site);
        // Not on the server yet: show this reading as the previous one so the next change is measured against it.
        if (result !== 'sent' && !entry.issue) state.latest[entry.id] = { value: entry.value, values: entry.values ?? [entry.value], date: entry.date };
      }
    } catch (err) {
      if (err.isAuth) { signOut(); return; }
      setStatus(err.fields ? errorText(err) : `저장 실패: ${errorText(err)} 입력한 값은 그대로 있습니다. 다시 저장을 눌러주세요.`, 'err');
      return;
    }
    // 저장은 끝났다: 아래는 뒷정리라 목록 갱신이 실패해도 '저장 실패'로 보이지 않는다
    setStatus(SAVED_TEXT[result], 'ok');
    state.clientId = crypto.randomUUID();
    clearTimeout(draftTimer);
    store.remove('draft');
    clearEntryFields();
    if (result === 'sent') await reloadLists();
  });
});

pickers.entry = makePicker($('photoBoxEntry'));
pickers.shot = makePicker($('photoBoxShot'));
pickers.gps = makeFilePicker($('gpsBox'));
pickers.qgis = makeFilePicker($('qgisBox'));
$('shotKeep').checked = store.get('shotKeep') !== '0';
$('entryKeep').checked = store.get('entryKeep') !== '0';
if (window.AndroidGallery) {
  $('shotKeepNote').textContent = '150KB 이하로 줄인 사진이 갤러리 「계측사진/현장이름」 폴더에 저장됩니다';
  $('entryKeepNote').textContent = '150KB 이하로 줄인 사진이 갤러리 「계측사진/현장이름」 폴더에 저장됩니다';
}
initOutbox();
if (typeof initDrawingModule === 'function') initDrawingModule();
initGps();
initGallery();
// file:// (앱 안의 오프라인 사본)에서는 서비스 워커를 쓸 수 없다. 그래도 앱은 그대로 동작한다
if ('serviceWorker' in navigator) navigator.serviceWorker.register(`sw.js?v=${BUILD}`).catch((err) => console.warn('서비스 워커 등록 실패', err));
// 폰 저장 공간이 모자랄 때 브라우저가 이 앱의 저장분(보관함의 아직 못 보낸 입력, 도면 캐시)을 통째로 지우지 않게 '지키기'를 요청한다(크롬은 묻지 않고 정한다)
try { navigator.storage?.persist?.().catch(() => {}); } catch { /* 지원 안 하는 브라우저 */ }

if (state.code) {
  start();
} else {
  showGate();
  hideSplash();
}
