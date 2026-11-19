const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, realpathSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const { startServer } = require('../server');
const RoundStore = require('../demo/store');

async function setup(t) {
  const root = realpathSync(os.tmpdir());
  const directory = mkdtempSync(path.join(root, 'ward-unscheduled-'));
  const passwords = { admin: 'unscheduled-admin', 'staff-medicine': 'unscheduled-staff' };
  const server = await startServer({ port: 0, dataDirectory: directory, passwords, clock: () => new Date('2026-11-18T12:00:00+08:00') });
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    const resolved = realpathSync(directory);
    if (path.dirname(resolved) === root && path.basename(resolved).startsWith('ward-unscheduled-')) rmSync(resolved, { recursive: true, force: true });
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
  return { admin, staff, directory };
}

function databaseSnapshot(directory) {
  const db = new DatabaseSync(path.join(directory, 'ward-round.sqlite'), { readOnly: true });
  try {
    const raw = db.prepare('SELECT value FROM app_state WHERE key = ?').get('teaching-rounds-demo-v1').value;
    return { raw, state: JSON.parse(raw), audit: db.prepare('SELECT * FROM app_audit ORDER BY id').all() };
  } finally { db.close(); }
}

function teachingMetrics(state) {
  const store = RoundStore.create({}, () => new Date('2026-11-18T12:00:00+08:00'));
  const tasks = state.tasks.filter(task => task.type === 'teaching' && task.deptId === 'medicine'
    && task.date >= '2026-11-01' && task.date <= '2026-11-30');
  return { total: tasks.length, done: tasks.filter(task => ['done', 'late'].includes(store.status(task, state))).length };
}

async function createUnscheduled(staff, patch = {}) {
  const response = await staff.call('POST', '/api/records', {
    type: 'teaching', date: '2026-11-17', teacherId: 'teacher-medicine-1',
    topic: '无排班补录查房', unscheduled: true, ...patch
  });
  assert.equal(response.status, 200, await response.clone().text());
  return response.json();
}

test('无排班时可直接新建教学查房，标记非查房日完成且不进入应查', async t => {
  const { admin, staff } = await setup(t);
  const state = await (await staff.call('GET', '/api/state?from=2026-10-01&to=2026-11-18')).json();
  const teachingDates = new Set(state.tasks.filter(task => task.type === 'teaching'
    && task.deptId === 'medicine' && task.active !== false).map(task => task.date));
  const free = [];
  for (let offset = 0; offset < 40 && free.length < 3; offset++) {
    const date = new Date(Date.UTC(2026, 10, 18) - offset * 86400000).toISOString().slice(0, 10);
    if (!teachingDates.has(date)) free.push(date);
  }
  assert.ok(free.length, '应能找到没有排班的教学查房日期');

  const blocked = await staff.call('POST', '/api/records', {
    type: 'teaching', date: free[0], teacherId: 'teacher-medicine-1', topic: '缺少无排班标记'
  });
  assert.equal(blocked.status, 409, '未标记无排班的记录不得绕过任务');
  const missing = await (await staff.call('POST', '/api/records', {
    type: 'teaching', date: free[0], teacherId: 'teacher-medicine-1', topic: '缺少无排班标记'
  })).json();
  assert.match(missing.error, /无排班新建/);

  const created = await staff.call('POST', '/api/records', {
    type: 'teaching', date: free[0], teacherId: 'teacher-medicine-1', topic: '无排班补录查房', unscheduled: true
  });
  assert.equal(created.status, 200);
  const record = await created.json();
  assert.equal(record.unscheduled, true);
  assert.equal(record.taskId, null);
  assert.equal(record.type, 'teaching');
  assert.equal(record.date, free[0]);

  const after = await (await staff.call('GET', '/api/state?from=2026-10-01&to=2026-11-18')).json();
  assert.ok(after.records.some(item => item.id === record.id && item.unscheduled === true), '记录应进入共享快照');
  const sameDateTask = after.tasks.filter(task => task.type === 'teaching' && task.deptId === 'medicine'
    && task.date === free[0] && task.active !== false);
  assert.equal(sameDateTask.length, 0, '无排班日期不应因为补录而产生排班任务');

  const scheduledDate = [...teachingDates][0];
  const rejected = await staff.call('POST', '/api/records', {
    type: 'teaching', date: scheduledDate, teacherId: 'teacher-medicine-1', topic: '当天已有排班', unscheduled: true
  });
  assert.equal(rejected.status, 409, '当天已有排班时不允许无排班新建');
  assert.match((await rejected.json()).error, /已有本科室教学查房排班/);
});

