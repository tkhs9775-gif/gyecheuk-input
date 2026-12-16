// 넣는 앱에서 card-scanner { --card-accent: … } 로 강조색을 바꿀 수 있다.
export const styles = `
:host {
  --accent: var(--card-accent, #1d5c4d);
  --ink: #16191d;
  --line: #d5d8d6;
  display: block;
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 320px;
  overflow: hidden;
  color: var(--ink);
  background: #f4f5f3;
  font: 400 16px/1.5 system-ui, "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans KR", sans-serif;
  word-break: keep-all;
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
button { font: inherit; color: inherit; cursor: pointer; }
button:focus-visible, input:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
section { position: absolute; inset: 0; }

.camera { container-type: size; background: #101214; color: #fff; }
.camera button:focus-visible { outline-color: #fff; }
video { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
.guide {
  position: absolute;
  top: calc(50% - 44px);
  left: 50%;
  width: min(90cqw, 92cqh, 720px);
  aspect-ratio: 9 / 5;
  translate: -50% -50%;
  border-radius: 10px;
  box-shadow: 0 0 0 100vmax rgb(16 18 20 / .55);
}
.guide.tall { width: min(62cqw, 34cqh); aspect-ratio: 5 / 9; }
.guide i { position: absolute; width: 28px; height: 28px; border: 3px solid #fff; }
.guide i:nth-child(1) { top: 0; left: 0; border-width: 3px 0 0 3px; border-top-left-radius: 10px; }
.guide i:nth-child(2) { top: 0; right: 0; border-width: 3px 3px 0 0; border-top-right-radius: 10px; }
.guide i:nth-child(3) { bottom: 0; left: 0; border-width: 0 0 3px 3px; border-bottom-left-radius: 10px; }
.guide i:nth-child(4) { bottom: 0; right: 0; border-width: 0 3px 3px 0; border-bottom-right-radius: 10px; }
.hint {
  position: absolute;
  top: max(20px, env(safe-area-inset-top));
  left: 50%;
  translate: -50% 0;
  width: min(90%, 420px);
  margin: 0;
  text-align: center;
  font-size: 17px;
  font-weight: 600;
  text-wrap: balance;
}
.back-cancel {
  position: absolute;
  bottom: calc(128px + env(safe-area-inset-bottom));
  left: 50%;
  translate: -50% 0;
  min-height: 44px;
  padding: 0 18px;
  border: 1px solid #fff;
  border-radius: 8px;
  background: rgb(16 18 20 / .7);
}
.bar {
  position: absolute;
  inset: auto 0 0;
  display: grid;
  grid-template-columns: 1fr 76px 1fr;
  align-items: center;
  justify-items: center;
  max-width: 480px;
  margin: 0 auto;
  padding: 12px 16px calc(24px + env(safe-area-inset-bottom));
}
.side {
  display: grid;
  justify-items: center;
  gap: 2px;
  min-width: 72px;
  min-height: 56px;
  padding: 6px;
  border: 0;
  border-radius: 8px;
  background: none;
  font-size: 14px;
}
.side[aria-pressed=true] { background: #fff; color: var(--ink); }
svg { width: 26px; height: 26px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.shutter { width: 72px; height: 72px; border: 4px solid #101214; border-radius: 50%; background: #fff; box-shadow: 0 0 0 4px #fff; }
.shutter:active { scale: .94; }
.shutter:disabled { opacity: .35; cursor: default; }

/* 가로로 눕힌 전화기: 버튼을 오른쪽에 세로로 놓는다 */
@container (max-height: 520px) and (orientation: landscape) {
  .bar {
    inset: 0 0 0 auto;
    grid-template: 1fr 76px 1fr / auto;
    align-items: center;
    padding: 12px max(20px, env(safe-area-inset-right)) 12px 12px;
  }
  .guide { top: calc(50% + 26px); width: min(60cqw, 108cqh); }
  .guide.tall { width: 36cqh; }
  .back-cancel { bottom: auto; left: 16px; top: max(16px, env(safe-area-inset-top)); translate: none; }
}

.working { display: grid; align-content: center; justify-items: center; gap: 24px; padding: 24px; }
.working img { max-width: min(100%, 480px); max-height: 60%; border-radius: 10px; animation: reading 1.2s ease-in-out infinite alternate; }
.working p { margin: 0; font-size: 18px; font-weight: 600; }
@keyframes reading { to { opacity: .45; } }
@media (prefers-reduced-motion: reduce) { .working img { animation: none; } }

.review { overflow-y: auto; }
form { max-width: 640px; min-height: 100%; margin: 0 auto; padding: 24px 20px 0; display: flex; flex-direction: column; }
h2 { margin: 0 0 16px; font-size: 22px; line-height: 1.3; outline: none; }
.shots { display: flex; justify-content: center; gap: 12px; margin-bottom: 20px; }
.shots img { min-width: 0; max-width: 100%; max-height: 190px; flex: 0 1 auto; object-fit: contain; border-radius: 8px; }
.fields { display: grid; grid-template-columns: 1fr 1fr; gap: 14px 12px; margin-bottom: 24px; }
label { display: grid; gap: 4px; min-width: 0; }
label span { font-size: 14px; font-weight: 600; color: #525a57; }
.email, .website, .address { grid-column: 1 / -1; }
input[name] {
  width: 100%;
  min-height: 46px;
  padding: 0 12px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: #fff;
  color: inherit;
  font: inherit;
}
.actions {
  position: sticky;
  bottom: 0;
  display: grid;
  grid-template-columns: 1fr 1fr 1.4fr;
  gap: 8px;
  margin: auto -20px 0;
  padding: 12px 20px calc(16px + env(safe-area-inset-bottom));
  background: #f4f5f3;
  border-top: 1px solid var(--line);
}
.actions button { min-height: 50px; padding: 0 6px; border: 1px solid #a9b0ad; border-radius: 8px; background: #fff; font-weight: 600; }
.actions .primary { border-color: var(--accent); background: var(--accent); color: #fff; }
`;
