const assert = require('node:assert/strict');
const { mkdtemp, realpath, rm } = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const test = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { startServer, networkConfiguration } = require('../server');
const { createIntegrations } = require('../backend/integrations');
const zlib = require('node:zlib');

const passwords = {
  admin: 'server-test-admin',
  'teacher1': 'server-test-medicine',
  'teacher3': 'server-test-pediatrics',
  'teacher2': 'server-test-surgery'
};
function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function solidPng(size = 96) {
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y++) {
    const row = y * (size * 3 + 1);
    for (let x = 0; x < size; x++) {
      raw[row + 1 + x * 3] = 210;
      raw[row + 2 + x * 3] = 40;
      raw[row + 3 + x * 3] = 40;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}

const close = server => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));

function rawRequest(address, options) {
  return new Promise((resolve, reject) => {
    const request = http.request(address, options, incoming => {
      const chunks = [];
      incoming.on('data', chunk => chunks.push(chunk));
      incoming.once('error', reject);
      incoming.once('end', () => {
        const headers = new Headers();
        for (const [name, value] of Object.entries(incoming.headers)) {
          for (const entry of Array.isArray(value) ? value : [value]) {
            if (entry !== undefined) headers.append(name, entry);
          }
        }
        resolve(new Response(incoming.statusCode === 204 ? null : Buffer.concat(chunks), {
          status: incoming.statusCode, headers
        }));
      });
    });
    request.once('error', reject);
    request.setTimeout(10000, () => request.destroy(new Error('接口测试超时。')));
    request.end(options.body);
  });
}

