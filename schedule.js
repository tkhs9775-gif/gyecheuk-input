// 홈 일정 캘린더(2026-11-11): 월 달력 + 고른 날의 일정 + 일정 기입(직접 / 주간 계획서 PDF·JPG·PNG 판독).
// 일정은 서버 시트 '일정' 탭에 쌓이고 모든 직원·PC 가 같이 본다(Code.gs schedule_list/add/delete).
// 판독 규칙은 schedule-parse.js(순수 함수). 여기서는 파일 → 글자 조각(PDF 글자층 또는 OCR 단어) 만들기와 화면만 맡는다.
// app.js 다음에 읽힌다: $, api, state, store, flash, errorText, todayKst 를 쓴다.

const SCHED_MAX_PAGES = 5;          // 계획서 PDF 는 보통 1쪽. 이보다 많으면 앞쪽만 읽는다
const SCHED_MIN_TEXT_ITEMS = 15;    // PDF 글자층 조각이 이보다 적으면 스캔본으로 보고 그림으로 OCR
const SCHED_MAX_FILE = 25 * 1024 * 1024;
const SCHED_SEND_CHUNK = 250;       // 서버 한 번에 300건까지
const SCHED_FILE_RE = /\.(pdf|jpe?g|png)$/i;

const sched = {
  month: '',          // 보고 있는 달 'YYYY-MM'
  selected: '',       // 고른 날 'YYYY-MM-DD'
  byDate: new Map(),  // 날짜 → 일정 목록(보이는 달력 범위만)
  memoBy: new Map(),  // 날짜 → 메모(상황 보고) 목록
  openMemos: new Set(),   // 그날 창에서 펼쳐 둔 메모 id
  filter: '',         // 그날 창 담당별 보기('' = 전체)
  seq: 0,
  import: null,       // { result, fileName, entries, checked:Set }
};

const schedPad = (n) => String(n).padStart(2, '0');
const schedIso = (y, m, d) => `${y}-${schedPad(m)}-${schedPad(d)}`;
const schedDow = (iso) => new Date(`${iso}T00:00:00Z`).getUTCDay();   // 0=일
const schedLabel = (iso) => `${Number(iso.slice(5, 7))}월 ${Number(iso.slice(8, 10))}일 (${'일월화수목금토'[schedDow(iso)]})`;

// 보이는 달력의 첫 칸(그달 1일이 든 주의 일요일)과 마지막 칸
function schedRange(month) {
  const [y, m] = month.split('-').map(Number);
  const first = schedIso(y, m, 1);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const from = SchedParse.addDays(first, -schedDow(first));
  const last = schedIso(y, m, days);
  const to = SchedParse.addDays(last, 6 - schedDow(last));
  return { from, to };
}

// 일정 제목이 지금 고른 현장과 같은 곳인지(띄어쓰기·괄호 꼬리 '(윤)' 무시, 앞 10글자 기준)
const schedNorm = (s) => String(s || '').replace(/\([^)]*\)/g, '').replace(/[\s\-·.,_]/g, '');
function schedMine(item) {
  const site = schedNorm(state.site);
  if (site.length < 3) return false;
  const t = schedNorm(item.title);
  return t.includes(site.slice(0, 10)) || site.includes(t.slice(0, 10));
}

function schedCacheKey(from) { return `sched:${from}`; }

async function schedLoad() {
  const { from, to } = schedRange(sched.month);
  const cached = (() => { try { return JSON.parse(store.get(schedCacheKey(from)) || 'null'); } catch { return null; } })();
  if (cached) schedSet(cached);
  const seq = ++sched.seq;
  try {
    const { items, memos } = await api('schedule_list', { from, to });
    if (seq !== sched.seq) return;
    const data = { items: Array.isArray(items) ? items : [], memos: Array.isArray(memos) ? memos : [] };
    store.set(schedCacheKey(from), JSON.stringify(data));
    schedSet(data);
    $('schedNote').textContent = '';
    if (!sched.openedFromPush) { sched.openedFromPush = true; takePushOpen(); }   // 알림을 눌러 켰으면 그 날 창
  } catch (err) {
    if (seq !== sched.seq) return;
    if (err.isAuth) { signOut(); return; }
    $('schedNote').textContent = err.code === 'bad_action'
      ? '서버가 아직 옛 버전이라 일정을 볼 수 없습니다(관리자: Code.gs 새 버전 배포).'
      : `${cached ? '저장해 둔 일정을 보여 줍니다. ' : ''}${err.network ? '신호가 없어 최신 일정을 받지 못했습니다.' : `일정을 불러오지 못했습니다. ${errorText(err)}`}`;
    if (!cached) schedSet({ items: [], memos: [] });
  }
}

// data = { items, memos } (예전 저장본은 일정 배열만)
function schedSet(data) {
  const list = Array.isArray(data) ? data : (data.items || []);
  sched.memoBy = new Map();
  for (const m of (Array.isArray(data) ? [] : data.memos || [])) {
    if (!m || !m.date) continue;
    if (!sched.memoBy.has(m.date)) sched.memoBy.set(m.date, []);
    sched.memoBy.get(m.date).push({ ...m, reads: Array.isArray(m.reads) ? m.reads : [] });
  }
  sched.byDate = new Map();
  for (const it of list) {
    if (!it || !it.date) continue;
    if (!sched.byDate.has(it.date)) sched.byDate.set(it.date, []);
    sched.byDate.get(it.date).push(it);
  }
  schedRender();
}

