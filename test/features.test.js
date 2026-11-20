const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, realpathSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createHash } = require('node:crypto');
const test = require('node:test');
const { startServer } = require('../server');
const png = require('./support/png.cjs');

function proxyRequest(url, { body, ...options }) {
  return new Promise((resolve, reject) => {
    const request = http.request(url, options, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.once('error', reject);
      response.once('end', () => resolve(new Response(response.statusCode === 204 ? null : Buffer.concat(chunks), {
        status: response.statusCode, headers: response.headers
      })));
    });
    request.once('error', reject);
    request.end(body);
  });
}

async function setup(t, options = {}) {
  const root = realpathSync(os.tmpdir());
  const directory = mkdtempSync(path.join(root, 'ward-features-'));
  const passwords = { admin: 'features-admin', 'staff-medicine': 'features-staff', 'staff-surgery': 'features-other', ...options.passwords };
  const server = await startServer({ port: 0, dataDirectory: directory, clock: () => new Date('2026-11-18T12:00:00+08:00'), ...options, passwords });
  const proxyHeaders = options.publicOrigin ? { Host: new URL(options.publicOrigin).host, Origin: options.publicOrigin } : {};
  const send = options.publicOrigin ? proxyRequest : fetch;
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    const resolved = realpathSync(directory);
    if (path.dirname(resolved) === root && path.basename(resolved).startsWith('ward-features-')) rmSync(resolved, { recursive: true, force: true });
  });
  function client() {
    let cookie = '';
    async function call(method, endpoint, body, binaryType) {
      const response = await send('http://127.0.0.1:' + server.address().port + endpoint, {
        method, headers: { ...proxyHeaders, ...(cookie ? { Cookie: cookie } : {}), ...(body !== undefined ? { 'Content-Type': binaryType || 'application/json' } : {}) },
        body: body === undefined ? undefined : binaryType ? body : JSON.stringify(body), signal: AbortSignal.timeout(15000)
      });
      if (response.headers.get('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
      return response;
    }
    return { call, async login(id, password = passwords[id]) {
      const response = await call('POST', '/api/session', { username: id, password });
      assert.equal(response.status, 200, await response.clone().text());
    } };
  }
  const admin = client(), staff = client(), other = client();
  await admin.login('admin');
  if (!options.allowedUsers || options.allowedUsers.includes('staff-medicine')) await staff.login('staff-medicine');
  if (!options.allowedUsers || options.allowedUsers.includes('staff-surgery')) await other.login('staff-surgery');
  return { admin, staff, other, client };
}

test('目录、计划、批量排班及应用配置通过真实接口持久化并约束权限', async t => {
  const { admin, staff } = await setup(t);
  assert.equal((await staff.call('POST', '/api/departments', { name: '未授权科室' })).status, 403);
  const department = await (await admin.call('POST', '/api/departments', { name: '内分泌科' })).json();
  assert.ok(department.id);
  const teacher = await (await admin.call('POST', '/api/teachers', { name: '新教师', deptId: department.id })).json();
  assert.equal(teacher.deptId, department.id);
  const activity = await (await admin.call('POST', '/api/activity-types', { name: '专项训练' })).json();
  const plan = { deptId: 'medicine', activityTypeId: activity.id, from: '2026-11-01', to: '2026-11-30', target: 3 };
  assert.equal((await admin.call('POST', '/api/activity-plans', plan)).status, 200);
  assert.equal((await admin.call('POST', '/api/activity-plans', { ...plan, from: '2026-11-30' })).status, 409);
  const batch = { type: 'teaching', deptIds: ['medicine', 'surgery'], weekdays: [1, 4], startDate: '2026-11-18' };
  const first = await (await admin.call('POST', '/api/rules/batch', batch)).json();
  assert.equal(first.rules.length + first.skipped.length, 4);
  const repeat = await (await admin.call('POST', '/api/rules/batch', batch)).json();
  assert.equal(repeat.rules.length, 0); assert.equal(repeat.skipped.length, 4);
  const before = await (await admin.call('GET', '/api/state')).json();
  assert.equal((await admin.call('POST', '/api/rules/batch', { ...batch, deptIds: [department.id, 'missing'] })).status, 400);
  const after = await (await admin.call('GET', '/api/state')).json();
  assert.equal(after.rules.length, before.rules.length, '批量失败必须整体回滚');
  assert.equal(after.activityPlans.length, 1);
  assert.equal((await admin.call('POST', '/api/applications', { id: 'other', enabled: false })).status, 200);
  const forbidden = await staff.call('POST', '/api/records', { type: 'other', date: '2026-11-18', teacherId: 'teacher-medicine-1', topic: '应被拒绝', activityTypeId: activity.id, participants: '张三' });
  assert.equal(forbidden.status, 403);
  const scoped = await (await staff.call('GET', '/api/state')).json();
  assert.ok(scoped.records.every(record => record.type !== 'other'));
  const staffUser = after.users.find(user => user.id === 'staff-medicine');
  assert.equal((await admin.call('POST', '/api/users', { ...staffUser, applicationIds: ['teaching'] })).status, 200);
  assert.equal((await (await staff.call('GET', '/api/session')).json()).user, null, '修改个人应用权限后旧会话应失效');
  await staff.login('staff-medicine');
  assert.equal((await staff.call('POST', '/api/records', { type: 'non-teaching', date: '2026-11-18', teacherId: 'teacher-medicine-1', topic: '无权使用此应用' })).status, 403);
  const namedUser = { username: 'constructor', name: '边界账号', deptId: 'medicine', role: 'staff', password: 'edge-account-2026', applicationIds: [] };
  assert.equal((await admin.call('POST', '/api/users', namedUser)).status, 200, '合法用户名不得命中对象继承属性');
  assert.equal((await staff.call('POST', '/api/session', { username: namedUser.username, password: namedUser.password })).status, 200);
  const noApps = await staff.call('GET', '/api/state');
  assert.equal(noApps.status, 200); assert.deepEqual((await noApps.json()).records, []);
  assert.equal((await staff.call('POST', '/api/uploads', {})).status, 403, '无应用权限不得上传材料');
  const inactive = await (await admin.call('POST', '/api/users', { username: 'inactive-user', name: '停用测试', deptId: department.id, role: 'staff', password: 'inactive-test-2026', active: false })).json();
  assert.equal((await admin.call('POST', '/api/departments', { id: department.id, active: false })).status, 200);
  assert.equal((await admin.call('POST', '/api/users', { ...inactive, active: true })).status, 400, '停用科室不能重新启用人员');
});

test('分片图片经服务端水印保存，导出与应用关闭后的附件权限一致', async t => {
  const { admin, staff, other } = await setup(t);
  const bytes = png();
  assert.equal((await staff.call('POST', '/api/attachments', bytes, 'image/png')).status, 400);
  const meta = { name: '现场.png', type: 'image/png', size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), teacherId: 'teacher-medicine-1' };
  const ticket = await (await staff.call('POST', '/api/uploads', meta)).json();
  assert.ok(ticket.id);
  assert.notEqual((await other.call('GET', '/api/uploads/' + ticket.id)).status, 200);
  assert.equal((await staff.call('PUT', '/api/uploads/' + ticket.id + '/parts/0', bytes, 'application/octet-stream')).status, 200);
  const completed = await staff.call('POST', '/api/uploads/' + ticket.id + '/complete', {});
  assert.equal(completed.status, 201, await completed.clone().text());
  const { attachment } = await completed.json();
  const retry = await (await staff.call('POST', '/api/uploads/' + ticket.id + '/complete', {})).json();
  assert.equal(retry.attachment.id, attachment.id);
  const recordResponse = await staff.call('POST', '/api/records', { type: 'non-teaching', date: '2026-11-18', teacherId: 'teacher-medicine-1', topic: '非排班记录', attachments: [{ id: attachment.id }] });
  assert.equal(recordResponse.status, 200, await recordResponse.clone().text());
  const record = await recordResponse.json();
  const print = await staff.call('GET', '/api/records/' + record.id + '/export');
  assert.equal(print.status, 200); assert.match(await print.text(), /非排班记录/);
  const archive = await staff.call('GET', '/api/records/' + record.id + '/archive');
  assert.equal(archive.status, 200); assert.equal(Buffer.from(await archive.arrayBuffer()).subarray(0, 2).toString(), 'PK');
  assert.equal((await other.call('GET', '/api/records/' + record.id + '/archive')).status, 404);
  assert.equal((await other.call('GET', '/api/records/' + record.id + '/export')).status, 404);
  const xlsx = await staff.call('GET', '/api/exports/records.xlsx?type=non-teaching&from=2026-11-01&to=2026-11-30');
  assert.equal(xlsx.status, 200); assert.equal(Buffer.from(await xlsx.arrayBuffer()).subarray(0, 2).toString(), 'PK');
  assert.equal((await admin.call('POST', '/api/applications', { id: 'non-teaching', enabled: false })).status, 200);
  assert.equal((await staff.call('GET', '/api/attachments/' + attachment.id)).status, 404);
  assert.equal((await staff.call('DELETE', '/api/attachments/' + attachment.id)).status, 404, '不可将不可见的已关联附件误判为可删草稿');
  assert.equal((await admin.call('GET', '/api/attachments/' + attachment.id)).status, 200);
});

