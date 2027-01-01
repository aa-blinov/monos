import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const brandDir = path.join(repoRoot, 'scripts', 'brand');
const buildDir = path.join(repoRoot, 'build');
const publicDir = path.join(repoRoot, 'webui', 'frontend', 'public');
const clipperDir = path.join(repoRoot, 'clipper');
const siteDir = path.join(repoRoot, 'site');
const siteMediaDir = path.join(siteDir, 'media');

const colors = {
  paperTop: [251, 241, 199, 255],
  paperBottom: [245, 228, 179, 255],
  glow: [250, 189, 47, 255],
  border: [213, 196, 161, 255],
};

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

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePng(buffer) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (buffer.length < 8 || !buffer.subarray(0, 8).equals(signature)) {
    throw new Error('Invalid PNG signature');
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks = [];

  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buffer.length) {
      throw new Error(`Truncated PNG chunk: ${type}`);
    }
    const chunkData = buffer.subarray(dataStart, dataEnd);
    if (type === 'IHDR') {
      width = chunkData.readUInt32BE(0);
      height = chunkData.readUInt32BE(4);
      bitDepth = chunkData[8];
      colorType = chunkData[9];
      const interlace = chunkData[12];
      if (bitDepth !== 8 || colorType !== 6 || interlace !== 0) {
        throw new Error(`Unsupported PNG format: bitDepth=${bitDepth}, colorType=${colorType}, interlace=${interlace}`);
      }
    } else if (type === 'IDAT') {
      idatChunks.push(chunkData);
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }

  if (!width || !height || idatChunks.length === 0) {
    throw new Error('PNG missing IHDR or IDAT chunks');
  }

  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const bpp = 4;
  const stride = width * bpp;
  const expected = height * (stride + 1);
  if (raw.length < expected) {
    throw new Error(`Inflated PNG too short: got ${raw.length}, expected ${expected}`);
  }

  const rgba = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const srcRow = y * (stride + 1) + 1;
    const dstRow = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const value = raw[srcRow + x];
      const left = x >= bpp ? rgba[dstRow + x - bpp] : 0;
      const up = y > 0 ? rgba[dstRow - stride + x] : 0;
      const upLeft = (x >= bpp && y > 0) ? rgba[dstRow - stride + x - bpp] : 0;
      let decoded;
      if (filter === 0) decoded = value;
      else if (filter === 1) decoded = (value + left) & 0xff;
      else if (filter === 2) decoded = (value + up) & 0xff;
      else if (filter === 3) decoded = (value + ((left + up) >> 1)) & 0xff;
      else if (filter === 4) decoded = (value + paethPredictor(left, up, upLeft)) & 0xff;
      else throw new Error(`Unsupported PNG filter: ${filter}`);
      rgba[dstRow + x] = decoded;
    }
  }

  return { width, height, data: rgba };
}

function resizeRgba(src, srcW, srcH, dstW, dstH) {
  const dst = Buffer.alloc(dstW * dstH * 4);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;

  for (let dy = 0; dy < dstH; dy += 1) {
    const sy0 = dy * scaleY;
    const sy1 = (dy + 1) * scaleY;
    const iy0 = Math.floor(sy0);
    const iy1 = Math.min(srcH, Math.ceil(sy1));

    for (let dx = 0; dx < dstW; dx += 1) {
      const sx0 = dx * scaleX;
      const sx1 = (dx + 1) * scaleX;
      const ix0 = Math.floor(sx0);
      const ix1 = Math.min(srcW, Math.ceil(sx1));

      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let sumA = 0;
      let sumW = 0;

      for (let sy = iy0; sy < iy1; sy += 1) {
        const wy = Math.min(sy + 1, sy1) - Math.max(sy, sy0);
        if (wy <= 0) continue;
        const rowOffset = sy * srcW * 4;
        for (let sx = ix0; sx < ix1; sx += 1) {
          const wx = Math.min(sx + 1, sx1) - Math.max(sx, sx0);
          if (wx <= 0) continue;
          const weight = wx * wy;
          const idx = rowOffset + sx * 4;
          const a = (src[idx + 3] / 255) * weight;
          sumR += (src[idx] / 255) * a;
          sumG += (src[idx + 1] / 255) * a;
          sumB += (src[idx + 2] / 255) * a;
          sumA += a;
          sumW += weight;
        }
      }

      if (sumW <= 0 || sumA <= 0) continue;
      const outA = sumA / sumW;
      const dstIdx = (dy * dstW + dx) * 4;
      dst[dstIdx] = Math.round(clamp(sumR / sumA) * 255);
      dst[dstIdx + 1] = Math.round(clamp(sumG / sumA) * 255);
      dst[dstIdx + 2] = Math.round(clamp(sumB / sumA) * 255);
      dst[dstIdx + 3] = Math.round(clamp(outA) * 255);
    }
  }

  return dst;
}

