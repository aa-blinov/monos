import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const buildDir = path.join(repoRoot, 'build');

const colors = {
  skyTop: [250, 232, 184, 255],
  skyBottom: [242, 207, 148, 255],
  glow: [250, 189, 47, 255],
  border: [201, 176, 130, 255],
  sunTop: [254, 128, 25, 255],
  sunBottom: [214, 93, 14, 255],
  peakTop: [70, 64, 61, 255],
  peakBottom: [46, 43, 41, 255],
  snow: [251, 241, 199, 230],
  horizon: [214, 93, 14, 255],
};

const mountainPoints = [
  [185, 765],
  [378, 423],
  [512, 616],
  [646, 408],
  [839, 765],
];

const leftSnowPoints = [
  [378, 423],
  [437, 508],
  [397, 534],
  [363, 496],
  [326, 515],
];

const rightSnowPoints = [
  [646, 408],
  [702, 512],
  [655, 534],
  [622, 496],
  [587, 500],
];

const svg = `<svg width="1024" height="1024" viewBox="0 0 1024 1024" fill="none" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="sky" x1="512" y1="96" x2="512" y2="928" gradientUnits="userSpaceOnUse">
      <stop stop-color="#fae8b8"/>
      <stop offset="1" stop-color="#f2cf94"/>
    </linearGradient>
    <radialGradient id="sunGlow" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(512 348) scale(360)">
      <stop stop-color="#fabd2f" stop-opacity=".22"/>
      <stop offset="1" stop-color="#fabd2f" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="sun" x1="512" y1="236" x2="512" y2="460" gradientUnits="userSpaceOnUse">
      <stop stop-color="#fe8019"/>
      <stop offset="1" stop-color="#d65d0e"/>
    </linearGradient>
    <linearGradient id="peaks" x1="512" y1="408" x2="512" y2="765" gradientUnits="userSpaceOnUse">
      <stop stop-color="#46403d"/>
      <stop offset="1" stop-color="#2e2b29"/>
    </linearGradient>
    <filter id="shadow" x="64" y="72" width="896" height="896" color-interpolation-filters="sRGB" filterUnits="userSpaceOnUse">
      <feDropShadow dx="0" dy="38" stdDeviation="42" flood-color="#000" flood-opacity=".22"/>
    </filter>
  </defs>
  <g filter="url(#shadow)">
    <rect x="96" y="96" width="832" height="832" rx="218" fill="url(#sky)"/>
    <rect x="96" y="96" width="832" height="832" rx="218" fill="url(#sunGlow)"/>
    <rect x="108" y="108" width="808" height="808" rx="206" stroke="#c9b082" stroke-width="24"/>
    <circle cx="512" cy="348" r="112" fill="url(#sun)"/>
    <polygon points="185,765 378,423 512,616 646,408 839,765" fill="url(#peaks)"/>
    <polygon points="378,423 437,508 397,534 363,496 326,515" fill="#fbf1c7" fill-opacity=".9"/>
    <polygon points="646,408 702,512 655,534 622,496 587,500" fill="#fbf1c7" fill-opacity=".9"/>
    <path d="M185 765H839" stroke="#d65d0e" stroke-width="38" stroke-linecap="round"/>
  </g>
</svg>
`;

function clamp(value, min = 0, max = 1) {
  return Math.min(max, Math.max(min, value));
}

function mix(a, b, amount) {
  return a.map((channel, index) => Math.round(channel + (b[index] - channel) * amount));
}

function blendPixel(data, width, x, y, color, alpha = 1) {
  if (x < 0 || y < 0 || x >= width || y >= width || alpha <= 0) return;
  const index = (y * width + x) * 4;
  const sourceAlpha = (color[3] / 255) * alpha;
  const targetAlpha = data[index + 3] / 255;
  const outAlpha = sourceAlpha + targetAlpha * (1 - sourceAlpha);

  if (outAlpha <= 0) return;

  for (let channel = 0; channel < 3; channel += 1) {
    const source = color[channel] / 255;
    const target = data[index + channel] / 255;
    data[index + channel] = Math.round(((source * sourceAlpha) + (target * targetAlpha * (1 - sourceAlpha))) / outAlpha * 255);
  }
  data[index + 3] = Math.round(outAlpha * 255);
}

function roundedRectDistance(x, y, left, top, right, bottom, radius) {
  const centerX = (left + right) / 2;
  const centerY = (top + bottom) / 2;
  const halfWidth = (right - left) / 2;
  const halfHeight = (bottom - top) / 2;
  const qx = Math.abs(x - centerX) - halfWidth + radius;
  const qy = Math.abs(y - centerY) - halfHeight + radius;
  const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  const inside = Math.min(Math.max(qx, qy), 0);
  return outside + inside - radius;
}

