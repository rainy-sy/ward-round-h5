const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, realpathSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const { startServer } = require('../server');
const RoundStore = require('../web/store');

async function setup(t) {
  const root = realpathSync(os.tmpdir());
  const directory = mkdtempSync(path.join(root, 'ward-unscheduled-'));
  const passwords = { admin: 'unscheduled-admin', 'teacher1': 'unscheduled-staff' };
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
    return { call, async image(teacherId){
      const upload=await fetch('http://127.0.0.1:'+server.address().port+'/api/attachments',{method:'POST',
        headers:{Cookie:cookie,'Content-Type':'image/png','X-Filename':'ward.png','X-Teacher-Id':teacherId},
        body:require('./support/png.cjs')()});
      assert.equal(upload.status,201); return {id:(await upload.json()).id};
    }, async login(id) { assert.equal((await call('POST', '/api/session', { username: id, password: passwords[id] })).status, 200); } };
  }
  const admin = client(), staff = client();
  await admin.login('admin'); await staff.login('teacher1');
  assert.equal((await admin.call('POST','/api/upload-settings',require('./support/materials'))).status,200);
  // Simulate a record imported from a database created before the schedule policy changed.
  staff.legacy = fields=>{
    const db=new DatabaseSync(path.join(directory,'ward-round.sqlite'));
    try{
      const snapshot=databaseSnapshot(directory).state;
      const record={id:'legacy-unscheduled',userId:'teacher1',type:'teaching',deptId:'medicine',teacherId:'teacher-medicine-1',
        date:'2026-11-17',topic:'无排班补录查房',unscheduled:true,taskId:null,attachments:[],notes:'',participants:'',completion:'done',
        submittedAt:'2026-11-18T00:30:00Z',...fields};
      snapshot.records.push(record);
      db.prepare('UPDATE app_state SET value=? WHERE key=?').run(JSON.stringify(snapshot),'teaching-rounds-demo-v1');
      return record;
    }finally{db.close();}
  };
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


test('无排班查房走非教学日入口，不产生任务', async t => {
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
  assert.match(missing.error, /非教学日查房/);

  const created = await staff.call('POST', '/api/records', {
    type:'non-teaching',date:free[0],teacherId:'teacher-medicine-1',topic:'无排班补录查房',notes:'现场观察',attachments:[await staff.image('teacher-medicine-1')]
  });
  assert.equal(created.status, 200);
  const record = await created.json();
  assert.equal(record.unscheduled,undefined);
  assert.equal(record.taskId, null);
  assert.equal(record.type,'non-teaching');
  assert.notEqual(record.date, free[0], '上报日期不能由传入的日期决定');
  assert.equal(record.date, '2026-11-18');
  assert.equal(record.date, RoundStore.today(Date.parse(record.submittedAt)));

  const after = await (await staff.call('GET', '/api/state?from=2026-10-01&to=2026-11-18')).json();
  assert.ok(after.records.some(item => item.id === record.id && item.type==='non-teaching'), '记录应进入共享快照');
  const sameDateTask = after.tasks.filter(task => task.type === 'teaching' && task.deptId === 'medicine'
    && task.date === free[0] && task.active !== false);
  assert.equal(sameDateTask.length, 0, '无排班日期不应因为补录而产生排班任务');

  const scheduledDate = [...teachingDates][0];
  const rejected = await staff.call('POST', '/api/records', {
    type: 'teaching', date: scheduledDate, teacherId: 'teacher-medicine-1', topic: '当天已有排班', unscheduled: true
  });
  assert.equal(rejected.status, 409, '当天已有排班时不允许无排班新建');
  assert.match((await rejected.json()).error, /非教学日查房/);
});

test('无排班标记格式错误与跨科室上报被拒绝', async t => {
  const { admin, staff } = await setup(t);
  const wrongFlag = await staff.call('POST', '/api/records', {
    type: 'teaching', date: '2026-11-19', teacherId: 'teacher-medicine-1', topic: '非法标记', unscheduled: 'yes'
  });
  assert.equal(wrongFlag.status, 400, '无排班标记必须是布尔值');
  const otherDept = await staff.call('POST', '/api/records', {
    type: 'non-teaching', date: '2026-11-19', teacherId: 'teacher-surgery-1', topic: '跨科室教师', unscheduled: true
  });
  assert.equal(otherDept.status, 400, '必须选择本科室启用的带教教师');
  const disabled = await admin.call('POST', '/api/applications', { id: 'teaching', enabled: false });
  assert.equal(disabled.status, 200);
  const forbidden = await staff.call('POST', '/api/records', {
    type: 'teaching', date: '2026-11-19', teacherId: 'teacher-medicine-1', topic: '应用已停用', unscheduled: true
  });
  assert.equal(forbidden.status, 403, '教学应用停用后无排班新建同样被拒绝');
});

test('未指定任务的旧查房请求被拒绝且不写入数据库',async t=>{
  const {staff,directory}=await setup(t);
  const before=databaseSnapshot(directory);
  const response=await staff.call('POST','/api/records',{type:'teaching',date:'2026-11-09',
    teacherId:'teacher-medicine-1',topic:'试图无排班上报',unscheduled:true});
  assert.equal(response.status,409);
  assert.match((await response.json()).error,/非教学日查房/);
  const after=databaseSnapshot(directory);
  assert.equal(after.raw,before.raw);
  assert.deepEqual(after.audit,before.audit);
});

test('无排班记录不能更正到已有排班日，原记录、任务计分和审计均保留', async t => {
  const { staff, directory } = await setup(t);
  const record = staff.legacy({});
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

test('旧记录申请更改日期被拒绝，且不会生成历史排班',async t=>{
  const {staff,directory}=await setup(t);
  const record=staff.legacy({});
  const before=databaseSnapshot(directory);
  assert.equal((await staff.call('PATCH','/api/records/'+record.id,{date:'2026-02-01',reason:'尝试改期'})).status,409);
  const after=databaseSnapshot(directory);
  assert.equal(after.raw,before.raw);
  assert.deepEqual(after.audit,before.audit);
});

test('无需迁移或更改旧无排班记录也可以查看原详情',async t=>{
  const {staff}=await setup(t);
  const record=staff.legacy({notes:'原始文字总结'});
  const response=await staff.call('GET','/api/records/'+record.id);
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{...record,teacherName:'张老师',reporterName:'李老师'});
});

test('同日的额外查房记录不会冲抵应查场次，补排不更改原记录',async t=>{
  const {admin,staff,directory}=await setup(t);
  const date='2026-11-18';
  const previous=staff.legacy({type:'non-teaching',date,topic:'额外开展的查房'});
  const response=await admin.call('POST','/api/calendar-rules',{type:'teaching',deptId:'medicine',
    dates:[date],repeat:'once',confirmDistinct:true});
  assert.equal(response.status,200,await response.clone().text());
  const result=await (await staff.call('GET','/api/state?from='+date+'&to='+date+'&statsType=teaching')).json();
  const row=result.ranking.find(r=>r.department.id==='medicine');
  assert.ok(row.total>=1);
  assert.equal(row.done,0);
  assert.deepEqual(databaseSnapshot(directory).state.records[0],previous);
});
