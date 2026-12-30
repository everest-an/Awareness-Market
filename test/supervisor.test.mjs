import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  Supervisor,
  readSupervisorState,
  runUpdateFlow,
  supervisorStatePath,
} from '../src/daemon/supervisor.mjs';
import { UpdateBackoff } from '../src/core/updater.mjs';

const makeBackoff = () => new UpdateBackoff({ now: () => 0 });

const baseFlow = {
  currentVersion: '1.0.0',
  installTrial: async () => ({ dir: '/tmp/update', version: '1.1.0' }),
  drain: async () => {},
  waitDrained: async () => true,
  switchTo: async () => ({ ok: true }),
  updatesDir: '/tmp/updates',
};

test('runUpdateFlow: up to date clears the backoff', async () => {
  const backoff = makeBackoff();
  const result = await runUpdateFlow({
    ...baseFlow,
    checkUpdate: async () => ({ available: false, latest: '1.0.0', error: null }),
    drain: async () => {
      throw new Error('must not drain');
    },
    installTrial: async () => {
      throw new Error('must not install');
    },
    backoff,
  });
  assert.equal(result.status, 'up-to-date');
  assert.deepEqual(backoff.state(), { attempts: 0, nextAttemptAt: 0, lastError: null });
});

test('runUpdateFlow: registry errors stop before install', async () => {
  const backoff = makeBackoff();
  const result = await runUpdateFlow({
    ...baseFlow,
    checkUpdate: async () => ({ available: false, latest: null, error: 'registry_http_500' }),
    backoff,
  });
  assert.deepEqual(result, { status: 'failed', phase: 'check', reason: 'registry_http_500' });
  assert.equal(backoff.state().attempts, 1);
});

test('runUpdateFlow: install failure is reported and counted', async () => {
  const backoff = makeBackoff();
  const result = await runUpdateFlow({
    ...baseFlow,
    checkUpdate: async () => ({ available: true, latest: '1.1.0', error: null }),
    installTrial: async () => {
      throw new Error('verify_failed: expected 1.1.0, found 1.0.0');
    },
    backoff,
  });
  assert.equal(result.phase, 'install');
  assert.match(result.reason, /verify_failed/);
  assert.equal(backoff.state().attempts, 1);
});

test('runUpdateFlow: drain failure keeps the old child running', async () => {
  const backoff = makeBackoff();
  const result = await runUpdateFlow({
    ...baseFlow,
    checkUpdate: async () => ({ available: true, latest: '1.1.0', error: null }),
    drain: async () => {
      throw new Error('drain returned 500');
    },
    backoff,
  });
  assert.equal(result.phase, 'drain');
  assert.match(result.reason, /drain_failed/);
});

test('runUpdateFlow: a drain that never empties is a timeout', async () => {
  const backoff = makeBackoff();
  const result = await runUpdateFlow({
    ...baseFlow,
    checkUpdate: async () => ({ available: true, latest: '1.1.0', error: null }),
    waitDrained: async () => false,
    switchTo: async () => {
      throw new Error('must not switch');
    },
    backoff,
  });
  assert.deepEqual(result, { status: 'failed', phase: 'drain', reason: 'drain_timeout' });
});

test('runUpdateFlow: switch failure records the reason and leaves backoff armed', async () => {
  const backoff = makeBackoff();
  const result = await runUpdateFlow({
    ...baseFlow,
    checkUpdate: async () => ({ available: true, latest: '1.1.0', error: null }),
    switchTo: async () => ({ ok: false, reason: 'health_check_failed' }),
    backoff,
  });
  assert.deepEqual(result, { status: 'failed', phase: 'switch', reason: 'health_check_failed' });
  assert.equal(backoff.state().lastError, 'health_check_failed');
});

test('runUpdateFlow: success returns the version and clears the backoff', async () => {
  const backoff = makeBackoff();
  backoff.recordFailure('previous');
  const result = await runUpdateFlow({
    ...baseFlow,
    checkUpdate: async () => ({ available: true, latest: '1.1.0', error: null }),
    backoff,
  });
  assert.equal(result.status, 'updated');
  assert.equal(result.version, '1.1.0');
  assert.deepEqual(backoff.state(), { attempts: 0, nextAttemptAt: 0, lastError: null });
});

