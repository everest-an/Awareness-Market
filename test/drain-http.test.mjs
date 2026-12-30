import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

import { AwarenessLocalDaemon } from '../src/daemon.mjs';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'awareness-drain-http-'));
const daemon = new AwarenessLocalDaemon({ projectDir: tmpDir, port: 0, background: true });
daemon.indexer = {
  degraded: false,
  getStats: () => ({ totalMemories: 0, totalKnowledge: 0, totalTasks: 0, totalSessions: 0 }),
};

after(() => {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    /* best-effort */
  }
});

function mockRes() {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    setHeader(name, value) {
      this.headers[name.toLowerCase()] = value;
    },
    writeHead(status, headers = {}) {
      this.statusCode = status;
      for (const [name, value] of Object.entries(headers)) {
        this.headers[name.toLowerCase()] = value;
      }
    },
    end(body = '') {
      this.body = String(body);
    },
  };
}

function mockReq({ method = 'GET', url = '/', body = null, remoteAddress = '127.0.0.1' } = {}) {
  const req =
    body == null ? Readable.from([]) : Readable.from([Buffer.from(JSON.stringify(body))]);
  req.method = method;
  req.url = url;
  req.socket = { remoteAddress };
  return req;
}

async function call(options) {
  const res = mockRes();
  await daemon._handleRequest(mockReq(options), res);
  return res;
}

const json = (res) => JSON.parse(res.body);

test('drain gates new requests with 503 + Retry-After while healthz stays open', async () => {
  let res = await call({ url: '/healthz' });
  assert.equal(res.statusCode, 200);
  assert.equal(json(res).draining, false);

  res = await call({ method: 'POST', url: '/api/v1/update/drain', body: { toVersion: '9.9.9' } });
  assert.equal(res.statusCode, 202);
  assert.equal(json(res).drain.toVersion, '9.9.9');

  res = await call({ url: '/api/v1/stats' });
  assert.equal(res.statusCode, 503);
  assert.equal(res.headers['retry-after'], '2');
  assert.equal(json(res).status, 'draining');
  assert.equal(json(res).toVersion, '9.9.9');

  res = await call({
    method: 'POST',
    url: '/mcp',
    body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'awareness_recall' } },
  });
  assert.equal(res.statusCode, 503);

  res = await call({ url: '/healthz' });
  assert.equal(res.statusCode, 200);
  assert.equal(json(res).draining, true);
  assert.equal(json(res).drain.toVersion, '9.9.9');

  res = await call({ method: 'POST', url: '/api/v1/update/cancel' });
  assert.equal(res.statusCode, 200);

  res = await call({ url: '/healthz' });
  assert.equal(json(res).draining, false);
});

test('update control endpoints reject non-loopback callers', async () => {
  const res = await call({
    method: 'POST',
    url: '/api/v1/update/drain',
    body: {},
    remoteAddress: '10.0.0.7',
  });
  assert.equal(res.statusCode, 403);
  assert.equal(daemon._drain.isDraining(), false);
});
