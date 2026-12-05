// 신호가 약할 때 입력 보존: 보내지 못한 입력(계측값·사진·측량 파일)을 이 폰(IndexedDB)에 보관했다가 신호가 잡히면 자동으로 보낸다.
// 서버가 같은 clientId를 한 번만 받아 주므로 응답만 유실돼 다시 보내도 중복으로 쌓이지 않는다.
// 이 파일은 app.js보다 먼저 읽히므로, 화면 요소($)·api·state는 함수가 불릴 때만 쓴다.

const OUTBOX_DB = 'gyecheuk';
const OUTBOX_STORE = 'outbox';
const FLUSH_EVERY_MS = 30 * 1000;
const FLASH_MS = 4000;
const MAX_SERVER_TRIES = 5;
// 계산 모듈(Rust wasm)을 못 불러 저장을 멈춘 것(폰: drawing.js coreUnavailableError, 서버: Code.gs 거절 코드). 지우지 않고 보관했다가 다시 보낸다
const CORE_UNAVAILABLE = 'core_unavailable';
const CORE_UNAVAILABLE_TEXT = '계산 모듈을 아직 못 불러 저장을 멈추고 이 폰에 보관했습니다. 잠시 후 다시 시도합니다.';

let dbPromise = null;
let flushing = null;
let flashText = '';
let flashTimer = null;

function openDb() {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(OUTBOX_DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(OUTBOX_STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => { dbPromise = null; reject(req.error); };
  });
  return dbPromise;
}

