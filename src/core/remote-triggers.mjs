/**
 * F-114 Remote Trigger Runner
 *
 * Awareness cloud cannot open an inbound port on a user's machine. Instead,
 * this runner runs inside the local daemon and claims queued triggers over
 * HTTPS (triggered immediately by the memory SSE stream, with a periodic poll
 * fallback). For each claimed trigger it executes a user-configured local
 * command — typically HyperCode — with the trigger prompt/payload injected as
 * arguments and environment variables, then reports the result back.
 *
 * Security: disabled by default; requires explicit config.triggers.enabled and
 * an argv array (never shell=true), so trigger text cannot inject shell syntax.
 */
import { spawn } from 'node:child_process';

const LOG_PREFIX = '[RemoteTrigger]';
const PLACEHOLDER_PAT = /\{(prompt|title|trigger_id|trigger_type|device_id|memory_id|payload_json|session_id|context_json)\}/g;

export function buildTriggerCommand(template, trigger, ctx = {}) {
  const list = Array.isArray(template)
    ? template
    : (typeof template === 'string' && template.trim() ? [template] : []);
  const vars = {
    prompt: trigger?.prompt || '',
    title: trigger?.title || '',
    trigger_id: trigger?.id || '',
    trigger_type: trigger?.trigger_type || '',
    device_id: ctx.deviceId || '',
    memory_id: ctx.memoryId || '',
    payload_json: JSON.stringify(trigger?.payload || {}),
    session_id: trigger?.session_id || '',
    context_json: JSON.stringify(trigger?.context || {}),
  };
  return list.map((arg) => String(arg).replace(PLACEHOLDER_PAT, (_, key) => vars[key] ?? ''));
}

export class RemoteTriggerRunner {
  constructor(config, options = {}) {
    this.config = config || {};
    this.apiBase = (config.cloud?.api_base || 'https://awareness.market/api/v1').replace(/\/+$/, '');
    this.apiKey = config.cloud?.api_key || '';
    this.memoryId = config.cloud?.memory_id || '';
    this.deviceId = config.device?.id || 'unknown-device';
    this.logger = options.logger || console;
    this._timer = null;
    this._heartbeatTimer = null;
    this._polling = false;
    this._busy = new Set();
    this._stopped = false;
  }

  _devicePayload() {
    const cfg = this.config.device || {};
    const triggersEnabled = Boolean(this.config.triggers?.enabled);
    return {
      device_id: this.deviceId,
      name: cfg.name || this.deviceId,
      hypercode_path: cfg.hypercode_path || process.env.HYPERCODE_BIN || '',
      hypercode_version: cfg.hypercode_version || process.env.HYPERCODE_VERSION || '',
      capabilities: Array.isArray(cfg.capabilities)
        ? cfg.capabilities
        : (triggersEnabled ? ['hypercode', 'triggers'] : ['hypercode']),
    };
  }

  async registerDevice() {
    return this._api('POST', '/agent-devices/register', this._devicePayload());
  }

  async heartbeatDevice() {
    return this._api(
      'POST',
      `/agent-devices/${encodeURIComponent(this.deviceId)}/heartbeat`,
      this._devicePayload(),
    );
  }

  isEnabled() {
    const cfg = this.config.triggers || {};
    return Boolean(
      cfg.enabled
      && Array.isArray(cfg.command)
      && cfg.command.length > 0
      && cfg.command[0]
      && this.apiKey
      && process.env.AWARENESS_TRIGGERS_ENABLED !== '0'
    );
  }

  async start() {
    if (!this.apiKey) return false;
    try {
      await this.registerDevice();
    } catch (err) {
      this.logger.warn(`${LOG_PREFIX} device register failed:`, err?.message || err);
    }
    const heartbeatMs = Math.max(10, Number(this.config.device?.heartbeat_interval_sec || 30)) * 1000;
    this._heartbeatTimer = setInterval(() => {
      void this.heartbeatDevice().catch((err) => {
        this.logger.warn(`${LOG_PREFIX} heartbeat failed:`, err?.message || err);
      });
    }, heartbeatMs);
    if (this._heartbeatTimer.unref) this._heartbeatTimer.unref();
    if (!this.isEnabled()) {
      this.logger.log(`${LOG_PREFIX} Device registered (triggers disabled): device=${this.deviceId}`);
      return false;
    }
    const cfg = this.config.triggers || {};
    const intervalMs = Math.max(2, Number(cfg.poll_interval_sec || 10)) * 1000;
    await this.pollOnce();
    this._timer = setInterval(() => { void this.pollOnce(); }, intervalMs);
    if (this._timer.unref) this._timer.unref();
    this.logger.log(`${LOG_PREFIX} Started: device=${this.deviceId} poll=${intervalMs / 1000}s heartbeat=${heartbeatMs / 1000}s`);
    return true;
  }

  stop() {
    this._stopped = true;
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
    if (this._heartbeatTimer) {
      clearInterval(this._heartbeatTimer);
      this._heartbeatTimer = null;
    }
  }

  /** SSE hook: called by CloudSync when an agent_trigger event arrives. */
  onEvent(data) {
    if (!this.isEnabled() || !data) return;
    if (data.target_device_id && data.target_device_id !== this.deviceId) return;
    void this.pollOnce(data.id);
  }

