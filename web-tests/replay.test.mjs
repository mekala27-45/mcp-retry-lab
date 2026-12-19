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

test('consistent recordings can use different booking and request IDs', () => {
  const sample = JSON.parse(read('results.json'));
  sample.guarded[0].id = 'B042';
  sample.reports.guarded.first_id = sample.reports.guarded.retry_id = 'B042';
  sample.attempt_ids = [18, 20];
  for (const report of Object.values(sample.reports)) report.rpc_ids = [18, 20];
  const run = decode(sample);
  assert.equal(run.guarded[0].id, 'B042');
  assert.match(run.conflict, /18 and 20/);
});

test('the summary must agree with the booking slot and include both reports', () => {
  const sample = JSON.parse(read('results.json'));
  assert.throws(() => decode({ ...sample, slot: '12:00' }));
  assert.throws(() => decode({ ...sample, reports: undefined }));
  for (const name of ['baseline', 'guarded']) {
    assert.throws(() => decode({ ...sample, reports: { ...sample.reports, [name]: null } }));
  }
});

test('each attempt report must agree with the ledger and ordered request IDs', () => {
  const sample = JSON.parse(read('results.json'));
  for (const [name, report] of Object.entries(sample.reports)) {
    const changes = [
      { first_id: 'B999' }, { retry_id: 'B999' }, { first_writes: 0 },
      { total_writes: report.total_writes + 1 }, { passed: !report.passed },
      { rpc_ids: null }, { rpc_ids: [2, 3, 4] }, { rpc_ids: [3, 2] },
    ];
    for (const change of changes) {
      const reports = { ...sample.reports, [name]: { ...report, ...change } };
      assert.throws(() => decode({ ...sample, reports }), /report/, name + ' ' + JSON.stringify(change));
    }
  }
});

test('invalid input does not silently display the expected result', () => {
  for (const value of [null, {}, false, [], { baseline: [], guarded: [] }]) {
    assert.throws(() => decode(value));
  }
  assert.throws(() => frame({}, -1));
  assert.throws(() => frame({}, 4));
});
