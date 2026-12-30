/**
 * Regression guard for stdio MCP auto-start on a custom port.
 *
 * Bug: `awareness-local mcp --project X --port <p>` passed the port to the
 * proxy, but `buildDaemonStartArgs()` spawned `awareness-local start` without
 * `--port`, so the daemon listened on 37800 while the proxy polled <p> and
 * every tool call failed with "Daemon did not become healthy within 15s".
 *
 * This is a real-subprocess, real-daemon test (no mocks): start the stdio
 * proxy on a free port, send a tool call, and assert both the tool response
 * and /healthz on that exact port.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(__dirname, '../bin/awareness-local.mjs');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

test('mcp stdio auto-start honours --port (real daemon on custom port)', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-mcp-port-'));
  // home and workspace must be different dirs: assertSafeWorkspaceRoot refuses
  // to treat the home directory itself as a workspace. Set HOME, USERPROFILE
  // (os.homedir() on Windows reads USERPROFILE) and AWARENESS_HOME so the test
  // never touches the real ~/.awareness registry.
  const home = path.join(tmp, 'home');
  const workspace = path.join(tmp, 'workspace');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(workspace, { recursive: true });
  const port = await getFreePort();
  // Reserve `port + 1` as supervisor control port? The supervisor uses port+1
  // by default; if occupied it falls back. Not reserving is fine.

  const env = { ...process.env, HOME: home, USERPROFILE: home, AWARENESS_HOME: home };
  const child = spawn(process.execPath, [CLI, 'mcp', '--project', workspace, '--port', String(port)], {
    cwd: workspace,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let stderr = '';
  let stdoutBuf = '';
  const frames = [];
  const waiters = [];
  child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
  child.stdout.on('data', (d) => {
    stdoutBuf += d.toString('utf8');
    let idx;
    while ((idx = stdoutBuf.indexOf('\n')) >= 0) {
      const line = stdoutBuf.slice(0, idx).trim();
      stdoutBuf = stdoutBuf.slice(idx + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      frames.push(msg);
      for (let w = waiters.length - 1; w >= 0; w--) {
        if (waiters[w].match(msg)) waiters.splice(w, 1)[0].resolve(msg);
      }
    }
  });

  const send = (msg) => child.stdin.write(`${JSON.stringify(msg)}\n`);
  const waitFor = (match, label, timeoutMs) => {
    const hit = frames.find(match);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(
          `timed out after ${timeoutMs}ms waiting for ${label}; frames=${frames.length} `
          + `stderr=${JSON.stringify(stderr.slice(-600))}`,
        ));
      }, timeoutMs);
      waiters.push({
        match,
        resolve: (m) => { clearTimeout(timer); resolve(m); },
      });
    });
  };

  t.after(async () => {
    try { child.stdin.end(); } catch { /* noop */ }
    try { child.kill('SIGKILL'); } catch { /* noop */ }
    // Give the detached supervisor a beat to persist supervisor.json; stop is
    // the clean path. Then sweep pids from state files because the daemon can
    // become healthy (and the tool call return) before the supervisor finishes
    // writing its state — in that race `stop` only sees daemon.pid and leaves
    // the supervisor orphaned.
    await new Promise((resolve) => setTimeout(resolve, 250));
    try {
      spawnSync(process.execPath, [CLI, 'stop', '--project', workspace, '--port', String(port)], {
        env, encoding: 'utf8', timeout: 20_000, windowsHide: true,
      });
    } catch { /* best-effort */ }
    const killPid = (pid) => {
      if (!Number.isInteger(pid) || pid <= 0) return;
      try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
    };
    try {
      const supFile = path.join(workspace, '.awareness', 'supervisor.json');
      if (fs.existsSync(supFile)) {
        const sup = JSON.parse(fs.readFileSync(supFile, 'utf8'));
        killPid(sup?.childPid);
        killPid(sup?.pid);
      }
    } catch { /* best-effort */ }
    try {
      const pidFile = path.join(workspace, '.awareness', 'daemon.pid');
      if (fs.existsSync(pidFile)) killPid(parseInt(fs.readFileSync(pidFile, 'utf8').trim(), 10));
    } catch { /* best-effort */ }
    await new Promise((resolve) => setTimeout(resolve, 150));
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best-effort */ }
  });

  send({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'mcp-port-test', version: '1.0.0' },
    },
  });
  const init = await waitFor((m) => m.id === 1 && (m.result || m.error), 'initialize', 15_000);
  assert.ok(init.result, `initialize failed: ${JSON.stringify(init)}`);

  send({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'awareness_lookup', arguments: { type: 'knowledge', limit: 1 } },
  });
  const res = await waitFor((m) => m.id === 2 && (m.result || m.error), 'awareness_lookup', 40_000);
  const text = (res.result?.content || []).map((c) => c.text || '').join('\n');
  assert.ok(!res.result?.isError, `tool call failed: ${text.slice(0, 600)}`);
  assert.match(text, /"mode":"local"/, `unexpected awareness_lookup payload: ${text.slice(0, 300)}`);

  const health = await fetch(`http://127.0.0.1:${port}/healthz`).then((r) => r.json());
  assert.equal(health.mode, 'local');
  assert.equal(path.resolve(health.project_dir), path.resolve(workspace));
});
