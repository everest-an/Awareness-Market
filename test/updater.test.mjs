import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  UpdateBackoff,
  checkForUpdate,
  compareVersions,
  installTrialVersion,
  isNewer,
  parseVersion,
} from '../src/core/updater.mjs';

const okFetch = (latest) => async () => ({
  ok: true,
  json: async () => ({ 'dist-tags': { latest } }),
});

test('parseVersion and compareVersions follow semver ordering', () => {
  assert.deepEqual(parseVersion('1.2.3'), { major: 1, minor: 2, patch: 3, prerelease: null });
  assert.equal(parseVersion('nope'), null);

  assert.equal(compareVersions('0.21.1', '0.21.10'), -1);
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
  assert.equal(compareVersions('1.0.1', '1.0.0'), 1);
  assert.equal(compareVersions('1.0.0', '1.0.0-beta.1'), 1);
  assert.equal(compareVersions('1.0.0-beta.2', '1.0.0-beta.1'), 1);
  assert.equal(compareVersions('bad', '1.0.0'), null);
  assert.equal(isNewer('0.22.0', '0.21.1'), true);
  assert.equal(isNewer('0.21.1', '0.21.1'), false);
});

test('checkForUpdate reports a newer latest version', async () => {
  const result = await checkForUpdate({
    currentVersion: '0.21.1',
    fetchImpl: okFetch('0.22.0'),
  });
  assert.equal(result.available, true);
  assert.equal(result.latest, '0.22.0');
  assert.equal(result.error, null);
});

test('checkForUpdate is quiet when already current', async () => {
  const result = await checkForUpdate({ currentVersion: '0.21.1', fetchImpl: okFetch('0.21.1') });
  assert.equal(result.available, false);
  assert.equal(result.error, null);
});

test('checkForUpdate maps registry failures to reasons instead of throwing', async () => {
  const http500 = await checkForUpdate({
    currentVersion: '0.21.1',
    fetchImpl: async () => ({ ok: false, status: 500 }),
  });
  assert.equal(http500.error, 'registry_http_500');

  const badJson = await checkForUpdate({
    currentVersion: '0.21.1',
    fetchImpl: async () => ({ ok: true, json: async () => { throw new Error('nope'); } }),
  });
  assert.equal(badJson.error, 'bad_json');

  const noLatest = await checkForUpdate({
    currentVersion: '0.21.1',
    fetchImpl: async () => ({ ok: true, json: async () => ({}) }),
  });
  assert.equal(noLatest.error, 'no_latest');

  const network = await checkForUpdate({
    currentVersion: '0.21.1',
    fetchImpl: async () => { throw new Error('offline'); },
  });
  assert.equal(network.error, 'registry_network');
});

test('UpdateBackoff backs off 1m -> 2m -> 4m -> 8m -> 15m and resets on success', () => {
  let now = 1_000_000;
  const backoff = new UpdateBackoff({ now: () => now });
  assert.equal(backoff.canAttempt(), true);

  const expected = [60_000, 120_000, 240_000, 480_000, 900_000];
  for (const delay of expected) {
    const result = backoff.recordFailure('boom');
    assert.equal(result.delay, delay);
    assert.equal(backoff.canAttempt(), false);
    now = result.nextAttemptAt;
    assert.equal(backoff.canAttempt(), true);
  }

  backoff.recordSuccess();
  assert.deepEqual(backoff.state(), { attempts: 0, nextAttemptAt: 0, lastError: null });
});

test('UpdateBackoff persists and restores its state', () => {
  const backoff = new UpdateBackoff({ now: () => 5_000 });
  backoff.recordFailure('registry_http_502');
  const saved = backoff.state();

  const restored = new UpdateBackoff({ now: () => 5_000 });
  restored.restore(saved);
  assert.equal(restored.state().attempts, 1);
  assert.equal(restored.state().lastError, 'registry_http_502');
  assert.equal(restored.canAttempt(), false);
});

test('installTrialVersion verifies the version that actually landed', async () => {
  const prefix = fs.mkdtempSync(path.join(os.tmpdir(), 'awareness-updater-'));
  const pkgDir = path.join(prefix, 'node_modules', '@awareness.market', 'local');
  fs.mkdirSync(pkgDir, { recursive: true });
  fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ version: '0.22.0' }));

  const result = await installTrialVersion({
    version: '0.22.0',
    prefixDir: prefix,
    execImpl: async () => {},
  });
  assert.equal(result.version, '0.22.0');

  await assert.rejects(
    () => installTrialVersion({ version: '0.23.0', prefixDir: prefix, execImpl: async () => {} }),
    /verify_failed: expected 0.23.0, found 0.22.0/,
  );

  fs.rmSync(prefix, { recursive: true, force: true });
});

test('installTrialVersion surfaces install failures', async () => {
  await assert.rejects(
    () => installTrialVersion({
      version: '0.22.0',
      prefixDir: path.join(os.tmpdir(), 'awareness-updater-missing'),
      execImpl: async () => { throw new Error('registry down'); },
    }),
    /install_failed: registry down/,
  );
});
