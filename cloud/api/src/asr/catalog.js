export const TINYASR_VERSION = 10;
export const TINYASR_KEY_PREFIX = 'tinyasr/v10/';
const HF_MODELS_BASE = 'https://huggingface.co/TelegramMessenger/TinyASR/resolve/d65e22a246e70f607b2f0c8d80a8c15d7b58580a/models';

function hfPack(name, bytes, sha256) {
  return Object.freeze({
    name,
    key: `${TINYASR_KEY_PREFIX}${name}`,
    bytes,
    sha256,
    contentType: 'application/octet-stream',
    preload: false,
    upstreamUrl: `${HF_MODELS_BASE}/${name}`,
  });
}

export const TINYASR_FILES = Object.freeze([
  Object.freeze({
    name: 'tinyasr.wasm',
    key: `${TINYASR_KEY_PREFIX}tinyasr.wasm`,
    bytes: 885977,
    sha256: 'feaf674f85b66ff80243397f3c10f103d5eef92ffae277490601ea45af2eb0e7',
    contentType: 'application/wasm',
    preload: true,
    upstreamUrl: 'https://raw.githubusercontent.com/dkaraush/tinyasr/388ffb2eb7d3ba39d9c6b39272f2d6a47b1dc454/web/tinyasr.wasm',
  }),
  Object.freeze({
    name: 'tinyasr-relaxed.wasm',
    key: `${TINYASR_KEY_PREFIX}tinyasr-relaxed.wasm`,
    bytes: 881201,
    sha256: '02f5b68c069a71596817992adfdfeb1657e979b39fdb9463c48ecbef7acf1e1d',
    contentType: 'application/wasm',
    preload: true,
    upstreamUrl: 'https://raw.githubusercontent.com/dkaraush/tinyasr/388ffb2eb7d3ba39d9c6b39272f2d6a47b1dc454/web/tinyasr-relaxed.wasm',
  }),
  Object.freeze({
    name: 'silero_vad.onnx.gz',
    key: `${TINYASR_KEY_PREFIX}silero_vad.onnx.gz`,
    bytes: 1936861,
    sha256: '4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13',
    contentType: 'application/octet-stream',
    preload: true,
    upstreamUrl: `${HF_MODELS_BASE}/silero_vad.onnx.gz`,
  }),
  Object.freeze({
    name: 'tinypar.tpar.gz',
    key: `${TINYASR_KEY_PREFIX}tinypar.tpar.gz`,
    bytes: 714826,
    sha256: 'cc84c450dd4e4fd84932e09f1e4154cced22ce2026a2e949d26ceeca072a4d50',
    contentType: 'application/octet-stream',
    preload: true,
    upstreamUrl: `${HF_MODELS_BASE}/tinypar.tpar.gz`,
  }),
  Object.freeze({
    name: 'tinylid.bin.gz',
    key: `${TINYASR_KEY_PREFIX}tinylid.bin.gz`,
    bytes: 3877996,
    sha256: '40237963d6012b31ac8a62a3efe887f0a1a1a07ed6dd99bf0b3e48b739029876',
    contentType: 'application/octet-stream',
    preload: true,
    upstreamUrl: `${HF_MODELS_BASE}/tinylid.bin.gz`,
  }),
  Object.freeze({
    name: 'en-ru-uk.tzf.gz',
    key: `${TINYASR_KEY_PREFIX}en-ru-uk.tzf.gz`,
    bytes: 33400935,
    sha256: '5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53',
    contentType: 'application/octet-stream',
    preload: true,
    upstreamUrl: `${HF_MODELS_BASE}/en-ru-uk.tzf.gz`,
  }),
  hfPack('fr-de.tzf.gz', 32274593, 'bad824503ae2250abab9004e36e863746e540209e01200a2294314e185a6b226'),
  hfPack('en-es-it-pt.tzf.gz', 32201841, '7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20'),
  hfPack('pl-cs-sk.tzf.gz', 31813763, '66ecf9a7b787e9dc77e8b1eb56357e38f309101ea8c531825b34961f8da891fd'),
  hfPack('tr-az.tzf.gz', 31313496, '8c24de3262e4615cb0734a32be7ebf9e48eaddf60d9a9bfd4f95d16bb0691a78'),
  hfPack('nl-sv-no-da-is-af.tzf.gz', 38278216, 'f3953e13b986071c11fc333ae6d9ca973fc0a67e9364fb5203e4ac7082e8d234'),
  hfPack('kk-ky.tzf.gz', 37766858, '9af0bc3bb49824d7c5e02a9f81118b19d5d8984af75479a8ab18e8e0ccc7bd12'),
  hfPack('be.tzf.gz', 36771925, '550c75a2e67f7d9a8f9a294a30d174ea3d4e6823035ce7905581f034c406f744'),
  hfPack('ka-hy.tzf.gz', 36813389, '28977ea8f4dae34968e1bc8f717dc8c34773fdbad97e5991c4fa369e22e5d73b'),
  hfPack('uz.tzf.gz', 34192838, '28593eb4d94907077162a508c3953913e25ee1ae7e1c49888812e86e4a955546'),
  hfPack('bg-sr-hr-bs-sl-mk.tzf.gz', 36792910, '5a0818f88129b4ca15a6e5684901329a056661d9b8b8025d69ac8bb242d9d189'),
  hfPack('hu-fi-et.tzf.gz', 37774766, '1a9748a89206e1dd0d34111d36e9c26e6ce81118da9258287601adcaaebca353'),
  hfPack('ro-sq.tzf.gz', 36809390, '3ded1e7a2330cf38ebabbf1521d90f91ab6f3c32fbf01be009910fc190546d91'),
  hfPack('lt-lv.tzf.gz', 36807639, '908d833e27a77289c20ff114b9567e45836d33eb7b79af037df649906b7d6991'),
  hfPack('el.tzf.gz', 35845004, 'd3f8672c1908d2bcc34c92ee33b32ea89deea0c0e94559b923d5b4a7f3cc2361'),
  hfPack('ja.tzf.gz', 38764152, 'a45ae9ceefd835f445129186d305162ee40a2c7603b2c8bd762e4a51cbb303d7'),
  hfPack('ko.tzf.gz', 37771646, '90628502ceb88b0d06f7d47a0d01f2a2c5be7ff5df940050c8a58837396a24f0'),
  hfPack('zh.tzf.gz', 37248428, '533cd1ccf30fc6f4e0308dfa81f80f0323bacc51a927c1850a24e7a8e176bb59'),
  hfPack('ar.tzf.gz', 31288180, 'ab77dcb6a17fd2b4b0d0ecf1534f6b1147ab28dbabcd6e5a4c4340bdd5eeb4e3'),
  hfPack('he.tzf.gz', 37799563, 'dcda824d137c690816796803af6dfccaab82beb3a1d9387e446803b12aa2d365'),
  hfPack('hi-mr-ur.tzf.gz', 31845582, 'e3e961db0dfb0fc7508b70015280a1e7aae97d5a458840ca08b7d475e59a94ed'),
  hfPack('vi.tzf.gz', 36794068, '57435cb0ccc03aabd571b15fe550dcb5474f7abc75d4e7f541aaa7d5cf6d25fe'),
  hfPack('id-ms.tzf.gz', 31307736, '5f4dc3a9a59b4ffbac3dfcef3cbd487c1859cb3967f38c1400e7a85230ae7eac'),
  hfPack('fa.tzf.gz', 35815690, '88dce8f9af55e337f325834222808017fe5764a35e5a8ac52375b4779808e71f'),
  hfPack('th-lo.tzf.gz', 36804870, '0293cfe94a3a344c308365e348570427d6436f7bcc737da961d69eedc4c2b7d8'),
]);

export const TINYASR_PRELOAD_FILES = Object.freeze(TINYASR_FILES.filter((spec) => spec.preload));

const BY_NAME = new Map(TINYASR_FILES.map((spec) => [spec.name, spec]));

export function getAsrModelSpec(name) {
  if (typeof name !== 'string' || !name) return null;
  return BY_NAME.get(name) || null;
}
