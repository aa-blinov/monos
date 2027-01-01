// Pure JS ISO/IEC 18004 QR Code SVG generator (byte mode, ECC-L, versions 1-8).
// Zero external dependencies; suitable for otpauth:// TOTP setup URIs.

const VERSION_SPECS = [
  null,
  { size: 21, dataBytes: 19, ecPerBlock: 7, blocks: [19], align: [] },
  { size: 25, dataBytes: 34, ecPerBlock: 10, blocks: [34], align: [6, 18] },
  { size: 29, dataBytes: 55, ecPerBlock: 15, blocks: [55], align: [6, 22] },
  { size: 33, dataBytes: 80, ecPerBlock: 20, blocks: [80], align: [6, 26] },
  { size: 37, dataBytes: 108, ecPerBlock: 26, blocks: [108], align: [6, 30] },
  { size: 41, dataBytes: 136, ecPerBlock: 18, blocks: [68, 68], align: [6, 34] },
  { size: 45, dataBytes: 156, ecPerBlock: 20, blocks: [78, 78], align: [6, 22, 38] },
  { size: 49, dataBytes: 194, ecPerBlock: 24, blocks: [97, 97], align: [6, 24, 42] },
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGenerator(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], GF_EXP[i]);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, ecLen) {
  const gen = rsGenerator(ecLen);
  const res = new Uint8Array(ecLen);
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i] ^ res[0];
    res.copyWithin(0, 1);
    res[ecLen - 1] = 0;
    for (let j = 0; j < ecLen; j += 1) {
      res[j] ^= gfMul(gen[j + 1], factor);
    }
  }
  return res;
}

function bchRemainder(value, poly, bits) {
  let rem = value << bits;
  const polyDeg = Math.floor(Math.log2(poly));
  for (let i = bits + 5; i >= polyDeg; i -= 1) {
    if ((rem >>> i) & 1) rem ^= poly << (i - polyDeg);
  }
  return rem;
}

function formatBits(mask) {
  // ECC level L = 01
  const data = (0b01 << 3) | (mask & 7);
  const rem = bchRemainder(data, 0x537, 10);
  return ((data << 10) | rem) ^ 0x5412;
}

function versionBits(version) {
  const rem = bchRemainder(version, 0x1f25, 12);
  return (version << 12) | rem;
}

function encodeData(bytes, spec) {
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i -= 1) bits.push((val >>> i) & 1);
  };
  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, 8); // Versions 1-9 use 8-bit length count
  for (const b of bytes) pushBits(b, 8);
  const maxBits = spec.dataBytes * 8;
  for (let i = 0; i < 4 && bits.length < maxBits; i += 1) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);
  const out = new Uint8Array(spec.dataBytes);
  const byteLen = bits.length / 8;
  for (let i = 0; i < byteLen; i += 1) {
    let val = 0;
    for (let j = 0; j < 8; j += 1) val = (val << 1) | bits[i * 8 + j];
    out[i] = val;
  }
  const pads = [0xec, 0x11];
  for (let i = byteLen; i < spec.dataBytes; i += 1) {
    out[i] = pads[(i - byteLen) % 2];
  }
  return out;
}

function buildCodewords(bytes, spec) {
  const data = encodeData(bytes, spec);
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (const len of spec.blocks) {
    const slice = data.subarray(offset, offset + len);
    dataBlocks.push(slice);
    ecBlocks.push(rsRemainder(slice, spec.ecPerBlock));
    offset += len;
  }
  const out = [];
  const maxData = Math.max(...spec.blocks);
  for (let i = 0; i < maxData; i += 1) {
    for (const blk of dataBlocks) if (i < blk.length) out.push(blk[i]);
  }
  for (let i = 0; i < spec.ecPerBlock; i += 1) {
    for (const blk of ecBlocks) out.push(blk[i]);
  }
  return out;
}