  async pollOnce(triggerId) {
    if (!this.isEnabled() || this._stopped || this._polling || this._busy.size > 0) return;
    this._polling = true;
    try {
      const payload = { device_id: this.deviceId, limit: 1 };
      if (triggerId) payload.trigger_id = triggerId;
      const response = await this._api('POST', '/agent-triggers/claim', payload);
      const triggers = Array.isArray(response?.triggers) ? response.triggers : [];
      for (const trigger of triggers) {
        if (!trigger?.id || this._busy.has(trigger.id)) continue;
        this._busy.add(trigger.id);
        void this._execute(trigger)
          .catch((err) => this.logger.warn(`${LOG_PREFIX} execute failed for ${trigger.id}:`, err?.message || err))
          .finally(() => this._busy.delete(trigger.id));
      }
    } catch (err) {
      this.logger.warn(`${LOG_PREFIX} poll failed:`, err?.message || err);
    } finally {
      this._polling = false;
    }
  }

  async _execute(trigger) {
    const cfg = this.config.triggers || {};
    const timeoutSec = Math.max(1, Number(cfg.timeout_sec || 600));
    const maxOutput = Math.max(1000, Number(cfg.max_output_chars || 20000));
    const args = buildTriggerCommand(cfg.command, trigger, {
      deviceId: this.deviceId,
      memoryId: this.memoryId,
    });
    if (!args.length || !args[0]) {
      await this._report(trigger.id, 'failed', { error: 'trigger command is empty' });
      return;
    }

    await this._report(trigger.id, 'running', {});
    this.logger.log(`${LOG_PREFIX} exec ${trigger.id} (${trigger.trigger_type || 'trigger'}) session=${trigger.session_id || '-'}`);

    await new Promise((resolve) => {
      let stdout = '';
      let stderr = '';
      let finished = false;
      let timer = null;
      let progressTimer = null;
      let lastProgressKey = '';
      const finish = async (status, extra = {}) => {
        if (finished) return;
        finished = true;
        if (timer) clearTimeout(timer);
        if (progressTimer) clearInterval(progressTimer);
        try {
          await this._report(trigger.id, status, extra);
        } catch (err) {
          this.logger.warn(`${LOG_PREFIX} report failed for ${trigger.id}:`, err?.message || err);
        }
        resolve();
      };
      const append = (buf, chunk) => (buf + chunk.toString('utf8')).slice(-maxOutput);
      const sendProgress = async () => {
        if (finished) return;
        const tail = stdout.trim().split(/\r?\n/).filter(Boolean).slice(-1)[0] || '';
        const key = `${stdout.length}|${tail.slice(-200)}`;
        if (key === lastProgressKey) return;
        lastProgressKey = key;
        try {
          await this._progress(trigger.id, {
            status: 'running',
            message: tail.slice(0, 500) || 'running',
            progress: {
              output_chars: stdout.length,
              stdout_tail: stdout.slice(-2000),
              stderr_tail: stderr.slice(-1000),
              session_id: trigger.session_id || null,
            },
          });
        } catch (err) {
          this.logger.warn(`${LOG_PREFIX} progress failed for ${trigger.id}:`, err?.message || err);
        }
      };

      let child;
      try {
        child = spawn(args[0], args.slice(1), {
          cwd: cfg.cwd || process.cwd(),
          env: {
            ...process.env,
            AWARENESS_TRIGGER_JSON: JSON.stringify(trigger),
            AWARENESS_TRIGGER_ID: trigger.id,
            AWARENESS_TRIGGER_TITLE: trigger.title || '',
            AWARENESS_TRIGGER_PROMPT: trigger.prompt || '',
            AWARENESS_TRIGGER_TYPE: trigger.trigger_type || '',
            AWARENESS_TRIGGER_SESSION_ID: trigger.session_id || '',
            AWARENESS_TRIGGER_CONTEXT_JSON: JSON.stringify(trigger.context || {}),
            AWARENESS_DEVICE_ID: this.deviceId,
            AWARENESS_MEMORY_ID: this.memoryId || '',
          },
          shell: false,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (err) {
        void finish('failed', { error: `spawn failed: ${err?.message || err}` });
        return;
      }

      child.stdout?.on('data', (chunk) => { stdout = append(stdout, chunk); });
      child.stderr?.on('data', (chunk) => { stderr = append(stderr, chunk); });
      child.on('error', (err) => {
        void finish('failed', { error: `spawn error: ${err?.message || err}`, result: stdout });
      });
      child.on('close', (code, signal) => {
        if (code === 0) {
          void finish('done', { result: stdout || stderr });
        } else {
          void finish('failed', {
            result: stdout,
            error: `exit code ${code ?? 'null'}${signal ? ` signal ${signal}` : ''}${stderr ? `\n${stderr}` : ''}`,
          });
        }
      });
      timer = setTimeout(() => {
        try { child.kill(); } catch { /* best-effort */ }
        void finish('failed', { error: `timed out after ${timeoutSec}s`, result: stdout });
      }, timeoutSec * 1000);
      if (timer.unref) timer.unref();
      progressTimer = setInterval(() => { void sendProgress(); }, 1500);
      if (progressTimer.unref) progressTimer.unref();
    });
  }

  async _progress(triggerId, payload) {
    await this._api('POST', `/agent-triggers/${encodeURIComponent(triggerId)}/progress`, {
      device_id: this.deviceId,
      ...payload,
    });
  }

  async _report(triggerId, status, { result, error } = {}) {
    await this._api('POST', `/agent-triggers/${encodeURIComponent(triggerId)}/result`, {
      status,
      device_id: this.deviceId,
      ...(result !== undefined ? { result: String(result).slice(0, 20000) } : {}),
      ...(error !== undefined ? { error: String(error).slice(0, 4000) } : {}),
    });
  }

  async _api(method, path, body) {
    const response = await fetch(`${this.apiBase}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
        'X-Awareness-Device-Id': this.deviceId,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30000),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${path}: ${text.slice(0, 200)}`);
    }
    return text ? JSON.parse(text) : null;
  }
}
