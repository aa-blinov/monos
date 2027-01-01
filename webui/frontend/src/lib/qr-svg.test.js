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

  // Checked against a reference encoder, module by module: L, mask 0. A wrong format line looks like a QR
  // code to the eye and to no scanner.
  assert.equal(short.map((row) => parseInt(row.join(''), 2).toString(16)).join(' '), '1fc4e7f 1048741 175255d 174845d 1749e5d 1046641 1fd557f 10f00 1df0bc4 a39dc1 6449b7 133f852 1855dcb f951c9 155d9a7 b139d2 11c0bf8 1131b 1fd835b 1058f1a 175c9fa 174513c 175d911 1059d5a 1fd7ba3');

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
