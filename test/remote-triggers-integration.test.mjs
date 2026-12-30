import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { RemoteTriggerRunner } from '../src/core/remote-triggers.mjs';

test('RemoteTriggerRunner registers, heartbeats, claims and reports a trigger', async () => {
  const calls = [];
  let claimed = false;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const parsed = body ? JSON.parse(body) : {};
      calls.push({ method: req.method, url: req.url, body: parsed });
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/agent-devices/register') {
        res.end(JSON.stringify({ device_id: 'machine-2', online: true }));
      } else if (req.url === '/agent-devices/machine-2/heartbeat') {
        res.end(JSON.stringify({ device_id: 'machine-2', online: true }));
      } else if (req.url === '/agent-triggers/claim') {
        if (!claimed) {
          claimed = true;
          res.end(JSON.stringify({ triggers: [{
            id: 'trg_1',
            title: '测试任务',
            prompt: '生成中文内容',
            trigger_type: 'hypercode',
            session_id: 'machine2-wechat',
            context: { channel: 'wechat' },
            payload: {},
          }] }));
        } else {
          res.end(JSON.stringify({ triggers: [] }));
        }
      } else if (req.url.endsWith('/progress')) {
        res.end(JSON.stringify({ id: 'trg_1', status: 'running' }));
      } else if (req.url.endsWith('/result')) {
        res.end(JSON.stringify({ id: 'trg_1', status: parsed.status }));
      } else {
        res.statusCode = 404;
        res.end('{}');
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  const runner = new RemoteTriggerRunner({
    cloud: { api_base: `http://127.0.0.1:${port}`, api_key: 'aw_test', memory_id: 'mem_1' },
    device: { id: 'machine-2', name: '市场部电脑', hypercode_path: 'C:\\HyperCode\\hypercode.exe', capabilities: ['hypercode', 'triggers'] },
    triggers: {
      enabled: true,
      poll_interval_sec: 60,
      command: [process.execPath, '-e', "process.stdout.write('中文OK')"],
      timeout_sec: 10,
    },
  }, { logger: { log() {}, warn() {} } });

  await runner.start();
  await runner.heartbeatDevice();

  const deadline = Date.now() + 5000;
  while (
    Date.now() < deadline
    && !calls.some((c) => c.url.endsWith('/result') && c.body?.status === 'done')
  ) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  runner.stop();
  await new Promise((resolve) => server.close(resolve));

  const register = calls.find((c) => c.url === '/agent-devices/register');
  assert.ok(register, 'device registered');
  assert.equal(register.body.device_id, 'machine-2');
  assert.equal(register.body.name, '市场部电脑');
  assert.equal(register.body.hypercode_path, 'C:\\HyperCode\\hypercode.exe');
  assert.ok(calls.some((c) => c.url === '/agent-devices/machine-2/heartbeat'));
  const claim = calls.find((c) => c.url === '/agent-triggers/claim');
  assert.equal(claim.body.device_id, 'machine-2');
  const result = calls.find((c) => c.url.endsWith('/result') && c.body?.status === 'done');
  assert.ok(result, 'result reported');
  assert.equal(result.body.status, 'done');
  assert.equal(result.body.result, '中文OK');
});
