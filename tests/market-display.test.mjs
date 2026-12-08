import { test } from 'node:test';
import assert from 'node:assert/strict';
import { movementView } from '../src/lib/market-move.mjs';

test('partial day returns remain visible as provisional, not missing', () => {
  for (const flags of [{ partial: true }, { reading: true }, { historyError: true }]) {
    const value = movementView({ change: 1.18, since: 'day', ...flags });
    assert.equal(value.label, '24 h change'); assert.equal(value.change, 1.18);
    assert.equal(value.approximate, true); assert.equal(value.detail, 'Partial history');
  }
});
test('complete positive, negative and zero moves retain exact figures', () => {
  for (const change of [1.18, -0.0816, 0]) {
    const value = movementView({ change, since: 'day' });
    assert.equal(value.change, change); assert.equal(value.approximate, false); assert.equal(value.detail, '');
  }
});
test('launch baseline is not relabeled as a 24-hour return', () => {
  const value = movementView({ change: 12, since: 'launch', partial: true });
  assert.equal(value.label, 'Since launch'); assert.equal(value.change, 12); assert.equal(value.approximate, true);
});
test('unavailable values are never presented as zero', () => {
  for (const change of [null, undefined, NaN, Infinity, '0']) assert.equal(movementView({ change }).change, null);
  assert.equal(movementView({ reading: true }).unavailable, 'Syncing…');
  assert.equal(movementView({ historyError: true }).unavailable, 'Retrying…');
});
test('stale or estimated prices and unspecified periods are qualified', () => {
  for (const flags of [{ capEstimated: true }, { stale: true }, { since: undefined }]) {
    assert.equal(movementView({ change: .1, since: 'day', ...flags }).approximate, true);
  }
  assert.equal(movementView({ change: .1 }).label, 'Change');
});