test('管理员备份恢复真实接口使记录回到备份时点并撤销旧会话', async t => {
  const { admin, staff } = await setup(t);
  assert.equal((await staff.call('GET', '/api/backups')).status, 403);
  const created = await admin.call('POST', '/api/backups', {});
  assert.equal(created.status, 201, await created.clone().text());
  const backup = await created.json();
  const saved = await staff.call('POST', '/api/records', { type: 'non-teaching', date: '2026-11-18', teacherId: 'teacher-medicine-1', topic: '备份之后的记录' });
  const record = await saved.json(); assert.equal(saved.status, 200);
  assert.equal((await admin.call('POST', '/api/backups/' + backup.id + '/restore', { confirmation: '错误确认' })).status, 400);
  const restored = await admin.call('POST', '/api/backups/' + backup.id + '/restore', { confirmation: '恢复备份' });
  assert.equal(restored.status, 200, await restored.clone().text());
  assert.equal((await (await staff.call('GET', '/api/session')).json()).user, null);
  await admin.login('admin');
  assert.equal((await admin.call('GET', '/api/records/' + record.id)).status, 404);
  const listed = await (await admin.call('GET', '/api/backups')).json();
  assert.ok(listed.backups.length >= 2, '恢复前应保留安全备份');
  assert.equal((await admin.call('GET', '/api/backups/' + backup.id + '/download')).status, 200);
});

