// <card-scanner> : 명함 촬영 → 글자 인식 → 확인·수정.
// "완료"를 누르면 'card-scanned' 이벤트로 { card, images } 를 내보낸다.
import { styles } from './styles.js';

const FIELDS = [
  ['name', '이름', 'text'],
  ['company', '회사', 'text'],
  ['department', '부서', 'text'],
  ['title', '직함', 'text'],
  ['mobile', '휴대폰', 'tel'],
  ['phone', '전화', 'tel'],
  ['fax', '팩스', 'tel'],
  ['email', '이메일', 'email'],
  ['website', '홈페이지', 'url'],
  ['address', '주소', 'text'],
];
const MAX_SIDE = 2400;
const GUIDE_MARGIN = 0.05;

const template = document.createElement('template');
template.innerHTML = `
<style>${styles}</style>
<section class="camera" data-stage="camera" aria-label="명함 촬영">
  <video playsinline muted autoplay></video>
  <div class="guide" part="guide"><i></i><i></i><i></i><i></i></div>
  <p class="hint" role="status"></p>
  <button class="back-cancel" type="button" data-do="keep" hidden>뒷면 없이 돌아가기</button>
  <div class="bar">
    <button type="button" class="side" data-do="album">
      <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="m4 18 5-5 3 3 4-5 4 5"/></svg>앨범
    </button>
    <button type="button" class="shutter" data-do="shoot" aria-label="촬영" disabled></button>
    <button type="button" class="side" data-do="turn" aria-pressed="false">
      <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="3" width="10" height="18" rx="1.5"/><path d="M10 8h4M10 11h4"/></svg>세로 명함
    </button>
  </div>
  <input type="file" accept="image/*" hidden>
</section>
<section class="working" data-stage="working" hidden>
  <img alt="인식 중인 명함">
  <p role="status">명함을 읽고 있어요</p>
</section>
<section class="review" data-stage="review" hidden>
  <form>
    <h2 tabindex="-1">읽은 내용을 확인하세요</h2>
    <div class="shots"></div>
    <div class="fields">
      ${FIELDS.map(([key, label, type]) => `<label class="${key}"><span>${label}</span><input name="${key}" type="text" inputmode="${type}" autocomplete="off"></label>`).join('')}
    </div>
    <div class="actions">
      <button type="button" data-do="retake">다시 촬영</button>
      <button type="button" data-do="back">뒷면 추가</button>
      <button type="submit" class="primary">완료</button>
    </div>
  </form>
</section>`;

export class CardScanner extends HTMLElement {
  #root = this.attachShadow({ mode: 'open' });
  #worker;
  #waiting = new Map();
  #nextId = 0;
  #stream;
  #stage = 'camera';
  #images = [];
  #urls = [];
  #addingBack = false;
  #turn = 0; // 인식 순번. 그사이 다시 찍거나 닫으면 늦게 온 결과를 버린다.

