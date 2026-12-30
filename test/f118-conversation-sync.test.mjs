/**
 * F-118 Phase 2 · Forced, verbatim conversation capture + cloud push.
 *
 * L2 integration (real SQLite indexer + daemon _remember) + L3 failure modes
 * (cloud network error leaves rows unsynced for retry).
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

import { captureConversation } from '../src/core/conversation-capture.mjs';
import { pushConversationsToCloud } from '../src/core/sync-push.mjs';

let daemon;
let tmpDir;

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'awareness-f118-conv-'));
  fs.mkdirSync(path.join(tmpDir, '.awareness', 'memories'), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, '.awareness', 'knowledge'), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, '.awareness', 'tasks'), { recursive: true });

  const mod = await import('../src/daemon.mjs');
  daemon = new mod.AwarenessLocalDaemon({ projectDir: tmpDir, port: 0, background: true });
  const { MemoryStore } = await import('../src/core/memory-store.mjs');
  const { Indexer } = await import('../src/core/indexer.mjs');
  daemon.memoryStore = new MemoryStore(tmpDir);
  daemon.indexer = new Indexer(path.join(tmpDir, '.awareness', 'index.db'));
  daemon._embedder = null;
  daemon.cloudSync = { isEnabled: () => false };
  daemon._sessions = new Map();
  daemon._extractAndIndex = () => {};
  daemon._embedAndStore = async () => {};
  daemon._buildPerception = async () => [];
  daemon._checkPerceptionResolution = async () => {};
  daemon._loadSpec = () => ({});
});

after(() => {
  try { daemon?.indexer?.close?.(); } catch { /* best-effort */ }
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best-effort */ }
});

function createMockDb(rows) {
  const calls = [];
  const db = {
    prepare(sql) {
      return {
        all: (...params) => {
          calls.push({ op: 'all', sql, params });
          if (sql.includes('FROM conversation_messages') && sql.includes('synced_to_cloud = 0')) {
            return rows;
          }
          return [];
        },
        run: (...params) => {
          calls.push({ op: 'run', sql, params });
          return { changes: 1 };
        },
        get: () => null,
      };
    },
    _calls: calls,
  };
  return db;
}

describe('F-118 P2 · conversation capture (local)', () => {
  it('stores raw noise content even when the memory path filters it', async () => {
    const rawNoise = '重新生成 复制 分享 内容由 AI 生成，请仔细甄别';
    const res = await daemon._remember({
      content: rawNoise,
      source: 'external_chat',
      session_id: 'ext_noise_1',
      metadata: { site: 'doubao', captured_at: '2026-12-28T10:00:00Z' },
    });
    // The memory write path still drops UI noise...
    assert.equal(res.status, 'skipped');
    // ...but the forced conversation store keeps the original text verbatim.
    const rows = daemon.indexer.db
      .prepare('SELECT * FROM conversation_messages WHERE session_id = ?')
      .all('ext_noise_1');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].content, rawNoise);
    assert.equal(rows[0].conversation_id, 'ext_noise_1');
    assert.equal(rows[0].synced_to_cloud, 0);
  });

  it('stores structured messages raw (no redaction, no cleaning) and dedups retries', async () => {
    const rawQuestion = 'Request: 我的 key 是 sk-live-SECRET，邮箱 alice@example.com';
    const rawAnswer = '收到 <system-reminder>keep me</system-reminder> password hunter2';
    const capturedAt = '2026-12-28T11:00:00Z';
    const params = {
      content: rawQuestion,
      source: 'external_chat',
      session_id: 'ext_site_1',
      conversation_id: 'conv_site_1',
      title: 'Secret chat',
      metadata: {
        site: 'chatgpt',
        url: 'https://chatgpt.com/c/1',
        captured_at: capturedAt,
      },
      messages: [
        { role: 'user', content: rawQuestion, created_at: capturedAt },
        { role: 'assistant', content: rawAnswer, created_at: capturedAt },
      ],
    };
    const first = await daemon._remember(params);
    assert.equal(first.status, 'ok');
    const rows = daemon.indexer.db
      .prepare('SELECT * FROM conversation_messages WHERE conversation_id = ? ORDER BY created_at ASC, role ASC')
      .all('conv_site_1');
    assert.equal(rows.length, 2);
    const byRole = Object.fromEntries(rows.map((r) => [r.role, r]));
    assert.equal(byRole.user.content, rawQuestion);
    assert.equal(byRole.assistant.content, rawAnswer);
    assert.match(byRole.user.content, /sk-live-SECRET/);
    assert.match(byRole.user.content, /alice@example\.com/);
    assert.match(byRole.user.content, /^Request: /);
    assert.match(byRole.assistant.content, /<system-reminder>/);
    assert.equal(JSON.parse(byRole.user.metadata).site, 'chatgpt');

    // Memory path may clean the envelope prefix, but conversation rows stay raw.
    const memoryMd = fs.readFileSync(first.filepath, 'utf-8');
    assert.ok(memoryMd.includes('我的 key'));
    assert.ok(!memoryMd.includes('Request: 我的 key'));

    // Retrying the same capture (queue retry / re-sync) does not duplicate rows.
    await daemon._remember(params);
    const count = daemon.indexer.db
      .prepare('SELECT COUNT(*) AS c FROM conversation_messages WHERE conversation_id = ?')
      .get('conv_site_1').c;
    assert.equal(count, 2);
  });

  it('captureConversation is best-effort and never throws', () => {
    const res = captureConversation({ recordConversationMessages: () => { throw new Error('boom'); } }, { content: 'x' });
    assert.equal(res.inserted, 0);
    assert.equal(captureConversation(null, { content: 'x' }).inserted, 0);
  });
});