async function runStore(mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(OUTBOX_STORE, mode);
    const req = fn(tx.objectStore(OUTBOX_STORE));
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

const outboxPut = (item) => runStore('readwrite', (s) => s.put(item));
const outboxDelete = (id) => runStore('readwrite', (s) => s.delete(id));
const outboxGet = (id) => runStore('readonly', (s) => s.get(id));
// 보관함에 그 항목이 그대로 있을 때만 고쳐 쓰거나 지운다(한 거래 안에서 확인·쓰기). 보내는 도중 사용자가 지운 항목을 되살리거나,
// 같은 id 로 새로 들어온 내용(실시간 줄은 id 가 고정이고 createdAt 만 바뀐다)을 옛 결과로 덮거나 지우지 않으려고
const outboxIfSame = (item, fn) => runStore('readwrite', (s) => {
  const req = s.get(item.id);
  req.onsuccess = () => { if (req.result && req.result.createdAt === item.createdAt) fn(s); };
  return req;
});
const outboxUpdate = (item) => outboxIfSame(item, (s) => s.put(item));
const outboxDeleteSent = (item) => outboxIfSame(item, (s) => s.delete(item.id));
const outboxAll = async () => (await runStore('readonly', (s) => s.getAll())).sort((a, b) => a.createdAt - b.createdAt);

// 서버가 입력 자체를 거부한 것: 다시 보내도 결과가 같으므로 바로 실패로 표시한다
const PERMANENT_ERRORS = ['invalid', 'bad_code', 'forbidden', 'expired', 'not_found', 'duplicate', 'bad_action', 'site_closed'];   // site_closed: 종료 현장(보관함에 '실패'로 남는다)

// 보내기에 실패했을 때: 'hold' 계산 모듈 없음(지우지 않고 다음 항목 계속) / 'stop' 지금은 멈추고 나중에 다시(신호 없음·잠김) / 'retry' 서버가 잠시 바쁜 것('server')이라 횟수를 올리고 다음 기회에 다시 / 'failed' 고칠 수 없으니 보관함에 실패로 표시
function classifyFailure(err, tries) {
  if (err.code === CORE_UNAVAILABLE) return 'hold';   // 계산 모듈(wasm) 없음(폰·서버): 지우지도 횟수를 세지도 않고 보관, 다음 항목은 계속
  if (err.network || err.code === 'locked') return 'stop';
  if (err.fields || PERMANENT_ERRORS.includes(err.code)) return 'failed';
  return tries + 1 >= MAX_SERVER_TRIES ? 'failed' : 'retry';
}

// 보관함 창에서 항목 아래에 보이는 상태 글
function outboxItemText(item) {
  if (item.state === 'failed') return `${STATE_TEXT.failed} · ${item.error ?? ''}`;
  if (item.tries > 0) return `다시 보낼 예정 (${item.tries}회 실패 · ${item.error ?? ''})`;
  return STATE_TEXT.wait;
}

// 측량 파일은 보관할 때는 File 그대로 두고, 보낼 때 base64로 바꾼다(15MB를 미리 부풀려 두지 않으려고)
async function requestBody(item) {
  if (!item.rawFiles) return item.payload;
  const files = {};
  for (const [kind, list] of Object.entries(item.rawFiles)) {
    files[kind] = [];
    for (const f of list) files[kind].push({ name: f.name, base64: await readFileAsBase64(f) });
  }
  return { entry: item.entry, files };
}

// 서버가 받아 준 뒤 화면이 할 일(도면 업로드: 목록에 넣기·캐시)을 맡긴다. 훅(onOutboxSent)은 drawing.js 가 정의한다. 훅이 실패해도 전송 결과는 그대로
function notifySent(item, data) {
  if (typeof onOutboxSent !== 'function') return;
  try { onOutboxSent(item, data); } catch (err) { console.warn('보낸 뒤 처리 실패', err); }
}

// 보내기 직전 화면이 항목을 고칠 기회(도면: 같은 이름 저장본과 합치기). 훅(beforeOutboxSend)은 drawing.js 가 정의한다. 실패하면 던진다(보내지 않음)
async function prepareForSend(item) {
  if (typeof beforeOutboxSend !== 'function') return item;
  return (await beforeOutboxSend(item)) || item;
}

// 같은 도면(현장·폴더·이름)이 아직 보관함에 있으면 그 옛 항목은 지운다: 새 항목이 그 뒤의 값까지 다 담고 있고, 같은 이름이라 서버에서도 덮어쓴다
function supersedes(a, b) {
  if (a.id === b.id || a.kind !== b.kind) return false;
  if (b.createdAt > a.createdAt) return false;   // 더 새 항목은 대신하지 못한다: 옛 저장을 보내는 동안 들어온 새 저장(아직 서버에 안 감)을 지우지 않게
  if (a.kind === 'drawing_notes') return !!a.payload?.fileId && a.payload.fileId === b.payload?.fileId;
  if (a.kind !== 'drawing') return false;
  const fa = a.payload?.file || {};
  const fb = b.payload?.file || {};
  return a.payload?.site === b.payload?.site && fa.subdir === fb.subdir && fa.name === fb.name;
}
async function dropSuperseded(item) {
  if (item.kind !== 'drawing' && item.kind !== 'drawing_notes') return;
  try {
    for (const old of await outboxAll()) if (supersedes(item, old)) await outboxDelete(old.id);
  } catch (err) { console.warn('보관함 옛 도면 정리 실패', err); }
}

// 바로 보내 보고, 신호 문제로 못 보내면 이 폰에 보관한다. 'sent' 또는 'queued'를 돌려주고,
// 서버가 거부한 경우(입력 오류 등)는 그대로 던져서 화면이 고치게 한다.
// background: 사진·파일처럼 수십 초 걸리는 저장은 보관함에 먼저 넣고 바로 'background'를 돌려준다. 전송은 보관함이 뒤에서 한다
// (앱을 닫아도 다음에 열 때 이어서 보낸다. 서버가 거부하면 맨 위 줄에 '전송하지 못한 입력'으로 남는다)
async function submitOrQueue(req, background = false) {
  let item = { ...req, createdAt: Date.now(), tries: 0, state: 'wait' };
  // 보관함(IndexedDB)을 못 쓰는 폰이면 예전처럼 기다려서 보낸다. 신호가 없으면 아래에서 'queued'
  if (background && navigator.onLine !== false && await outboxPut(item).then(() => true, () => false)) {
    await dropSuperseded(item);
    renderOutbox();
    flushOutbox();
    return 'background';
  }
  if (navigator.onLine !== false) {
    try {
      item = await prepareForSend(item);
      const data = await api(item.action, await requestBody(item));
      notifySent(item, data);
      await dropSuperseded(item);   // 보관함에 남은 같은 도면 옛 판이 나중에 올라가 새 판을 덮지 않게
      return 'sent';
    } catch (err) {
      if (!err.network && err.code !== CORE_UNAVAILABLE) throw err;
      if (err.code === CORE_UNAVAILABLE) flash(CORE_UNAVAILABLE_TEXT);
    }
  }
  try {
    await outboxPut(item);
  } catch {
    throw new Error('이 폰에 임시 보관하지 못했습니다. 신호가 잡히는 곳에서 다시 저장해 주세요.');
  }
  await dropSuperseded(item);
  renderOutbox();
  return 'queued';
}

// 보내는 도중에 새 항목이 들어오면(사진 저장을 연달아) 이번 차례가 끝난 뒤 한 번 더 돈다. 안 그러면 30초 뒤에야 보낸다
let flushAgain = false;
function flushOutbox() {
  if (!state.code) return Promise.resolve(0);
  if (flushing) {
    flushAgain = true;
    return flushing;
  }
  flushing = doFlush().finally(() => {
    flushing = null;
    if (flushAgain) {
      flushAgain = false;
      flushOutbox();
    }
  });
  return flushing;
}

async function doFlush() {
  let sent = 0;
  let items;
  try { items = (await outboxAll()).filter((i) => i.state !== 'failed'); } catch { return 0; }
  for (let item of items) {
    try {
      const cur = await outboxGet(item.id).catch(() => item);
      if (!cur) continue;   // 이번 차례 도중 새 저장본으로 바뀌어 지워진 항목
      item = cur;           // 같은 id 로 새 내용이 들어왔으면(실시간 줄) 새 것을 보낸다
      const ready = await prepareForSend(item);
      // 합치는 동안(서버에 묻느라 몇 초) 사용자가 지웠거나 같은 id 로 새 내용이 들어왔으면 이 판은 보내지 않는다. 새 내용은 다음 차례에 보낸다
      const now = await outboxGet(item.id).catch(() => item);
      if (!now || now.createdAt !== item.createdAt) { if (now) flushAgain = true; continue; }
      if (ready !== item) { item = ready; await outboxUpdate(item).catch(() => {}); }   // 합친 내용을 남겨 둔다(보내다 끊겨도 다음에 그대로)
      const data = await api(item.action, await requestBody(item));
      await outboxDeleteSent(item);   // 보내는 동안 같은 id 로 더 새 내용이 들어왔으면 남겨 두어 다음 차례에 보낸다
      sent += 1;
      notifySent(item, data);
    } catch (err) {
      if (err.isAuth) { signOut(); break; }
      const verdict = classifyFailure(err, item.tries);
      if (verdict === 'stop') break;
      if (verdict === 'hold') { flash(CORE_UNAVAILABLE_TEXT); continue; }   // 계산 모듈 없음: 지우지도 횟수도 안 세고 다음 항목 계속
      await outboxUpdate({ ...item, tries: item.tries + 1, state: verdict === 'failed' ? 'failed' : 'wait', error: errorText(err) })
        .catch((e) => console.warn('보관함 상태 저장 실패', e));
    }
  }
  if (sent > 0) {
    flash(`✓ 입력 ${sent}건을 서버에 올렸습니다`);
    reloadLists();
    window.reportDevice?.();   // 전송대기 건수가 줄었다 → PC 정보 탭에 알린다(보낸 게 있을 때만: 접속 코드가 맞다는 뜻)
  }
  await renderOutbox();
  return sent;
}

// 맨 위 안내 줄에 잠깐 보이는 알림(다른 알릴 것이 없을 때만 보인다)
function flash(text) {
  flashText = text;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { flashText = ''; renderOutbox(); }, FLASH_MS);
  renderOutbox();
}