  constructor() {
    super();
    this.#root.append(template.content.cloneNode(true));
    this.#root.addEventListener('click', (event) => {
      const action = event.target.closest('[data-do]')?.dataset.do;
      if (action) this.#actions[action]();
    });
    this.#$('input[type=file]').addEventListener('change', (event) => {
      const [file] = event.target.files;
      event.target.value = '';
      if (file) this.recognize(file);
    });
    this.#$('form').addEventListener('submit', (event) => {
      event.preventDefault();
      this.#finish();
    });
  }

  #$ = (selector) => this.#root.querySelector(selector);

  #actions = {
    album: () => this.#$('input[type=file]').click(),
    shoot: () => this.#shoot(),
    turn: () => {
      const tall = this.#$('.guide').classList.toggle('tall');
      this.#$('[data-do=turn]').setAttribute('aria-pressed', tall);
    },
    retake: () => this.reset(),
    back: () => {
      this.#addingBack = true;
      this.#show('camera');
    },
    keep: () => {
      this.#addingBack = false;
      this.#show('review');
    },
  };

  connectedCallback() {
    document.addEventListener('visibilitychange', this.#onVisibility);
    this.#call('load').catch(() => {}); // 미리 받아 둔다. 실패하면 인식할 때 다시 시도하고 알린다.
    this.#show(this.#stage === 'working' ? 'camera' : this.#stage);
  }

  disconnectedCallback() {
    document.removeEventListener('visibilitychange', this.#onVisibility);
    this.#turn += 1;
    this.#stopCamera();
    this.#worker?.terminate();
    this.#failAll('화면이 닫혔습니다');
  }

  /** 처음 촬영 화면으로 돌아간다. */
  reset() {
    this.#turn += 1;
    this.#images = [];
    this.#showImages();
    this.#addingBack = false;
    this.#$('form').reset();
    this.#show('camera');
  }

  /** 사진(Blob)을 바로 인식한다. */
  async recognize(photo) {
    let bitmap;
    try {
      bitmap = await createImageBitmap(photo);
    } catch {
      this.#hint('이 파일은 사진으로 열 수 없어요. 다른 사진을 골라 주세요.');
      return;
    }
    await this.#read(bitmap, { x: 0, y: 0, width: bitmap.width, height: bitmap.height });
    bitmap.close();
  }

  /** 명함 정보를 연락처 파일(vCard) 글로 바꾼다. */
  toVcard(card) {
    return this.#call('vcard', { card });
  }

  // ---- 카메라 ----

  #onVisibility = () => {
    if (document.hidden) this.#stopCamera();
    else if (this.#stage === 'camera') this.#startCamera();
  };

  async #startCamera() {
    const shutter = this.#$('.shutter');
    if (!this.isConnected || document.hidden) return;
    if (this.#stream) {
      shutter.disabled = false;
      return;
    }
    shutter.disabled = true;
    if (!navigator.mediaDevices?.getUserMedia) {
      this.#hint('여기서는 카메라를 바로 열 수 없어요. 앨범 버튼으로 명함 사진을 넣어 주세요.');
      return;
    }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
      });
    } catch (error) {
      this.#hint(
        error.name === 'NotAllowedError'
          ? '카메라 사용이 꺼져 있어요. 설정에서 허용하거나 앨범에서 사진을 골라 주세요.'
          : '카메라를 찾지 못했어요. 앨범에서 명함 사진을 골라 주세요.',
      );
      return;
    }
    // 허용을 기다리는 사이 화면을 떠났거나 이미 켜졌으면 새 카메라는 바로 끈다.
    if (this.#stream || !this.isConnected || document.hidden || this.#stage !== 'camera') {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    this.#stream = stream;
    const video = this.#$('video');
    video.srcObject = stream;
    await video.play().catch(() => {});
    shutter.disabled = !this.#stream;
  }

  #stopCamera() {
    this.#stream?.getTracks().forEach((track) => track.stop());
    this.#stream = undefined;
    this.#$('video').srcObject = null;
    this.#$('.shutter').disabled = true;
  }

  /** 화면의 안내선 안쪽을 영상 좌표로 바꿔 그 부분만 읽는다. */
  #shoot() {
    const video = this.#$('video');
    if (!video.videoWidth) return;
    const view = video.getBoundingClientRect();
    const guide = this.#$('.guide').getBoundingClientRect();
    const scale = Math.max(view.width / video.videoWidth, view.height / video.videoHeight);
    const left = (view.width - video.videoWidth * scale) / 2;
    const top = (view.height - video.videoHeight * scale) / 2;
    const margin = guide.width * GUIDE_MARGIN;
    const x = Math.max(0, (guide.left - view.left - left - margin) / scale);
    const y = Math.max(0, (guide.top - view.top - top - margin) / scale);
    this.#read(video, {
      x,
      y,
      width: Math.min(video.videoWidth - x, (guide.width + margin * 2) / scale),
      height: Math.min(video.videoHeight - y, (guide.height + margin * 2) / scale),
    });
  }

  // ---- 인식 ----

  async #read(source, area) {
    this.#turn += 1;
    const turn = this.#turn;
    this.#$('.shutter').disabled = true;
    const shrink = Math.min(1, MAX_SIDE / Math.max(area.width, area.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(area.width * shrink));
    canvas.height = Math.max(1, Math.round(area.height * shrink));
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(source, area.x, area.y, area.width, area.height, 0, 0, canvas.width, canvas.height);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    const image = await new Promise((done) => canvas.toBlob(done, 'image/jpeg', 0.9));
    if (turn !== this.#turn) return;

    const url = URL.createObjectURL(image);
    this.#$('.working img').src = url;
    this.#show('working');
    let result;
    try {
      result = await this.#call('scan', { pixels: data, width: canvas.width, height: canvas.height });
    } catch (error) {
      if (turn !== this.#turn) return;
      console.error('card-scanner:', error);
      this.#show('camera');
      this.#hint('명함을 읽지 못했어요. 다시 찍어 주세요. 계속 안 되면 인터넷 연결을 확인해 주세요.');
      return;
    } finally {
      URL.revokeObjectURL(url);
    }
    if (turn !== this.#turn) return;
    if (result.lines === 0) {
      this.#show('camera');
      this.#hint('글자를 찾지 못했어요. 밝은 곳에서 명함을 안내선에 맞춰 다시 찍어 주세요.');
      return;
    }
    this.#fill(result.card);
    this.#images = this.#addingBack ? [this.#images[0], image] : [image];
    this.#addingBack = false;
    this.#show('review');
  }

  /** 뒷면을 더할 때는 비어 있는 칸만 채운다(앞면에서 고친 내용을 지키려고). */
  #fill(card) {
    for (const [key] of FIELDS) {
      const input = this.#$(`input[name=${key}]`);
      if (!this.#addingBack || !input.value.trim()) input.value = card[key] ?? '';
    }
  }

  #finish() {
    const card = Object.fromEntries([...new FormData(this.#$('form'))].map(([key, value]) => [key, value.trim()]));
    const detail = { card, images: [...this.#images] };
    this.dispatchEvent(new CustomEvent('card-scanned', { detail, bubbles: true, composed: true }));
  }

  // ---- 화면 ----

  #show(stage) {
    this.#stage = stage;
    for (const section of this.#root.querySelectorAll('[data-stage]')) {
      section.hidden = section.dataset.stage !== stage;
    }
    this.#$('.back-cancel').hidden = !this.#addingBack;
    this.#hint(this.#addingBack ? '명함 뒷면을 안내선에 맞춰 주세요' : '명함을 안내선에 맞춰 주세요');
    if (stage === 'camera') {
      this.#startCamera();
    } else {
      this.#stopCamera();
    }
    if (stage === 'review') {
      this.#showImages();
      this.#$('h2').focus();
    }
  }

  #showImages() {
    this.#urls.forEach((url) => URL.revokeObjectURL(url));
    this.#urls = this.#images.map((image) => URL.createObjectURL(image));
    this.#$('.shots').replaceChildren(
      ...this.#urls.map((src, index) => Object.assign(new Image(), { src, alt: index ? '명함 뒷면' : '명함 앞면' })),
    );
    this.#$('[data-do=back]').textContent = this.#images.length > 1 ? '뒷면 다시' : '뒷면 추가';
  }

  #hint(text) {
    this.#$('.hint').textContent = text;
  }

  // ---- 작업자 ----

  #call(action, payload) {
    this.#worker ??= this.#startWorker();
    this.#nextId += 1;
    const id = this.#nextId;
    return new Promise((resolve, reject) => {
      this.#waiting.set(id, { resolve, reject });
      this.#worker.postMessage({ id, action, payload });
    });
  }

  #startWorker() {
    const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data: { id, result, error } }) => {
      const waiting = this.#waiting.get(id);
      this.#waiting.delete(id);
      if (error) waiting?.reject(new Error(error));
      else waiting?.resolve(result);
    };
    worker.onerror = (event) => {
      worker.terminate();
      this.#failAll(event.message || '작업자를 시작하지 못했습니다');
    };
    return worker;
  }

  #failAll(reason) {
    this.#worker = undefined;
    const waiting = [...this.#waiting.values()];
    this.#waiting.clear();
    waiting.forEach(({ reject }) => reject(new Error(reason)));
  }
}

customElements.define('card-scanner', CardScanner);
