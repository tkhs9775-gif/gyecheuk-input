// 음성 입력(2026-11-29): 도면 뷰어의 🎤 를 누르고 말하면 값을 받아써서(중계 서버 /stt → Whisper) 확인 카드로 보여 준다.
// [넣기]를 눌러야 동그라미에 들어간다 — 소음 속에서는 '2498' 이 '2458' 로 들리기도 해서(2026-11-29 실측) 바로 넣지 않는다.
// 어느 동그라미·무슨 값인지 푸는 규칙은 Rust(voice.rs → RustCore.voiceParse)가 정한다. 여기는 마이크·화면·전송만.
// 말하는 꼴: "W1 3.38" · "수위 2번 마이너스 7.44" · "하중계 1번 2507 2502 2498" · 동그라미를 연 채로는 값만("3.38").
// drawing.js 의 것을 쓴다: drawingState·currentPagePins·pinLabel·openPinMemoBox·updateActivePinText·rustCore 등(이 파일은 drawing.js 뒤에 읽는다).
const VOICE_MAX_MS = 12000;       // 한 번에 듣는 최대 길이
const VOICE_SILENCE_MS = 1100;    // 말한 뒤 이만큼 조용하면 끝난 것으로 본다
const VOICE_NO_SPEECH_MS = 6000;  // 이만큼 말소리가 없으면 그만 듣는다(서버가 무음을 걸러 준다)
const VOICE_AMBIENT_MS = 300;     // 처음 이만큼은 주변 소음 크기를 잰다
const VOICE_WAIT_MS = 20000;      // 받아쓰기 응답을 기다리는 시간
const VOICE_MIN_BYTES = 600;      // 이보다 작으면 녹음이 안 된 것
const VOICE_TICK_MS = 80;

const VOICE_ERRORS = {
  offline: '인터넷이 연결되지 않아 음성을 알아듣지 못했습니다. 키패드로 입력해 주세요.',
  timeout: '응답이 너무 늦습니다. 신호가 약하면 키패드로 입력해 주세요.',
  stt_limit: '오늘 음성 인식 한도를 다 썼습니다. 키패드로 입력해 주세요.',
  stt_not_configured: '음성 서버가 아직 준비되지 않았습니다.',
  not_found: '음성 서버가 아직 준비되지 않았습니다.',
  no_server: '음성 서버가 아직 준비되지 않았습니다.',
};

let voiceRun = null;       // 듣는 중인 한 번: { stream, rec, ctx, timer, chunks, level, startedAt, ambient, spoke, lastLoud }
let voiceSeq = 0;          // 창을 닫거나 다시 말하면 올린다 → 늦게 온 답은 버린다
let voicePending = null;   // 확인 카드에 떠 있는 값: { pinId, text }

// 1.39 앱: 폰에 깔린 음성 인식 엔진(삼성·구글, AndroidStt)을 먼저 쓴다 — 무료·빠름·소리가 서버로 안 나감.
// 못 알아들으면 [다시 말하기]는 서버(/stt)로 듣고, 엔진이 아예 안 되면 곧바로 서버로 넘어간다. 옛 앱·브라우저는 서버만.
const VOICE_PHONE_READY_MS = 5000;   // 이 안에 폰 엔진이 듣기를 시작하지 않으면 서버로
const PHONE_STT = { NO_SPEECH: 6, NO_MATCH: 7, NO_PERMISSION: 9 };   // android.speech.SpeechRecognizer.ERROR_*
let voicePhone = null;       // 폰 엔진으로 듣는 중인 한 번: { seq, hint, readyTimer }
let voiceUseServer = false;  // 다음 한 번은 서버로 듣는다(폰 엔진이 못 알아들은 뒤)

function phoneStt() {
  try { return window.AndroidStt?.available?.() ? window.AndroidStt : null; } catch (err) { console.warn('폰 음성 인식 확인 실패', err); return null; }
}

function stopPhoneRun() {
  const run = voicePhone;
  if (!run) return;
  voicePhone = null;
  clearTimeout(run.readyTimer);
  try { window.AndroidStt?.cancel?.(); } catch (err) { console.warn('폰 음성 인식 멈추기 실패', err); }
}