test('异机导入下载的备份，校验后独立确认恢复', async t => {
  const source = await setup(t);
  const target = await setup(t);
  const original = await source.staff.call('POST', '/api/records', {
    type: 'non-teaching', date: '2026-11-18', teacherId: 'teacher-medicine-1', topic: '异机恢复需要保留这条记录'
  });
  assert.equal(original.status, 200);
  const record = await original.json();
  const saved = await source.admin.call('POST', '/api/backups', {});
  assert.equal(saved.status, 201);
  const archive = await saved.json();
  const download = await source.admin.call('GET', '/api/backups/' + archive.id + '/download');
  assert.equal(download.status, 200);
  const bytes = Buffer.from(await download.arrayBuffer());
  const upload = (client, file) => client.call('POST', '/api/backups/import', file, 'application/gzip');
  assert.equal((await upload(target.staff, bytes)).status, 403);
  assert.equal((await upload(target.admin, Buffer.from('无法解压的文件'))).status, 400);
  const imported = await upload(target.admin, bytes);
  assert.equal(imported.status, 201, await imported.clone().text());
  assert.deepEqual(await imported.json(), archive);
  assert.equal((await upload(target.admin, bytes)).status, 409);
  assert.equal((await target.admin.call('GET', '/api/records/' + record.id)).status, 404, '导入文件不修改业务记录');
  const listed = await (await target.admin.call('GET', '/api/backups')).json();
  assert.ok(listed.backups.some(candidate => candidate.id === archive.id));
  const restored = await target.admin.call('POST', '/api/backups/' + archive.id + '/restore', { confirmation: '恢复备份' });
  assert.equal(restored.status, 200, await restored.clone().text());
  await target.admin.login('admin');
  assert.equal((await (await target.admin.call('GET', '/api/records/' + record.id)).json()).topic, '异机恢复需要保留这条记录');
});

test('备份恢复检查目标网络入口配置，拒绝带默认口令或无法管理的备份并保留旧会话', async t => {
  const source = await setup(t, { passwords: { 'staff-medicine': 'local-medicine-2026' } });
  const target = await setup(t, {
    publicOrigin: 'https://ward.example.test', allowedUsers: ['admin', 'staff-medicine'],
  });
  const transfer = async sourceAdmin => {
    const created = await sourceAdmin.call('POST', '/api/backups', {});
    assert.equal(created.status, 201);
    const { id } = await created.json();
    const download = await sourceAdmin.call('GET', '/api/backups/' + id + '/download');
    assert.equal(download.status, 200);
    const imported = await target.admin.call('POST', '/api/backups/import', Buffer.from(await download.arrayBuffer()), 'application/gzip');
    assert.equal(imported.status, 201);
    return target.admin.call('POST', '/api/backups/' + id + '/restore', { confirmation: '恢复备份' });
  };
  const weak = await transfer(source.admin);
  assert.equal(weak.status, 409);
  assert.match((await weak.json()).error, /演示默认密码/);
  const alternate = { username: 'backup-admin', role: 'admin', deptId: 'medicine', name: '源机教务', password: 'source-admin-unique' };
  assert.equal((await source.admin.call('POST', '/api/users', alternate)).status, 200);
  const replacement = source.client();
  await replacement.login(alternate.username, alternate.password);
  assert.equal((await replacement.call('POST', '/api/users', { id: 'admin', role: 'staff', deptId: 'medicine', name: '原教务' })).status, 200);
  const unavailable = await transfer(replacement);
  assert.equal(unavailable.status, 409);
  assert.match((await unavailable.json()).error, /访问名单没有可用的教务管理员/);
  assert.equal((await target.admin.call('GET', '/api/state')).status, 200);
  assert.equal((await (await target.admin.call('GET', '/api/session')).json()).user.role, 'admin');
  assert.equal((await (await target.staff.call('GET', '/api/session')).json()).user.id, 'staff-medicine');
});
