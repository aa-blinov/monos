export const TINYASR_VERSION = 10;
export const TINYASR_KEY_PREFIX = 'tinyasr/v10/';

export const TINYASR_FILES = Object.freeze([
  Object.freeze({
    name: 'tinyasr.wasm',
    key: `${TINYASR_KEY_PREFIX}tinyasr.wasm`,
    bytes: 885977,
    sha256: 'feaf674f85b66ff80243397f3c10f103d5eef92ffae277490601ea45af2eb0e7',
    contentType: 'application/wasm',
    upstreamUrl: 'https://raw.githubusercontent.com/dkaraush/tinyasr/388ffb2eb7d3ba39d9c6b39272f2d6a47b1dc454/web/tinyasr.wasm',
  }),
  Object.freeze({
    name: 'tinyasr-relaxed.wasm',
    key: `${TINYASR_KEY_PREFIX}tinyasr-relaxed.wasm`,
    bytes: 881201,
    sha256: '02f5b68c069a71596817992adfdfeb1657e979b39fdb9463c48ecbef7acf1e1d',
    contentType: 'application/wasm',
    upstreamUrl: 'https://raw.githubusercontent.com/dkaraush/tinyasr/388ffb2eb7d3ba39d9c6b39272f2d6a47b1dc454/web/tinyasr-relaxed.wasm',
  }),
  Object.freeze({
    name: 'silero_vad.onnx.gz',
    key: `${TINYASR_KEY_PREFIX}silero_vad.onnx.gz`,
    bytes: 1936861,
    sha256: '4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13',
    contentType: 'application/octet-stream',
    upstreamUrl: 'https://huggingface.co/TelegramMessenger/TinyASR/resolve/d65e22a246e70f607b2f0c8d80a8c15d7b58580a/models/silero_vad.onnx.gz',
  }),
  Object.freeze({
    name: 'tinypar.tpar.gz',
    key: `${TINYASR_KEY_PREFIX}tinypar.tpar.gz`,
    bytes: 714826,
    sha256: 'cc84c450dd4e4fd84932e09f1e4154cced22ce2026a2e949d26ceeca072a4d50',
    contentType: 'application/octet-stream',
    upstreamUrl: 'https://huggingface.co/TelegramMessenger/TinyASR/resolve/d65e22a246e70f607b2f0c8d80a8c15d7b58580a/models/tinypar.tpar.gz',
  }),
  Object.freeze({
    name: 'tinylid.bin.gz',
    key: `${TINYASR_KEY_PREFIX}tinylid.bin.gz`,
    bytes: 3877996,
    sha256: '40237963d6012b31ac8a62a3efe887f0a1a1a07ed6dd99bf0b3e48b739029876',
    contentType: 'application/octet-stream',
    upstreamUrl: 'https://huggingface.co/TelegramMessenger/TinyASR/resolve/d65e22a246e70f607b2f0c8d80a8c15d7b58580a/models/tinylid.bin.gz',
  }),
  Object.freeze({
    name: 'en-ru-uk.tzf.gz',
    key: `${TINYASR_KEY_PREFIX}en-ru-uk.tzf.gz`,
    bytes: 33400935,
    sha256: '5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53',
    contentType: 'application/octet-stream',
    upstreamUrl: 'https://huggingface.co/TelegramMessenger/TinyASR/resolve/d65e22a246e70f607b2f0c8d80a8c15d7b58580a/models/en-ru-uk.tzf.gz',
  }),
]);

const BY_NAME = new Map(TINYASR_FILES.map((spec) => [spec.name, spec]));

export function getAsrModelSpec(name) {
  if (typeof name !== 'string' || !name) return null;
  return BY_NAME.get(name) || null;
}
