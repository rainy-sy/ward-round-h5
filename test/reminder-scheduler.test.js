const assert = require('node:assert/strict');
const test = require('node:test');
const { mkdtempSync, realpathSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { startServer } = require('../server');

test('重启自动生成已到时提醒，重复检查幂等，完成任务后自动取消且停机释放定时器', async t => {
  const root = realpathSync(tmpdir()), directory = mkdtempSync(path.join(root, 'ward-auto-reminders-'));
  const servers = [], passwords = { admin: 'auto-admin-2026', 'teacher1': 'auto-staff-2026' };
  let currentTime = '2026-11-18T12:00:00+08:00';
  t.after(async () => {
    for (const server of servers) if (server.listening) await new Promise(resolve => server.close(resolve));
    const resolved = realpathSync(directory);
    if (path.dirname(resolved) === root && path.basename(resolved).startsWith('ward-auto-reminders-')) rmSync(resolved, { recursive: true, force: true });
  });
  function client(server) {
    let cookie;
    async function call(method, route, body) {
      const result = await fetch('http://127.0.0.1:' + server.address().port + route, { method,
        headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(10000) });
      if (result.headers.get('set-cookie')) cookie = result.headers.get('set-cookie').split(';')[0];
      return result;
    }
    return { call, async image(){
      const r=await fetch('http://127.0.0.1:'+server.address().port+'/api/attachments',{method:'POST',headers:{Cookie:cookie,
        'Content-Type':'image/png','X-Teacher-Id':'teacher1','X-Filename':'ward.png'},body:require('./support/png.cjs')()});
      assert.equal(r.status,201);return {id:(await r.json()).id};
    }, async login(username) { assert.equal((await call('POST', '/api/session', { username, password: passwords[username] })).status, 200); } };
  }
  async function start(intervalMs) {
    const server = await startServer({ port: 0, dataDirectory: directory, passwords, clock: () => new Date(currentTime), reminderIntervalMs: intervalMs });
    servers.push(server); return server;
  }
  const first = await start(0), firstAdmin = client(first);
  await firstAdmin.login('admin');
  assert.equal((await firstAdmin.call('POST','/api/upload-settings',require('./support/materials'))).status,200);
  assert.equal((await firstAdmin.call('POST', '/api/reminders', { type: 'teaching', deptId: 'medicine', at: '12:01', offsetDays: 0 })).status, 201);
  assert.equal((await (await firstAdmin.call('GET', '/api/state')).json()).reminderScheduler.enabled, false);
  await new Promise(resolve => first.close(resolve));

  currentTime = '2026-11-18T12:02:00+08:00';
  const second = await start(1000), admin = client(second), staff = client(second);
  await admin.login('admin'); await staff.login('teacher1');
  const state = await (await admin.call('GET', '/api/state')).json();
  const mine = state.notificationJobs.filter(job => job.userId === 'teacher1' && job.type==='teaching' && job.status === 'pending');
  assert.equal(mine.length, 1, '无需点击管理页按钮，启动自动检查即生成到时条目');
  assert.equal(mine[0].channelStatus, 'unconfigured');
  assert.equal(state.reminderScheduler.lastCheckedAt, '2026-11-18T04:02:00.000Z');
  assert.ok(state.reminderScheduler.lastResult.created >= 1);
  assert.equal((await (await admin.call('POST', '/api/reminders/run', {})).json()).created, 0);
  const staffState = await (await staff.call('GET', '/api/state')).json();
  assert.equal(staffState.reminderScheduler, undefined);
  assert.equal((await staff.call('POST', '/api/reminders/run', {})).status, 403);
  const report = await staff.call('POST', '/api/records', { type: 'teaching', taskId: mine[0].taskId, date: '2026-11-18', teacherId: 'teacher-medicine-1', topic: '自动取消提醒回归',notes:'要点',attachments:[await staff.image()] });
  assert.equal(report.status, 200, await report.clone().text());
  let cancelled = false;
  const deadline = Date.now() + 6000;
  while (Date.now() < deadline) {
    const snapshot = await (await admin.call('GET', '/api/state')).json();
    if (snapshot.notificationJobs.find(job => job.id === mine[0].id)?.status === 'cancelled') { cancelled = true; break; }
    await delay(100);
  }
  assert.equal(cancelled, true, '周期检查应自动取消已完成任务的待接入条目');
});
