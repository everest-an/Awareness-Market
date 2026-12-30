import test from 'node:test';
import assert from 'node:assert/strict';

import { buildTriggerCommand, RemoteTriggerRunner } from '../src/core/remote-triggers.mjs';

test('buildTriggerCommand substitutes Chinese prompt and payload placeholders', () => {
  const args = buildTriggerCommand(
    ['hypercode', 'run', '--prompt', '{prompt}', '--title', '{title}', '--meta', '{payload_json}', '--device', '{device_id}', '--session', '{session_id}', '--context', '{context_json}'],
    {
      id: 'trg_1',
      title: '发公众号',
      prompt: '写一篇关于客户成功的中文草稿',
      payload: { channel: 'wechat' },
      session_id: 'machine2-wechat',
      context: { channel: 'wechat' },
    },
    { deviceId: 'machine-2', memoryId: 'mem-1' },
  );
  assert.equal(args[0], 'hypercode');
  assert.equal(args[3], '写一篇关于客户成功的中文草稿');
  assert.equal(args[5], '发公众号');
  assert.equal(args[7], '{"channel":"wechat"}');
  assert.equal(args[9], 'machine-2');
  assert.equal(args[11], 'machine2-wechat');
  assert.equal(args[13], '{"channel":"wechat"}');
});

test('RemoteTriggerRunner is disabled without explicit config', () => {
  const runner = new RemoteTriggerRunner({
    cloud: { api_base: 'https://example.invalid', api_key: 'aw_test', memory_id: 'm1' },
    device: { id: 'machine-2' },
  });
  assert.equal(runner.isEnabled(), false);
});

test('RemoteTriggerRunner ignores triggers targeted at another device', () => {
  const runner = new RemoteTriggerRunner({
    cloud: { api_base: 'https://example.invalid', api_key: 'aw_test', memory_id: 'm1' },
    device: { id: 'machine-2' },
    triggers: { enabled: true, command: ['node', '-e', '0'] },
  });
  let polled = false;
  runner.pollOnce = async () => { polled = true; };
  runner.onEvent({ id: 'trg_1', target_device_id: 'machine-3' });
  assert.equal(polled, false);
});
