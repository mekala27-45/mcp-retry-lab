import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';

const read = name => readFileSync(new URL('../docs/' + name, import.meta.url), 'utf8');
const { frame, decode, evidence, transcript, questions } = runInNewContext(read('app.js') + '\n({ frame, decode, evidence, transcript, questions })');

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

test('the caller sees a single confirmation even when two booking rows exist', () => {
  const run = decode(JSON.parse(read('results.json')));
  for (const step of [0, 1, 2]) {
    const inbox = evidence(run, step, true);
    assert.equal(inbox.baseline.length, 0);
    assert.equal(inbox.guarded.length, 0);
  }
  const afterLoss = evidence(run, 2, false);
  assert.equal(afterLoss.baseline.length, 1);
  assert.equal(afterLoss.guarded.length, 1);
  const delivered = evidence(run, 3, true);
  assert.deepEqual(delivered.baseline, run.baseline.slice(-1));
  assert.deepEqual(delivered.guarded, run.guarded);
  assert.equal(evidence(run, 3, false).baseline.length, 2);
  assert.throws(() => evidence(run, 4, true), /Unknown replay step/);
});

test('the message timeline and inbox follow the recording, even when its IDs differ', () => {
  const sample = JSON.parse(read('results.json'));
  sample.slot = '08:30';
  sample.key = 'late-train';
  sample.attempt_ids = [9, 22];
  for (const name of ['baseline', 'guarded']) {
    for (const row of sample[name]) row.slot = sample.slot;
    sample.reports[name].rpc_ids = sample.attempt_ids;
  }
  sample.baseline[1].id = sample.reports.baseline.retry_id = 'B407';
  const run = decode(sample);
  const lines = transcript(run);
  assert.equal(run.key, sample.key);
  assert.equal(lines[0][2], 'RPC 9');
  assert.equal(lines[3][2], 'RPC 22');
  for (const index of [0, 3]) assert.match(lines[index][1], /08:30/);
  assert.equal(evidence(run, 3, true).baseline[0].id, 'B407');
});

test('exercise uses the recorded commit, inbox and retry outcomes', () => {
  const sample = JSON.parse(read('results.json'));
  sample.key = 'trip-7';
  sample.attempt_ids = [12, 17];
  for (const name of ['baseline', 'guarded']) sample.reports[name].rpc_ids = sample.attempt_ids;
  const run = decode(sample);
  const items = questions(run);
  assert.equal(items.length, 3);
  assert.equal(items[0].options[items[0].answer], 'One');
  assert.equal(items[1].options[items[1].answer], 'One');
  assert.match(items[1].ask, /trip-7.*RPC 17/);
  assert.equal(items[2].options[items[2].answer], 'Two unguarded, one guarded');
  assert.match(items[2].reason, /trip-7/);
});
