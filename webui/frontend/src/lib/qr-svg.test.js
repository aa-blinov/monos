import test from 'node:test';
import assert from 'node:assert/strict';
import { generateQrMatrix, generateQrSvg } from './qr-svg.js';

test('generateQrMatrix builds valid finder patterns and scales version for otpauth URIs', () => {
  const short = generateQrMatrix('https://monos.blinov.monster');
  assert.equal(short.length, 25); // v2
  assert.equal(short[0][0], 1);
  assert.equal(short[1][1], 0);
  assert.equal(short[3][3], 1);
  assert.equal(short[short.length - 8][8], 1); // dark module

  const otpauth = 'otpauth://totp/Monos%3Aowner%40monos.blinov.monster?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Monos&algorithm=SHA1&digits=6&period=30';
  const matrix = generateQrMatrix(otpauth);
  assert.ok(matrix.length >= 41 && matrix.length <= 49);

  const svg = generateQrSvg(otpauth, { size: 192 });
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svg, /width="192" height="192"/);
  assert.match(svg, /<path d="M/);
});

test('generateQrMatrix rejects oversized payloads', () => {
  assert.throws(() => generateQrMatrix('x'.repeat(250)), /too large/);
});
