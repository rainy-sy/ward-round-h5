const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, realpathSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { startServer } = require('../server');

async function setup(t) {
  const root = realpathSync(os.tmpdir());
  const directory = mkdtempSync(path.join(root, 'ward-reminders-'));
  const passwords = { admin: 'reminders-admin', 'staff-medicine': 'reminders-staff', 'staff-surgery': 'reminders-other' };
  const server = await startServer({ port: 0, dataDirectory: directory, passwords, clock: () => new Date('2026-11-18T12:00:00+08:00') });
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    const resolved = realpathSync(directory);
    if (path.dirname(resolved) === root && path.basename(resolved).startsWith('ward-reminders-')) rmSync(resolved, { recursive: true, force: true });
  });
  function client() {
    let cookie = '';
    async function call(method, endpoint, body) {
      const response = await fetch('http://127.0.0.1:' + server.address().port + endpoint, {
        method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15000)
      });
      if (response.headers.get('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
      return response;
    }
    return { call, async login(id) { assert.equal((await call('POST', '/api/session', { username: id, password: passwords[id] })).status, 200); } };
  }
  const admin = client(), staff = client();
  await admin.login('admin'); await staff.login('staff-medicine');
  return { admin, staff };
}

test('提醒规则按教务权限保存，重复与非法时间被拒绝', async t => {
  const { admin, staff } = await setup(t);
  assert.equal((await staff.call('POST', '/api/reminders', { type: 'teaching', deptId: '', at: '00:01', offsetDays: 0 })).status, 403,
    '科室人员不得管理提醒规则');
  const rule = { type: 'teaching', deptId: '', at: '00:01', offsetDays: 0, enabled: true };
  assert.equal((await admin.call('POST', '/api/reminders', rule)).status, 201);
  assert.equal((await admin.call('POST', '/api/reminders', rule)).status, 409, '相同的启用规则应拒绝重复');
  assert.equal((await admin.call('POST', '/api/reminders', { ...rule, at: '25:00' })).status, 400);
  assert.equal((await admin.call('POST', '/api/reminders', { ...rule, offsetDays: 5 })).status, 400, '教学提醒偏移不得超过次日');
  assert.equal((await admin.call('POST', '/api/reminders', { type: 'other', at: '09:00', offsetDays: 0 })).status, 400,
    '只有教学查房和床头带教可设提醒');
  const state = await (await admin.call('GET', '/api/state?from=2026-11-18&to=2026-11-18')).json();
  assert.equal(state.reminderRules.length, 1);
  assert.deepEqual(state.notificationJobs, []);
  const scoped = await (await staff.call('GET', '/api/state?from=2026-11-18&to=2026-11-18')).json();
  assert.equal(scoped.reminderRules, undefined, '科室人员不应拿到提醒配置');
});

test('检查并生成待接入提醒幂等，停用规则取消待处理条目', async t => {
  const { admin } = await setup(t);
  const state = await (await admin.call('GET', '/api/state?from=2026-11-18&to=2026-11-18')).json();
  const task = state.tasks.find(item => item.type === 'teaching' && item.date === '2026-11-18');
  assert.ok(task, '固定时钟下应存在当天的教学查房任务');

  const rule = await (await admin.call('POST', '/api/reminders', { type: 'teaching', deptId: '', at: '00:01', offsetDays: 0 })).json();
  const first = await (await admin.call('POST', '/api/reminders/run', {})).json();
  assert.ok(first.created >= 1, '当天有任务且触发时间已过，应生成提醒条目');
  assert.equal(first.channelStatus, 'unconfigured');
  assert.equal(first.pending, first.created);

  const second = await (await admin.call('POST', '/api/reminders/run', {})).json();
  assert.equal(second.created, 0, '重复检查不得重复生成同一条提醒');
  assert.equal(second.pending, first.pending);

  const afterRun = await (await admin.call('GET', '/api/state?from=2026-11-18&to=2026-11-18')).json();
  const mine = afterRun.notificationJobs.filter(job => job.ruleId === rule.id);
  assert.equal(mine.length, first.created);
  for (const job of mine) {
    assert.equal(job.reminderDate, '2026-11-18');
    assert.equal(job.status, 'pending');
    assert.equal(job.channelStatus, 'unconfigured');
    assert.equal(job.userId, 'staff-medicine', '只有任务本科室人员进入提醒队列');
    assert.match(job.reason, /尚未配置钉钉工作通知/);
  }

  assert.equal((await admin.call('POST', '/api/reminders', { id: rule.id, enabled: false })).status, 201);
  await admin.call('POST', '/api/reminders/run', {});
  const closed = await (await admin.call('GET', '/api/state?from=2026-11-18&to=2026-11-18')).json();
  assert.ok(closed.notificationJobs.filter(job => job.ruleId === rule.id).every(job => job.status === 'cancelled'),
    '停用规则后待处理提醒应全部取消');
  assert.ok(closed.notificationQueueInfo && closed.notificationQueueInfo.limit > 0, '应返回队列保留策略');

  const audit = await (await admin.call('GET', '/api/audit')).json();
  const rows = audit.logs || audit.auditLogs || audit;
  const actions = rows.map(row => row.action);
  assert.ok(actions.includes('reminder.create'), '新增规则应写入操作日志');
  assert.ok(actions.includes('reminder.update'), '停用规则应写入操作日志');
  assert.ok(actions.includes('reminder.check'), '执行检查应写入操作日志');
});

test('应用关闭后不再为该业务生成提醒', async t => {
  const { admin } = await setup(t);
  assert.equal((await admin.call('POST', '/api/applications', { id: 'teaching', enabled: false })).status, 200);
  await admin.call('POST', '/api/reminders', { type: 'teaching', deptId: '', at: '00:01', offsetDays: 0 });
  const result = await (await admin.call('POST', '/api/reminders/run', {})).json();
  assert.equal(result.created, 0, '应用停用后不应再生成教学提醒');
  const state = await (await admin.call('GET', '/api/state?from=2026-11-18&to=2026-11-18')).json();
  assert.deepEqual(state.notificationJobs, []);
});