function pointInPolygon(x, y, points) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
    const [xi, yi] = points[i];
    const [xj, yj] = points[j];
    const intersects = ((yi > y) !== (yj > y))
      && (x < ((xj - xi) * (y - yi)) / (yj - yi) + xi);
    if (intersects) inside = !inside;
  }
  return inside;
}

// `fullBleed` fills the whole square with the sky background, for icons the system masks itself (iOS, maskable).
function drawIcon(size, { fullBleed = false } = {}) {
  const data = Buffer.alloc(size * size * 4);
  const scale = size / 1024;
  const bgTop = fullBleed ? 0 : 96;
  const bgSpan = fullBleed ? 1024 : 832;

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const ux = (x + 0.5) / scale;
      const uy = (y + 0.5) / scale;
      const distance = roundedRectDistance(ux, uy, 96, 96, 928, 928, 218);
      const coverage = fullBleed ? 1 : clamp(0.5 - distance * scale);
      if (coverage <= 0) continue;

      const gradient = mix(colors.skyTop, colors.skyBottom, clamp((uy - bgTop) / bgSpan));
      const glowDistance = Math.hypot(ux - 512, uy - 348);
      const glow = clamp(1 - glowDistance / 360) * 0.22;
      const color = mix(gradient, colors.glow, glow);
      blendPixel(data, size, x, y, color, coverage);

      if (!fullBleed) {
        const innerDist = roundedRectDistance(ux, uy, 108, 108, 916, 916, 206);
        const border = clamp(12.5 * scale - Math.abs(innerDist) * scale);
        blendPixel(data, size, x, y, colors.border, border);
      }
    }
  }

  drawCircle(
    data,
    size,
    512,
    348,
    112,
    (_ux, uy) => mix(colors.sunTop, colors.sunBottom, clamp((uy - 236) / 224)),
    scale,
  );
  drawPolygon(
    data,
    size,
    mountainPoints,
    (_ux, uy) => mix(colors.peakTop, colors.peakBottom, clamp((uy - 408) / 357)),
    scale,
  );
  drawPolygon(data, size, leftSnowPoints, colors.snow, scale);
  drawPolygon(data, size, rightSnowPoints, colors.snow, scale);
  drawLine(data, size, 185, 765, 839, 765, 38, colors.horizon, scale);

  return encodePng(size, size, data);
}

function drawPolygon(data, size, points, colorOrFn, scale) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [px, py] of points) {
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (py < minY) minY = py;
    if (py > maxY) maxY = py;
  }

  const x0 = Math.max(0, Math.floor(minX * scale - 2));
  const x1 = Math.min(size - 1, Math.ceil(maxX * scale + 2));
  const y0 = Math.max(0, Math.floor(minY * scale - 2));
  const y1 = Math.min(size - 1, Math.ceil(maxY * scale + 2));
  const samples = 4;
  const weight = 1 / (samples * samples);
  const dynamicColor = typeof colorOrFn === 'function';

  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      let hits = 0;
      for (let sy = 0; sy < samples; sy += 1) {
        const uy = (y + (sy + 0.5) / samples) / scale;
        for (let sx = 0; sx < samples; sx += 1) {
          const ux = (x + (sx + 0.5) / samples) / scale;
          if (pointInPolygon(ux, uy, points)) hits += 1;
        }
      }
      if (hits > 0) {
        const color = dynamicColor ? colorOrFn((x + 0.5) / scale, (y + 0.5) / scale) : colorOrFn;
        blendPixel(data, size, x, y, color, hits * weight);
      }
    }
  }
}

function drawLine(data, size, x1, y1, x2, y2, width, color, scale) {
  const radius = (width / 2) * scale;
  const minX = Math.max(0, Math.floor(Math.min(x1, x2) * scale - radius - 2));
  const maxX = Math.min(size - 1, Math.ceil(Math.max(x1, x2) * scale + radius + 2));
  const minY = Math.max(0, Math.floor(Math.min(y1, y2) * scale - radius - 2));
  const maxY = Math.min(size - 1, Math.ceil(Math.max(y1, y2) * scale + radius + 2));
  const ax = x1 * scale;
  const ay = y1 * scale;
  const bx = x2 * scale;
  const by = y2 * scale;
  const vx = bx - ax;
  const vy = by - ay;
  const lengthSquared = vx * vx + vy * vy;

  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      const px = x + 0.5;
      const py = y + 0.5;
      const t = lengthSquared === 0 ? 0 : clamp(((px - ax) * vx + (py - ay) * vy) / lengthSquared);
      const dx = px - (ax + vx * t);
      const dy = py - (ay + vy * t);
      const distance = Math.hypot(dx, dy);
      const coverage = clamp(radius + 0.75 - distance);
      blendPixel(data, size, x, y, color, coverage);
    }
  }
}

