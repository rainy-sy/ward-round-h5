const assert = require('node:assert/strict');
const test = require('node:test');
const { createReminderScheduler } = require('../backend/scheduler');

function timers() {
  let tick, cancelled = 0, unrefed = 0;
  return { schedule(fn, ms) { tick = fn; assert.ok(ms >= 1000); return { unref() { unrefed++; } }; },
    cancel() { cancelled++; }, fire() { tick?.(); }, counts: () => ({ cancelled, unrefed }) };
}

test('自动提醒启动即检查，跨日继续检查，关闭后释放定时器', async () => {
  const timer = timers();
  let clock = '2026-11-18T23:59:59+08:00', calls = 0;
  const scheduler = createReminderScheduler({ ...timer, now: () => clock, run: () => ({ created: ++calls, channelStatus: 'unconfigured' }) });
  await scheduler.start(); await scheduler.start();
  assert.equal(calls, 1);
  clock = '2026-11-19T00:00:01+08:00'; timer.fire(); await scheduler.check();
  assert.equal(calls, 2);
  assert.equal(scheduler.snapshot().lastCheckedAt, '2026-11-18T16:00:01.000Z');
  assert.equal(scheduler.snapshot().lastResult.channelStatus, 'unconfigured');
  assert.equal(timer.counts().unrefed, 1);
  scheduler.close(); timer.fire(); await scheduler.check();
  assert.equal(calls, 2); assert.equal(timer.counts().cancelled, 1);
});

test('关闭自动检查仍允许手工检查，非法间隔不能启动', async () => {
  let calls = 0;
  const scheduler = createReminderScheduler({ intervalMs: 0, schedule: () => { throw new Error('不应建立定时器'); }, run: actor => { calls++; return { actor: actor.id }; } });
  await scheduler.start(); assert.equal(calls, 0); assert.equal(scheduler.snapshot().enabled, false);
  assert.deepEqual(await scheduler.check({ id: 'admin' }), { actor: 'admin' });
  assert.equal(calls, 1); scheduler.close();
  for (const intervalMs of [-1, 500, 3600001, NaN, 1000.5]) assert.throws(() => createReminderScheduler({ intervalMs, run() {} }), /间隔/);
});

test('检查未结束时定时触发不并发，失败可追溯且下次检查可恢复', async () => {
  const timer = timers(), errors = [];
  let finish, calls = 0, shouldFail = false;
  const scheduler = createReminderScheduler({ ...timer, onError: error => errors.push(error.message),
    run: () => { calls++; return new Promise((resolve, reject) => { finish = () => shouldFail ? reject(new Error('测试故障')) : resolve({ created: 1 }); }); } });
  const starting = scheduler.start(); timer.fire(); const waiting = scheduler.check();
  await Promise.resolve();
  assert.equal(calls, 1); finish(); await Promise.all([starting, waiting]);
  shouldFail = true; timer.fire(); const failed = scheduler.check(); await Promise.resolve(); finish();
  await assert.rejects(failed, /测试故障/);
  assert.equal(scheduler.snapshot().lastError, '测试故障'); assert.deepEqual(errors, ['测试故障']);
  shouldFail = false; const retry = scheduler.check(); await Promise.resolve(); finish(); await retry;
  assert.equal(scheduler.snapshot().lastError, null); assert.equal(calls, 3); scheduler.close();
});

test('同步异常不会把检查锁卡死，之后可再次执行', async () => {
  let failed = true, calls = 0;
  const scheduler = createReminderScheduler({ intervalMs: 0, run() { calls++; if (failed) throw new Error('临时数据库繁忙'); return { created: 0 }; } });
  await assert.rejects(scheduler.check(), /临时数据库繁忙/);
  failed = false; assert.deepEqual(await scheduler.check(), { created: 0 });
  assert.equal(calls, 2); assert.equal(scheduler.snapshot().lastError, null); scheduler.close();
});