test('Supervisor wires control endpoints and switches the child after drain', async () => {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'awareness-supervisor-'));
  const spawned = [];
  const stopped = [];
  let nextPid = 100;
  const calls = [];

  const supervisor = new Supervisor({
    projectDir,
    port: 1,
    binPath: '/fake/original/bin/awareness-local.mjs',
    currentVersion: '0.21.1',
    controlPort: 0,
    deps: {
      sleep: async () => {},
      spawnChild: (bin) => {
        const child = { pid: nextPid++, exitCode: null, kill() {} };
        spawned.push(bin);
        return child;
      },
      stopChild: async (child) => {
        stopped.push(child?.pid);
      },
      requestJson: async (method, port, pathname) => {
        calls.push(`${method} ${pathname}`);
        if (pathname === '/healthz') return { status: 200, body: { status: 'ok' } };
        if (pathname === '/api/v1/update/drain') return { status: 202, body: { status: 'draining' } };
        if (pathname === '/api/v1/update/status') {
          return { status: 200, body: { drain: { inflight: 0, timedOut: false } } };
        }
        return { status: 404, body: null };
      },
      checkUpdate: async () => ({ available: true, latest: '0.22.0', error: null }),
      installTrial: async ({ version }) => ({ dir: path.join(projectDir, 'updates', version), version }),
    },
  });

  await supervisor.start();
  const controlPort = supervisor.controlServer.address().port;

  const status = await (await fetch(`http://127.0.0.1:${controlPort}/status`)).json();
  assert.equal(status.version, '0.21.1');
  assert.equal(status.controlPort, controlPort);

  const result = await (await fetch(`http://127.0.0.1:${controlPort}/check`, { method: 'POST' })).json();
  assert.equal(result.status, 'updated');
  assert.equal(result.version, '0.22.0');
  assert.ok(calls.includes('POST /api/v1/update/drain'));
  assert.ok(calls.includes('GET /api/v1/update/status'));
  assert.equal(supervisor.state().version, '0.22.0');
  assert.equal(readSupervisorState(projectDir).version, '0.22.0');
  assert.ok(spawned.some((bin) => bin.includes('updates')));

  await supervisor.stop();
  assert.equal(fs.existsSync(supervisorStatePath(projectDir)), false);
  fs.rmSync(projectDir, { recursive: true, force: true });
});

test('Supervisor persists state before waiting for child health', async () => {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'awareness-supervisor-early-state-'));
  let releaseHealth;
  const healthGate = new Promise((resolve) => { releaseHealth = resolve; });
  const supervisor = new Supervisor({
    projectDir,
    port: 1,
    binPath: '/fake/original/bin/awareness-local.mjs',
    currentVersion: '0.21.1',
    controlPort: 0,
    deps: {
      sleep: async () => {},
      spawnChild: () => ({ pid: 4242, exitCode: null, kill() {} }),
      stopChild: async () => {},
      requestJson: async (method, port, pathname) => {
        if (pathname === '/healthz') {
          await healthGate;
          return { status: 200, body: { status: 'ok' } };
        }
        return { status: 404, body: null };
      },
      checkUpdate: async () => ({ available: false, latest: '0.21.1', error: null }),
    },
  });

  const startPromise = supervisor.start();
  let persisted = null;
  for (let i = 0; i < 50 && !persisted; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    persisted = readSupervisorState(projectDir);
  }
  assert.ok(persisted, 'supervisor state must be persisted before child becomes healthy');
  assert.equal(persisted.childPid, 4242);
  assert.ok(persisted.controlPort > 0, 'state must include the bound control port');

  releaseHealth();
  await startPromise;
  await supervisor.stop();
  fs.rmSync(projectDir, { recursive: true, force: true });
});

test('Supervisor restores the previous child when the replacement cannot start', async () => {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'awareness-supervisor-rollback-'));
  const spawned = [];
  let nextPid = 200;

  const supervisor = new Supervisor({
    projectDir,
    port: 1,
    binPath: '/fake/original/bin/awareness-local.mjs',
    currentVersion: '0.21.1',
    controlPort: 0,
    deps: {
      sleep: async () => {},
      spawnChild: (bin) => {
        if (bin.includes('updates')) throw new Error('new child crashed');
        const child = { pid: nextPid++, exitCode: null, kill() {} };
        spawned.push(bin);
        return child;
      },
      stopChild: async () => {},
      requestJson: async (method, port, pathname) => {
        if (pathname === '/healthz') return { status: 200, body: { status: 'ok' } };
        if (pathname === '/api/v1/update/drain') return { status: 202, body: { status: 'draining' } };
        if (pathname === '/api/v1/update/status') {
          return { status: 200, body: { drain: { inflight: 0, timedOut: false } } };
        }
        return { status: 404, body: null };
      },
      checkUpdate: async () => ({ available: true, latest: '0.22.0', error: null }),
      installTrial: async ({ version }) => ({ dir: path.join(projectDir, 'updates', version), version }),
    },
  });

  await supervisor.start();
  const result = await supervisor.checkNow();
  assert.equal(result.status, 'failed');
  assert.equal(result.phase, 'switch');
  assert.match(result.reason, /spawn_failed/);
  assert.equal(supervisor.state().version, '0.21.1');
  assert.ok(spawned.filter((bin) => bin.includes('original')).length >= 2);

  await supervisor.stop();
  fs.rmSync(projectDir, { recursive: true, force: true });
});