function client(server, fixedHeaders = {}) {
  const root = 'http://127.0.0.1:' + server.address().port;
  let cookie;
  async function request(method, endpoint, body, headers = {}) {
    const options = {
      method,
      headers: {
        ...fixedHeaders,
        ...(cookie ? { Cookie: cookie } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...headers
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10000)
    };
    const response = fixedHeaders.Host ? await rawRequest(root + endpoint, options) : await fetch(root + endpoint, options);
    if (response.headers.get('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
    return response;
  }
  async function login(username, password = passwords[username]) {
    const response = await request('POST', '/api/session', { username, password });
    assert.equal(response.status, 200, await response.clone().text());
    return response;
  }
  async function material(teacherId){
    const upload=await rawRequest(root+'/api/attachments',{method:'POST',headers:{
      Cookie:cookie,'Content-Type':'image/png','X-Filename':'round.png','X-Teacher-Id':teacherId},body:solidPng()});
    assert.equal(upload.status,201,await upload.clone().text());
    return {notes:'带教总结',attachments:[{id:(await upload.json()).id}]};
  }
  return { request, login, material };
}

async function setup(t, options = {}) {
  const tempRoot = await realpath(os.tmpdir());
  const directory = await mkdtemp(path.join(tempRoot, 'ward-server-test-'));
  const server = await startServer({
    port: 0, dataDirectory: directory, passwords,
    clock: () => new Date('2026-11-18T12:00:00+08:00'),
    ...options
  });
  t.after(async () => {
    if (server.listening) await close(server);
    const resolved = await realpath(directory);
    if (path.dirname(resolved) === tempRoot && path.basename(resolved).startsWith('ward-server-test-')) {
      await rm(resolved, { recursive: true, force: true });
    }
  });
  return { server, directory };
}

test('手机入口配置保留可信 Host、Origin 和 HTTPS 会话属性', async t => {
  assert.throws(() => networkConfiguration({ host: '0.0.0.0' }), /PUBLIC_ORIGIN/);
  assert.throws(() => networkConfiguration({ host: '127.0.0.1', publicOrigin: 'https://ward.test/path' }), /完整/);
  assert.throws(() => networkConfiguration({ host: '0.0.0.0', publicOrigin: 'https://ward.test' }), /证书/);
  const { server } = await setup(t, { publicOrigin: 'https://ward.test' });
  const app = client(server, { Host: 'ward.test', Origin: 'https://ward.test' });
  const loggedIn = await app.login('admin');
  assert.match(loggedIn.headers.get('set-cookie'), /; Secure/);
  assert.equal((await app.request('POST', '/api/activity-types', { name: '测试查房' })).status, 201);
  assert.equal((await app.request('POST', '/api/activity-types', { name: '错误域' }, { Origin: 'https://untrusted.test' })).status, 403);
  assert.equal((await app.request('GET', '/', null, { Host: 'wrong.test' })).status, 403);
});

test('局域网模式按持久化密码准入，初始化默认密码仍被拒绝', async t => {
  const { directory } = await setup(t);
  const restarted = await startServer({
    port: 0, dataDirectory: directory,
    host: '0.0.0.0', publicOrigin: 'http://ward.test',
    passwords: { admin: '123456' }
  });
  await close(restarted);
  await assert.rejects(startServer({
    port: 0, dataDirectory: path.join(directory, 'fresh-defaults'),
    host: '0.0.0.0', publicOrigin: 'http://ward.test',
    passwords: { admin: '123456' }
  }), /默认密码/);
});

test('本地不再新建账号，管理员授权留痕，提交后原上报人与教务均不可改动记录',async t=>{
  const {server}=await setup(t);
  const admin=client(server),staff=client(server);
  await admin.login('admin'); await staff.login('teacher3');
  assert.equal((await admin.request('POST','/api/users',{name:'新教师'})).status,410);
  assert.equal((await staff.request('POST','/api/member-settings',{id:'teacher3',role:'admin'})).status,403);
  assert.equal((await admin.request('POST','/api/member-settings',{id:'admin',role:'staff'})).status,409);
  const body={type:'non-teaching',teacherId:'teacher3',date:'2026-11-18',topic:'原始主题',...await staff.material('teacher3')};
  const response=await staff.request('POST','/api/records',body);
  assert.equal(response.status,200,await response.clone().text());
  const url='/api/records/'+(await response.json()).id;
  for (const who of [admin,staff]){
    assert.equal((await who.request('PATCH',url,{topic:'修改',reason:'更正'})).status,409);
    assert.equal((await who.request('POST',url+'/void',{reason:'撤销'})).status,409);
    assert.equal((await who.request('DELETE',url)).status,409);
    assert.equal((await (await who.request('GET',url)).json()).topic,body.topic);
  }
  assert.equal((await admin.request('POST','/api/member-settings',{id:'teacher3',role:'admin'})).status,200);
  assert.equal((await staff.request('GET','/api/state')).status,401);
  await staff.login('teacher3');
  const state=await (await staff.request('GET','/api/state')).json();
  assert.ok(state.auditLogs.some(item=>item.action==='record.submit'));
  assert.ok(state.users.some(u=>u.id==='teacher3' && u.role==='admin'));
});

test('范围快照、分页和深链使用同一权限范围', async t => {
  const { server } = await setup(t);
  const admin = client(server);
  const staff = client(server);
  const other = client(server);
  await admin.login('admin');
  assert.equal((await admin.request('POST','/api/upload-settings',require('./support/materials'))).status,200);
  await staff.login('teacher3');
  await other.login('teacher2');
  const rule = await admin.request('POST', '/api/calendar-rules', {
    type:'teaching',deptId:'pediatrics',dates:['2026-11-18'],repeat:'once'
  });
  assert.equal(rule.status, 200);
  const items = [];
  for (const [date, topic] of [['2026-11-17', '昨日记录'], ['2026-11-18', '今日记录']]) {
    const result = await staff.request('POST', '/api/records', {
      type: 'non-teaching', date, teacherId: 'teacher3', topic, requestId: 'page-' + date,...await staff.material('teacher3')
    });
    assert.equal(result.status, 200);
    items.push(await result.json());
  }
  const narrow = await (await staff.request('GET', '/api/state?from=2026-11-18&to=2026-11-18&scoped=1')).json();
  assert.ok(narrow.tasks.every(task => task.startDate <= '2026-11-18' && task.endDate >= '2026-11-18'));
  assert.ok(narrow.records.every(record => record.date === '2026-11-18'));
  const explicit = await (await staff.request('GET', '/api/state?from=2026-11-18&to=2026-11-18&scoped=1&recordId=' + items[0].id)).json();
  assert.ok(explicit.records.some(record => record.id === items[0].id));
  const page = await (await staff.request('GET', '/api/records?page=2&pageSize=1')).json();
  assert.equal(page.total, 2);
  assert.equal(page.records.length, 1);
  assert.equal((await other.request('GET', '/api/records/' + items[0].id)).status, 404);
  assert.equal((await staff.request('GET', '/api/records?pageSize=500')).status, 400);
  assert.equal((await staff.request('GET', '/api/state?from=2026-99-99&to=2026-11-18&scoped=1')).status, 400);
});

test('持续错误登录得到限流提示', async t => {
  const { server } = await setup(t);
  const account = client(server);
  for (let index = 0; index < 15; index++) {
    assert.equal((await account.request('POST', '/api/session', { username: 'admin', password: 'wrong' })).status, 401);
  }
  const limited = await account.request('POST', '/api/session', { username: 'admin', password: 'wrong' });
  assert.equal(limited.status, 429);
});

test('手机专用入口仅接受允许的非默认账号', async t => {
  const { server } = await setup(t, {
    publicOrigin: 'https://ward.test',
    passwords: { admin: '123456', 'teacher3': passwords['teacher3'] },
    allowedUsers: ['teacher3']
  });
  const phone = client(server, { Host: 'ward.test', Origin: 'https://ward.test' });
  const rejected = await phone.request('POST', '/api/session', { username: 'admin', password: '123456' });
  assert.equal(rejected.status, 401);
  await phone.login('teacher3');
  const state = await (await phone.request('GET', '/api/state')).json();
  assert.ok(state.departments.every(department => department.id === 'pediatrics'));
  assert.equal((await phone.request('POST', '/api/activity-types', { name: '越权配置' })).status, 403);
});

test('集成状态公开可读，AI 总结在未配置模型时走本地规则', async t => {
  const { server } = await setup(t);
  const app = client(server);
  const status = await (await app.request('GET', '/api/integrations/status')).json();
  assert.equal(status.dingtalk.configured, false);
  assert.equal(status.summarize.mode, 'rule');
  assert.equal((await app.request('POST', '/api/integrations/summarize', { topic: '查房', transcript: '甲。' })).status, 401);
  await app.login('admin');
  const draft = await app.request('POST', '/api/integrations/summarize', { topic: '查房', transcript: '甲。乙。' });
  assert.equal(draft.status, 200);
  const body = await draft.json();
  assert.equal(body.source, 'rule');
  assert.match(body.text, /• 甲/);
});

test('钉钉绑定映射可用，未绑定身份被拒绝登录', async t => {
  let currentOpenId = 'open-unbound';
  const integrations = createIntegrations({
    env: {
      WARD_ROUND_DINGTALK_APP_KEY: 'k',
      WARD_ROUND_DINGTALK_APP_SECRET: 's',
      WARD_ROUND_DINGTALK_CORP_ID: 'c',
      WARD_ROUND_DINGTALK_REDIRECT_URI: 'https://ward.example.test/'
    },
    fetchImpl: async (url) => {
      if (url.includes('gettoken')) return new Response(JSON.stringify({ errcode: 0, access_token: 't' }));
      return new Response(JSON.stringify({ errcode: 0, openid: currentOpenId }));
    }
  });
  const { server } = await setup(t, { integrations });
  const admin = client(server);
  await admin.login('admin');

  const visitor = client(server);
  // 回调必须带上本次扫码下发的 state，否则视为伪造链接。
  assert.equal((await visitor.request('POST', '/api/integrations/dingtalk/login', { code: 'any' })).status, 400);
  const auth = await (await visitor.request('GET', '/api/integrations/dingtalk/auth-url?route=teaching')).json();
  assert.match(auth.url, /state=/);
  assert.equal((await visitor.request('POST', '/api/integrations/dingtalk/login',
    { code: 'any', state: 'a'.repeat(32) })).status, 400);
  assert.equal((await visitor.request('POST', '/api/integrations/dingtalk/login',
    { code: 'any', state: auth.state })).status, 403);

  assert.equal((await admin.request('POST', '/api/integrations/dingtalk/bindings', { openId: 'open-bound', userId: 'teacher1' })).status, 201);
  const list = await (await admin.request('GET', '/api/integrations/dingtalk/bindings')).json();
  assert.equal(list.bindings.length, 1);
  assert.equal(list.bindings[0].name, '李老师');

  currentOpenId = 'open-bound';
  const targetRoute = 'task?' + new URLSearchParams({ id: 'teaching:medicine:2026-11-17' });
  const second = await (await visitor.request('GET', '/api/integrations/dingtalk/auth-url?route=' + encodeURIComponent(targetRoute))).json();
  const granted = await visitor.request('POST', '/api/integrations/dingtalk/login', { code: 'any', state: second.state });
  assert.equal(granted.status, 200);
  assert.equal((await granted.json()).returnRoute, targetRoute);
  const me = await (await visitor.request('GET', '/api/session')).json();
  assert.equal(me.user.id, 'teacher1');

  assert.equal((await admin.request('DELETE', '/api/integrations/dingtalk/bindings/' + encodeURIComponent('open-bound'))).status, 200);
  const after = await (await admin.request('GET', '/api/integrations/dingtalk/bindings')).json();
  assert.equal(after.bindings.length, 0);
});

test('教务管理员可以代科室新建记录，跨科室仍被拒绝', async t => {
  const { server } = await setup(t);
  const admin = client(server);
  const staff = client(server);
  await admin.login('admin');
  assert.equal((await admin.request('POST','/api/upload-settings',require('./support/materials'))).status,200);
  await staff.login('teacher1');

  const missingDept = await admin.request('POST', '/api/records', {
    type: 'non-teaching', date: '2026-11-18', teacherId: 'teacher1',
    topic: '教务代报缺科室', requestId: 'admin-report-missing-dept'
  });
  assert.equal(missingDept.status, 400);

  const created = await admin.request('POST', '/api/records', {
    type: 'non-teaching', date: '2026-11-18', deptId: 'medicine', teacherId: 'teacher1',
    topic: '教务代科室上报', requestId: 'admin-report-ok',...await admin.material('teacher1')
  });
  assert.equal(created.status, 200);
  const record = await created.json();
  assert.equal(record.deptId, 'medicine');
  assert.equal(record.userId, 'admin');

  const wrongTeacher = await admin.request('POST', '/api/records', {
    type: 'non-teaching', date: '2026-11-18', deptId: 'medicine', teacherId: 'teacher2',
    topic: '跨科室教师', requestId: 'admin-report-cross-teacher'
  });
  assert.equal(wrongTeacher.status, 400);

  const staffCross = await staff.request('POST', '/api/records', {
    type: 'non-teaching', date: '2026-11-18', deptId: 'surgery', teacherId: 'teacher2',
    topic: '科室人员越权', requestId: 'staff-cross-dept'
  });
  assert.equal(staffCross.status, 403);
});

test('录音转写只接受已上传的音频附件', async t => {
  const png = solidPng();
  const wav = Buffer.from('524946462600000057415645666d74201000000001000100401f0000803e00000200100064617461020000000000', 'hex');
  let transcriptionCalls = 0;
  const { server } = await setup(t, {
    async transcribeWithTindamate({ audio, mimeType }) {
      transcriptionCalls++;
      assert.equal(mimeType, 'audio/wav');
      assert.deepEqual(Buffer.from(await audio.arrayBuffer()), wav);
      return { transcript: '听搭接口验收用文字', summary: '听搭接口验收用总结' };
    }
  });
  const root = 'http://127.0.0.1:' + server.address().port;
  const staff = client(server);
  const config = client(server);
  await config.login('admin');
  assert.equal((await config.request('POST','/api/upload-settings',require('./support/materials'))).status,200);
  const session = await staff.login('teacher1');
  const cookie = session.headers.get('set-cookie').split(';')[0];
  const state = await (await staff.request('GET', '/api/state')).json();
  const teacher = state.teachers.find(item => item.deptId === 'medicine' && item.active !== false);

  assert.equal((await fetch(root + '/api/integrations/transcribe', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ attachmentId: 'upload-x' })
  })).status, 401, '未登录不得调用转写');

  const uploaded = await rawRequest(root + '/api/attachments', {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'image/png', 'X-Filename': encodeURIComponent('查房现场.png'),
      'X-Teacher-Id': teacher.id },
    body: png
  });
  assert.equal(uploaded.status, 201, await uploaded.clone().text());
  const attachment = await uploaded.json();

  assert.equal((await staff.request('POST', '/api/integrations/transcribe', { attachmentId: attachment.id })).status, 400);
  assert.equal((await staff.request('POST', '/api/integrations/transcribe', { attachmentId: 'upload-missing' })).status, 404);
  const recordingUpload = await rawRequest(root + '/api/attachments', {
    method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'audio/wav', 'X-Filename': 'recording.wav' },
    body: wav
  });
  assert.equal(recordingUpload.status, 201);
  const recording = await recordingUpload.json();
  const submitted = await staff.request('POST', '/api/records', {
    type: 'non-teaching', teacherId: teacher.id, date: '2026-11-18', topic: '听搭接口验收',
    attachments: [{ id: recording.id },{id:attachment.id}], memo: { status: 'draft', transcript: '手工填写的原文' }
  });
  assert.equal(submitted.status, 200, await submitted.clone().text());
  const record = await submitted.json();
  const scoped = await staff.request('GET', '/api/state?scoped=1&recordId=' + encodeURIComponent(record.id));
  assert.equal((await scoped.json()).transcriptionConfigured, true);
  const transcription = await staff.request('POST', '/api/integrations/transcribe', { attachmentId: recording.id });
  assert.equal(transcription.status, 200);
  assert.deepEqual(await transcription.json(), {
    transcript: '听搭接口验收用文字', source: 'ai', summary: '听搭接口验收用总结'
  });

  const admin = client(server);
  await admin.login('admin');
  assert.equal((await admin.request('POST', '/api/applications', { id: 'non-teaching', enabled: false })).status, 200);
  assert.equal((await staff.request('POST', '/api/integrations/transcribe', { attachmentId: recording.id })).status, 404);
  assert.equal(transcriptionCalls, 1);
});