test('无排班标记格式错误与跨科室上报被拒绝', async t => {
  const { admin, staff } = await setup(t);
  const wrongFlag = await staff.call('POST', '/api/records', {
    type: 'teaching', date: '2026-11-19', teacherId: 'teacher-medicine-1', topic: '非法标记', unscheduled: 'yes'
  });
  assert.equal(wrongFlag.status, 400, '无排班标记必须是布尔值');
  const otherDept = await staff.call('POST', '/api/records', {
    type: 'teaching', date: '2026-11-19', teacherId: 'teacher-surgery-1', topic: '跨科室教师', unscheduled: true
  });
  assert.equal(otherDept.status, 400, '必须选择本科室启用的带教教师');
  const disabled = await admin.call('POST', '/api/applications', { id: 'teaching', enabled: false });
  assert.equal(disabled.status, 200);
  const forbidden = await staff.call('POST', '/api/records', {
    type: 'teaching', date: '2026-11-19', teacherId: 'teacher-medicine-1', topic: '应用已停用', unscheduled: true
  });
  assert.equal(forbidden.status, 403, '教学应用停用后无排班新建同样被拒绝');
});

test('历史规则的任务尚未物化时，直接无排班上报仍拒绝且整体回滚', async t => {
  const { admin, staff, directory } = await setup(t);
  const rule = await admin.call('POST', '/api/rules', {
    type: 'teaching', deptId: 'medicine', weekday: 1, startDate: '2026-08-03'
  });
  assert.equal(rule.status, 200);
  const before = databaseSnapshot(directory);
  assert.equal(before.state.tasks.some(task => task.type === 'teaching' && task.deptId === 'medicine' && task.date === '2026-11-09'), false);
  const response = await staff.call('POST', '/api/records', {
    type: 'teaching', date: '2026-11-09', teacherId: 'teacher-medicine-1',
    topic: '不应被接受的无排班记录', unscheduled: true, requestId: 'unmaterialized-submit'
  });
  assert.equal(response.status, 409, await response.clone().text());
  assert.match((await response.json()).error, /已有本科室教学查房排班/);
  const after = databaseSnapshot(directory);
  assert.equal(after.raw, before.raw);
  assert.deepEqual(after.audit, before.audit);
  const loaded = await (await staff.call('GET', '/api/state?from=2026-11-09&to=2026-11-09')).json();
  assert.ok(loaded.tasks.some(task => task.type === 'teaching' && task.date === '2026-11-09'));
  assert.equal(loaded.records.length, 0);
});

test('无排班记录不能更正到已有排班日，原记录、任务计分和审计均保留', async t => {
  const { staff, directory } = await setup(t);
  const record = await createUnscheduled(staff);
  const before = databaseSnapshot(directory);
  const response = await staff.call('PATCH', '/api/records/' + record.id, {
    date: '2026-11-18', reason: '尝试改到排班日'
  });
  assert.equal(response.status, 409, await response.clone().text());
  const after = databaseSnapshot(directory);
  assert.equal(after.raw, before.raw);
  assert.deepEqual(after.audit, before.audit);
  assert.deepEqual(teachingMetrics(after.state), teachingMetrics(before.state));
  const unchanged = after.state.records.find(item => item.id === record.id);
  assert.equal(unchanged.date, '2026-11-17');
  assert.equal(unchanged.taskId, null);
  assert.equal(unchanged.unscheduled, true);
  assert.equal(unchanged.revisions, undefined);
});

test('更正日期同样检查未物化历史规则，失败不会留下生成任务或修改审计', async t => {
  const { admin, staff, directory } = await setup(t);
  const record = await createUnscheduled(staff);
  assert.equal((await admin.call('POST', '/api/rules', {
    type: 'teaching', deptId: 'medicine', weekday: 1, startDate: '2026-08-03'
  })).status, 200);
  const before = databaseSnapshot(directory);
  assert.equal(before.state.tasks.some(task => task.type === 'teaching' && task.deptId === 'medicine' && task.date === '2026-11-09'), false);
  const response = await staff.call('PATCH', '/api/records/' + record.id, {
    date: '2026-11-09', reason: '尝试改到尚未查询的排班日'
  });
  assert.equal(response.status, 409, await response.clone().text());
  const after = databaseSnapshot(directory);
  assert.equal(after.raw, before.raw);
  assert.deepEqual(after.audit, before.audit);
});