function compositeOver(dst, dstW, dstH, src, srcW, srcH, offsetX, offsetY) {
  for (let sy = 0; sy < srcH; sy += 1) {
    const dy = offsetY + sy;
    if (dy < 0 || dy >= dstH) continue;
    for (let sx = 0; sx < srcW; sx += 1) {
      const dx = offsetX + sx;
      if (dx < 0 || dx >= dstW) continue;
      const si = (sy * srcW + sx) * 4;
      const sa = src[si + 3] / 255;
      if (sa <= 0) continue;
      const di = (dy * dstW + dx) * 4;
      const da = dst[di + 3] / 255;
      const outA = sa + da * (1 - sa);
      if (outA <= 0) continue;
      for (let c = 0; c < 3; c += 1) {
        const sc = src[si + c] / 255;
        const dc = dst[di + c] / 255;
        dst[di + c] = Math.round(clamp((sc * sa + dc * da * (1 - sa)) / outA) * 255);
      }
      dst[di + 3] = Math.round(clamp(outA) * 255);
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

const markLight = decodePng(fs.readFileSync(path.join(brandDir, 'mark-light.png')));
const markDark = decodePng(fs.readFileSync(path.join(brandDir, 'mark-dark.png')));

// `fullBleed` fills the whole square with the paper background, for icons the system masks itself (iOS, maskable).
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

      const gradient = mix(colors.paperTop, colors.paperBottom, clamp((uy - bgTop) / bgSpan));
      const glowDistance = Math.hypot(ux - 512, uy - 430);
      const glow = clamp(1 - glowDistance / 360) * 0.1;
      const color = mix(gradient, colors.glow, glow);
      blendPixel(data, size, x, y, color, coverage);

      if (!fullBleed) {
        const innerDist = roundedRectDistance(ux, uy, 106, 106, 918, 918, 208);
        const border = clamp(10 * scale - Math.abs(innerDist) * scale);
        blendPixel(data, size, x, y, colors.border, border);
      }
    }
  }

  const markSize = Math.round(size * (fullBleed ? 0.78 : 0.74));
  const scaledMark = resizeRgba(markLight.data, markLight.width, markLight.height, markSize, markSize);
  const offset = Math.round((size - markSize) / 2);
  compositeOver(data, size, size, scaledMark, markSize, markSize, offset, offset);

  return encodePng(size, size, data);
}

for (const dir of [buildDir, publicDir, clipperDir, siteMediaDir]) {
  fs.mkdirSync(dir, { recursive: true });
}

const brandLight256 = encodePng(256, 256, resizeRgba(markLight.data, markLight.width, markLight.height, 256, 256));
const brandDark256 = encodePng(256, 256, resizeRgba(markDark.data, markDark.width, markDark.height, 256, 256));

fs.writeFileSync(path.join(publicDir, 'brand-mark.png'), brandLight256);
fs.writeFileSync(path.join(publicDir, 'brand-mark-dark.png'), brandDark256);

