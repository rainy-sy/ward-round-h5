const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, realpathSync, readFileSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { startServer } = require('../server');
const { createReminders } = require('../backend/reminders');

async function setup(t) {
  const root = realpathSync(os.tmpdir());
  const directory = mkdtempSync(path.join(root, 'ward-reminders-'));
  const passwords = { admin: 'reminders-admin', 'teacher1': 'reminders-staff', 'teacher2': 'reminders-other' };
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
  await admin.login('admin'); await staff.login('teacher1');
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
  assert.equal((await admin.call('POST', '/api/reminders', { type: 'unknown', at: '09:00', offsetDays: 0 })).status, 400);
  const state = await (await admin.call('GET', '/api/state?from=2026-11-18&to=2026-11-18')).json();
  assert.equal(state.reminderRules.length, 1);
  assert.deepEqual(state.notificationJobs, []);
  const scoped = await (await staff.call('GET', '/api/state?from=2026-11-18&to=2026-11-18')).json();
  assert.equal(scoped.reminderRules, undefined, '科室人员不应拿到提醒配置');
});

test('其他活动单次派发及周期任务、非教学日周期任务按日期生成提醒，纯次数目标不生成', async t => {
  const { admin, staff } = await setup(t);
  const date = '2026-11-18';
  const deptId = 'medicine';
  const activityTypeId = 'activity-default-2';
  assert.equal((await admin.call('POST', '/api/activity-plans', {
    deptId, activityTypeId, from: '2026-11-01', to: '2026-11-30', target: 3
  })).status, 200);
  for (const [type, offsetDays] of [['other', -1], ['other', 0], ['non-teaching', 0]]) {
    assert.equal((await admin.call('POST', '/api/reminders', { type, deptId, at: '00:01', offsetDays })).status, 201);
  }
  assert.equal((await (await admin.call('POST', '/api/reminders/run', {})).json()).created, 0);

  for (const type of ['other', 'non-teaching']) {
    const response = await admin.call('POST', '/api/rules', {
      type, deptId, startDate: date, weekday: 3, frequency: 'weekly',
      ...(type === 'other' ? { activityTypeId } : {})
    });
    assert.equal(response.status, 200, await response.clone().text());
  }
  const dispatch = await admin.call('POST', '/api/temporary-tasks', {
    deptId, activityTypeId, date: '2026-11-19', title: '病例讨论'
  });
  assert.equal(dispatch.status, 200, await dispatch.clone().text());
  const temporary = await dispatch.json();
  assert.equal((await (await admin.call('POST', '/api/reminders/run', {})).json()).created, 3);

  const state = await (await admin.call('GET', '/api/state')).json();
  const todayTasks = state.tasks.filter(task => task.date === date && task.source === 'recurring' && task.deptId === deptId);
  assert.deepEqual(todayTasks.map(task => task.type).sort(), ['non-teaching', 'other']);
  assert.deepEqual(state.notificationJobs.map(job => job.taskId).sort(), [...todayTasks.map(task => task.id), temporary.id].sort());
  assert.ok(state.notificationJobs.every(job => job.userId === 'teacher1' && job.reminderDate === date));

  const report = await staff.call('POST', '/api/records', {
    taskId: todayTasks.find(task => task.type === 'other').id, type: 'other', activityTypeId,
    date, teacherId: 'teacher1', topic: '周期病例讨论', participants: '科室教学组'
  });
  assert.equal(report.status, 200, await report.clone().text());
  assert.equal((await admin.call('POST', '/api/temporary-tasks', { id: temporary.id, cancel: true })).status, 200);
  const checked = await (await admin.call('POST', '/api/reminders/run', {})).json();
  assert.equal(checked.created, 0);
  assert.equal(checked.cancelled, 2);
  assert.equal(checked.pending, 1);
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
    assert.equal(job.userId, 'teacher1', '只有任务本科室人员进入提醒队列');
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

function memoryReminders({ factory = createReminders, initialTime = '2026-11-18T09:00:00+08:00' } = {}) {
  let currentTime = Date.parse(initialTime);
  let inTransaction = false;
  let prepare;
  let auditFailure = false;
  let auditLogs = [];
  let state = {
    departments: [{ id: 'medicine', name: '内科', active: true }],
    users: [
      { id: 'admin', name: '教务', deptId: 'medicine', role: 'admin', active: true },
      { id: 'staff', name: '内科人员', deptId: 'medicine', role: 'staff', active: true }
    ],
    applications: [
      { id: 'teaching', enabled: true, allowedRoles: ['admin', 'staff'] },
      { id: 'bedside', enabled: true, allowedRoles: ['admin', 'staff'] }
    ],
    userApplications: {},
    tasks: [
      { id: 'teaching-task', type: 'teaching', deptId: 'medicine', date: '2026-11-18', week: '2026-11-16' },
      { id: 'bedside-task', type: 'bedside', deptId: 'medicine', date: '2026-11-20',
        week: '2026-11-16', startDate: '2026-11-16', endDate: '2026-11-22' }
    ],
    records: []
  };
  const admin = { id: 'admin' };
  const userFor = actor => {
    const user = state.users.find(item => item.id === actor?.id && item.active !== false);
    if (!user) throw Object.assign(new Error('请先登录。'), { status: 401 });
    return user;
  };
  const reminders = factory({
    clock: () => new Date(currentTime),
    read: () => structuredClone(state),
    write(next) {
      assert.equal(inTransaction, true, '提醒写入必须在管理员事务内');
      state = structuredClone(next);
    },
    userFor,
    adminWrite(actor, operation) {
      const before = structuredClone({ state, auditLogs });
      if (userFor(actor).role !== 'admin') throw Object.assign(new Error('需要管理员权限。'), { status: 403 });
      assert.equal(inTransaction, false, '不得嵌套事务');
      inTransaction = true;
      try { return operation(); } catch (error) {
        ({ state, auditLogs } = before);
        throw error;
      } finally {
        inTransaction = false;
      }
    },
    auditEntry(actor, action, entityType, id, before, after) {
      assert.equal(inTransaction, true);
      if (auditFailure) throw new Error('模拟审计失败');
      auditLogs.push(structuredClone({ actorId: actor.id, action, entityType, id, before, after }));
    },
    prepareTasks() {
      assert.equal(inTransaction, true, '任务生成必须复用提醒事务');
      if (prepare) prepare(state);
    }
  });
  return {
    admin, reminders,
    read: () => structuredClone(state),
    mutate: operation => operation(state),
    setTime: value => { currentTime = Date.parse(value); },
    prepare: operation => { prepare = operation; },
    failAudit: () => { auditFailure = true; }
  };
}

function teachingReminder(fixture, patch = {}) {
  return fixture.reminders.saveReminder(fixture.admin, {
    type: 'teaching', deptId: 'medicine', at: '09:00', offsetDays: 0, ...patch
  });
}

test('业务时钟固定时，真实日期改变不影响提醒触发和回执时间', () => {
  const NativeDate = Date;
  class OtherWallClock extends NativeDate {
    constructor(...args) {
      super(...(args.length ? args : ['2040-01-02T12:00:00+08:00']));
    }
    static now() { return NativeDate.parse('2040-01-02T12:00:00+08:00'); }
  }
  const sandbox = { module: { exports: {} }, require, Date: OtherWallClock };
  vm.runInNewContext(readFileSync(path.join(__dirname, '../backend/reminders.js'), 'utf8'), sandbox);
  const f = memoryReminders({
    factory: sandbox.module.exports.createReminders, initialTime: '2026-11-18T08:59:59.999+08:00'
  });
  teachingReminder(f);
  assert.equal(f.reminders.run(f.admin).created, 0);
  f.setTime('2026-11-18T09:00:00+08:00');
  const result = f.reminders.run(f.admin);
  assert.equal(result.created, 1);
  assert.equal(result.checkedAt, '2026-11-18T01:00:00.000Z');
  const job = f.read().notificationJobs[0];
  assert.equal(job.reminderDate, '2026-11-18');
  assert.equal(job.scheduledAt, '2026-11-18T01:00:00.000Z');
  assert.equal(f.reminders.run(f.admin).created, 0);
});

test('constructor及toString账号使用自身权限，空数组与无效映射均不授予提醒', () => {
  const f = memoryReminders();
  f.mutate(state => {
    state.users = [state.users[0], ...['constructor', 'toString', 'denied', 'malformed', 'wrong-app'].map(id => ({
      id, name: id, deptId: 'medicine', role: 'staff', active: true
    }))];
    state.userApplications = { denied: [], malformed: 'teaching', 'wrong-app': ['bedside'] };
  });
  teachingReminder(f);
  assert.equal(f.reminders.run(f.admin).created, 2);
  assert.deepEqual(f.read().notificationJobs.map(job => job.userId).sort(), ['constructor', 'toString']);
  f.mutate(state => {
    state.userApplications.constructor = [];
    state.userApplications.toString = ['teaching'];
  });
  const checked = f.reminders.run(f.admin);
  assert.equal(checked.created, 0);
  assert.equal(checked.cancelled, 1);
  const jobs = f.read().notificationJobs;
  assert.equal(jobs.find(job => job.userId === 'constructor').status, 'cancelled');
  assert.equal(jobs.find(job => job.userId === 'toString').status, 'pending');
  assert.ok(jobs.every(job => job.channelStatus === 'unconfigured'));
});

test('任务预生成在授权事务中先于读取执行，并随检查失败整体回滚', () => {
  const f = memoryReminders();
  f.mutate(state => { state.tasks = []; });
  teachingReminder(f);
  f.prepare(state => {
    if (!state.tasks.length) {
      state.tasks.push({ id: 'prepared-task', type: 'teaching', deptId: 'medicine', date: '2026-11-18' });
    }
  });
  assert.throws(() => f.reminders.run({ id: 'staff', role: 'admin' }), { status: 403 });
  assert.deepEqual(f.read().tasks, []);
  assert.equal(f.reminders.run(f.admin).created, 1);
  assert.equal(f.read().notificationJobs[0].taskId, 'prepared-task');
  assert.equal(f.reminders.run(f.admin).created, 0);
  const broken = memoryReminders();
  broken.mutate(state => { state.tasks = []; });
  teachingReminder(broken);
  const before = broken.read();
  broken.prepare(state => {
    state.tasks.push({ id: 'rollback-task', type: 'teaching', deptId: 'medicine', date: '2026-11-18' });
  });
  broken.failAudit();
  assert.throws(() => broken.reminders.run(broken.admin), /模拟审计失败/);
  assert.deepEqual(broken.read(), before);
});

test('同科室有权限的人员都收到待办提醒，一人完成后取消所有待发送提醒', () => {
  const f = memoryReminders();
  f.mutate(state => {
    state.users.push(
      { id: 'coworker', name: '同科室同事', deptId: 'medicine', role: 'staff', active: true },
      { id: 'other-dept', name: '其他科室', deptId: 'surgery', role: 'staff', active: true },
      { id: 'inactive', name: '停用人员', deptId: 'medicine', role: 'staff', active: false }
    );
    state.userApplications.coworker = ['teaching'];
  });
  teachingReminder(f);
  f.reminders.saveReminder(f.admin, {
    type: 'bedside', deptId: 'medicine', at: '09:00', offsetDays: 2
  });
  assert.equal(f.reminders.run(f.admin).created, 3);
  assert.deepEqual(f.read().notificationJobs.filter(job => job.type === 'teaching').map(job => job.userId).sort(), ['coworker', 'staff']);
  f.mutate(state => {
    state.records.push(
      { id: 'voided', type: 'teaching', taskId: 'teaching-task', deptId: 'medicine',
        completion: 'done', submittedAt: '2026-11-18T01:01:00Z', voidedAt: '2026-11-18T01:02:00Z' },
      { id: 'supplement', type: 'bedside', taskId: null, deptId: 'medicine', week: '2026-11-16',
        date: '2026-11-18', completion: 'done', submittedAt: '2026-11-18T01:01:00Z' }
    );
  });
  f.setTime('2026-11-18T09:03:00+08:00');
  assert.equal(f.reminders.run(f.admin).cancelled, 1);
  let jobs = f.read().notificationJobs;
  assert.equal(jobs.find(job => job.type === 'teaching').status, 'pending');
  assert.equal(jobs.find(job => job.type === 'bedside').status, 'cancelled');
  f.mutate(state => {
    state.records.push({ id: 'valid', type: 'teaching', taskId: 'teaching-task', deptId: 'medicine', userId: 'coworker',
      completion: 'done', submittedAt: '2026-11-18T01:04:00Z' });
  });
  f.setTime('2026-11-18T09:05:00+08:00');
  const completed = f.reminders.run(f.admin);
  assert.equal(completed.cancelled, 2);
  assert.equal(completed.created, 0);
  jobs = f.read().notificationJobs;
  assert.ok(jobs.every(job => job.status === 'cancelled'));
  assert.ok(jobs.every(job => job.channelStatus === 'unconfigured'));
});

test('停用规则立即取消队列，权限或应用关闭在下一次检查取消', () => {
  const f = memoryReminders();
  const first = teachingReminder(f);
  f.reminders.saveReminder(f.admin, {
    type: 'bedside', deptId: '', at: '09:00', offsetDays: 2
  });
  assert.equal(f.reminders.run(f.admin).created, 2);
  f.reminders.saveReminder(f.admin, { id: first.id, enabled: false });
  assert.equal(f.read().notificationJobs.find(job => job.ruleId === first.id).status, 'cancelled');
  f.mutate(state => { state.applications.find(item => item.id === 'bedside').allowedRoles = ['admin']; });
  assert.equal(f.reminders.run(f.admin).cancelled, 1);
  assert.equal(f.reminders.run(f.admin).created, 0);
});

test('同日重启及调整规则会生成一个新的待处理提醒，保留已取消历史', () => {
  const f = memoryReminders();
  const rule = teachingReminder(f);
  assert.equal(f.reminders.run(f.admin).created, 1);
  f.reminders.saveReminder(f.admin, { id: rule.id, enabled: false });
  assert.equal(f.reminders.run(f.admin).created, 0);
  f.reminders.saveReminder(f.admin, { id: rule.id, enabled: true });
  assert.equal(f.reminders.run(f.admin).created, 1);
  assert.equal(f.reminders.run(f.admin).created, 0);

  f.reminders.saveReminder(f.admin, { id: rule.id, at: '09:30' });
  assert.equal(f.reminders.run(f.admin).created, 0);
  f.setTime('2026-11-18T09:30:00+08:00');
  assert.equal(f.reminders.run(f.admin).created, 1);
  assert.equal(f.reminders.run(f.admin).created, 0);
  const jobs = f.read().notificationJobs;
  assert.equal(new Set(jobs.map(job => job.id)).size, 3);
  assert.deepEqual(jobs.map(job => job.status), ['cancelled', 'cancelled', 'pending']);
  assert.equal(jobs.at(-1).scheduledAt, '2026-11-18T01:30:00.000Z');
});

test('教学次日截止前仍可提醒，D加2零点取消且不再生成', () => {
  const f = memoryReminders({ initialTime: '2026-11-19T23:58:59.999+08:00' });
  teachingReminder(f, { at: '23:59', offsetDays: 1 });
  assert.equal(f.reminders.run(f.admin).created, 0);
  f.setTime('2026-11-19T23:59:00+08:00');
  assert.equal(f.reminders.run(f.admin).created, 1);
  f.setTime('2026-11-20T00:00:00+08:00');
  const result = f.reminders.run(f.admin);
  assert.equal(result.cancelled, 1);
  assert.equal(result.created, 0);
  assert.match(f.read().notificationJobs[0].reason, /期限已结束/);
});

test('床头周日23点59分可提醒，下周一零点取消且不再生成', () => {
  const f = memoryReminders({ initialTime: '2026-11-22T23:59:00+08:00' });
  f.reminders.saveReminder(f.admin, { type: 'bedside', deptId: '', at: '23:59', offsetDays: 6 });
  assert.equal(f.reminders.run(f.admin).created, 1);
  f.setTime('2026-11-23T00:00:00+08:00');
  const result = f.reminders.run(f.admin);
  assert.equal(result.cancelled, 1);
  assert.equal(result.created, 0);
  assert.equal(result.pending, 0);
});

test('跨北京时间午夜按提醒日期匹配，提前日和任务日分别生成一次', () => {
  const f = memoryReminders({ initialTime: '2026-11-18T23:58:59.999+08:00' });
  f.mutate(state => {
    state.tasks = [{ id: 'tomorrow', type: 'teaching', deptId: 'medicine', date: '2026-11-19' }];
  });
  teachingReminder(f, { at: '23:59', offsetDays: -1 });
  teachingReminder(f, { at: '00:00', offsetDays: 0 });
  assert.equal(f.reminders.run(f.admin).created, 0);
  f.setTime('2026-11-18T23:59:00+08:00');
  assert.equal(f.reminders.run(f.admin).created, 1);
  assert.equal(f.reminders.run(f.admin).created, 0);
  f.setTime('2026-11-19T00:00:00+08:00');
  assert.equal(f.reminders.run(f.admin).created, 1);
  assert.equal(f.reminders.run(f.admin).created, 0);
  const jobs = f.read().notificationJobs;
  assert.deepEqual(jobs.map(job => job.reminderDate).sort(), ['2026-11-18', '2026-11-19']);
  assert.equal(new Set(jobs.map(job => job.id)).size, 2);
  assert.ok(jobs.every(job => job.status === 'pending' && job.channelStatus === 'unconfigured'));
});

test('工作通知按钉钉员工 ID 投递，回执确认后标记已发送', async () => {
  const deliveries = [];
  const f = memoryReminders({
    factory: options => createReminders({ ...options, directoryFor: id => (id === 'staff' ? 'ding-staff' : '') })
  });
  teachingReminder(f, { at: '00:01', offsetDays: 0 });
  const created = f.reminders.run(f.admin).created;
  assert.equal(created, 1);

  const delivery = {
    configured: true,
    async send(job) { deliveries.push(job); return '9001'; },
    async result() { return { status: 'sent' }; }
  };
  const first = await f.reminders.deliver(f.admin, delivery);
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].recipient, 'ding-staff');
  assert.equal(first.channelStatus, 'configured');
  assert.equal(first.submitted, 1);
  let job = f.read().notificationJobs[0];
  assert.equal(job.status, 'submitted');
  assert.equal(job.channelStatus, 'processing');
  assert.equal(job.providerTaskId, '9001');
  assert.equal(job.reason, '钉钉已受理，等待发送结果。');

  f.setTime('2026-11-18T09:01:00+08:00');
  const second = await f.reminders.deliver(f.admin, delivery);
  assert.equal(second.sent, 1);
  job = f.read().notificationJobs[0];
  assert.equal(job.status, 'sent');
  assert.equal(job.reason, '钉钉回执确认已发送。');
});

