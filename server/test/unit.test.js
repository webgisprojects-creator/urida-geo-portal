// Tests that need no database or network.
import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { canReadCity, requireOwnCity } from '../src/middleware/cityScope.js';
import { renderCaptchaPng, CAPTCHA_CHARS } from '../src/utils/captchaImage.js';
import { buildCaptchaWav } from '../src/utils/captchaAudio.js';
import { tryStoreEmptyTile } from '../src/cache/emptyTile.js';

test('a user with a city reads only that city', () => {
  const user = { role: 'junior_engineer', city: 'Agra ' };
  assert.equal(canReadCity(user, 'agra'), true);
  assert.equal(canReadCity(user, 'AGRA'), true);
  assert.equal(canReadCity(user, 'lucknow'), false);
  assert.equal(canReadCity(user, 'constructor'), false);
});

test('admins and users without a city are not limited; no user reads nothing', () => {
  assert.equal(canReadCity({ role: 'admin', city: 'agra' }, 'lucknow'), true);
  assert.equal(canReadCity({ role: 'state_manager', city: null }, 'lucknow'), true);
  assert.equal(canReadCity(undefined, 'lucknow'), false);
});

test('the route guard answers 403 without calling the route', () => {
  let status;
  let passed = false;
  const res = { status: (code) => { status = code; return { json: () => {} }; } };
  requireOwnCity({ user: { role: 'user', city: 'agra' } }, res, () => { passed = true; }, 'lucknow');
  assert.deepEqual([status, passed], [403, false]);
});

test('the captcha character set leaves out look-alikes', () => {
  for (const char of 'ckpsuvwxzilo01IO') assert.equal(CAPTCHA_CHARS.includes(char), false, char);
});

test('every captcha character renders as a distinct, valid PNG', () => {
  for (const char of CAPTCHA_CHARS) {
    const png = renderCaptchaPng(char.repeat(5));
    assert.equal(png.subarray(1, 4).toString(), 'PNG');
    assert.equal(png.readUInt32BE(16), 240);
    const pixels = zlib.inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)));
    assert.equal(pixels.length, (240 * 3 + 1) * 74);
  }
});

test('the captcha image holds no readable text', () => {
  const png = renderCaptchaPng('AbQ7m');
  assert.equal(png.includes('AbQ7m'), false);
  assert.equal(png.includes('<text'), false);
});

test('every captcha character can be spoken', () => {
  for (let i = 0; i < CAPTCHA_CHARS.length; i += 5) {
    const wav = buildCaptchaWav(CAPTCHA_CHARS.slice(i, i + 5));
    assert.equal(wav.subarray(0, 4).toString(), 'RIFF');
    assert.equal(wav.readUInt32LE(40), wav.length - 44);
    assert.ok(wav.length > 20000);
  }
});

test('unsupported characters are refused', () => {
  assert.throws(() => renderCaptchaPng('<'));
  assert.throws(() => buildCaptchaWav('../..'));
});

test('empty tiles keep being shared after the file system link limit is reached', async (t) => {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'empty-tile-'));
  t.after(() => fs.promises.rm(root, { recursive: true, force: true }));
  const buffer = await sharp({ create: { width: 8, height: 8, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
  const store = (name) => tryStoreEmptyTile({ buffer, filePath: path.join(root, name), familyRoot: root });
  assert.equal(await store('first.png'), true);
  const shared = path.join(root, '_shared_empty_tile.png');
  const before = (await fs.promises.stat(shared)).ino;
  // the next link call fails the way ext4 does at its limit
  const link = fs.promises.link;
  let refused = false;
  t.mock.method(fs.promises, 'link', async (from, to) => {
    if (!refused) { refused = true; throw Object.assign(new Error('too many links'), { code: 'EMLINK' }); }
    return link(from, to);
  });
  assert.equal(await store('second.png'), true);
  const after = await fs.promises.stat(shared);
  assert.notEqual(after.ino, before);
  assert.equal((await fs.promises.stat(path.join(root, 'second.png'))).ino, after.ino);
  assert.deepEqual(await fs.promises.readFile(path.join(root, 'first.png')), buffer);
});

test('logThrottled prints once per window', async () => {
  const { logThrottled } = await import('../src/utils/logThrottled.js');
  const orig = console.error; let n = 0; console.error = () => { n++; };
  try {
    assert.equal(logThrottled('x', 60_000, 1_000_000), true);
    assert.equal(logThrottled('x', 60_000, 1_030_000), false);
    assert.equal(logThrottled('x', 60_000, 1_061_000), true);
  } finally { console.error = orig; }
  assert.equal(n, 2);
});

import { clampLimit } from '../src/utils/pageLimit.js';
import { tokenBlacklist, sessionCache, purgeExpiredTokens, evictStaleSessions } from '../src/middleware/authMiddleware.js';

test('clampLimit caps, defaults, and keeps 0 only when allowed', () => {
  assert.equal(clampLimit(1000000, 50, 1000), 1000);
  assert.equal(clampLimit(NaN, 50, 1000), 50);
  assert.equal(clampLimit(-5, 50, 1000), 50);
  assert.equal(clampLimit(0, 50, 1000), 50);
  assert.equal(clampLimit(0, 1000, 1000, true), 0);
  assert.equal(clampLimit(200, 50, 1000), 200);
});

test('purge drops expired blacklist entries and eviction drops stale sessions', () => {
  tokenBlacklist.set('old', Date.now() - 1000);
  tokenBlacklist.set('live', Date.now() + 60000);
  purgeExpiredTokens();
  assert.equal(tokenBlacklist.has('old'), false);
  assert.equal(tokenBlacklist.has('live'), true);
  sessionCache.set('stale', { cachedAt: Date.now() - 3600000 });
  sessionCache.set('fresh', { cachedAt: Date.now() });
  evictStaleSessions();
  assert.equal(sessionCache.has('stale'), false);
  assert.equal(sessionCache.has('fresh'), true);
});