function buildMatrix(version, text) {
  const bytes = new TextEncoder().encode(String(text ?? ''));
  let v = version;
  if (!v) {
    v = VERSION_SPECS.findIndex((s) => s && bytes.length + 2 <= s.dataBytes);
    if (v === -1) throw new Error('QR payload too large');
  }
  const spec = VERSION_SPECS[v];
  const n = spec.size;
  const grid = Array.from({ length: n }, () => new Int8Array(n).fill(-1));
  const reserved = Array.from({ length: n }, () => new Uint8Array(n));

  const setModule = (r, c, dark, isReserved = true) => {
    if (r < 0 || c < 0 || r >= n || c >= n) return;
    grid[r][c] = dark ? 1 : 0;
    if (isReserved) reserved[r][c] = 1;
  };

  const placeFinder = (top, left) => {
    for (let dy = -1; dy <= 7; dy += 1) {
      for (let dx = -1; dx <= 7; dx += 1) {
        const r = top + dy;
        const c = left + dx;
        if (r < 0 || c < 0 || r >= n || c >= n) continue;
        const inOuter = dy >= 0 && dy <= 6 && dx >= 0 && dx <= 6;
        const onRing = dy === 0 || dy === 6 || dx === 0 || dx === 6;
        const inCore = dy >= 2 && dy <= 4 && dx >= 2 && dx <= 4;
        setModule(r, c, inOuter && (onRing || inCore), true);
      }
    }
  };

  placeFinder(0, 0);
  placeFinder(0, n - 7);
  placeFinder(n - 7, 0);

  for (let i = 8; i < n - 8; i += 1) {
    setModule(6, i, i % 2 === 0, true);
    setModule(i, 6, i % 2 === 0, true);
  }

  const align = spec.align;
  for (let i = 0; i < align.length; i += 1) {
    for (let j = 0; j < align.length; j += 1) {
      const cy = align[i];
      const cx = align[j];
      if ((i === 0 && j === 0) || (i === 0 && j === align.length - 1) || (i === align.length - 1 && j === 0)) continue;
      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dx = -2; dx <= 2; dx += 1) {
          const dark = Math.max(Math.abs(dy), Math.abs(dx)) !== 1;
          setModule(cy + dy, cx + dx, dark, true);
        }
      }
    }
  }

  setModule(n - 8, 8, true, true); // Dark module

  // Reserve format info cells
  for (let i = 0; i < 9; i += 1) {
    if (i !== 6) {
      reserved[8][i] = 1;
      reserved[i][8] = 1;
    }
  }
  for (let i = 0; i < 8; i += 1) {
    reserved[8][n - 1 - i] = 1;
    reserved[n - 1 - i][8] = 1;
  }

  // Place version info for v >= 7
  if (v >= 7) {
    const vBits = versionBits(v);
    for (let i = 0; i < 18; i += 1) {
      const dark = ((vBits >>> i) & 1) === 1;
      const a = n - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setModule(a, b, dark, true);
      setModule(b, a, dark, true);
    }
  }

  // Place data bits with mask 0 ((r + c) % 2 === 0)
  const codewords = buildCodewords(bytes, spec);
  const totalBits = codewords.length * 8;
  let bitIdx = 0;
  let upward = true;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right -= 1;
    for (let step = 0; step < n; step += 1) {
      const r = upward ? n - 1 - step : step;
      for (let colOff = 0; colOff < 2; colOff += 1) {
        const c = right - colOff;
        if (reserved[r][c]) continue;
        let dark = false;
        if (bitIdx < totalBits) {
          dark = ((codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1) === 1;
          bitIdx += 1;
        }
        if ((r + c) % 2 === 0) dark = !dark;
        grid[r][c] = dark ? 1 : 0;
      }
    }
    upward = !upward;
  }

  // Write format info for mask 0
  const fBits = formatBits(0);
  for (let i = 0; i < 15; i += 1) {
    const dark = ((fBits >>> i) & 1) === 1;
    if (i < 6) setModule(8, i, dark, true);
    else if (i < 8) setModule(8, i + 1, dark, true);
    else setModule(8, n - 15 + i, dark, true);

    if (i < 8) setModule(n - 1 - i, 8, dark, true);
    else if (i < 9) setModule(15 - i, 8, dark, true);
    else setModule(14 - i, 8, dark, true);
  }

  return grid;
}

export function generateQrMatrix(text) {
  return buildMatrix(0, text);
}

export function generateQrSvg(text, { margin = 4, size = 180 } = {}) {
  const grid = generateQrMatrix(text);
  const n = grid.length;
  const viewSize = n + margin * 2;
  const parts = [];
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      if (grid[r][c] === 1) {
        parts.push(`M${c + margin},${r + margin}h1v1h-1z`);
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewSize} ${viewSize}" width="${size}" height="${size}" shape-rendering="crispEdges" role="img" aria-label="QR code"><rect width="${viewSize}" height="${viewSize}" fill="#ffffff"/><path d="${parts.join('')}" fill="#111111"/></svg>`;
}