// ---------- 화면: 맨 위 안내 줄과 보관함 창 ----------

const STATE_TEXT = { wait: '보내는 중·대기', failed: '보내지 못함' };

function netBarContent(items, offline, staleList) {
  const failed = items.filter((i) => i.state === 'failed').length;
  const waiting = items.length - failed;
  if (failed) return { text: `⚠ 전송하지 못한 입력 ${failed}건 — 확인이 필요합니다`, kind: 'err', action: '보기' };
  if (waiting && offline) return { text: `📡 신호 없음 · 입력 ${waiting}건을 보관 중 (잡히면 자동 전송)`, kind: 'warn', action: '보기' };
  if (waiting) return { text: `📤 입력 ${waiting}건을 보내는 중...`, kind: 'warn', action: '보기' };
  if (offline) return { text: '📡 신호 없음 · 입력은 이 폰에 보관되고, 잡히면 자동으로 전송됩니다', kind: 'warn', action: '' };
  if (staleList) return { text: '이전에 불러온 목록으로 열렸습니다. 새로고침하면 최신 목록이 됩니다', kind: 'warn', action: '새로고침' };
  if (flashText) return { text: flashText, kind: 'ok', action: '' };
  return { text: '', kind: '', action: '' };
}

async function renderOutbox() {
  let items = [];
  try { items = await outboxAll(); } catch { /* IndexedDB를 못 쓰는 환경: 보관함 없이 동작 */ }
  const bar = netBarContent(items, navigator.onLine === false, state.offline && navigator.onLine !== false);
  $('netBar').className = `netbar ${bar.kind}${bar.text ? '' : ' hidden'}`;
  $('netText').textContent = bar.text;
  show($('netAction'), bar.action !== '');
  $('netAction').textContent = bar.action;
  if ($('outboxDialog').open) renderOutboxList(items);
}