test('合法换到无排班日时保留身份归属和提交时间，也保留同期新生成任务', async t => {
  const { admin, staff, directory } = await setup(t);
  const record = await createUnscheduled(staff);
  assert.equal((await admin.call('POST', '/api/rules', {
    type: 'teaching', deptId: 'surgery', weekday: 1, startDate: '2026-08-03'
  })).status, 200);
  const before = databaseSnapshot(directory);
  assert.equal(before.state.tasks.some(task => task.type === 'teaching' && task.deptId === 'surgery' && task.date === '2026-11-09'), false);
  const response = await staff.call('PATCH', '/api/records/' + record.id, {
    date: '2026-11-09', reason: '更正实际发生日期'
  });
  assert.equal(response.status, 200, await response.clone().text());
  const changed = await response.json();
  assert.equal(changed.id, record.id);
  assert.equal(changed.taskId, null);
  assert.equal(changed.unscheduled, true);
  assert.equal(changed.completion, record.completion);
  assert.equal(changed.submittedAt, record.submittedAt);
  assert.equal(changed.date, '2026-11-09');
  assert.equal(changed.revisions.length, 1);
  assert.equal(changed.revisions[0].previous.date, '2026-11-17');
  const after = databaseSnapshot(directory);
  assert.ok(after.state.tasks.some(task => task.type === 'teaching' && task.deptId === 'surgery' && task.date === '2026-11-09'),
    '保存更正不能用旧快照覆盖本次按规则生成的任务');
  assert.deepEqual(teachingMetrics(after.state), teachingMetrics(before.state));
  assert.equal(after.audit.length, before.audit.length + 1);
  assert.equal(after.audit.at(-1).action, 'record.update');
});

test('后补同日排班后，原无排班请求幂等且可更正主题，改日期仍严格校验', async t => {
  const { admin, staff, directory } = await setup(t);
  const record = await createUnscheduled(staff, { requestId: 'preserved-unscheduled-request' });
  assert.equal((await admin.call('POST', '/api/rules', {
    type: 'teaching', deptId: 'medicine', weekday: 2, startDate: '2026-11-17'
  })).status, 200);
  await staff.call('GET', '/api/state?from=2026-11-17&to=2026-11-17');
  const before = databaseSnapshot(directory);
  assert.ok(before.state.tasks.some(task => task.type === 'teaching' && task.deptId === 'medicine' && task.date === record.date));
  const retry = await createUnscheduled(staff, { requestId: 'preserved-unscheduled-request' });
  assert.equal(retry.id, record.id);
  assert.equal(retry.taskId, null);
  assert.equal(retry.unscheduled, true);
  assert.equal(databaseSnapshot(directory).state.records.length, 1);
  assert.deepEqual(databaseSnapshot(directory).audit, before.audit);

  const updated = await staff.call('PATCH', '/api/records/' + record.id, {
    topic: '补规则后的主题更正', date: record.date, reason: '只更正文案'
  });
  assert.equal(updated.status, 200, await updated.clone().text());
  const saved = await updated.json();
  assert.equal(saved.topic, '补规则后的主题更正');
  assert.equal(saved.taskId, null);
  assert.equal(saved.unscheduled, true);
  assert.equal(saved.submittedAt, record.submittedAt);
  const after = databaseSnapshot(directory);
  assert.deepEqual(teachingMetrics(after.state), teachingMetrics(before.state));
  assert.equal(teachingMetrics(after.state).done, 0, '无排班记录不能完成后补生成的计划任务');
  const invalid = await staff.call('PATCH', '/api/records/' + record.id, {
    date: '2026-11-18', reason: '改动日期必须重新检查排班'
  });
  assert.equal(invalid.status, 409);
  const rejected = databaseSnapshot(directory);
  assert.equal(rejected.raw, after.raw);
  assert.deepEqual(rejected.audit, after.audit);
});
