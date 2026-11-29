import assert from 'node:assert/strict';
import test from 'node:test';
import { deviceCodeBody, deviceTokenBody, parseDeviceCode, parseTokenAnswer } from './github-device-flow.js';

test('the code request carries the client id and the scope the notes need', () => {
  const body = new URLSearchParams(deviceCodeBody('Iv1.abc123'));
  assert.equal(body.get('client_id'), 'Iv1.abc123');
  assert.equal(body.get('scope'), 'repo');
});

test('the poll names the device code, never the code the person types', () => {
  const body = new URLSearchParams(deviceTokenBody('Iv1.abc123', 'long-device-code'));
  assert.equal(body.get('device_code'), 'long-device-code');
  assert.equal(body.get('grant_type'), 'urn:ietf:params:oauth:grant-type:device_code');
  assert.equal(body.get('client_id'), 'Iv1.abc123');
});

test('a code answer becomes the four things the page shows', () => {
  const parsed = parseDeviceCode({ device_code: 'd1', user_code: 'ABCD-1234', verification_uri: 'https://github.com/login/device', interval: 5, expires_in: 900 });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.userCode, 'ABCD-1234');
  assert.equal(parsed.interval, 5);
  assert.equal(parsed.expiresIn, 900);
});

test('a code answer without a code is a refusal, with GitHub\'s own words', () => {
  const parsed = parseDeviceCode({ error: 'unauthorized_client', error_description: 'Device flow is not enabled' });
  assert.equal(parsed.ok, false);
  assert.match(parsed.message, /Device flow/);
});

test('an interval under five seconds is raised: GitHub refuses faster asking', () => {
  assert.equal(parseDeviceCode({ device_code: 'd', user_code: 'u', interval: 1 }).interval, 5);
  assert.equal(parseDeviceCode({ device_code: 'd', user_code: 'u' }).interval, 5);
});

test('waiting is not a failure, and the token is the end of it', () => {
  assert.deepEqual(parseTokenAnswer({ error: 'authorization_pending' }), { status: 'pending' });
  assert.equal(parseTokenAnswer({ access_token: 'gho_x' }).status, 'authorized');
  assert.equal(parseTokenAnswer({ access_token: 'gho_x' }).token, 'gho_x');
});

test('slowing down names the new interval, and the two endings say what happened', () => {
  assert.equal(parseTokenAnswer({ error: 'slow_down', interval: 12 }).interval, 12);
  assert.equal(parseTokenAnswer({ error: 'slow_down' }).interval, 10);
  assert.match(parseTokenAnswer({ error: 'expired_token' }).message, /expired/i);
  assert.match(parseTokenAnswer({ error: 'access_denied' }).message, /cancelled/i);
  assert.equal(parseTokenAnswer({ error: 'weird', error_description: 'something else' }).status, 'failed');
  assert.match(parseTokenAnswer({ error: 'weird', error_description: 'something else' }).message, /something else/);
});
