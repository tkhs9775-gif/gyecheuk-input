// 인식 작업자. 신경망 실행만 onnxruntime이 하고, 계산과 판단은 모두 Rust(card-core.wasm)가 한다.
import * as ort from './ort/ort.wasm.min.mjs';

const QUIET = { logSeverityLevel: 3 }; // 모델 정리 알림은 빼고 오류만 기록한다
const here = (path) => new URL(path, import.meta.url).href;
ort.env.wasm.wasmPaths = here('./ort/');
ort.env.wasm.numThreads = 1;

async function download(path) {
  const response = await fetch(here(path));
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return response.arrayBuffer();
}

async function load() {
  const [wasm, dict, det, rec] = await Promise.all(
    ['./card-core.wasm', './models/dict.txt', './models/det.onnx', './models/rec.onnx'].map(download),
  );
  const { instance } = await WebAssembly.instantiate(wasm);
  const core = instance.exports;
  lend(core, new Uint8Array(dict), (pointer, bytes) => core.set_dict(pointer, bytes));
  return {
    core,
    det: await ort.InferenceSession.create(new Uint8Array(det), QUIET),
    rec: await ort.InferenceSession.create(new Uint8Array(rec), QUIET),
  };
}

let engine;
const ready = () => {
  engine ??= load().catch((error) => {
    engine = undefined; // 다음 요청 때 다시 받는다
    throw error;
  });
  return engine;
};

/** 자료를 Rust 메모리에 잠깐 넣고 부른다. */
function lend(core, array, call) {
  const bytes = array.byteLength;
  const pointer = core.alloc(bytes);
  new Uint8Array(core.memory.buffer).set(new Uint8Array(array.buffer, array.byteOffset, bytes), pointer);
  try {
    return call(pointer, bytes);
  } finally {
    core.dealloc(pointer, bytes);
  }
}

async function infer(core, session) {
  const width = core.tensor_width();
  const height = core.tensor_height();
  const data = new Float32Array(core.memory.buffer, core.tensor_ptr(), 3 * width * height).slice();
  const input = new ort.Tensor('float32', data, [1, 3, height, width]);
  const output = await session.run({ [session.inputNames[0]]: input });
  return output[session.outputNames[0]];
}

const readText = (core) =>
  new TextDecoder().decode(new Uint8Array(core.memory.buffer, core.text_ptr(), core.text_len()).slice());

async function scan({ pixels, width, height }) {
  const { core, det, rec } = await ready();
  lend(core, pixels, (pointer) => core.begin(pointer, width, height));
  const map = await infer(core, det);
  const count = lend(core, map.data, (pointer) => core.detected(pointer));
  for (let i = 0; i < count; i += 1) {
    core.line_input(i);
    const letters = await infer(core, rec);
    const [, steps, classes] = letters.dims;
    lend(core, letters.data, (pointer) => core.line_output(i, pointer, steps, classes));
  }
  const lines = core.finish();
  const rows = readText(core).split('\n').filter(Boolean);
  return { lines, card: Object.fromEntries(rows.map((row) => row.split('\x1f'))) };
}

async function vcard({ card }) {
  const { core } = await ready();
  const text = Object.entries(card)
    .map(([key, value]) => `${key}\x1f${String(value).replace(/\s+/g, ' ')}\n`)
    .join('');
  lend(core, new TextEncoder().encode(text), (pointer, bytes) => core.make_vcard(pointer, bytes));
  return readText(core);
}

const actions = { load: async () => void (await ready()), scan, vcard };

// Rust 쪽 작업 상태가 하나라서 요청은 온 순서대로 하나씩 처리한다.
let queue = Promise.resolve();
self.onmessage = ({ data: { id, action, payload } }) => {
  queue = queue.then(async () => {
    try {
      self.postMessage({ id, result: await actions[action](payload) });
    } catch (error) {
      // Rust 쪽이 멈추면(메모리 부족 등) 그 상태로는 다시 못 쓰므로 다음 요청 때 새로 만든다.
      if (error instanceof WebAssembly.RuntimeError) engine = undefined;
      self.postMessage({ id, error: String(error?.message ?? error) });
    }
  });
};