function schedRender() {
  if (!sched.month) return;
  const [y, m] = sched.month.split('-').map(Number);
  $('schedMonth').textContent = `${y}년 ${m}월`;
  const { from, to } = schedRange(sched.month);
  const today = todayKst();
  const cells = [];
  for (let d = from; d <= to; d = SchedParse.addDays(d, 1)) {
    const list = sched.byDate.get(d) || [];
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'sched-cell';
    if (d.slice(0, 7) !== sched.month) b.classList.add('out');
    if (schedDow(d) === 0) b.classList.add('sun');
    if (schedDow(d) === 6) b.classList.add('sat');
    if (d === today) b.classList.add('today');
    if (d === sched.selected) b.classList.add('sel');
    b.dataset.date = d;
    b.setAttribute('aria-pressed', String(d === sched.selected));
    b.setAttribute('aria-label', `${schedLabel(d)}${d === today ? ' 오늘' : ''} 일정 ${list.length}건${(sched.memoBy.get(d) || []).length ? ` 메모 ${(sched.memoBy.get(d) || []).length}건${(sched.memoBy.get(d) || []).some(schedMemoUnread) ? '(안 읽음)' : ''}` : ''}`);
    const num = document.createElement('span');
    num.className = 'n';
    num.textContent = String(Number(d.slice(8, 10)));
    b.append(num);
    if (list.some(SchedParse.isNotice)) {
      b.classList.add('notice');
      const n = document.createElement('span');
      n.className = 'nt';
      n.setAttribute('aria-hidden', 'true');
      n.textContent = '📢';
      b.append(n);
    }
    // 숫자 대신 점: 파란 점 = 일정 있음, 빨간 점 = 메모(상황 보고). 내가 아직 안 읽은 메모가 있으면 꽉 찬 빨강, 다 읽었으면 테두리만
    const memos = sched.memoBy.get(d) || [];
    if (list.length || memos.length) {
      const dots = document.createElement('span');
      dots.className = 'dots';
      dots.setAttribute('aria-hidden', 'true');
      if (list.length) { const s = document.createElement('i'); s.className = list.some(schedMine) ? 'dot s mine' : 'dot s'; dots.append(s); }
      if (memos.length) { const m = document.createElement('i'); m.className = memos.some(schedMemoUnread) ? 'dot m' : 'dot m read'; dots.append(m); }
      b.append(dots);
    }
    cells.push(b);
  }
  $('schedGrid').replaceChildren(...cells);
  schedRenderBoard();
  schedRenderDay();
}

// 담당 직원 한 글자마다 정해진 색(같은 사람은 늘 같은 색)
const SCHED_PERSON_COLORS = ['#2B6FB3', '#0E8A5F', '#B4561C', '#7A3FB8', '#C0306B', '#4E6A12'];
const schedPersonColor = (ch) => SCHED_PERSON_COLORS[ch.charCodeAt(0) % SCHED_PERSON_COLORS.length];

// 그날 일정 한 줄: [담당 직원 동그라미] 현장(굵게, 단어 단위 줄바꿈) / 시공사 · 비고 꼬리표 · 기입한 사람
function schedItemEl(it) {
  const { main, company, person } = SchedParse.splitTitle(it.title);
  const memoLine = SchedParse.isNotice(it);   // 공지(연차 등): 창 맨 위에 눈에 띄게
  const li = document.createElement('li');
  li.className = 'sd-item';
  if (schedMine(it)) li.classList.add('mine');
  if (memoLine) li.classList.add('memo');
  const who = document.createElement('span');
  who.className = 'sd-person';
  who.setAttribute('aria-hidden', 'true');
  if (person) { who.textContent = person; who.style.background = schedPersonColor(person); who.title = `담당 ${person}`; } else { who.textContent = memoLine ? '📢' : '·'; who.classList.add('none'); }
  const body = document.createElement('div');
  body.className = 'sd-body';
  const title = document.createElement('p');
  title.className = 'sd-main';
  title.textContent = memoLine ? SchedParse.noticeText(it.title) : main;
  body.append(title);
  const tags = document.createElement('p');
  tags.className = 'sd-tags';
  const tag = (text, cls) => { const t = document.createElement('span'); t.className = `sd-tag ${cls}`; t.textContent = text; tags.append(t); };
  if (schedMine(it)) tag('내 현장', 'mine');
  if (company) tag(company, 'company');
  if (memoLine) tag('공지', 'notice');
  if (it.memo && it.memo !== 'MEMO') tag(it.memo, 'memo');
  if (tags.childElementCount) body.append(tags);
  // 계획서에서 온 일정은 '누가 넣었나' 줄을 빼서 한 줄이라도 짧게(직접 기입한 것만 표시)
  if (it.user && !it.source) { const by = document.createElement('p'); by.className = 'sd-by'; by.textContent = `${it.user} 기입`; body.append(by); }
  // 줄을 누르거나 ✎ 를 누르면 수정 창, ✕ 는 바로 지우기(확인 후)
  body.addEventListener('click', () => schedOpenEdit(it));
  const edit = document.createElement('button');
  edit.type = 'button';
  edit.className = 'sched-del sched-edit';
  edit.setAttribute('aria-label', `${main} 일정 수정`);
  edit.textContent = '✎';
  edit.addEventListener('click', () => schedOpenEdit(it));
  const del = document.createElement('button');
  del.type = 'button';
  del.className = 'sched-del';
  del.setAttribute('aria-label', `${main} 일정 삭제`);
  del.textContent = '✕';
  del.addEventListener('click', () => schedDelete(it));
  li.append(who, body, edit, del);
  return li;
}

