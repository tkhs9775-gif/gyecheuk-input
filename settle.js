// 침하(G) 동그라미 계산 묶음 — 휴대폰(web/settle.js)과 PC(pc-app-rs/ui/settle.js)가 똑같은 파일을 쓴다(고치면 둘 다 복사).
// 값(pin.text) 'a/b/c/d/e' = 기계고 / 후시 / 전시 ①②③ — 레벨에서 읽은 숫자 그대로(2026-12-10 사용자 결정).
//   기계고 = 도근점 10 + 후시(Rust settle_machine). '같은 자리'로 적으면 후시 칸은 비고 기계고 칸에 그날 직전 침하의 기계고가 들어 있다.
//   지반고 = 기계고 − 전시(Rust settle_ground), ±mm = (지반고 − 초기치 지반고)×1000(Rust settle_disp_mm) — 회사 지표침하계 엑셀 D·G·J 열과 같은 식.
// 초기치는 pin.settleInit = [{g, d}|null ×3](측점마다 처음 잰 지반고·날짜)에 따로 둔다: history 는 20개까지만 남아 오래되면 첫 기록이 빠진다.
(function (root) {
  const N = 3;
  const core = () => root.RustCore || null;

  function cells(text) {
    const parts = String(text ?? '').split('/');
    return Array.from({ length: 2 + N }, (_, i) => (parts[i] || '').trim());
  }

  // 값 하나 → { machine, grounds[3] } (계산 못 하면 null)
  function settleCalc(text) {
    const [a, b, ...fs] = cells(text);
    const rc = core();
    const machine = rc?.settleMachine ? rc.settleMachine(a, b) : null;
    const grounds = fs.map((f) => (machine === null || !rc?.settleGround ? null : rc.settleGround(machine, f)));
    return { machine, grounds, bs: b, fs };
  }

  // 측점마다 초기치 { g, d }. 저장된 settleInit 중 지금 값보다 앞선 날 것은 그대로, 없으면 지난 기록(오래된 것부터)·지금 값에서 처음 계산되는 것
  function settleInitOf(pin) {
    const date = String(pin?.date || '');
    const kept = Array.isArray(pin?.settleInit) ? pin.settleInit : [];
    const past = (Array.isArray(pin?.history) ? pin.history : [])
      .filter((h) => h && h.text && String(h.date || '') < date)
      .sort((x, y) => (String(x.date) < String(y.date) ? -1 : 1));
    const series = [...past.map((h) => ({ d: String(h.date || ''), text: h.text })), ...(pin?.text ? [{ d: date, text: pin.text }] : [])];
    const calcs = series.map((s) => ({ d: s.d, g: settleCalc(s.text).grounds }));
    return Array.from({ length: N }, (_, k) => {
      const k0 = kept[k];
      if (k0 && Number.isFinite(k0.g) && String(k0.d || '') < date) return { g: k0.g, d: String(k0.d) };
      const first = calcs.find((c) => c.g[k] !== null);
      return first ? { g: first.g[k], d: first.d } : null;
    });
  }

  // 저장할 때 pin 에 붙일 settleInit(바뀌지 않았으면 같은 내용). 침하가 아니면 pin 그대로
  function withSettleInit(pin) {
    if (!pin || pin.type !== 'G') return pin;
    const init = settleInitOf(pin);
    if (init.every((x) => !x)) {
      const { settleInit, ...rest } = pin;
      return rest;
    }
    return { ...pin, settleInit: init };
  }

  // 지금 값의 측점마다: { ground, disp } — disp 는 mm(숫자) 또는 '초기치'(처음 잰 날) 또는 null(값 없음)
  function settlePoints(pin) {
    const { machine, grounds, bs, fs } = settleCalc(pin?.text);
    const init = settleInitOf(pin);
    const date = String(pin?.date || '');
    const rc = core();
    const points = grounds.map((g, k) => {
      if (g === null) return { ground: null, disp: null, fs: fs[k] };
      const i = init[k];
      if (!i || i.d === date) return { ground: g, disp: '초기치', fs: fs[k] };
      return { ground: g, disp: rc?.settleDispMm ? rc.settleDispMm(g, i.g) : null, fs: fs[k] };
    });
    return { machine, bs, points };
  }

  const fmtM = (v) => (v === null || v === undefined ? '' : Number(v).toFixed(3));
  const fmtMm = (d) => (d === null || d === undefined ? '' : d === '초기치' ? '초기치' : `${d > 0 ? '+' : d < 0 ? '−' : '±'}${Math.abs(d)}`);
  const CIRCLED = ['①', '②', '③'];

  // 도면 동그라미 밑 한 줄: '① −2 ② −1 ③ −1 mm' (값이 없으면 '')
  function settleTagLine(pin) {
    const { points } = settlePoints(pin);
    if (points.every((p) => p.ground === null)) return '';
    if (points.every((p) => p.disp === '초기치' || p.ground === null)) return '초기치';
    return `${points.map((p, k) => (p.ground === null ? '' : `${CIRCLED[k]} ${fmtMm(p.disp)}`)).filter(Boolean).join(' ')} mm`;
  }

  // 날짜별 줄(오래된 것부터): { date, bs, fs[3], machine, grounds[3], disp[3] } — PC 인쇄 모양 표·엑셀 시트가 쓴다.
  // 같은 자리로 적은 날(후시 빈칸)은 후시를 기계고 − 10 으로 되살린다(엑셀 Q 열이 비면 식이 깨진다)
  function settleSeries(pin) {
    const date = String(pin?.date || '');
    const past = (Array.isArray(pin?.history) ? pin.history : []).filter((h) => h && h.text && String(h.date || '') !== date);
    const all = [...past.map((h) => ({ date: String(h.date || ''), text: h.text })), ...(pin?.text ? [{ date, text: pin.text }] : [])]
      .filter((s) => s.date)
      .sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
    const init = settleInitOf(pin);
    const rc = core();
    return all.map((s) => {
      const { machine, grounds, bs, fs } = settleCalc(s.text);
      const bsNum = bs !== '' ? Number(bs) : machine !== null ? Math.round((machine - 10) * 1000) / 1000 : null;
      const disp = grounds.map((g, k) => {
        const i = init[k];
        if (g === null || !i) return null;
        if (i.d === s.date) return 0;
        return rc?.settleDispMm ? rc.settleDispMm(g, i.g) : null;
      });
      return { date: s.date, bs: Number.isFinite(bsNum) ? bsNum : null, fs: fs.map((f) => (f === '' ? null : Number(f))), machine, grounds, disp };
    });
  }

  const api = { SETTLE_POINTS: N, settleCalc, settleInitOf, withSettleInit, settlePoints, settleTagLine, settleSeries, settleFmtM: fmtM, settleFmtMm: fmtMm };
  Object.assign(root, api);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
