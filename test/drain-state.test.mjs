import test from 'node:test';
import assert from 'node:assert/strict';

import { DrainState } from '../src/daemon/drain-state.mjs';

test('track/release keeps the in-flight count accurate and is idempotent', () => {
  const drain = new DrainState({ timeoutMs: 1000 });
  const releaseA = drain.tryTrack();
  const releaseB = drain.tryTrack();
  assert.equal(drain.snapshot().inflight, 2);

  releaseA();
  assert.equal(drain.snapshot().inflight, 1);
  releaseA();
  assert.equal(drain.snapshot().inflight, 1);

  releaseB();
  assert.equal(drain.snapshot().inflight, 0);
});

test('beginDrain blocks new work and resolves waiters once in-flight reaches zero', async () => {
  const drain = new DrainState({ timeoutMs: 1000 });
  const release = drain.tryTrack();

  drain.beginDrain('9.9.9');
  assert.equal(drain.isDraining(), true);
  assert.equal(drain.tryTrack(), null);

  let settled = false;
  const waiting = drain.waitForDrained().then((result) => {
    settled = true;
    return result;
  });
  await Promise.resolve();
  assert.equal(settled, false);

  release();
  assert.deepEqual(await waiting, { timedOut: false });
  assert.equal(drain.snapshot().toVersion, '9.9.9');
});

test('the drain timeout forces waiters and reports through onTimeout', async () => {
  let seen = null;
  const drain = new DrainState({
    timeoutMs: 20,
    onTimeout: (snapshot) => {
      seen = snapshot;
    },
  });
  const release = drain.tryTrack();
  drain.beginDrain('1.0.0');

  assert.deepEqual(await drain.waitForDrained(), { timedOut: true });
  assert.equal(drain.snapshot().timedOut, true);
  assert.equal(seen.draining, true);
  assert.equal(seen.toVersion, '1.0.0');
  release();
});

test('cancelDrain restores normal operation', async () => {
  const drain = new DrainState({ timeoutMs: 1000 });
  drain.beginDrain('1.0.0');
  assert.equal(drain.isDraining(), true);

  drain.cancelDrain();
  assert.equal(drain.isDraining(), false);
  assert.deepEqual(await drain.waitForDrained(), { timedOut: false });

  const release = drain.tryTrack();
  assert.equal(typeof release, 'function');
  release();
});

test('beginDrain is idempotent and keeps the first target', () => {
  const drain = new DrainState({ timeoutMs: 1000 });
  drain.beginDrain('a');
  const startedAt = drain.snapshot().startedAt;

  drain.beginDrain('b');
  assert.equal(drain.snapshot().toVersion, 'a');
  assert.equal(drain.snapshot().startedAt, startedAt);
  drain.cancelDrain();
});