// 공지(연차 등)는 맨 위 → 내 현장 → 담당 직원별 → 이름순(같은 사람 일정이 붙어 보이게)
function schedSortDay(list) {
  return [...list].sort((a, b) => {
    const A = SchedParse.splitTitle(a.title); const B = SchedParse.splitTitle(b.title);
    return Number(SchedParse.isNotice(b)) - Number(SchedParse.isNotice(a)) || Number(schedMine(b)) - Number(schedMine(a)) || (A.person || '힣').localeCompare(B.person || '힣') || A.main.localeCompare(B.main);
  });
}

// 일이 많은 날: 창 위 꼬리표(전체·내 현장·공지·담당별)로 골라 보면 스크롤이 짧아진다. 고른 꼬리표는 앞뒤 날로 넘겨도 유지
const SCHED_FILTER_MIN = 6;
function schedFilterOf(key) {
  if (key === 'mine') return schedMine;
  if (key === 'notice') return SchedParse.isNotice;
  if (key.startsWith('p:')) return (it) => SchedParse.splitTitle(it.title).person === key.slice(2);
  return () => true;
}

function schedRenderFilter(all) {
  const box = $('schedFilter');
  const opts = [['', '전체', all.length]];
  const add = (key, label) => { const n = all.filter(schedFilterOf(key)).length; if (n && n < all.length) opts.push([key, label, n]); };
  add('mine', '내 현장');
  add('notice', '공지');
  for (const p of [...new Set(all.map((x) => SchedParse.splitTitle(x.title).person).filter(Boolean))].sort()) add(`p:${p}`, `담당 ${p}`);
  if (!opts.some(([k]) => k === sched.filter)) sched.filter = '';
  box.hidden = all.length < SCHED_FILTER_MIN || opts.length < 2;
  if (box.hidden) { sched.filter = ''; box.replaceChildren(); return; }
  box.replaceChildren(...opts.map(([key, label, n]) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'sd-chip';
    b.setAttribute('aria-pressed', String(key === sched.filter));
    if (key.startsWith('p:')) { const dot = document.createElement('i'); dot.style.background = schedPersonColor(key.slice(2)); b.append(dot); }
    b.append(`${label} ${n}`);
    b.addEventListener('click', () => { sched.filter = key; schedRenderDay(); $('schedList').scrollTop = 0; });
    return b;
  }));
}

// ---------- 날짜 메모(상황 보고) ----------
const schedMemoUnread = (m) => { const me = schedUser(); return m.user !== me && !m.reads.some((r) => r.user === me); };
const schedHm = (at) => (String(at || '').match(/\d{4}-\d{2}-\d{2} (\d{2}:\d{2})/) || [])[1] || '';   // 시각 형식이 아니면 비움

// 접힌 메모 한 장: 누르면 펼쳐지고, 처음 펼친 사람은 서버에 '확인'으로 남는다
function schedMemoEl(m) {
  const open = sched.openMemos.has(m.id);
  const li = document.createElement('li');
  li.className = `sd-memo${schedMemoUnread(m) ? ' unread' : ''}${open ? ' open' : ''}`;
  const head = document.createElement('button');
  head.type = 'button';
  head.className = 'sm-head';
  head.setAttribute('aria-expanded', String(open));
  const dot = document.createElement('i');
  dot.className = 'sm-dot';
  dot.setAttribute('aria-hidden', 'true');
  const who = document.createElement('span');
  who.className = 'sm-who';
  who.textContent = `메모 · ${m.user}${schedHm(m.at) ? ` ${schedHm(m.at)}` : ''}`;
  const st = document.createElement('span');
  st.className = 'sm-state';
  st.textContent = schedMemoUnread(m) ? '눌러서 확인' : `확인 ${m.reads.length}명`;
  head.append(dot, who, st);
  head.addEventListener('click', () => schedToggleMemo(m));
  li.append(head);
  if (open) {
    const body = document.createElement('div');
    body.className = 'sm-body';
    const text = document.createElement('p');
    text.className = 'sm-text';
    text.textContent = m.text;
    const reads = document.createElement('p');
    reads.className = 'sm-reads';
    reads.textContent = m.reads.length ? `확인: ${m.reads.map((r) => `${r.user}${schedHm(r.at) ? ` ${schedHm(r.at)}` : ''}`).join(' · ')}` : '아직 확인한 사람이 없습니다';
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'sm-del';
    del.textContent = '메모 삭제';
    del.addEventListener('click', () => schedDeleteMemo(m));
    body.append(text, reads, del);
    li.append(body);
  }
  return li;
}

async function schedToggleMemo(m) {
  if (sched.openMemos.has(m.id)) { sched.openMemos.delete(m.id); schedRenderDay(); return; }
  sched.openMemos.add(m.id);
  await schedToggleMemoRead(m);
}

// 펼친 메모를 '확인'으로 남긴다(처음 한 번만 서버에)
async function schedToggleMemoRead(m) {
  const unread = schedMemoUnread(m);
  if (unread) m.reads = [...m.reads, { user: schedUser(), at: '' }];   // 화면은 바로, 서버 기록은 뒤에서
  schedRender();
  if (!unread) return;
  try {
    const r = await api('memo_read', { user: schedUser(), id: m.id });
    if (Array.isArray(r.reads)) { m.reads = r.reads; schedRender(); }
  } catch (err) {
    if (err.isAuth) { signOut(); return; }
    m.reads = m.reads.filter((x) => x.at || x.user !== schedUser());
    schedRender();
    flash(`확인 기록을 남기지 못했습니다. ${errorText(err)}`);
  }
}