test('结束录音后可在提交前转写并生成指定框架，模型失败不丢转写原文', async t => {
  const wav = Buffer.from('524946462600000057415645666d74201000000001000100401f0000803e00000200100064617461020000000000', 'hex');
  const headings = ['病例汇报','诊断与分析','治疗方案','教学要点','小结'];
  let transcriptionCalls = 0;
  const integrations = createIntegrations({
    env: { WARD_ROUND_AI_SUMMARY_URL: 'https://summary.example.test/chat/completions' },
    async transcribeWithTindamate({ audio, mimeType }) {
      assert.equal(mimeType,'audio/wav');
      assert.deepEqual(Buffer.from(await audio.arrayBuffer()),wav);
      transcriptionCalls++;
      return '模拟教学讨论原文。';
    },
    async fetchImpl(_url, request) {
      const { messages } = JSON.parse(request.body);
      assert.match(messages[1].content, /模拟教学讨论原文/);
      if (!messages[0].content.includes('病例汇报')) return Response.json({}, { status:503 });
      return Response.json({ choices:[{ message:{ content:headings.map(heading=>heading+'：未提及').join('\n') } }] });
    }
  });
  const { server } = await setup(t, { integrations });
  const root = 'http://127.0.0.1:' + server.address().port;
  const staff = client(server);
  const signIn = await staff.login('teacher1');
  const cookie = signIn.headers.get('set-cookie').split(';')[0];
  const preview = (type, body, authenticated = true) => rawRequest(root+'/api/integrations/recording-preview?type='+type, {
    method:'POST', headers:{ 'Content-Type':'audio/wav', ...(authenticated ? { Cookie:cookie } : {}) }, body
  });
  assert.equal((await preview('non-teaching',wav,false)).status,401);
  assert.equal((await preview('non-teaching',Buffer.from('not an audio file'))).status,415);
  const before = await (await staff.request('GET','/api/state')).json();
  const success = await preview('non-teaching',wav);
  assert.equal(success.status,200,await success.clone().text());
  assert.deepEqual(await success.json(), { transcript:'模拟教学讨论原文。',
    summary:headings.map(heading=>heading+'：未提及').join('\n\n'),summaryStatus:'completed' });
  const failure = await preview('other',wav);
  assert.equal(failure.status,200,await failure.clone().text());
  assert.deepEqual(await failure.json(),{ transcript:'模拟教学讨论原文。',summaryStatus:'failed' });
  const after = await (await staff.request('GET','/api/state')).json();
  assert.deepEqual(after.records,before.records);
  assert.equal(transcriptionCalls,2);
});