const adaptiveSvg = `<svg width="64" height="64" viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg">
  <style>
    .sun { fill: #d4621c; }
    .ink { fill: #2e2925; stroke: #2e2925; }
    .ink-stroke { stroke: #2e2925; }
    @media (prefers-color-scheme: dark) {
      .sun { fill: #e09356; }
      .ink { fill: #ebe4d6; stroke: #ebe4d6; }
      .ink-stroke { stroke: #ebe4d6; }
    }
  </style>
  <defs>
    <mask id="monos-sun-cut">
      <rect width="64" height="64" fill="white"/>
      <path d="M 25.5 43 L 39.8 19 C 41.2 16.7 44.2 16.7 45.6 19 L 55.5 43 Z" fill="black" stroke="black" stroke-width="4.8" stroke-linejoin="round"/>
      <path d="M 8.5 43 L 20.2 24 C 21.6 21.7 24.4 21.7 25.8 24 L 37.5 43 Z" fill="black" stroke="black" stroke-width="4.8" stroke-linejoin="round"/>
    </mask>
    <mask id="monos-peak-cut">
      <rect width="64" height="64" fill="white"/>
      <path d="M 8.5 43 L 20.2 24 C 21.6 21.7 24.4 21.7 25.8 24 L 37.5 43 Z" fill="black" stroke="black" stroke-width="5" stroke-linejoin="round"/>
    </mask>
  </defs>
  <circle class="sun" cx="31.5" cy="19.5" r="8" mask="url(#monos-sun-cut)"/>
  <path class="ink" d="M 25.5 43 L 39.8 19 C 41.2 16.7 44.2 16.7 45.6 19 L 55.5 43 Z" stroke-width="2" stroke-linejoin="round" mask="url(#monos-peak-cut)"/>
  <path class="ink" d="M 8.5 43 L 20.2 24 C 21.6 21.7 24.4 21.7 25.8 24 L 37.5 43 Z" stroke-width="2" stroke-linejoin="round"/>
  <path class="ink-stroke" d="M 9 50.5 Q 20.5 46.7 32 51.5 Q 43.5 46.7 55 50.5" stroke-width="3.6" stroke-linecap="round"/>
</svg>
`;

const desktopSvg = `<svg width="1024" height="1024" viewBox="0 0 1024 1024" fill="none" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="paper" x1="512" y1="96" x2="512" y2="928" gradientUnits="userSpaceOnUse">
      <stop stop-color="#fbf1c7"/>
      <stop offset="1" stop-color="#f5e4b3"/>
    </linearGradient>
    <radialGradient id="sunGlow" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(512 430) scale(360)">
      <stop stop-color="#fabd2f" stop-opacity=".1"/>
      <stop offset="1" stop-color="#fabd2f" stop-opacity="0"/>
    </radialGradient>
    <mask id="monos-tile-sun-cut">
      <rect width="64" height="64" fill="white"/>
      <path d="M 25.5 43 L 39.8 19 C 41.2 16.7 44.2 16.7 45.6 19 L 55.5 43 Z" fill="black" stroke="black" stroke-width="4.8" stroke-linejoin="round"/>
      <path d="M 8.5 43 L 20.2 24 C 21.6 21.7 24.4 21.7 25.8 24 L 37.5 43 Z" fill="black" stroke="black" stroke-width="4.8" stroke-linejoin="round"/>
    </mask>
    <mask id="monos-tile-peak-cut">
      <rect width="64" height="64" fill="white"/>
      <path d="M 8.5 43 L 20.2 24 C 21.6 21.7 24.4 21.7 25.8 24 L 37.5 43 Z" fill="black" stroke="black" stroke-width="5" stroke-linejoin="round"/>
    </mask>
  </defs>
  <rect x="96" y="96" width="832" height="832" rx="218" fill="url(#paper)"/>
  <rect x="96" y="96" width="832" height="832" rx="218" fill="url(#sunGlow)"/>
  <rect x="106" y="106" width="812" height="812" rx="208" stroke="#d5c4a1" stroke-width="20"/>
  <g transform="translate(133 133) scale(11.84375)">
    <circle cx="31.5" cy="19.5" r="8" fill="#d4621c" mask="url(#monos-tile-sun-cut)"/>
    <path d="M 25.5 43 L 39.8 19 C 41.2 16.7 44.2 16.7 45.6 19 L 55.5 43 Z" fill="#2e2925" stroke="#2e2925" stroke-width="2" stroke-linejoin="round" mask="url(#monos-tile-peak-cut)"/>
    <path d="M 8.5 43 L 20.2 24 C 21.6 21.7 24.4 21.7 25.8 24 L 37.5 43 Z" fill="#2e2925" stroke="#2e2925" stroke-width="2" stroke-linejoin="round"/>
    <path d="M 9 50.5 Q 20.5 46.7 32 51.5 Q 43.5 46.7 55 50.5" stroke="#2e2925" stroke-width="3.6" stroke-linecap="round"/>
  </g>
</svg>
`;

for (const dir of [publicDir, clipperDir, siteMediaDir]) {
  fs.writeFileSync(path.join(dir, 'icon.svg'), adaptiveSvg);
}
fs.writeFileSync(path.join(buildDir, 'icon.svg'), desktopSvg);

const pngSizes = [16, 32, 48, 64, 128, 256, 512, 1024];
const pngs = new Map(pngSizes.map((size) => [size, drawIcon(size)]));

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