async function schedDeleteMemo(m) {
  if (!confirm(`${m.user} 님의 메모를 지울까요?`)) return;
  try {
    await withBusy($('schedDayDialog'), () => api('memo_delete', { id: m.id }));
    flash('메모를 지웠습니다');
    await schedLoad();
  } catch (err) {
    if (err.isAuth) { signOut(); return; }
    alert(`지우지 못했습니다. ${errorText(err)}`);
  }
}

// date·text: 일정 기입 창의 [메모] 전환에서 넘어올 때 그 창에 적던 날짜·글을 이어받는다
function schedOpenMemo(date, text) {
  $('schedMemoDay').value = (typeof date === 'string' && date) || sched.selected || todayKst();
  $('schedMemoDate').textContent = `작성자 ${schedUser()}`;
  $('schedMemoText').value = typeof text === 'string' ? text : '';
  $('schedMemoError').textContent = '';
  if ($('schedDayDialog').open) $('schedDayDialog').close();
  $('schedMemoDialog').showModal();
  $('schedMemoText').focus();
}

async function schedSubmitMemo(e) {
  e.preventDefault();
  const text = $('schedMemoText').value.trim();
  if (!text) { $('schedMemoError').textContent = '내용을 적어 주세요.'; $('schedMemoText').focus(); return; }
  const date = $('schedMemoDay').value;
  if (!date) { $('schedMemoError').textContent = '날짜를 골라 주세요.'; return; }
  try {
    await withBusy($('schedMemoForm'), () => api('memo_add', { user: schedUser(), date, text }));
    $('schedMemoDialog').close();
    flash('메모를 남겼습니다');
    await schedLoad();
    schedOpenDay(date);
  } catch (err) {
    if (err.isAuth) { signOut(); return; }
    $('schedMemoError').textContent = err.code === 'bad_action' ? '서버가 아직 옛 버전입니다(관리자: Code.gs 새 버전 배포).' : `저장하지 못했습니다. ${errorText(err)}`;
  }
}

function schedRenderDay() {
  const d = sched.selected;
  if (!d) return;
  const all = schedSortDay(sched.byDate.get(d) || []);
  const memos = [...(sched.memoBy.get(d) || [])].sort((a, b) => String(b.at).localeCompare(String(a.at)));   // 새 메모가 위
  $('schedDayTitle').textContent = `${schedLabel(d)}${d === todayKst() ? ' · 오늘' : ''}`;
  const people = [...new Set(all.map((x) => SchedParse.splitTitle(x.title).person).filter(Boolean))];
  const parts = [];
  if (all.length) parts.push(`일정 ${all.length}건`);
  if (memos.length) parts.push(`메모 ${memos.length}건`);
  if (people.length) parts.push(`담당 ${people.join('·')}`);
  $('schedDaySub').textContent = parts.join(' · ');
  $('schedDayRoute').hidden = !people.length;   // 담당 표시가 있는 날만 [동선](route.js)
  schedRenderFilter(all);
  const list = all.filter(schedFilterOf(sched.filter));
  const ul = $('schedList');
  if (!all.length && !memos.length) {
    const li = document.createElement('li');
    li.className = 'sd-empty';
    li.textContent = '이 날 일정이 없습니다. 아래 「＋ 일정 기입」으로 추가하세요.';
    ul.replaceChildren(li);
    return;
  }
  ul.replaceChildren(...memos.map(schedMemoEl), ...list.map(schedItemEl));
}

// 날짜를 누르면 그날 일정 창. 창 안 ‹ › 로 앞뒤 날(달이 바뀌면 달력도 따라간다)
function schedOpenDay(d) {
  sched.selected = d;
  if (d.slice(0, 7) !== sched.month) schedGo(d.slice(0, 7), d);
  else schedRender();
  if (!$('schedDayDialog').open) $('schedDayDialog').showModal();
  $('schedList').scrollTop = 0;
}

function schedGo(month, selected) {
  sched.month = month;
  if (selected) sched.selected = selected;
  schedRender();
  schedLoad();
}

function schedShift(delta) {
  const [y, m] = sched.month.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1 + delta, 1));
  const month = `${t.getUTCFullYear()}-${schedPad(t.getUTCMonth() + 1)}`;
  const keepDay = Math.min(Number(sched.selected.slice(8, 10)), new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate());
  schedGo(month, `${month}-${schedPad(keepDay)}`);
}

async function schedDelete(it, busyEl = $('schedDayDialog')) {
  if (!confirm(`'${SchedParse.splitTitle(it.title).main}' 일정을 지울까요?\n(${schedLabel(it.date)})`)) return false;
  try {
    await withBusy(busyEl, () => api('schedule_delete', { ids: [it.id] }));
    flash('일정을 지웠습니다');
    await schedLoad();
    return true;
  } catch (err) {
    if (err.isAuth) { signOut(); return false; }
    alert(`지우지 못했습니다. ${errorText(err)}`);
    return false;
  }
}

const schedUser = () => $('user').value || state.config.names?.[0] || '미지정';

