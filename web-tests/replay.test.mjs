import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';

const read = name => readFileSync(new URL('../docs/' + name, import.meta.url), 'utf8');
const { frame, decode } = runInNewContext(read('app.js') + '\n({ frame, decode })');

test('the reply disappears without rolling back the booking', () => {
  const sample = JSON.parse(read('results.json'));
  const run = decode(sample);
  for (const [step, unguarded, protectedCount] of [[0, 0, 0], [1, 1, 1], [2, 1, 1], [3, 2, 1]]) {
    const current = frame(run, step);
    assert.equal(current.baseline.length, unguarded);
    assert.equal(current.guarded.length, protectedCount);
  }
  assert.deepEqual(frame(run, 1).guarded, frame(run, 3).guarded);
  assert.deepEqual(frame(run, 1).baseline, frame(run, 2).baseline);
  assert.notEqual(run.baseline[0].id, run.baseline[1].id);
  assert.equal(run.baseline[0].slot, run.baseline[1].slot);
  assert.ok(run.conflict.includes(sample.key));
  assert.equal(JSON.stringify(sample), JSON.stringify(JSON.parse(read('results.json'))));
});

test('changed evidence cannot masquerade as the original replay', () => {
  const changed = JSON.parse(read('results.json'));
  changed.guarded.push(changed.baseline[1]);
  assert.throws(() => decode(changed), /Unexpected row/);
  const reused = JSON.parse(read('results.json'));
  reused.attempt_ids[1] = reused.attempt_ids[0];
  assert.throws(() => decode(reused), /Unexpected request/);
});

test('invalid input does not silently display the expected result', () => {
  for (const value of [null, {}, false, [], { baseline: [], guarded: [] }]) {
    assert.throws(() => decode(value));
  }
  assert.throws(() => frame({}, -1));
  assert.throws(() => frame({}, 4));
});