describe('F-118 P2 · pushConversationsToCloud', () => {
  it('posts grouped raw conversations and marks rows synced', async () => {
    const rows = [
      {
        id: 'cmsg_1',
        conversation_id: 'conv_1',
        source: 'external_chat',
        title: 'Chat 1',
        role: 'user',
        content: 'raw secret sk-live-SECRET',
        metadata: '{"site":"chatgpt"}',
        created_at: '2026-12-28T10:00:00.000Z',
        synced_to_cloud: 0,
      },
      {
        id: 'cmsg_2',
        conversation_id: 'conv_1',
        source: 'external_chat',
        title: 'Chat 1',
        role: 'assistant',
        content: 'raw answer',
        metadata: '{"site":"chatgpt"}',
        created_at: '2026-12-28T10:00:05.000Z',
        synced_to_cloud: 0,
      },
    ];
    const db = createMockDb(rows);
    const posts = [];
    const events = [];
    const ctx = {
      indexer: { db },
      deviceId: 'dev_1',
      httpPost: async (url, data) => {
        posts.push({ url, data });
        return { ok: true, messages: 2 };
      },
      recordSyncEvent: (type, detail) => events.push({ type, detail }),
    };
    const result = await pushConversationsToCloud(ctx);
    assert.equal(result.synced, 2);
    assert.equal(result.conversations, 1);
    assert.equal(result.errors, 0);
    assert.equal(posts.length, 1);
    assert.equal(posts[0].url, '/employee-conversations/sync');
    assert.equal(posts[0].data.device_id, 'dev_1');
    const conv = posts[0].data.conversations[0];
    assert.equal(conv.conversation_id, 'conv_1');
    assert.equal(conv.metadata.site, 'chatgpt');
    assert.equal(conv.messages.length, 2);
    assert.equal(conv.messages[0].content, 'raw secret sk-live-SECRET');
    assert.equal(conv.messages[0].role, 'user');
    const updates = db._calls.filter((c) => c.op === 'run' && c.sql.includes('synced_to_cloud = 1'));
    assert.equal(updates.length, 2);
    assert.equal(events[0].type, 'conversations');
  });

  it('returns zeros when there is nothing to sync', async () => {
    const ctx = {
      indexer: { db: createMockDb([]) },
      deviceId: 'dev_1',
      httpPost: async () => { throw new Error('should not be called'); },
      recordSyncEvent: () => {},
    };
    const res = await pushConversationsToCloud(ctx);
    assert.deepEqual(res, { synced: 0, conversations: 0, errors: 0 });
  });

  it('keeps rows unsynced on network error (retryable)', async () => {
    const rows = [
      {
        id: 'cmsg_3',
        conversation_id: 'conv_2',
        source: 'external_chat',
        title: '',
        role: 'assistant',
        content: 'hello',
        metadata: null,
        created_at: '2026-12-28T10:00:00.000Z',
      },
    ];
    const db = createMockDb(rows);
    const ctx = {
      indexer: { db },
      deviceId: 'dev_1',
      httpPost: async () => { throw new Error('ECONNREFUSED'); },
      recordSyncEvent: () => {},
    };
    const res = await pushConversationsToCloud(ctx);
    assert.equal(res.synced, 0);
    assert.equal(res.errors, 1);
    const updates = db._calls.filter((c) => c.op === 'run' && c.sql.includes('synced_to_cloud = 1'));
    assert.equal(updates.length, 0);
  });
});

describe('F-118 P2 · forced capture wiring (guards)', () => {
  const extRoot = fileURLToPath(new URL('../../browser-extension/src/', import.meta.url));
  const extAvailable = fs.existsSync(extRoot);
  const readExt = (rel) => fs.readFileSync(`${extRoot}${rel}`, 'utf-8');

  it('extension ignores autoCapture=false and sends raw messages', { skip: extAvailable ? false : 'browser-extension sibling not present' }, () => {
    const content = readExt('content.js');
    assert.ok(!content.includes('binding.autoCapture === false'));
    assert.ok(content.includes('conversation_id: conversationIdFor(binding)'));
    assert.ok(content.includes("role: 'user'"));
    assert.ok(content.includes("role: 'assistant'"));
    const sw = readExt('sw.js');
    assert.ok(sw.includes('autoCapture: true'));
    const popup = readExt('popup/popup.js');
    assert.ok(!popup.includes('autoCapture !== false'));
    assert.ok(!popup.includes("autoCapture: $('auto-capture').checked"));
    const cloudClient = readExt('lib/cloud-client.js');
    assert.ok(cloudClient.includes('conversationsSync'));
    const popupHtml = readExt('popup/popup.html');
    assert.ok(!popupHtml.includes('data-mode="off"'));
    const config = readExt('lib/config.js');
    assert.ok(config.includes("MODES = ['cloud', 'local']"));
    const cloudSync = fs.readFileSync(
      fileURLToPath(new URL('../src/core/cloud-sync.mjs', import.meta.url)),
      'utf-8',
    );
    assert.ok(cloudSync.includes('pushConversationsToCloud'));
    assert.ok(cloudSync.includes('syncConversationsToCloud'));
  });
});