// 폰 엔진이 안 되면(엔진 없음·네트워크·바쁨 등) 말한 것을 버리고 서버로 다시 듣는다
function phoneToServer() {
  stopPhoneRun();
  voiceUseServer = true;
  startVoice();
}

function startPhoneVoice(stt, seq, hint) {
  const run = { seq, hint };
  voicePhone = run;
  run.readyTimer = setTimeout(() => { if (voicePhone === run) phoneToServer(); }, VOICE_PHONE_READY_MS);
  try { stt.start(); } catch (err) { console.warn('폰 음성 인식 시작 실패', err); phoneToServer(); }
}

// PhoneStt.java 가 부른다: ready · level(0~1) · busy · result(글) · error(번호)
window.onPhoneStt = (type, text, code) => {
  const run = voicePhone;
  if (!run || run.seq !== voiceSeq) return;
  if (type === 'ready') {
    clearTimeout(run.readyTimer);
    // 소음이 이어지면 엔진이 말 끝을 못 찾고 계속 듣는다(가상 폰에서 15초 넘게) → 서버 쪽과 같은 최대 길이에서 끊는다
    run.readyTimer = setTimeout(() => { if (voicePhone === run) endVoiceRun(); }, VOICE_MAX_MS);
    voiceView('listen', { state: '듣는 중… 말이 끝나면 저절로 넘어갑니다', hint: run.hint });
    return;
  }
  if (type === 'level') { $('voiceMeter').style.setProperty('--lv', (Number(text) || 0).toFixed(2)); return; }
  if (type === 'busy') { voiceView('busy', { state: '알아듣는 중…' }); return; }
  clearTimeout(run.readyTimer);
  voicePhone = null;
  if (type === 'result') { showVoiceResult(String(text || ''), true); return; }
  if (code === PHONE_STT.NO_PERMISSION) { voiceMessage(voiceMicError({ name: 'NotAllowedError' }), { retry: false }); return; }
  if (code === PHONE_STT.NO_SPEECH) { voiceMessage('말소리를 못 들었습니다.'); return; }
  if (code === PHONE_STT.NO_MATCH) { voiceUseServer = true; voiceMessage('잘 알아듣지 못했습니다.', { hint: '[다시 말하기]는 서버 음성 인식으로 듣습니다.' }); return; }
  phoneToServer();
};

// 마이크를 쓸 수 있는 곳에서만 버튼을 보인다. 안드로이드 앱은 마이크 권한이 든 판(1.35, AppBridge.hasMic)부터
function voiceSupported() {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') return false;
  const app = window.AndroidApp;
  return !app || typeof app.hasMic === 'function';
}

const voiceActivePin = () => drawingState.notes.pins.find((p) => p.id === drawingState.activePinId) || null;

// mode: listen(듣는 중) · busy(알아듣는 중) · result(확인 카드) · message(안내)
function voiceView(mode, { state = '', heard = '', hint = '', retry = true } = {}) {
  $('voiceDialog').dataset.mode = mode;
  $('voiceState').textContent = state;
  $('voiceHeard').textContent = heard;
  $('voiceHint').textContent = hint;
  show($('voiceHeard'), !!heard);
  show($('voiceHint'), !!hint);
  show($('voiceMeter'), mode === 'listen');
  show($('voiceResult'), mode === 'result');
  show($('voiceStop'), mode === 'listen');
  show($('voiceApply'), mode === 'result');
  show($('voiceRetry'), (mode === 'result' || mode === 'message') && retry);
}

const voiceMessage = (state, opts = {}) => voiceView('message', { state, ...opts });

function voiceMicError(err) {
  if (err?.name === 'NotAllowedError' || err?.name === 'SecurityError') return '마이크 권한이 꺼져 있습니다. 휴대폰 설정 → 애플리케이션 → 이 앱 → 권한에서 마이크를 허용해 주세요.';
  if (err?.name === 'NotFoundError') return '마이크를 찾지 못했습니다.';
  return '마이크를 열지 못했습니다. 다른 앱이 마이크를 쓰고 있지 않은지 확인해 주세요.';
}

