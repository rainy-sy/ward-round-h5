'use strict';

function createReminderScheduler({ run, intervalMs = 60000, now = () => new Date(),
  schedule = setInterval, cancel = clearInterval, onError = () => {} }) {
  if (typeof run !== 'function') throw new Error('提醒检查入口无效。');
  if (!Number.isInteger(intervalMs) || (intervalMs !== 0 && (intervalMs < 1000 || intervalMs > 3600000))) {
    throw new Error('提醒检查间隔须为 1000–3600000 毫秒，或设为 0 关闭自动检查。');
  }
  let started = false, closed = false, timer, pending;
  const status = { enabled: intervalMs > 0, intervalMs, startedAt: null,
    lastCheckedAt: null, lastResult: null, lastError: null };
  const timestamp = () => new Date(now()).toISOString();

  function check(actor) {
    if (closed) return Promise.resolve(null);
    if (pending) return pending;
    const checkedAt = timestamp();
    pending = (async () => {
      try {
        await Promise.resolve();
        const result = await run(actor);
        status.lastCheckedAt = checkedAt;
        status.lastResult = result ?? null;
        status.lastError = null;
        return result;
      } catch (error) {
        status.lastCheckedAt = checkedAt;
        status.lastError = String(error.message || '提醒检查失败。').slice(0, 500);
        throw error;
      } finally { pending = undefined; }
    })();
    return pending;
  }

  function report(error) {
    try { onError(error); } catch { /* Reporting must not interrupt future checks. */ }
  }

  async function start() {
    if (started || closed) return;
    started = true;
    status.startedAt = timestamp();
    if (!status.enabled) return;
    timer = schedule(() => { void check().catch(report); }, intervalMs);
    timer?.unref?.();
    await check().catch(report);
  }

  function close() {
    closed = true;
    if (timer !== undefined) cancel(timer);
    timer = undefined;
  }

  return { start, check, close, snapshot: () => structuredClone(status) };
}

module.exports = { createReminderScheduler };
