import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FIELD_TASK_IDLE_MS, FIELD_TASK_TTL_MS, IDLE_MS, ROTATE_AFTER_MS, TOKEN_TTL_MS, isPastMaxLifetime, tokenLifetimeMs,
} from '../src/utils/sessionLimits.js';

const MIN = 60 * 1000;

test('without a firm limit, age alone never ends a session', () => {
  assert.equal(isPastMaxLifetime(0, 24 * 60 * MIN, 0), false);
  assert.equal(tokenLifetimeMs(0, 24 * 60 * MIN, 0), TOKEN_TTL_MS);
});

test('a token outlives the longest quiet spell before its renewal', () => {
  assert.ok(TOKEN_TTL_MS > ROTATE_AFTER_MS + IDLE_MS);
  // The field-task token is never renewed, so it must outlast its own quiet spell.
  assert.ok(FIELD_TASK_TTL_MS > FIELD_TASK_IDLE_MS);
});

test('an optional firm limit ends the session and shortens its last token', () => {
  const max = 60 * MIN;
  assert.equal(isPastMaxLifetime(0, 59 * MIN, max), false);
  assert.equal(isPastMaxLifetime(0, 61 * MIN, max), true);
  assert.equal(tokenLifetimeMs(0, 50 * MIN, max), 10 * MIN);
});