async function schedSend(items, source) {
  let added = 0;
  let skipped = 0;
  for (let i = 0; i < items.length; i += SCHED_SEND_CHUNK) {
    const r = await api('schedule_add', { user: schedUser(), items: items.slice(i, i + SCHED_SEND_CHUNK), source });
    added += r.added || 0;
    skipped += r.skipped || 0;
  }
  return { added, skipped };
}

// ---------- 기입 창 ----------

// 같은 창을 기입·수정에 함께 쓴다. sched.editing 이 있으면 수정(파일 버튼 숨김, 삭제 버튼 보임)
function schedFormMode(item) {
  sched.editing = item || null;
  $('schedAddTitle').textContent = item ? '일정 수정' : '일정 기입';
  $('schedAddSubmit').textContent = item ? '저장' : '기입';
  $('schedFileBtn').hidden = Boolean(item);
  $('schedFileHint').hidden = Boolean(item);
  $('schedEditDelete').hidden = !item;
  $('schedAddKinds').hidden = Boolean(item);   // 수정할 때는 일정/메모 전환을 숨긴다
  $('schedAddError').textContent = '';
}

function schedOpenAdd(date, text) {
  schedFormMode(null);
  $('schedDate').value = (typeof date === 'string' && date) || sched.selected || todayKst();
  $('schedText').value = typeof text === 'string' ? text : '';
  $('schedMemo').value = '';
  $('schedAddDialog').showModal();
}

function schedOpenEdit(it) {
  schedFormMode(it);
  $('schedDate').value = it.date;
  $('schedText').value = it.title;
  $('schedMemo').value = it.memo === 'MEMO' ? '' : it.memo;   // 계획서 MEMO 칸 표시는 숨겨 두고 그대로 지킨다
  if ($('schedDayDialog').open) $('schedDayDialog').close();
  $('schedAddDialog').showModal();
}

const SCHED_EDIT_ERRORS = { duplicate: '같은 날짜에 같은 일정이 이미 있습니다.', not_found: '이 일정은 이미 지워졌습니다. 새로고침해 주세요.' };

async function schedSubmitEdit(it, date, title, memo) {
  await withBusy($('schedAddForm'), () => api('schedule_update', { user: schedUser(), id: it.id, item: { date, title, memo: memo || (it.memo === 'MEMO' ? 'MEMO' : '') } }));
  $('schedAddDialog').close();
  flash('일정을 고쳤습니다');
  await schedLoad();
  schedGo(date.slice(0, 7), date);
  schedOpenDay(date);
}

async function schedSubmitAdd(e) {
  e.preventDefault();
  const date = $('schedDate').value;
  const title = $('schedText').value.trim();
  if (!date) { $('schedAddError').textContent = '날짜를 골라 주세요.'; return; }
  if (!title) { $('schedAddError').textContent = '내용을 적거나, 옆 「파일」 버튼으로 계획서를 올려 주세요.'; $('schedText').focus(); return; }
  try {
    if (sched.editing) { await schedSubmitEdit(sched.editing, date, title, $('schedMemo').value.trim()); return; }
    const r = await withBusy($('schedAddForm'), () => schedSend([{ date, title, memo: $('schedMemo').value.trim() }], ''));
    $('schedAddDialog').close();
    flash(r.added ? '일정을 기입했습니다' : '같은 일정이 이미 있습니다');
    schedGo(date.slice(0, 7), date);
    schedOpenDay(date);
  } catch (err) {
    if (err.isAuth) { signOut(); return; }
    $('schedAddError').textContent = (sched.editing && SCHED_EDIT_ERRORS[err.code]) || `${sched.editing ? '고치지' : '기입하지'} 못했습니다. ${errorText(err)}`;
  }
}

// ---------- 계획서 읽기: 파일 → 글자 조각 ----------

// PDF 글자층: pdf.js 조각을 왼쪽 위 기준 좌표로
async function schedPdfTextItems(page, lib) {
  const vp = page.getViewport({ scale: 1 });
  const tc = await page.getTextContent();
  return tc.items.filter((it) => it.str && it.str.trim()).map((it) => {
    const t = lib.Util.transform(vp.transform, it.transform);
    const h = Math.hypot(t[2], t[3]) || it.height || 10;
    const x0 = t[4];
    const base = t[5];
    return { str: it.str, x0, x1: x0 + (it.width || h * it.str.length), y0: base - h, y1: base };
  });
}