test('未绑定钉钉员工 ID 时保留站内提醒，不发起投递', async () => {
  const f = memoryReminders({ factory: options => createReminders({ ...options, directoryFor: () => '' }) });
  teachingReminder(f, { at: '00:01', offsetDays: 0 });
  f.reminders.run(f.admin);
  let attempts = 0;
  const result = await f.reminders.deliver(f.admin, {
    configured: true,
    async send() { attempts++; return '9001'; },
    async result() { return { status: 'sent' }; }
  });
  assert.equal(attempts, 0);
  assert.equal(result.submitted, 0);
  const job = f.read().notificationJobs[0];
  assert.equal(job.status, 'pending');
  assert.equal(job.channelStatus, 'unbound');
  assert.match(job.reason, /尚未绑定钉钉员工 ID/);
});

test('钉钉投递失败时按尝试次数重试，用尽后标记失败', async () => {
  const f = memoryReminders({ factory: options => createReminders({ ...options, directoryFor: () => 'ding-staff' }) });
  teachingReminder(f, { at: '00:01', offsetDays: 0 });
  f.reminders.run(f.admin);
  let attempts = 0;
  const delivery = {
    configured: true,
    async send() { attempts++; throw Object.assign(new Error('钉钉接口退回请求'), { disposition: 'retry' }); },
    async result() { return { status: 'sent' }; }
  };
  let clock = Date.parse('2026-11-18T09:00:00+08:00');
  for (let round = 0; round < 3; round++) {
    clock += 10 * 60 * 1000;
    f.setTime(new Date(clock).toISOString());
    await f.reminders.deliver(f.admin, delivery);
  }
  assert.equal(attempts, 3);
  const job = f.read().notificationJobs[0];
  assert.equal(job.status, 'failed');
  assert.equal(job.channelStatus, 'failed');
  assert.match(job.reason, /钉钉接口退回请求/);
});
