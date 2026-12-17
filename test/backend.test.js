const assert = require('node:assert/strict');
const { mkdtemp, realpath, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { startServer } = require('../server');

const day = '2026-11-17';
const clock = () => new Date('2026-11-17T18:00:00+08:00');
const png = require('./support/png.cjs')();
const passwords = {
  admin: 'test-admin-only',
  'teacher3': 'test-pediatrics-only',
  'teacher2': 'test-surgery-only'
};

const stop = server => new Promise((resolve, reject) =>
  server.close(error => error ? reject(error) : resolve())
);

function client(server) {
  const baseUrl = 'http://127.0.0.1:' + server.address().port;
  let cookie;

  async function send(method, route, { json, bytes, headers = {} } = {}) {
    if (cookie) headers = { Cookie: cookie, ...headers };
    if (json !== undefined) headers = { 'Content-Type': 'application/json', ...headers };
    const response = await fetch(baseUrl + route, {
      method,
      headers,
      body: json === undefined ? bytes : JSON.stringify(json),
      signal: AbortSignal.timeout(10000)
    });
    const session = response.headers.get('set-cookie');
    if (session) cookie = session.split(';')[0];
    return response;
  }

  async function login(username) {
    const response = await send('POST', '/api/session', {
      json: { username, password: passwords[username] }
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
    assert.equal((await response.json()).user.id, username);
  }

  return { send, login };
}

test('教务排班、科室上报、统计数据共享及重启恢复', async t => {
  const tempRoot = await realpath(tmpdir());
  const directory = await mkdtemp(path.join(tempRoot, 'ward-round-api-test-'));
  let server = await startServer({ port: 0, dataDirectory: directory, passwords, clock });
  t.after(async () => {
    if (server.listening) await stop(server);
    const resolved = await realpath(directory);
    if (path.dirname(resolved) === tempRoot && path.basename(resolved).startsWith('ward-round-api-test-')) {
      await rm(resolved, { recursive: true, force: true });
    }
  });

  const admin = client(server);
  const staff = client(server);
  const other = client(server);
  const guest = client(server);
  assert.equal((await guest.send('GET', '/')).status, 200);
  assert.equal((await guest.send('GET', '/api/state')).status, 401);
  assert.equal((await guest.send('POST', '/api/session', {
    headers: { Origin: 'http://outside.test' },
    json: { username: 'admin', password: passwords.admin }
  })).status, 403);
  const wrong = await guest.send('POST', '/api/session', { json: { username: 'admin', password: 'wrong' } });
  assert.equal(wrong.status, 401);
  await admin.login('admin');
  assert.equal((await admin.send('POST','/api/upload-settings',{json:require('./support/materials')})).status,200);
  await staff.login('teacher3');
  await other.login('teacher2');

  const schedule = { type: 'teaching', deptId: 'pediatrics', dates: [day], repeat: 'once' };
  assert.equal((await staff.send('POST', '/api/calendar-rules', { json: schedule })).status, 403);
  assert.equal((await admin.send('POST', '/api/calendar-rules', { json: schedule })).status, 200);
  const staffSnapshot = await (await staff.send('GET', '/api/state')).json();
  assert.ok(staffSnapshot.tasks.every(task => task.deptId === 'pediatrics'));
  const task = staffSnapshot.tasks.find(item => item.type === 'teaching' && item.date === day);
  assert.ok(task);

  const upload = await staff.send('POST', '/api/attachments', {
    bytes: png, headers: { 'Content-Type': 'image/png', 'X-Filename': encodeURIComponent('附图.png'), 'X-Teacher-Id': 'teacher3' }
  });
  assert.equal(upload.status, 201);
  const attachment = await upload.json();
  const attachmentPath = '/api/attachments/' + attachment.id;
  const markedPng = Buffer.from(await (await staff.send('GET', attachmentPath)).arrayBuffer());
  assert.notDeepEqual(markedPng, png);
  assert.equal((await other.send('GET', attachmentPath)).status, 404);

  const report = {
    type: 'teaching',
    taskId: task.id,
    date: day,
    teacherId: 'teacher3',
    topic: '儿科查房联调记录', notes:'教师演示与讲解',
    requestId: 'pediatrics-2026-11-17',
    attachments: [{ id: attachment.id }]
  };
  const forged = await staff.send('POST', '/api/records', { json: { ...report, deptId: 'surgery' } });
  assert.equal(forged.status, 403);
  assert.equal((await other.send('POST', '/api/records', { json: report })).status, 403);
  const attempts = await Promise.all([staff, staff].map(c => c.send('POST', '/api/records', { json: report })));
  assert.deepEqual(attempts.map(response => response.status), [200, 200]);
  const [record, retry] = await Promise.all(attempts.map(response => response.json()));
  assert.equal(record.id, retry.id);
  assert.equal(record.userId, 'teacher3');
  assert.equal(record.completion, 'done');
  assert.equal((await staff.send('POST', '/api/records', {
    json: { ...report, requestId: 'independent-duplicate' }
  })).status, 409);
  assert.equal((await other.send('GET', attachmentPath)).status, 404);
  assert.equal((await staff.send('DELETE', attachmentPath)).status, 404);
  const partial = await admin.send('GET', attachmentPath, { headers: { Range: 'bytes=0-7' } });
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get('content-range'), 'bytes 0-7/' + attachment.size);
  assert.deepEqual(Buffer.from(await partial.arrayBuffer()), png.subarray(0, 8));

  const memo = await admin.send('PATCH', '/api/records/' + record.id + '/memo', {
    json: { transcript: '联调原文', text: '联调纪要', status: 'confirmed' }
  });
  assert.equal(memo.status, 200);
  assert.equal((await memo.json()).memo.updatedBy, 'admin');
  const state = await (await admin.send('GET', '/api/state')).json();
  assert.equal(state.records.filter(item => item.taskId === task.id).length, 1);
  const unrelated = await (await other.send('GET', '/api/state')).json();
  assert.ok(!unrelated.records.some(item => item.id === record.id));
  assert.equal((await staff.send('DELETE', '/api/session')).status, 204);
  assert.equal((await staff.send('GET', '/api/state')).status, 401);

  await stop(server);
  server = await startServer({ port: 0, dataDirectory: directory, passwords, clock });
  const restarted = client(server);
  await restarted.login('admin');
  const restored = await (await restarted.send('GET', '/api/state')).json();
  assert.equal(restored.records.find(item => item.id === record.id).memo.text, '联调纪要');
  const restoredMedia = await restarted.send('GET', attachmentPath);
  assert.equal(restoredMedia.status, 200);
  assert.deepEqual(Buffer.from(await restoredMedia.arrayBuffer()), markedPng);
});