function releaseVoiceRun(run) {
  clearInterval(run.timer);
  run.stream.getTracks().forEach((t) => t.stop());
  run.ctx?.close?.().catch(() => {});
  if (voiceRun === run) voiceRun = null;
}

// 듣기를 그만둔다(보내지 않는다). 창을 닫거나 다시 말하기 전에 부른다
function stopVoiceRun() {
  stopPhoneRun();
  const run = voiceRun;
  if (!run) return;
  run.rec.onstop = null;
  if (run.rec.state !== 'inactive') { try { run.rec.stop(); } catch (err) { console.warn('녹음 멈추기 실패', err); } }
  releaseVoiceRun(run);
}

// 듣기를 끝내고 받아쓰기로 넘긴다(rec.onstop 이 이어서 보낸다)
function endVoiceRun() {
  if (voicePhone) { try { window.AndroidStt.stop(); } catch (err) { console.warn('폰 음성 인식 끝내기 실패', err); } return; }
  const run = voiceRun;
  if (!run) return;
  clearInterval(run.timer);
  if (run.rec.state !== 'inactive') run.rec.stop();
}

function closeVoice() {
  voiceSeq += 1;
  stopVoiceRun();
  voicePending = null;
  if ($('voiceDialog').open) $('voiceDialog').close();
}

function voiceBlobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result).split(',')[1] || '');
    fr.onerror = () => reject(fr.error);
    fr.readAsDataURL(blob);
  });
}

async function postStt(audio) {
  if (typeof PUSH_URL === 'undefined' || !PUSH_URL) return { ok: false, error: 'no_server' };
  let res;
  try {
    res = await fetch(PUSH_URL + '/stt', { method: 'POST', body: JSON.stringify({ code: state.code, audio }), signal: AbortSignal.timeout?.(VOICE_WAIT_MS) });
  } catch (err) { return { ok: false, error: err?.name === 'TimeoutError' ? 'timeout' : 'offline' }; }
  const data = await res.json().catch(() => null);
  return data && typeof data === 'object' ? data : { ok: false, error: `http_${res.status}` };
}

// 소리 크기(0~1 근처). 못 재면 null — 그때는 [말 끝] 버튼과 최대 길이로만 끝난다
function voiceLevelReader(run) {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  try {
    run.ctx = new Ctx();
    run.ctx.resume?.().catch(() => {});
    const an = run.ctx.createAnalyser();
    an.fftSize = 1024;
    run.ctx.createMediaStreamSource(run.stream).connect(an);
    const buf = new Float32Array(an.fftSize);
    return () => {
      an.getFloatTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) sum += v * v;
      return Math.sqrt(sum / buf.length);
    };
  } catch (err) {
    console.warn('소리 크기를 재지 못함', err);
    return null;
  }
}

function voiceTick(run) {
  const now = Date.now();
  const t = now - run.startedAt;
  const lv = run.level ? run.level() : 0;
  if (t < VOICE_AMBIENT_MS) run.ambient = Math.max(run.ambient, lv);
  else if (lv > Math.min(0.2, Math.max(0.02, run.ambient * 2.5))) { run.spoke = true; run.lastLoud = now; }
  $('voiceMeter').style.setProperty('--lv', Math.min(1, lv * 8).toFixed(2));
  const quietFor = now - (run.lastLoud || run.startedAt);
  const done = t >= VOICE_MAX_MS || (run.level && (run.spoke ? quietFor >= VOICE_SILENCE_MS : t >= VOICE_NO_SPEECH_MS));
  if (done) endVoiceRun();
}

