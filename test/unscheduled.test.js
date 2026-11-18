const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, realpathSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { startServer } = require('../server');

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
  return { admin, staff };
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