function drawCircle(data, size, cx, cy, radius, colorOrFn, scale) {
  const centerX = cx * scale;
  const centerY = cy * scale;
  const scaledRadius = radius * scale;
  const minX = Math.max(0, Math.floor(centerX - scaledRadius - 2));
  const maxX = Math.min(size - 1, Math.ceil(centerX + scaledRadius + 2));
  const minY = Math.max(0, Math.floor(centerY - scaledRadius - 2));
  const maxY = Math.min(size - 1, Math.ceil(centerY + scaledRadius + 2));
  const dynamicColor = typeof colorOrFn === 'function';

  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      const distance = Math.hypot(x + 0.5 - centerX, y + 0.5 - centerY);
      const coverage = clamp(scaledRadius + 0.75 - distance);
      if (coverage > 0) {
        const color = dynamicColor ? colorOrFn((x + 0.5) / scale, (y + 0.5) / scale) : colorOrFn;
        blendPixel(data, size, x, y, color, coverage);
      }
    }
  }
}

function encodePng(width, height, rgba) {
  const scanlineLength = width * 4 + 1;
  const raw = Buffer.alloc(scanlineLength * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * scanlineLength] = 0;
    rgba.copy(raw, y * scanlineLength + 1, y * width * 4, (y + 1) * width * 4);
  }

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', createIhdr(width, height)),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function createIhdr(width, height) {
  const buffer = Buffer.alloc(13);
  buffer.writeUInt32BE(width, 0);
  buffer.writeUInt32BE(height, 4);
  buffer[8] = 8;
  buffer[9] = 6;
  buffer[10] = 0;
  buffer[11] = 0;
  buffer[12] = 0;
  return buffer;
}

function pngChunk(type, data) {
  const typeBuffer = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
  return Buffer.concat([length, typeBuffer, data, crc]);
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function createIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);

  let offset = 6 + images.length * 16;
  const entries = [];
  for (const image of images) {
    const entry = Buffer.alloc(16);
    entry[0] = image.size >= 256 ? 0 : image.size;
    entry[1] = image.size >= 256 ? 0 : image.size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(image.data.length, 8);
    entry.writeUInt32LE(offset, 12);
    entries.push(entry);
    offset += image.data.length;
  }

  return Buffer.concat([header, ...entries, ...images.map((image) => image.data)]);
}

function createIcns(images) {
  const chunks = images.map((image) => {
    const header = Buffer.alloc(8);
    header.write(image.type, 0, 4, 'ascii');
    header.writeUInt32BE(image.data.length + 8, 4);
    return Buffer.concat([header, image.data]);
  });
  const totalLength = 8 + chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const header = Buffer.alloc(8);
  header.write('icns', 0, 4, 'ascii');
  header.writeUInt32BE(totalLength, 4);
  return Buffer.concat([header, ...chunks]);
}

fs.mkdirSync(buildDir, { recursive: true });

const pngSizes = [16, 32, 48, 64, 128, 256, 512, 1024];
const pngs = new Map(pngSizes.map((size) => [size, drawIcon(size)]));

const publicDir = path.join(repoRoot, 'webui', 'frontend', 'public');
const clipperDir = path.join(repoRoot, 'clipper');
const siteDir = path.join(repoRoot, 'site');
const siteMediaDir = path.join(siteDir, 'media');

for (const dir of [buildDir, publicDir, clipperDir, siteMediaDir]) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'icon.svg'), svg);
}

const ico = createIco([16, 32, 48, 64, 128, 256].map((size) => ({ size, data: pngs.get(size) })));
fs.writeFileSync(path.join(buildDir, 'icon.png'), pngs.get(1024));
fs.writeFileSync(path.join(buildDir, 'icon.ico'), ico);
fs.writeFileSync(path.join(publicDir, 'favicon.ico'), ico);
fs.writeFileSync(path.join(siteDir, 'favicon.ico'), ico);
fs.writeFileSync(path.join(buildDir, 'icon.icns'), createIcns([
  { type: 'icp4', data: pngs.get(16) },
  { type: 'icp5', data: pngs.get(32) },
  { type: 'icp6', data: pngs.get(64) },
  { type: 'ic07', data: pngs.get(128) },
  { type: 'ic08', data: pngs.get(256) },
  { type: 'ic09', data: pngs.get(512) },
  { type: 'ic10', data: pngs.get(1024) },
]));

// The web app's install icons: rounded for the manifest, full-bleed where the system crops the shape itself.
fs.writeFileSync(path.join(publicDir, 'icon-192.png'), drawIcon(192));
fs.writeFileSync(path.join(publicDir, 'icon-512.png'), pngs.get(512));
fs.writeFileSync(path.join(publicDir, 'icon-maskable-512.png'), drawIcon(512, { fullBleed: true }));
fs.writeFileSync(path.join(publicDir, 'apple-touch-icon.png'), drawIcon(180, { fullBleed: true }));

console.log(`Generated app icons in ${path.relative(repoRoot, buildDir)}, ${path.relative(repoRoot, publicDir)}, ${path.relative(repoRoot, clipperDir)}, and ${path.relative(repoRoot, siteMediaDir)}`);