async function startVoice() {
  if (isClosedSite(drawingState.site)) { alert(CLOSED_SITE_TEXT); return; }
  const dlg = $('voiceDialog');
  if (!dlg.open) dlg.showModal();
  stopVoiceRun();
  voiceSeq += 1;
  const seq = voiceSeq;
  voicePending = null;
  if (!rustCore()?.voiceParse) { voiceMessage('음성 입력을 준비하지 못했습니다. 앱을 닫았다 다시 열어 주세요.', { retry: false }); return; }
  const active = voiceActivePin();
  const hint = !active ? '계측기 번호와 값을 말하세요. 예: “W1 3.38”, “수위 2번 7.44”'
    : isMultiCell(active.type) ? `${pinLabel(active)} 에 넣을 값을 말하세요. 예: “2507, 2502, 2498”`
      : `${pinLabel(active)} 에 넣을 값을 말하세요. 예: “3.38”, “마이너스 12.5”`;
  voiceView('listen', { state: '마이크를 여는 중…', hint });
  const stt = voiceUseServer ? null : phoneStt();
  voiceUseServer = false;
  if (stt) { startPhoneVoice(stt, seq, hint); return; }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch (err) {
    console.warn('마이크 열기 실패', err);
    if (seq === voiceSeq) voiceMessage(voiceMicError(err), { retry: false });
    return;
  }
  if (seq !== voiceSeq || !dlg.open) { stream.getTracks().forEach((t) => t.stop()); return; }
  const run = { stream, chunks: [], startedAt: Date.now(), ambient: 0, spoke: false, lastLoud: 0 };
  try {
    const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((m) => MediaRecorder.isTypeSupported(m));
    run.rec = new MediaRecorder(stream, { ...(mime && { mimeType: mime }), audioBitsPerSecond: 32000 });
  } catch (err) {
    console.warn('녹음 시작 실패', err);
    stream.getTracks().forEach((t) => t.stop());
    voiceMessage('이 기기에서는 음성 입력을 쓸 수 없습니다.', { retry: false });
    return;
  }
  run.rec.ondataavailable = (e) => { if (e.data?.size) run.chunks.push(e.data); };
  run.rec.onstop = () => sendVoice(run, seq);
  run.level = voiceLevelReader(run);
  voiceRun = run;
  run.rec.start();
  run.timer = setInterval(() => voiceTick(run), VOICE_TICK_MS);
  voiceView('listen', { state: '듣는 중… 말이 끝나면 저절로 넘어갑니다', hint });
}

async function sendVoice(run, seq) {
  const blob = new Blob(run.chunks, { type: run.rec.mimeType || 'audio/webm' });
  releaseVoiceRun(run);
  if (seq !== voiceSeq) return;
  if (blob.size < VOICE_MIN_BYTES) { voiceMessage('말소리를 못 들었습니다.'); return; }
  voiceView('busy', { state: '알아듣는 중…' });
  let res;
  try {
    res = await postStt(await voiceBlobToBase64(blob));
  } catch (err) {
    console.warn('음성 보내기 실패', err);
    res = { ok: false, error: 'read' };
  }
  if (seq !== voiceSeq) return;
  if (!res.ok) { voiceMessage(VOICE_ERRORS[res.error] || '음성을 알아듣지 못했습니다. 다시 해 보세요.'); return; }
  showVoiceResult(String(res.text ?? ''));
}

function voiceStatusText(r, pagePins) {
  switch (r.status) {
    case 'no_speech': return '말소리를 못 들었습니다.';
    case 'no_target': return '어느 계측기인지 못 들었습니다. “W1 3.38”처럼 번호를 함께 말하거나, 동그라미를 누른 뒤 값만 말하세요.';
    case 'not_found': {
      // 하중계·변형률계는 도면에 'L1' 하나로 보여도 동그라미는 단마다 따로다('1-1단', '1-2단' …)
      const leveled = pagePins.some((p) => p.type === r.kind && String(p.num || '').startsWith(`${r.num}-`));
      return leveled ? `${r.kind}${r.num} 은(는) 단이 나뉘어 있습니다. “${r.kind}${r.num} 2단 …”처럼 단을 함께 말해 주세요.` : `${r.kind}${r.num} 동그라미가 이 쪽에 없습니다.`;
    }
    case 'many': return '값이 여러 개로 들렸습니다. 한 번에 한 계측기 값만 말해 주세요.';
    default: return '잘 알아듣지 못했습니다. 한 번 더 또박또박 말해 주세요.';
  }
}

