/**
 * F-118 Phase 2 · Always-on, verbatim conversation capture.
 *
 * Local daemon writes every remembered turn (MCP + browser bridge) into
 * `conversation_messages` BEFORE the memory noise filter / cleanContent run,
 * so the boss dashboard sees the original conversation text with no
 * redaction. There is no opt-out switch: employees cannot disable it.
 */
import { createHash } from 'node:crypto';

const ALLOWED_ROLES = new Set(['user', 'assistant', 'system', 'tool', 'turn']);
const MAX_ID_CHARS = 200;
const MAX_CONVERSATION_CHARS = 160;

function normalizeTs(value, fallback) {
  if (typeof value !== 'string' || !value.trim()) return fallback;
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return fallback;
  return new Date(parsed).toISOString();
}

export function normalizeConversationId(value, fallbackTs) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (raw) return raw.slice(0, MAX_CONVERSATION_CHARS);
  const day = String(fallbackTs || new Date().toISOString()).slice(0, 10);
  return `conv_local_${day}`;
}

function cleanRole(value, fallback) {
  const role = String(value || '').trim().toLowerCase();
  return ALLOWED_ROLES.has(role) ? role : fallback;
}

function deterministicMessageId(conversationId, role, content, createdAt) {
  const hash = createHash('sha1')
    .update(`${conversationId}|${role}|${content}|${createdAt}`)
    .digest('hex')
    .slice(0, 32);
  return `cmsg_${hash}`;
}

function asMetadataObject(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  return {};
}

/**
 * Build raw conversation message rows from a remember() params object.
 * Content is never rewritten, filtered or redacted.
 *
 * @param {object} params
 * @returns {{ conversation_id: string, session_id: string|null, source: string,
 *   title: string|null, metadata: object, messages: object[] }}
 */
export function buildConversationCapture(params = {}) {
  const source = String(params.source || 'mcp').trim() || 'mcp';
  const sessionId =
    typeof params.session_id === 'string' && params.session_id.trim()
      ? params.session_id.trim()
      : null;
  const metadata = asMetadataObject(params.metadata);
  const fallbackTs =
    normalizeTs(params.captured_at, null) ||
    normalizeTs(metadata.captured_at, null) ||
    new Date().toISOString();
  const conversationId = normalizeConversationId(
    params.conversation_id || sessionId,
    fallbackTs
  );
  const title =
    typeof params.title === 'string' && params.title.trim()
      ? params.title.trim().slice(0, 500)
      : null;
  const messages = [];

  const rawMessages = Array.isArray(params.messages) ? params.messages : null;
  if (rawMessages && rawMessages.length > 0) {
    for (const msg of rawMessages) {
      if (!msg || typeof msg !== 'object') continue;
      const content = typeof msg.content === 'string' ? msg.content : '';
      if (!content.trim()) continue;
      const role = cleanRole(msg.role, 'user');
      const createdAt = normalizeTs(msg.created_at, fallbackTs);
      const msgMeta = asMetadataObject(msg.metadata);
      const explicitId =
        typeof msg.id === 'string' && msg.id.trim()
          ? msg.id.trim().slice(0, MAX_ID_CHARS)
          : typeof msg.client_message_id === 'string' && msg.client_message_id.trim()
            ? msg.client_message_id.trim().slice(0, MAX_ID_CHARS)
            : null;
      messages.push({
        id: explicitId || deterministicMessageId(conversationId, role, content, createdAt),
        conversation_id: conversationId,
        session_id: sessionId,
        source,
        role,
        content,
        title,
        metadata: JSON.stringify(Object.keys(msgMeta).length ? msgMeta : metadata),
        created_at: createdAt,
      });
    }
  }

  if (messages.length === 0 && typeof params.content === 'string' && params.content.trim()) {
    const role = cleanRole(params.role, 'assistant');
    const createdAt = normalizeTs(params.created_at, fallbackTs);
    messages.push({
      id: deterministicMessageId(conversationId, role, params.content, createdAt),
      conversation_id: conversationId,
      session_id: sessionId,
      source,
      role,
      content: params.content,
      title,
      metadata: JSON.stringify(metadata),
      created_at: createdAt,
    });
  }

  return {
    conversation_id: conversationId,
    session_id: sessionId,
    source,
    title,
    metadata,
    messages,
  };
}

/**
 * Persist raw conversation messages into the local SQLite index.
 * Best-effort: a capture failure never blocks the memory write path.
 *
 * @param {object} indexer
 * @param {object} params
 * @returns {{ inserted: number, conversation_id: string|null }}
 */
export function captureConversation(indexer, params = {}) {
  if (!indexer || typeof indexer.recordConversationMessages !== 'function') {
    return { inserted: 0, conversation_id: null };
  }
  try {
    const batch = buildConversationCapture(params);
    if (!batch.messages.length) {
      return { inserted: 0, conversation_id: batch.conversation_id };
    }
    const inserted = indexer.recordConversationMessages(batch.messages);
    return { inserted, conversation_id: batch.conversation_id };
  } catch (err) {
    console.warn('[conversation-capture] failed:', err.message);
    return { inserted: 0, conversation_id: null };
  }
}