async function schedRenderPage(page) {
  const vp1 = page.getViewport({ scale: 1 });
  const scale = OCR_WIDTH / vp1.width;
  const vp = page.getViewport({ scale });
  const c = document.createElement('canvas');
  c.width = Math.round(vp.width);
  c.height = Math.round(vp.height);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#FFF';
  ctx.fillRect(0, 0, c.width, c.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  return c;
}

const SCHED_AI_MAX = 4_900_000;   // worker 가 받는 파일 크기(base64 660만 자) 안
// 사진·스캔 PDF 는 먼저 AI(worker /ai/schedule, 2026-11-19)에게 읽힌다. 못 읽으면 { why } → 원래 OCR 로 읽는다
// 글자층 있는 PDF 는 AI 를 부르지 않는다(무료로 정확히 읽힌다)
async function schedAskAi(blob, type) {
  if (typeof postAi !== 'function') return { why: '' };
  if (!blob || blob.size > SCHED_AI_MAX) return { why: '파일이 커서' };
  busyText('AI 가 계획서 읽는 중...');
  const out = await postAi('/ai/schedule', { file: { type, data: await readFileAsBase64(blob) } });
  if (!out.ok) return { why: aiErrorText(out.error) };
  if (!out.rows?.length) return { why: 'AI 가 일정 줄을 찾지 못함' };
  const period = out.period || null;
  return { result: { period, weekStart: period ? SchedParse.mondayOf(period.start) : null, rows: out.rows, notes: out.notes || [],
    warnings: ['AI 가 읽었습니다. 넣기 전에 줄마다 확인해 주세요.'] } };
}

// 여러 쪽이면 쪽마다 읽어 합친다. 주 시작은 기간을 찾은 첫 쪽 기준
async function schedReadFile(file) {
  const isPdf = /\.pdf$/i.test(file.name) || file.type === 'application/pdf';
  const results = [];
  let aiWhy = '';
  if (isPdf) {
    const lib = await ensurePdfJs();
    const doc = await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false }).promise;
    const pages = Math.min(doc.numPages, SCHED_MAX_PAGES);
    let askedAi = false;
    for (let p = 1; p <= pages; p += 1) {
      busyText(`계획서 읽는 중 (${p}/${pages}쪽)`);
      const page = await doc.getPage(p);
      const items = await schedPdfTextItems(page, lib);
      let r = items.length >= SCHED_MIN_TEXT_ITEMS ? SchedParse.parseWeeklyPlan(items) : null;
      if ((!r || !r.rows.length) && !askedAi) {   // 스캔한 PDF: 파일째 AI 에게 한 번만 묻는다
        askedAi = true;
        const ai = await schedAskAi(file, 'application/pdf');
        if (ai.result) { doc.destroy?.(); return ai.result; }
        aiWhy = ai.why;
      }
      if (!r || !r.rows.length) {   // AI 도 못 읽으면 그림으로 OCR
        const ocr = await ocrCanvas(await schedRenderPage(page), `${p}/${pages}쪽`);
        r = SchedParse.parseWeeklyPlan(ocr.items, { inkAt: ocr.inkAt, vlines: ocr.vlines });
      }
      results.push(r);
    }
    doc.destroy?.();
  } else {
    busyText('사진 준비 중...');
    const canvas = await ocrImageCanvas(file);
    const ai = await schedAskAi(await toJpeg(canvas, 0.85), 'image/jpeg');   // 사진은 줄여서 보낸다(원본은 커서 worker 한도를 넘는다)
    if (ai.result) return ai.result;
    aiWhy = ai.why;
    const ocr = await ocrCanvas(canvas, '사진');
    results.push(SchedParse.parseWeeklyPlan(ocr.items, { inkAt: ocr.inkAt, vlines: ocr.vlines }));
  }
  const withPeriod = results.find((r) => r.period);
  const warnings = [...new Set(results.flatMap((r) => r.warnings))].filter((w) => !(withPeriod && /기간/.test(w)));
  if (aiWhy) warnings.unshift(`AI 를 쓰지 못해(${aiWhy}) 글자 인식으로 읽었습니다.`);
  return {
    period: withPeriod?.period ?? null,
    weekStart: withPeriod?.weekStart ?? null,
    rows: results.flatMap((r) => r.rows),
    notes: results.flatMap((r) => r.notes),
    warnings,
  };
}

async function schedPickedFile() {
  const file = $('schedFile').files[0];
  $('schedFile').value = '';
  if (!file) return;
  if (!SCHED_FILE_RE.test(file.name) && !/^(application\/pdf|image\/(jpeg|png))$/.test(file.type)) {
    $('schedAddError').textContent = 'PDF·JPG·PNG 파일만 올릴 수 있습니다.';
    return;
  }
  if (file.size > SCHED_MAX_FILE) { $('schedAddError').textContent = '파일이 너무 큽니다(25MB 이하).'; return; }
  $('schedAddError').textContent = '';
  busyShow('계획서 읽는 중...');
  let result;
  try {
    result = await schedReadFile(file);
  } catch (err) {
    console.warn('계획서 판독 실패', err);
    $('schedAddError').textContent = friendlyError(err, '파일을 읽지 못했습니다. 다른 파일로 해 보거나 PDF 로 올려 주세요.');
    return;
  } finally {
    busyHide();
  }
  $('schedAddDialog').close();
  schedShowImport(result, file.name);
}

// ---------- 판독 결과 확인 창 ----------

const schedEntryKey = (e) => `${e.date}|${e.title}|${e.memo}`;

function schedShowImport(result, fileName) {
  const weekStart = result.weekStart || SchedParse.mondayOf(sched.selected || todayKst());
  sched.import = { result, fileName, entries: [], checked: new Set() };
  $('schedWeek').value = weekStart;
  const p = result.period;
  $('schedImportInfo').textContent = `${fileName}${p ? ` · 기간 ${p.start.replace(/-/g, '.')} ~ ${p.end.replace(/-/g, '.')}` : ''} · ${result.rows.length}줄 읽음`;
  $('schedImportWarn').textContent = result.warnings.join(' ');
  schedRebuildImport();
  $('schedImportDialog').showModal();
}