test('保存成功后后台转写，失败保留录音，优先保留手工原文，并在服务重启后继续', async t => {
  const wav = Buffer.from('524946462600000057415645666d74201000000001000100401f0000803e00000200100064617461020000000000', 'hex');
  const pending = [];
  const summaryCalls = [];
  const otherSummary = '主题与目标：熟悉讨论流程。\n内容提纲：汇报与点评。\n重难点：证据来源。\n参与情况：小组讨论。\n效果小结：收集问题。';
  const options = {
    clock: () => new Date('2026-11-18T12:00:00+08:00'),
    async transcribeWithTindamate({ audio, mimeType }) {
      assert.equal(mimeType, 'audio/wav');
      assert.deepEqual(Buffer.from(await audio.arrayBuffer()), wav);
      const result = Promise.withResolvers();
      pending.push(result);
      return result.promise;
    }
  };
  options.integrations = createIntegrations({
    env: { WARD_ROUND_AI_SUMMARY_URL: 'https://summary.example.test/chat/completions' },
    transcribeWithTindamate: options.transcribeWithTindamate,
    async fetchImpl(url, request) {
      const { messages } = JSON.parse(request.body);
      summaryCalls.push(messages);
      return messages[0].content.includes('教学活动总结')
        ? Response.json({ choices: [{ message: { content: otherSummary } }] })
        : Response.json({ error: { message: '总结暂不可用' } }, { status: 503 });
    }
  });
  const { server, directory } = await setup(t, options);
  const root = 'http://127.0.0.1:' + server.address().port;
  const staff = client(server);
  const config = client(server);
  await config.login('admin');
  assert.equal((await config.request('POST','/api/upload-settings',require('./support/materials'))).status,200);
  const session = await staff.login('teacher1');
  const cookie = session.headers.get('set-cookie').split(';')[0];
  const state = await (await staff.request('GET', '/api/state')).json();
  const teacher = state.teachers.find(item => item.deptId === 'medicine' && item.active !== false);

  async function waitFor(check) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const value = await check();
      if (value) return value;
      await delay(20);
    }
    assert.fail('未等到预期的转写状态');
  }
  async function submitRecording(requestId, count = 1, type = 'non-teaching') {
    const audio = [];
    for (let n = 0; n < count; n++) {
      const upload = await rawRequest(root + '/api/attachments', {
        method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'audio/wav', 'X-Filename': `recording-${n}.wav` }, body: wav
      });
      assert.equal(upload.status, 201);
      audio.push(await upload.json());
    }
    const attachment = audio[0];
    const materials = await staff.material(teacher.id);
    const input = { requestId, type, teacherId: teacher.id, date: '2026-11-18',
      ...(type === 'other' ? { activityTypeId: state.activityTypes.find(item => item.active !== false).id, notes: materials.notes } : {}),
      topic: '后台转写验收 ' + requestId, attachments: [...audio.map(({ id }) => ({ id })), ...materials.attachments] };
    const response = await staff.request('POST', '/api/records', input);
    assert.equal(response.status, 200, await response.clone().text());
    const record = await response.json();
    assert.deepEqual(record.transcription, { status: 'queued', attachmentId: attachment.id,
      ...(count > 1 ? { attachmentIds: audio.map(({ id }) => id) } : {}) });
    assert.equal(record.memo, null);
    return { record, attachment, input };
  }
  function waitForStatus(actor, id, status) {
    return waitFor(async () => {
      const response = await actor.request('GET', '/api/records/' + id);
      assert.equal(response.status, 200);
      const record = await response.json();
      return record.transcription?.status === status && record;
    });
  }

  const first = await submitRecording('background-transcription-success');
  await waitFor(() => pending[0]);
  await waitForStatus(staff, first.record.id, 'queued');
  const replay = await staff.request('POST', '/api/records', first.input);
  assert.equal((await replay.json()).id, first.record.id);
  pending[0].resolve({ transcript: '自动转写的原文',
    summary: '## 1. **病例汇报**：病例资料。\n诊断与分析：讨论依据。\n治疗方案：未提及。\n教学要点：整理资料。\n小结：记录问题。' });
  const completed = await waitForStatus(staff, first.record.id, 'completed');
  assert.equal(completed.memo.transcript, '自动转写的原文');
  assert.equal(completed.memo.status, 'draft');
  assert.equal(completed.transcription.summaryStatus, 'completed');
  assert.match(completed.memo.text, /^病例汇报：病例资料。/);
  assert.equal(summaryCalls.length, 0, '已按框架生成的上游总结应直接使用');
  assert.equal(pending.length, 1);

  const second = await submitRecording('background-transcription-failure');
  await waitFor(() => pending[1]);
  pending[1].reject(new Error('提供商暂不可用'));
  const failed = await waitForStatus(staff, second.record.id, 'failed');
  assert.equal(failed.memo, null);
  const playback = await staff.request('GET', '/api/attachments/' + second.attachment.id);
  assert.equal(playback.status, 200);
  assert.deepEqual(Buffer.from(await playback.arrayBuffer()), wav);

  const third = await submitRecording('background-transcription-manual');
  await waitFor(() => pending[2]);
  const manual = await staff.request('PATCH', '/api/records/' + third.record.id + '/memo',
    { transcript: '教师手工填写的原文', text: '手工纪要', status: 'confirmed' });
  assert.equal(manual.status, 200, await manual.clone().text());
  pending[2].resolve('迟到的自动转写文字');
  const preserved = await waitForStatus(staff, third.record.id, 'skipped');
  assert.equal(preserved.memo.transcript, '教师手工填写的原文');
  assert.equal(preserved.memo.status, 'confirmed');

  const combined = await submitRecording('background-transcription-combined', 2, 'other');
  await waitFor(() => pending[3]);
  pending[3].resolve('第一段介绍目标');
  await waitFor(() => pending[4]);
  pending[4].resolve('第二段讨论效果');
  const structured = await waitForStatus(staff, combined.record.id, 'completed');
  assert.equal(structured.transcription.summaryStatus, 'completed');
  assert.equal(structured.participants, '');
  assert.match(structured.memo.transcript, /第一段介绍目标[\s\S]+第二段讨论效果/);
  assert.equal(structured.memo.text, otherSummary.replaceAll('\n', '\n\n'));
  const combinedCalls = summaryCalls.filter(messages => messages[1].content.includes('background-transcription-combined'));
  assert.equal(combinedCalls.length, 1);
  assert.match(combinedCalls[0][1].content, /第一段介绍目标[\s\S]+第二段讨论效果/);

  const fourth = await submitRecording('background-transcription-restart');
  await waitFor(() => pending[5]);
  await close(server);
  pending[5].resolve('关闭前未保存的转写结果');
  const restarted = await startServer({ ...options, port: 0, dataDirectory: directory, passwords });
  try {
    const reopened = client(restarted);
    await reopened.login('teacher1');
    await waitFor(() => pending[6]);
    pending[6].resolve('重启后自动保存的原文');
    const resumed = await waitForStatus(reopened, fourth.record.id, 'completed');
    assert.equal(resumed.memo.transcript, '重启后自动保存的原文');
    assert.equal(resumed.transcription.summaryStatus, 'failed');
    assert.equal(resumed.memo.text, '');
  } finally {
    await close(restarted);
  }
});