function renderOutboxList(items) {
  const ul = $('outboxList');
  if (items.length === 0) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = '보관 중인 입력이 없습니다.';
    ul.replaceChildren(li);
    return;
  }
  ul.replaceChildren(...items.map((item) => {
    const li = document.createElement('li');
    const meta = document.createElement('div');
    meta.className = 'meta';
    const title = document.createElement('b');
    title.textContent = item.label;
    const sub = document.createElement('small');
    sub.textContent = outboxItemText(item);
    meta.append(title, sub);
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'del';
    del.textContent = '삭제';
    del.addEventListener('click', async () => {
      if (!confirm(`'${item.label}' 입력을 보관함에서 지울까요?\n서버에는 아직 올라가지 않은 입력입니다.`)) return;
      await outboxDelete(item.id).catch(() => {});
      renderOutbox();
    });
    li.append(meta, del);
    return li;
  }));
}

// 실패로 표시된 것까지 모두 다시 보낸다. 보내는 동안 창의 버튼은 잠긴다
async function retryAll() {
  await withBusy($('outboxDialog'), async () => {
    try {
      for (const item of await outboxAll()) await outboxUpdate({ ...item, state: 'wait', tries: 0, error: '' });
    } catch (err) { console.warn('보관함 초기화 실패', err); }
    await renderOutbox();
    await flushOutbox();
    if (navigator.onLine === false) flash('📡 신호가 없어 보내지 못했습니다. 잡히면 자동으로 보냅니다');
  });
}

function initOutbox() {
  $('netAction').addEventListener('click', async () => {
    if ($('netAction').textContent === '새로고침') { location.reload(); return; }
    renderOutboxList(await outboxAll().catch(() => []));   // 창이 빈 채로 열리지 않게 목록을 먼저 채운다
    $('outboxDialog').showModal();
  });
  $('outboxClose').addEventListener('click', () => $('outboxDialog').close());
  $('outboxSend').addEventListener('click', retryAll);
  window.addEventListener('online', () => { renderOutbox(); flushOutbox(); });
  window.addEventListener('offline', renderOutbox);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') flushOutbox(); });
  setInterval(flushOutbox, FLUSH_EVERY_MS);
  renderOutbox();
}

if (typeof module !== 'undefined') module.exports = { CORE_UNAVAILABLE, classifyFailure, netBarContent, outboxItemText, supersedes, MAX_SERVER_TRIES };