function schedRebuildImport() {
  const imp = sched.import;
  imp.entries = SchedParse.entriesOf(imp.result, $('schedWeek').value);
  imp.checked = new Set(imp.entries.map(schedEntryKey));
  const groups = new Map();
  for (const e of imp.entries) {
    if (!groups.has(e.date)) groups.set(e.date, []);
    groups.get(e.date).push(e);
  }
  const box = $('schedImportList');
  if (!imp.entries.length) {
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = '넣을 일정이 없습니다.';
    box.replaceChildren(p);
  } else {
    box.replaceChildren(...[...groups].map(([date, list]) => {
      const sec = document.createElement('section');
      sec.className = 'sched-pv-day';
      const h = document.createElement('h3');
      h.textContent = `${schedLabel(date)} · ${list.length}건`;
      sec.append(h);
      for (const e of list) {
        const label = document.createElement('label');
        label.className = 'sched-pv-item';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = true;
        cb.addEventListener('change', () => {
          if (cb.checked) imp.checked.add(schedEntryKey(e)); else imp.checked.delete(schedEntryKey(e));
          schedImportCount();
        });
        const text = document.createElement('span');
        const b = document.createElement('b');
        b.textContent = e.title;
        text.append(b);
        if (e.memo) {
          const s = document.createElement('small');
          s.textContent = e.memo;
          text.append(s);
        }
        label.append(cb, text);
        sec.append(label);
      }
      return sec;
    }));
  }
  schedImportCount();
}

function schedImportCount() {
  const n = sched.import.checked.size;
  $('schedImportSave').textContent = n ? `${n}건 일정에 추가` : '추가할 일정 없음';
  $('schedImportSave').disabled = !n;
}

async function schedSaveImport() {
  const imp = sched.import;
  const items = imp.entries.filter((e) => imp.checked.has(schedEntryKey(e)));
  if (!items.length) return;
  try {
    const r = await withBusy($('schedImportDialog'), () => schedSend(items, imp.fileName));
    $('schedImportDialog').close();
    flash(`일정 ${r.added}건 추가${r.skipped ? ` · 이미 있던 ${r.skipped}건은 건너뜀` : ''}`);
    const first = items[0].date;
    schedGo(first.slice(0, 7), first);
    schedOpenDay(first);
  } catch (err) {
    if (err.isAuth) { signOut(); return; }
    $('schedImportWarn').textContent = `저장하지 못했습니다. ${errorText(err)}`;
  }
}

// ---------- 시작 ----------

let schedTodayWas = '';   // 지난번에 연 날의 오늘. 자정이 지나 다시 열면 그날을 보고 있던 달력만 오늘로 옮긴다
// ---------- 오늘의 공지 판(2026-11-11 8차) ----------
// 오늘이 든 달을 읽었을 때만 새로 만든다(다른 달을 보고 있어도 판은 그대로). 규칙은 SchedParse.todayBoard(휴대폰·PC 공용)
const SCHED_BOARD_MEMOS = 3;   // 오늘 메모는 3줄까지, 나머지는 「외 N건」
const schedShort = (iso) => `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}(${'일월화수목금토'[schedDow(iso)]})`;
function schedOpenMemoFromBoard(m) { sched.openMemos.add(m.id); schedOpenDay(m.date); schedToggleMemoRead(m); }

function schedBoardRow(cls, parts, onClick, label) {
  const li = document.createElement('li');
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `tb-row ${cls}`;
  for (const [c, text] of parts) { const s = document.createElement('span'); s.className = c; s.textContent = text; b.append(s); }
  if (label) b.setAttribute('aria-label', label);
  b.addEventListener('click', onClick);
  li.append(b);
  return li;
}

function schedRenderBoard() {
  const today = todayKst();
  const { from, to } = schedRange(sched.month);
  if (today >= from && today <= to) sched.board = SchedParse.todayBoard(today, sched.byDate, sched.memoBy, schedMemoUnread);
  const bd = sched.board || { memos: [], notices: [], otherUnread: [], upcoming: [], unread: 0 };
  $('tbDate').textContent = schedShort(today);
  $('tbUnread').hidden = !bd.unread;
  $('tbUnread').textContent = `안 읽음 ${bd.unread}`;
  $('todayBoard').classList.toggle('has-unread', bd.unread > 0);
  const rows = [];
  // 1) 오늘 공지(연차·휴가 등)
  for (const it of bd.notices) {
    const text = SchedParse.noticeText(it.title);
    const kind = (text.match(/연차|반차|휴가|휴무|병가|경조|공지/) || ['공지'])[0];
    rows.push(schedBoardRow('notice', [['tb-tag', kind], ['tb-text', text]], () => schedOpenDay(today), `공지: ${text}`));
  }
  // 2) 오늘 메모(상황 보고) — 안 읽은 것 먼저
  for (const m of bd.memos.slice(0, SCHED_BOARD_MEMOS)) {
    const unread = schedMemoUnread(m);
    const first = String(m.text || '').split(/\r?\n/)[0];
    rows.push(schedBoardRow(`memo${unread ? ' unread' : ''}`,
      [['tb-dot', ''], ['tb-who', `${m.user}${schedHm(m.at) ? ` ${schedHm(m.at)}` : ''}`], ['tb-text', first], ['tb-state', unread ? '확인' : `확인 ${m.reads.length}`]],
      () => schedOpenMemoFromBoard(m), `메모 ${m.user}: ${first}${unread ? ' (안 읽음, 누르면 확인)' : ''}`));
  }
  if (bd.memos.length > SCHED_BOARD_MEMOS) {
    rows.push(schedBoardRow('more', [['tb-text', `오늘 메모 외 ${bd.memos.length - SCHED_BOARD_MEMOS}건`], ['tb-go', '보기 ›']], () => schedOpenDay(today)));
  }
  // 3) 다른 날 안 읽은 메모
  if (bd.otherUnread.length) {
    const m = bd.otherUnread[0];
    rows.push(schedBoardRow('memo unread other',
      [['tb-dot', ''], ['tb-who', schedShort(m.date)], ['tb-text', `${m.user} 메모${bd.otherUnread.length > 1 ? ` 외 ${bd.otherUnread.length - 1}건` : ''}`], ['tb-state', '확인']],
      () => schedOpenMemoFromBoard(m), `다른 날 안 읽은 메모 ${bd.otherUnread.length}건. 누르면 ${schedLabel(m.date)}`));
  }
  if (!rows.length) {
    const li = document.createElement('li');
    li.className = 'tb-empty';
    li.textContent = '오늘은 공지가 없습니다. 메모를 남기면 모두에게 알림과 함께 여기에 올라옵니다.';
    rows.push(li);
  }
  // 4) 앞으로 7일 공지: 한 줄 꼬리표
  if (bd.upcoming.length) {
    const li = document.createElement('li');
    li.className = 'tb-ahead';
    const h = document.createElement('span');
    h.className = 'tb-ahead-h';
    h.textContent = '다가오는';
    li.append(h);
    for (const it of bd.upcoming.slice(0, 4)) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tb-chip';
      b.textContent = `${schedShort(it.date)} ${SchedParse.noticeText(it.title)}`;
      b.addEventListener('click', () => schedOpenDay(it.date));
      li.append(b);
    }
    rows.push(li);
  }
  $('tbList').replaceChildren(...rows);
}

