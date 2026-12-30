import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('global stores default to $AWARENESS_HOME/.awareness instead of os.homedir()', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-home-iso-'));
  const prev = process.env.AWARENESS_HOME;
  process.env.AWARENESS_HOME = tmp;
  t.after(() => {
    if (prev === undefined) delete process.env.AWARENESS_HOME;
    else process.env.AWARENESS_HOME = prev;
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best-effort */ }
  });

  const { BindingStore } = await import('../src/core/binding-store.mjs');
  const { BridgeTokenStore } = await import('../src/core/bridge-token-store.mjs');
  assert.equal(new BindingStore().filePath, path.join(tmp, '.awareness', 'external-bindings.json'));
  assert.equal(new BridgeTokenStore().filePath, path.join(tmp, '.awareness', 'bridge-tokens.json'));
});
