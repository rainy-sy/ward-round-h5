'use strict';

const assert = require('node:assert/strict');
const { mkdtemp, realpath, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { activityPlanProgress, create } = require('../demo/store');
const { startServer } = require('../server');

function client(server, username, password) {
  const baseUrl = 'http://127.0.0.1:' + server.address().port;
  let cookie;

  async function send(method, route, input) {
    const headers = {};
    if (cookie) headers.Cookie = cookie;
    if (input !== undefined) headers['Content-Type'] = 'application/json';
    return fetch(baseUrl + route, { method, headers, body: JSON.stringify(input), signal: AbortSignal.timeout(10000) });
  }

  return {
    send,
    async login() {
      const response = await send('POST', '/api/session', { username, password });
      assert.equal(response.status, 200);
      cookie = response.headers.get('set-cookie').split(';')[0];
    }
  };
}

async function value(request, status = 200) {
  const response = await request;
  const result = await response.json();
  assert.equal(response.status, status, JSON.stringify(result));
  return result;
}

test('临时任务按科室派发、代报去重并计入活动目标', async t => {
  const tempRoot = await realpath(tmpdir());
  const directory = await mkdtemp(path.join(tempRoot, 'ward-round-temporary-test-'));
  let server;
  t.after(async () => {
    if (server?.listening) {
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
    const resolved = await realpath(directory);
    if (path.dirname(resolved) === tempRoot && path.basename(resolved).startsWith('ward-round-temporary-test-')) {
      await rm(resolved, { recursive: true, force: true });
    }
  });
  let now = '2026-11-23T18:00:00+08:00';
  const clock = () => new Date(now);
  server = await startServer({ port: 0, dataDirectory: directory, clock });

  const admin = client(server, 'admin', 'local-admin-2026');
  const reporter = client(server, 'staff-medicine', 'local-medicine-2026');
  const other = client(server, 'staff-surgery', 'local-surgery-2026');
  await Promise.all([admin.login(), reporter.login(), other.login()]);
  await value(admin.send('POST', '/api/users', {
    username: 'acting-teacher', name: '张老师', role: 'staff', deptId: 'medicine', password: 'acting-teacher-test',
    applicationIds: ['teaching']
  }));
  const teacher = client(server, 'acting-teacher', 'acting-teacher-test');
  await teacher.login();
  const deptId = 'medicine';
  const activityTypeId = 'activity-default-2';
  const date = '2026-11-23';
  const taskFields = { deptId, activityTypeId, date, title: '病例讨论', note: '会后提交要点。' };
  await value(admin.send('POST', '/api/activity-plans', {
    deptId, activityTypeId, from: '2026-11-01', to: '2026-11-30', target: 2
  }));
  await value(reporter.send('POST', '/api/temporary-tasks', taskFields), 403);
  const task = await value(admin.send('POST', '/api/temporary-tasks', taskFields));
  const future = await value(admin.send('POST', '/api/temporary-tasks', { ...taskFields, date: '2026-12-08', title: '后续病例讨论' }));
  const report = {
    type: 'other', taskId: task.id, activityTypeId, date, teacherId: 'acting-teacher', topic: '病例讨论纪要',
    participants: '李老师、王老师', requestId: 'case-discussion-1', memo: { transcript: ' 录音原文 ', text: '纪要', status: 'draft' }
  };
  const scope = '/api/state?scoped=1&from=2026-11-23&to=2026-11-23';
  const localStatus = create({}, clock);
  const staffScope = await value(reporter.send('GET', scope));
  assert.equal(localStatus.status(staffScope.tasks.find(item => item.id === task.id), staffScope), 'due');
  assert.equal((await value(other.send('GET', scope))).tasks.some(item => item.id === task.id), false);
  assert.equal((await value(teacher.send('GET', scope))).tasks.some(item => item.id === task.id), false);
  assert.equal((await value(reporter.send('GET', scope + '&manageTemporary=1'))).tasks.some(item => item.id === future.id), false);
  assert.equal((await value(admin.send('GET', scope + '&manageTemporary=1'))).tasks.some(item => item.id === future.id), true);
  await value(admin.send('POST', '/api/activity-types', { id: activityTypeId, active: false }), 409);
  await value(other.send('POST', '/api/records', report), 403);
  await value(teacher.send('POST', '/api/records', report), 403);
  await value(reporter.send('POST', '/api/records', { ...report, activityTypeId: 'activity-default-1' }), 400);
  await value(reporter.send('POST', '/api/records', { ...report, date: '2026-11-22' }), 400);
  await value(reporter.send('POST', '/api/records', { ...report, taskId: future.id, date: future.date }), 400);

  const [record, retried] = await Promise.all([1, 2].map(() => value(reporter.send('POST', '/api/records', report))));
  assert.equal(record.id, retried.id);
  assert.equal(record.teacherId, 'acting-teacher');
  assert.equal(record.userId, 'staff-medicine');
  assert.equal(record.completion, 'done');
  assert.equal(record.memo.transcript, '录音原文');
  assert.equal(record.memo.status, 'draft');
  await value(reporter.send('POST', '/api/records', { ...report, requestId: 'independent-submit' }), 409);
  await value(reporter.send('PATCH', '/api/records/' + record.id, { reason: '核对日期', date: '2026-11-22' }), 400);
  await value(reporter.send('PATCH', '/api/records/' + record.id, { reason: '核对活动类型', activityTypeId: 'activity-default-1' }), 400);
  await value(admin.send('POST', '/api/temporary-tasks', { id: task.id, title: '不应改写' }), 409);
  await value(admin.send('POST', '/api/temporary-tasks', { id: task.id, cancel: true }), 409);

  const completed = await value(admin.send('GET', scope));
  assert.equal(completed.records.filter(item => item.taskId === task.id).length, 1);
  assert.equal(localStatus.status(task, completed), 'done');
  assert.equal(activityPlanProgress(completed.activityPlans, completed.records).completed, 1);
  const direct = await value(reporter.send('POST', '/api/records', { ...report, taskId: undefined, requestId: 'independent-activity' }));
  assert.equal(direct.taskId, null);
  const withDirect = await value(admin.send('GET', scope));
  assert.equal(activityPlanProgress(withDirect.activityPlans, withDirect.records).completed, 2);
  assert.equal(withDirect.records.filter(item => item.taskId === task.id).length, 1);

  const edited = await value(admin.send('POST', '/api/temporary-tasks', { id: future.id, date, title: '发现一项新讨论' }));
  assert.equal(edited.date, date);
  const cancelled = await value(admin.send('POST', '/api/temporary-tasks', { id: future.id, cancel: true }));
  assert.equal(localStatus.status(cancelled, withDirect), 'cancelled');
  assert.equal((await value(admin.send('POST', '/api/temporary-tasks', { id: future.id, cancel: true }))).cancelledAt, cancelled.cancelledAt);
  await value(reporter.send('POST', '/api/records', { ...report, taskId: future.id, requestId: 'cancelled-submit' }), 409);

  const late = await value(admin.send('POST', '/api/temporary-tasks', { ...taskFields, title: '补报场景' }));
  now = '2026-11-24T00:01:00+08:00';
  assert.equal(localStatus.status(late, withDirect), 'overdue');
  const lateRecord = await value(reporter.send('POST', '/api/records', { ...report, taskId: late.id, requestId: 'late-submit' }));
  assert.equal(lateRecord.completion, 'late');
  const details = await value(reporter.send('GET', '/api/state?scoped=1&from=2026-11-24&to=2026-11-24&recordId=' + lateRecord.id));
  assert.equal(details.tasks.find(item => item.id === late.id)?.source, 'temporary');
  assert.equal(localStatus.status(late, details), 'late');
});