function schedOnOpen() {
  const today = todayKst();
  if (RustCore.schedFollowToday(today, schedTodayWas, sched.selected)) {   // 판단은 Rust(resume.rs sched_follow_today)
    sched.selected = today;
    sched.month = today.slice(0, 7);
  }
  schedTodayWas = today;
  schedRender();
  // 1.21: 알림을 눌러 켰으면 일정 목록(서버 1~2초)을 기다리지 않고 바로 그곳으로(스플래시가 덮고 있는 동안). 일정 창은 목록이 오면 채워진다
  if (!sched.openedFromPush) { sched.openedFromPush = true; takePushOpen(); }
  schedLoad();
}
window.schedOnOpen = schedOnOpen;

$('schedGrid').addEventListener('click', (e) => {
  const cell = e.target.closest('.sched-cell');
  if (!cell) return;
  const d = cell.dataset.date;
  schedOpenDay(d);
});
$('schedDayPrev').addEventListener('click', () => schedOpenDay(SchedParse.addDays(sched.selected, -1)));
$('schedDayNext').addEventListener('click', () => schedOpenDay(SchedParse.addDays(sched.selected, 1)));
$('schedDayClose').addEventListener('click', () => $('schedDayDialog').close());
$('schedDayAdd').addEventListener('click', () => { $('schedDayDialog').close(); schedOpenAdd(); });
$('schedDayMemo').addEventListener('click', schedOpenMemo);
$('schedDayRoute').addEventListener('click', () => routeOpen(sched.selected, sched.byDate.get(sched.selected) || []));
$('tbMemo').addEventListener('click', () => { sched.selected = todayKst(); schedOpenMemo(todayKst()); });
$('schedMemoForm').addEventListener('submit', schedSubmitMemo);
// 기입 창 위 [일정 | 메모] 전환: 적던 날짜·글을 가지고 다른 창으로 넘어간다
$('schedAddToMemo').addEventListener('click', () => { const d = $('schedDate').value; const t = $('schedText').value; $('schedAddDialog').close(); schedOpenMemo(d, t); });
$('schedMemoToSched').addEventListener('click', () => { const d = $('schedMemoDay').value; const t = $('schedMemoText').value.split(/\r?\n/)[0].slice(0, 200); $('schedMemoDialog').close(); schedOpenAdd(d, t); });
$('schedMemoCancel').addEventListener('click', () => { $('schedMemoDialog').close(); schedOpenDay(sched.selected); });
$('schedPrev').addEventListener('click', () => schedShift(-1));
$('schedNext').addEventListener('click', () => schedShift(1));
$('schedToday').addEventListener('click', () => { const t = todayKst(); schedGo(t.slice(0, 7), t); });
$('schedAdd').addEventListener('click', () => schedOpenAdd());
$('schedAddForm').addEventListener('submit', schedSubmitAdd);
$('schedAddCancel').addEventListener('click', () => $('schedAddDialog').close());
$('schedEditDelete').addEventListener('click', async () => {
  const it = sched.editing;
  if (it && await schedDelete(it, $('schedAddForm'))) { $('schedAddDialog').close(); schedOpenDay(it.date); }
});
// 앱(APK) 파일 선택창은 accept 의 첫 형식만 보여 주므로 앱에서는 비우고 고른 뒤에 검사한다(drawing.js 와 같은 이유)
if (!window.AndroidGallery) $('schedFile').accept = '.pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png';
$('schedFileBtn').addEventListener('click', () => $('schedFile').click());
$('schedFile').addEventListener('change', schedPickedFile);
$('schedWeek').addEventListener('change', () => { if ($('schedWeek').value) schedRebuildImport(); });
$('schedImportCancel').addEventListener('click', () => $('schedImportDialog').close());
$('schedImportSave').addEventListener('click', schedSaveImport);
$('site').addEventListener('change', () => schedRender());   // '내 현장' 표시가 바뀐다
if (state.ready) schedOnOpen();