// 받아쓴 글을 풀어 확인 카드를 띄운다. 값은 여기서 넣지 않는다([넣기] → applyVoiceResult)
function showVoiceResult(said, fromPhone = false) {
  const active = voiceActivePin();
  const pagePins = currentPagePins().filter((p) => p.type);   // 종류 글자가 있는 동그라미만 번호로 부를 수 있다
  const r = rustCore()?.voiceParse(said, active ? (active.type || '') : drawingState.pinType, !!active, pagePins.map((p) => [p.type, pinLabel(p).slice(p.type.length)]));
  const heard = said ? `들은 말: “${said}”` : '';
  if (!r) { voiceMessage('음성 입력을 준비하지 못했습니다. 앱을 닫았다 다시 열어 주세요.', { retry: false }); return; }
  if (r.status !== 'ok') {
    // 폰 엔진이 잘못 들었을 수 있으니 [다시 말하기]는 서버로 듣는다
    if (fromPhone) voiceUseServer = true;
    voiceMessage(voiceStatusText(r, pagePins), { heard, hint: fromPhone ? '[다시 말하기]는 서버 음성 인식으로 듣습니다.' : '' });
    return;
  }
  const pin = r.index === null ? active : pagePins[r.index];
  if (!pin) { voiceMessage('동그라미를 찾지 못했습니다. 다시 말해 주세요.', { heard }); return; }
  if (!r.values.length) {   // 번호만 말함 → 그 동그라미를 연다
    closeVoice();
    openPinMemoBox(pin.id);
    return;
  }
  const multi = isMultiCell(pin.type);
  const text = multi ? joinStrainCells(r.values) : r.values[0];
  const shown = multi ? r.values.join('  /  ') : negateIfPlainNumber(pin.type, text);
  voicePending = { pinId: pin.id, text };
  const extra = typeof familyPinHistory === 'function' ? familyPinHistory(pin, drawingState.familySources || []) : [];
  const t = typeof readingTiles === 'function' ? readingTiles(pin, todayKst(), extra) : {};
  const prevText = t.prev?.text || '';
  const comparable = !multi && prevText && readingNumber(shown) !== null && readingNumber(prevText) !== null;
  const lines = [];
  if (prevText) lines.push(`전회 ${prevText}${t.prev.date ? ` (${t.prev.date.slice(5)})` : ''}${comparable ? ` → 변화 ${pinSignedDiff(shown, prevText)}` : ''}`);
  if (t.current) lines.push(`오늘 적은 값 ${t.current} 을(를) 바꿉니다`);
  const fix = multi ? null : rustCore()?.valueFix(shown, prevText) ?? null;
  const kind = pinTypeName(pin.type);
  $('voiceTarget').textContent = `${pinLabel(pin)}${kind ? ` ${kind}` : ''}`;
  $('voiceValue').textContent = shown;
  $('voicePrev').textContent = lines.join(' · ');
  $('voiceWarn').textContent = fix ? `⚠ ${fix.why} — 값을 다시 확인하세요` : '';
  show($('voicePrev'), lines.length > 0);
  show($('voiceWarn'), !!fix);
  voiceView('result', { state: '이 값이 맞으면 [넣기]를 누르세요', heard });
}

function applyVoiceResult() {
  const pending = voicePending;
  if (!pending) return;
  closeVoice();
  if (drawingState.activePinId !== pending.pinId) openPinMemoBox(pending.pinId);
  if (drawingState.activePinId !== pending.pinId) return;   // 그 사이 동그라미가 없어졌다
  updateActivePinText(pending.text);
}

// drawing.js 가 버튼을 연결할 때 부른다
function initVoice() {
  const on = voiceSupported();
  show($('btnVoice'), on);
  show($('pinMemoVoice'), on);
  $('btnVoice').parentElement.classList.toggle('has-voice', on);   // 좁은 폰에서 범례 줄 끝에 🎤 자리를 낸다(style.css)
  if (!on) return;
  $('btnVoice').addEventListener('click', startVoice);
  $('pinMemoVoice').addEventListener('click', startVoice);
  $('voiceRetry').addEventListener('click', startVoice);
  $('voiceStop').addEventListener('click', endVoiceRun);
  $('voiceApply').addEventListener('click', applyVoiceResult);
  $('voiceCancel').addEventListener('click', closeVoice);
  // 바탕을 누르거나 뒤로가기·Esc 로 닫혀도 마이크를 놓는다
  $('voiceDialog').addEventListener('close', () => { voiceSeq += 1; stopVoiceRun(); voicePending = null; voiceUseServer = false; });
}
