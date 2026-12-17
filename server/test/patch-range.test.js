// Tests that need no database or network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePatchRange, findPatchWithSameRange } from '../src/utils/patchRange.js';

test('parses integer and decimal patch ids', () => {
  assert.deepEqual(parsePatchRange('093400900262P0T130'), { start: 0, end: 130 });
  assert.deepEqual(parsePatchRange('093400900262P0.0T130.0'), { start: 0, end: 130 });
  assert.deepEqual(parsePatchRange('R1P84.61T200.5'), { start: 84.61, end: 200.5 });
});

test('malformed ids give null', () => {
  for (const id of ['', null, undefined, 'R1', 'R1P1T', 'R1PxTy', 'R1P1T2extra', 'R1P-1T2']) {
    assert.equal(parsePatchRange(id), null, String(id));
  }
});

test('same numeric range matches across id styles', () => {
  assert.equal(findPatchWithSameRange(['R1P0.0T130.0'], 0, 130), 'R1P0.0T130.0');
  assert.equal(findPatchWithSameRange(['R1P84.610T200'], 84.61, 200), 'R1P84.610T200');
  assert.equal(findPatchWithSameRange(['R1P0T10', 'R1P0.0T130.0'], 0, 130), 'R1P0.0T130.0');
});

test('different, reversed or unparsable ranges do not match', () => {
  assert.equal(findPatchWithSameRange(['R1P0T130'], 0, 131), null);
  assert.equal(findPatchWithSameRange(['R1P0T130'], 10, 130), null);
  assert.equal(findPatchWithSameRange(['R1P130T0'], 0, 130), null);
  assert.equal(findPatchWithSameRange(['garbage', ''], 0, 130), null);
  assert.equal(findPatchWithSameRange([], 0, 130), null);
});
