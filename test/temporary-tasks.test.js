'use strict';

const assert = require('node:assert/strict');
const { mkdtemp, realpath, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const test = require('node:test');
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
    async image(){
      const response=await fetch(baseUrl+'/api/attachments',{method:'POST',headers:{Cookie:cookie,'Content-Type':'image/png',
        'X-Teacher-Id':username,'X-Filename':'event.png'},body:require('./support/png.cjs')()});
      assert.equal(response.status,201,await response.clone().text());
      return {id:(await response.json()).id};
    },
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

test('其他教学活动从自主登记提交，重复请求幂等且科室隔离', async t => {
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
  const password = 'synthetic-test-password';
  const passwords = { admin: password, teacher1: password, teacher2: password };
  server = await startServer({ port: 0, dataDirectory: directory, clock, passwords });

  const admin = client(server, 'admin', password);
  const reporter = client(server, 'teacher1', password);
  const other = client(server, 'teacher2', password);
  await Promise.all([admin.login(), reporter.login(), other.login()]);
  const body={type:'other',deptId:'medicine',activityTypeId:'activity-default-2',date:'2026-11-23',
    teacherId:'teacher1',topic:'病例讨论纪要',participants:'参与人员',notes:'讨论要点',requestId:'case-1'};
  await value(admin.send('POST','/api/temporary-tasks',body),410);
  await value(admin.send('POST','/api/activity-plans',body),410);
  await value(reporter.send('POST','/api/temporary-tasks',body),403);
  await value(other.send('POST','/api/records',body),403);
  const refs=[await reporter.image()];
  await value(reporter.send('POST','/api/records',{...body,taskId:'retired-task',attachments:refs}),404);
  const record=await value(reporter.send('POST','/api/records',{...body,attachments:refs}));
  assert.equal(record.taskId,null);
  const repeated=await value(reporter.send('POST','/api/records',{...body,attachments:refs}));
  assert.equal(repeated.id,record.id);
  const state=await value(reporter.send('GET','/api/state'));
  assert.equal(state.records.filter(r=>r.type==='other').length,1);
  assert.ok(!state.tasks.some(t=>t.type==='other'));
  await value(other.send('GET','/api/records/'+record.id),404);
});
