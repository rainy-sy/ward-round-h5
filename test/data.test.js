'use strict';

const assert = require('node:assert/strict');
const { mkdtempSync, realpathSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createData } = require('../backend/data');
const RoundStore = require('../web/store');

const passwords = {
  admin: 'test-admin-data-only',
  'teacher1': 'test-medicine-data-only',
  'teacher2': 'test-surgery-data-only',
  'teacher3': 'test-pediatrics-data-only'
};

function fixture(t) {
  const tempRoot = realpathSync(tmpdir());
  const directory = mkdtempSync(path.join(tempRoot, 'ward-round-data-test-'));
  const databasePath = path.join(directory, 'test.sqlite');
  let now = new Date('2026-11-17T18:00:00+08:00');
  const clock = () => new Date(now);
  const clients = [];
  const open = (seedPasswords = passwords) => {
    const data = createData({ databasePath, passwords: seedPasswords, clock });
    clients.push(data);
    return data;
  };
  const close = (data) => {
    data.close();
    clients.splice(clients.indexOf(data), 1);
  };
  const data = open();
  const adminSession = data.login('admin', passwords.admin);
  data.saveUploadSettings(adminSession.user,require('./support/materials'));
  const staffSession = data.login('teacher1', passwords['teacher1']);
  const otherSession = data.login('teacher2', passwords['teacher2']);
  t.after(() => {
    clients.forEach((client) => client.close());
    const resolved = realpathSync(directory);
    if (path.dirname(resolved) === tempRoot && path.basename(resolved).startsWith('ward-round-data-test-')) {
      rmSync(resolved, { recursive: true, force: true });
    }
  });
  return {
    data, open, close, clock,
    admin: adminSession.user, staff: staffSession.user, other: otherSession.user,
    adminSession, staffSession,
    setTime: (iso) => { now = new Date(iso); }
  };
}

function teachingInput(data, staff, requestId = 'initial') {
  const snapshot = data.state(staff);
  const task = snapshot.tasks.find((item) => item.type === 'teaching' && item.date === '2026-11-17');
  return {
    type: 'teaching', taskId: task.id, date: task.date,
    teacherId: snapshot.teachers[0].id, topic: '原始教学主题', requestId
  };
}

test('按日排班跨周，周日的次日提交计入原场次，周一的排班仍待交',t=>{
  const {data,admin,staff,setTime}=fixture(t);
  const type='bedside',deptId='medicine';
  data.calendarRules(admin,{type,deptId,dates:['2026-11-22','2026-11-23'],repeat:'once'});
  setTime('2026-11-23T00:00:01+08:00');
  const shifts=data.state(staff).tasks.filter(t=>t.type===type&&['2026-11-22','2026-11-23'].includes(t.date));
  assert.equal(shifts.length,2);
  const r=data.submit(staff,{type,taskId:shifts[0].id,topic:'周日实训'});
  assert.equal(r.completion,'done');
  assert.equal(r.date,'2026-11-22');
  assert.equal(RoundStore.taskProgress(shifts[1],data.read()).completed,0);
});

test('同场活动默认只计一次，补充原记录或说明区别后另建', (t) => {
  const { data, staff } = fixture(t);
  const fields = { type: 'non-teaching', date: '2026-11-17', teacherId: 'teacher-medicine-1',
    topic: '同日病例讨论', requestId: 'same-event-a' };
  const first = data.submit(staff, fields);
  assert.throws(() => data.submit(staff, { ...fields, requestId: 'same-event-b' }),
    { code: 'POSSIBLE_DUPLICATE' });
  const merged = data.updateRecord(staff, first.id, { notes: '补充现场说明', reason: '同场活动合并补充' });
  assert.equal(merged.notes, '补充现场说明');
  assert.equal(data.read().records.filter(item => item.type === 'non-teaching').length, 1);
  const separate = data.submit(staff, { ...fields, requestId: 'same-event-c', confirmDistinct: true,
    distinctReason: '上午和下午分别进行了两场' });
  assert.equal(separate.distinctReason, '上午和下午分别进行了两场');
  assert.equal(data.read().records.filter(item => item.type === 'non-teaching').length, 2);
});

test('多人更正以记录版本防止覆盖较新内容', (t) => {
  const { data, staff } = fixture(t);
  const first = data.submit(staff, { type: 'non-teaching', date: '2026-11-17',
    teacherId: 'teacher-medicine-1', topic: '共同维护记录' });
  const updated = data.updateRecord(staff, first.id, { expectedRevision: 0,
    notes: '第一位老师的更正', reason: '补充说明' });
  assert.equal(updated.revisions.length, 1);
  assert.throws(() => data.updateRecord(staff, first.id, { expectedRevision: 0,
    notes: '另一位老师的旧页面内容', reason: '旧页面保存' }), { code: 'RECORD_VERSION_CHANGED' });
  assert.equal(data.read().records[0].notes, '第一位老师的更正');
  const current = data.updateRecord(staff, first.id, { expectedRevision: 1,
    notes: '核对后追加的内容', reason: '重新打开后补充' });
  assert.equal(current.notes, '核对后追加的内容');
});

test('本地演示更正会保存主题、教师和日期，并拒绝旧页面覆盖', () => {
  const entries = new Map();
  const storage = { getItem: key => entries.get(key) ?? null, setItem: (key, value) => entries.set(key, value) };
  const local = RoundStore.create(storage, () => new Date('2026-11-17T18:00:00+08:00'));
  storage.setItem('teaching-rounds-demo-v1',JSON.stringify({...local.read(),...require('./support/materials')}));
  const first = local.submit({ type: 'non-teaching', deptId: 'medicine', userId: 'teacher1',
    date: '2026-11-17', teacherId: 'teacher-medicine-1', topic:'本地演示原主题',notes:'要点',attachments:[{id:'img',type:'image/jpeg',size:128,name:'photo.jpg'}] });
  const changed = local.updateRecord(first.id, { expectedRevision: 0, topic: '本地演示新主题',
    teacherId: 'teacher-medicine-2', date: '2026-11-16', notes: '补充活动说明', reason: '核对更正',
    updatedBy: 'teacher1' });
  assert.equal(changed.topic, '本地演示新主题');
  assert.equal(changed.teacherName, '王老师');
  assert.equal(changed.date, '2026-11-16');
  assert.equal(changed.notes, '补充活动说明');
  assert.throws(() => local.updateRecord(first.id, { expectedRevision: 0,
    notes: '旧页面内容', reason: '旧页面保存' }), { code: 'RECORD_VERSION_CHANGED' });
});

test('同场补充录音后排队转写，已确认纪要不被覆盖', (t) => {
  const { data, staff } = fixture(t);
  const first = data.submit(staff, { type: 'non-teaching', date: '2026-11-17',
    teacherId: 'teacher-medicine-1', topic: '临床讨论录音补充' });
  const audio = { id: 'merge-audio', name: '录音.wav', type: 'audio/wav', size: 1024 };
  const resolve = refs => refs.map(() => audio);
  const merged = data.updateRecord(staff, first.id, { reason: '同场补充录音',
    appendAttachments: [{ id: audio.id }] }, resolve, { autoTranscribe: true });
  assert.deepEqual(merged.transcription, { status: 'queued', attachmentId: audio.id });
  assert.equal(data.read().records.length, 1);
  const nextAudio = { id: 'merge-audio-next', name: '追加片段.wav', type: 'audio/wav', size: 1024 };
  const appended = data.updateRecord(staff, first.id, { reason: '同场追加片段',
    appendAttachments: [{ id: nextAudio.id }] }, refs => refs.map(({ id }) => id === audio.id ? audio : nextAudio),
  { autoTranscribe: true });
  assert.deepEqual(appended.transcription.attachmentIds, [audio.id, nextAudio.id]);
  data.finishTranscription(merged, { transcript: '旧任务只处理第一段' });
  assert.equal(data.read().records[0].transcription.status, 'queued');
  data.updateMemo(staff, first.id, { status: 'confirmed', transcript: '已核对的原文', text: '纪要' });
  const secondAudio = { id: 'merge-audio-two', name: '第二段录音.wav', type: 'audio/wav', size: 1024 };
  const confirmed = data.updateRecord(staff, first.id, { reason: '追加第二段录音',
    appendAttachments: [{ id: secondAudio.id }] }, refs => refs.map(({ id }) =>
    id === audio.id ? audio : id === nextAudio.id ? nextAudio : secondAudio),
  { autoTranscribe: true });
  assert.equal(confirmed.transcription.attachmentId, audio.id);
  assert.equal(confirmed.memo.transcript, '已核对的原文');
});

test('排班规则结束日期包含当天，批量排班生成不超过结束日', (t) => {
  const { data, admin } = fixture(t);
  const { rules: [rule] } = data.saveRules(admin, { type: 'teaching', deptIds: ['medicine'], weekdays: [3],
    startDate: '2026-11-18', endDate: '2026-11-25', frequency: 'weekly' });
  const tasks = data.state(admin, '2026-11-17', '2026-12-09').tasks.filter(task => task.ruleId === rule.id);
  assert.deepEqual(tasks.map(task => task.date), ['2026-11-18', '2026-11-25']);
});

test('用户持久化、密码重置、停用和最后一位管理员保护', (t) => {
  const f = fixture(t);
  const { data, admin, staff, staffSession } = f;
  assert.throws(() => data.saveUser(staff, {}), { status: 403 });
  assert.throws(() => data.saveUser(admin, { ...admin, active: false }), { status: 409 });
  assert.throws(() => data.saveUser(admin, { ...admin, role: 'staff' }), { status: 409 });
  const user = data.saveUser(admin, {
    username: 'new-teacher', name: '新增带教人员', deptId: 'medicine', role: 'staff', password: 'new-person-password'
  });
  assert.equal(user.id, 'new-teacher');
  assert.throws(() => data.saveUser(admin, {
    username: user.id, name: '重名账号', deptId: 'medicine', role: 'staff', password: 'duplicate-password'
  }), { status: 409 });
  assert.throws(() => data.saveUser(admin, {
    username: 'bad account', name: '格式错误', deptId: 'medicine', role: 'staff', password: 'unused'
  }), { status: 400 });
  assert.equal(user.active, true);
  assert.equal(user.password, undefined);
  const newSession = data.login(user.id, 'new-person-password');
  assert.equal(newSession.user.name, user.name);
  const credentials = data.db.prepare('SELECT salt,password_hash FROM app_credentials WHERE user_id = ?').get(user.id);
  assert.equal(credentials.salt.length, 16);
  assert.equal(credentials.password_hash.length, 32);
  data.saveUser(admin, { ...staff, name: '李老师更名', password: 'reset-staff-password' });
  assert.equal(data.authenticate(staffSession.token), null);
  assert.equal(data.login(staff.id, passwords[staff.id]), null);
  assert.ok(data.login(staff.id, 'reset-staff-password'));
  data.saveUser(admin, { ...user, active: false });
  assert.equal(data.authenticate(newSession.token), null);
  assert.equal(data.login(user.id, 'new-person-password'), null);
  const adminToken = f.adminSession.token;
  f.close(data);
  const restarted = f.open({ ...passwords, [staff.id]: 'different-seed-password' });
  assert.equal(restarted.authenticate(adminToken).id, admin.id);
  assert.ok(restarted.login(staff.id, 'reset-staff-password'));
  assert.equal(restarted.login(staff.id, 'different-seed-password'), null);
  assert.equal(restarted.state(admin).users.find((item) => item.id === user.id).active, false);
  const logs = JSON.stringify(restarted.audit(admin));
  assert.ok(!logs.includes('new-person-password'));
  assert.ok(!logs.includes('reset-staff-password'));
  assert.ok(!logs.includes('password_hash'));
});

test('带教教师名录由账号派生，账号增删改自动同步', (t) => {
  const f = fixture(t);
  const { data, admin, staff } = f;
  const inTeachers = (id) => data.read().teachers.find((item) => item.id === id);

  // 管理员不进入带教教师名录，科室人员进入
  assert.equal(inTeachers(admin.id), undefined);
  assert.equal(inTeachers(staff.id)?.name, staff.name);

  // 新增 staff 账号自动成为带教教师
  const created = data.saveUser(admin, {
    username: 'teacher-new', name: '新带教老师', deptId: 'surgery', role: 'staff', password: 'teacher-new-pass'
  });
  assert.equal(inTeachers(created.id)?.name, '新带教老师');
  assert.equal(inTeachers(created.id)?.deptId, 'surgery');

  // 改名与调科同步到名录
  data.saveUser(admin, { ...created, name: '新带教老师（改名）', deptId: 'medicine' });
  assert.equal(inTeachers(created.id)?.name, '新带教老师（改名）');
  assert.equal(inTeachers(created.id)?.deptId, 'medicine');

  // 停用账号后仍在名录中（供历史记录显示），但标记为停用、不再可选
  data.saveUser(admin, { ...created, active: false });
  assert.equal(inTeachers(created.id)?.active, false);

  // 重启后派生关系仍然成立
  f.close(data);
  const restarted = f.open();
  assert.equal(restarted.read().teachers.find((item) => item.id === created.id)?.active, false);
});

test('科室人员可代报，带教资格单独维护并在重启后保留', (t) => {
  const f = fixture(t);
  const { data, admin, staff } = f;
  const student = data.saveUser(admin, { username: 'student-1', name: '实习生', deptId: staff.deptId,
    role: 'staff', password: 'student-test', canTeach: false });
  const fields = { type: 'non-teaching', date: '2026-11-17', topic: '科室代报', teacherId: staff.id };
  assert.equal(data.submit(student, fields).userId, student.id);
  assert.throws(() => data.submit(student, { ...fields, teacherId: student.id }), /有效|启用的带教教师/);
  data.saveUser(admin, { ...student, canTeach: true });
  const record = data.submit(student, { ...fields, teacherId: student.id });
  data.saveUser(admin, { ...student, canTeach: false });
  assert.equal(data.read().records.find(item => item.id === record.id).teacherName, '实习生');
  f.close(data);
  const reopened = f.open();
  assert.equal(reopened.read().users.find(item => item.id === student.id).canTeach, false);
  assert.equal(reopened.read().teachers.some(item => item.id === student.id && item.active !== false), false);
});

test('调科改名及升任管理员保留历史教师，原科室仍能筛选和更正', (t) => {
  const { data, admin, staff } = fixture(t);
  const teacher = data.saveUser(admin, { username: 'teacher-history', name: '原带教姓名', deptId: staff.deptId,
    role: 'staff', password: 'test-history-teacher' });
  const saved = data.submit(staff, { type: 'non-teaching', date: '2026-11-17', topic: '历史记录', teacherId: teacher.id });
  assert.equal(saved.teacherName, teacher.name);
  data.saveUser(admin, { ...teacher, name: '调科后姓名', deptId: 'surgery' });
  const ownState = data.state(staff);
  assert.ok(!ownState.teachers.some(item => item.id === teacher.id));
  assert.equal(RoundStore.recordTeacherOptions(ownState, staff.deptId).find(item => item.id === teacher.id).name, teacher.name);
  const edited = data.updateRecord(admin, saved.id, { topic: '调科后只更正标题', teacherId: teacher.id, reason: '核对历史教师' });
  assert.equal(edited.teacherName, teacher.name);
  assert.equal(edited.revisions[0].previous.teacherName, teacher.name);
  assert.throws(() => data.submit(staff, { ...saved, deptId: staff.deptId, teacherId: teacher.id }), /启用的带教教师/);

  data.saveUser(admin, { ...teacher, name: '调科后姓名', deptId: 'surgery', role: 'admin' });
  const corrected = data.updateRecord(staff, saved.id, { topic: '升任后更正标题', reason: '留存原教师' });
  assert.equal(corrected.teacherName, teacher.name);
  assert.equal(data.read().teachers.find(item => item.id === teacher.id)?.active, false);
  const assigned = data.updateRecord(staff, saved.id, { teacherId: staff.id, reason: '更正教师选择' });
  assert.equal(assigned.teacherName, staff.name);
  assert.equal(assigned.revisions.at(-1).previous.teacherName, teacher.name);
});

test('新库合并同一科室的种子教师别名，旧记录保留名称', (t) => {
  const f = fixture(t);
  assert.equal(f.data.read().teachers.filter(item => item.deptId === 'surgery' && item.name === '周老师').length, 1);
  const snapshot = f.data.read();
  snapshot.teachers.push({ id: 'teacher-surgery', name: '周老师', deptId: 'surgery' });
  const old = f.data.submit(f.other, { type: 'non-teaching', date: '2026-11-17', topic: '旧记录', teacherId: 'teacher2' });
  delete old.teacherName;
  snapshot.records.push({ ...old, teacherId: 'teacher-surgery' });
  f.data.db.prepare('UPDATE app_state SET value = ? WHERE key = ?').run(JSON.stringify(snapshot), 'teaching-rounds-demo-v1');
  f.close(f.data);
  const reopened = f.open();
  assert.equal(reopened.read().teachers.find(item => item.id === 'teacher-surgery').active, false);
  assert.equal(reopened.read().records[0].teacherName, '周老师');
});

test('检查持久化默认口令不创建会话，停用账号不影响网络准入', (t) => {
  const { data, admin, staff } = fixture(t);
  assert.equal(data.hasDefaultCredentials(), false);
  data.saveUser(admin, { ...staff, password: '123456' });
  const before = data.db.prepare('SELECT count(*) AS count FROM app_sessions').get().count;
  assert.equal(data.hasDefaultCredentials(), true);
  assert.equal(data.hasDefaultCredentials(['admin']), false);
  assert.equal(data.hasDefaultCredentials([staff.id]), true);
  assert.equal(data.hasDefaultCredentials([]), false);
  assert.equal(data.db.prepare('SELECT count(*) AS count FROM app_sessions').get().count, before);
  data.saveUser(admin, { ...staff, active: false });
  assert.equal(data.hasDefaultCredentials(), false);
});

test('更正保留任务计数及提交时间，撤销保留历史并恢复待办', (t) => {
  const f = fixture(t);
  const { data, staff, other, admin } = f;
  const input = teachingInput(data, staff);
  const original = data.submit(staff, input);
  assert.throws(() => data.updateRecord(other, original.id, { topic: '越权', reason: '测试' }), { status: 403 });
  assert.throws(() => data.updateRecord(staff, original.id, { topic: '无原因' }), { status: 400 });
  assert.throws(() => data.updateRecord(staff, original.id, { date: '2026-11-16', reason: '移日期' }), { status: 400 });
  assert.throws(() => data.updateRecord(staff, original.id, { taskId: 'other-task', reason: '换任务' }), { status: 400 });
  const revised = data.updateRecord(staff, original.id, {
    topic: '更正后的主题', teacherId: 'teacher-medicine-2', notes: '补充说明', reason: '纠正选择'
  });
  assert.equal(revised.id, original.id);
  assert.equal(revised.submittedAt, original.submittedAt);
  assert.equal(revised.completion, original.completion);
  assert.equal(revised.requestId, original.requestId);
  assert.equal(revised.revisions[0].previous.topic, original.topic);
  assert.equal(revised.revisions[0].actorId, staff.id);
  assert.equal(data.state(staff).records.length, 1);
  const snapshot = data.state(staff);
  const task = snapshot.tasks.find((item) => item.id === original.taskId);
  const statusStore = RoundStore.create({}, f.clock);
  assert.equal(statusStore.status(task, snapshot), 'done');
  assert.throws(() => data.voidRecord(staff, original.id, { reason: '测试' }), { status: 403 });
  const voided = data.voidRecord(admin, original.id, { reason: '作废错误记录' });
  assert.equal(voided.voidedBy, admin.id);
  assert.equal(voided.voidReason, '作废错误记录');
  assert.equal(data.voidRecord(admin, original.id, { reason: '重复请求' }).voidedAt, voided.voidedAt);
  const afterVoid = data.state(staff);
  assert.equal(afterVoid.records.length, 1);
  assert.equal(afterVoid.records.filter((item) => !item.voidedAt).length, 0);
  assert.equal(statusStore.status(task, afterVoid), 'due');
  assert.throws(() => data.updateMemo(staff, original.id, { text: '重新确认', status: 'confirmed' }), { status: 409 });
  const replacement = data.submit(staff, { ...input, requestId: 'replacement' });
  assert.notEqual(replacement.id, original.id);
  assert.equal(statusStore.status(task, data.state(staff)), 'done');
  assert.equal(data.audit(admin).filter((entry) => entry.action === 'record.void').length, 1);
});

test('北京时间截止瞬间起只留档，不再需要特批，重试仅保留一份', t=>{
  const {data,staff,other,setTime,open}=fixture(t);
  const input=teachingInput(data,staff);
  setTime('2026-11-19T00:00:00+08:00');
  assert.throws(()=>data.submit(other,input),{status:403});
  const r=data.submit(staff,input);
  assert.equal(r.completion,'expired');
  assert.equal(open().submit(staff,input).id,r.id);
  assert.equal(data.state(staff).records.length,1);
  assert.deepEqual(data.state(staff).lateGrants,[]);
});

test('正常24小时与次日24小时补报边界仍使用北京时间', (t) => {
  const f = fixture(t);
  const { data, staff } = f;
  const input = teachingInput(data, staff);
  const snapshot = data.state(staff);
  const task = snapshot.tasks.find((item) => item.id === input.taskId);
  const statusStore = RoundStore.create({}, f.clock);
  assert.equal(statusStore.status(task, snapshot, '2026-11-17T23:59:59.999+08:00'), 'due');
  assert.equal(statusStore.status(task, snapshot, '2026-11-18T00:00:00+08:00'), 'grace');
  assert.equal(statusStore.status(task, snapshot, '2026-11-18T23:59:59.999+08:00'), 'grace');
  assert.equal(statusStore.status(task, snapshot, '2026-11-19T00:00:00+08:00'), 'overdue');
  f.setTime('2026-11-18T23:59:59.999+08:00');
  assert.equal(data.submit(staff, input).completion, 'done');
});

test('同周多次床头带教各自对应排班，已报场次不可再报',t=>{
  const {data,staff}=fixture(t);
  const task=data.state(staff).tasks.find(t=>t.type==='bedside'&&t.date==='2026-11-17');
  const fields={type:task.type,date:task.date,teacherId:'teacher-medicine-1',topic:'带教'};
  const record=data.submit(staff,{...fields,taskId:task.id});
  assert.equal(record.teacherId,staff.id);
  assert.throws(()=>data.submit(staff,{...fields,topic:'第二场'}),{code:'TASK_REQUIRED'});
  assert.throws(()=>data.submit(staff,{...fields,taskId:task.id,topic:'再次提交'}),{code:'TASK_ALREADY_REPORTED'});
  assert.equal(data.read().records.length,1);
});

test('附件更正保留历史引用，失败时连同审计和文件关联回滚', (t) => {
  const f = fixture(t);
  const { data, staff, admin } = f;
  const refs = {
    a: { id: 'a', name: '旧图.png', type: 'image/png', size: 512 },
    b: { id: 'b', name: '新图.png', type: 'image/png', size: 768 }
  };
  data.db.exec('CREATE TABLE edit_link_test (id TEXT PRIMARY KEY) STRICT');
  const resolver = (attachments) => attachments.map(({ id }) => refs[id]);
  const original = data.submit(staff, { ...teachingInput(data, staff), attachments: [{ id: 'a' }] }, resolver);
  const count = data.audit(admin).length;
  const updated = data.updateRecord(staff, original.id, {
    reason: '更换附件', attachments: [{ id: 'b' }]
  }, (attachments, actor, context) => {
    assert.equal(actor.id, staff.id);
    assert.equal(context.recordId, original.id);
    assert.equal(context.record.id, original.id);
    data.db.prepare('INSERT INTO edit_link_test (id) VALUES (?)').run('b');
    return resolver(attachments);
  });
  assert.equal(updated.attachments[0].id, 'b');
  assert.equal(updated.revisions[0].previous.attachments[0].id, 'a');
  assert.equal(data.audit(admin).length, count + 1);
  assert.throws(() => data.updateRecord(staff, original.id, {
    reason: '失败测试', attachments: [{ id: 'c' }]
  }, () => {
    data.db.prepare('INSERT INTO edit_link_test (id) VALUES (?)').run('c');
    throw Object.assign(new Error('拒绝附件'), { status: 403 });
  }), { status: 403 });
  assert.equal(data.db.prepare("SELECT count(*) AS count FROM edit_link_test WHERE id = 'c'").get().count, 0);
  assert.equal(data.audit(admin).length, count + 1);
  assert.equal(data.state(staff).records[0].revisions.length, 1);
});

test('双周规则允许多星期并按同科室日期去重，审计权限隔离', (t) => {
  const f = fixture(t);
  const { data, admin, other } = f;
  const tuesday = data.saveRule(admin, { type: 'teaching', deptId: 'pediatrics', weekday: 2, startDate: '2026-11-17' });
  data.saveRule(admin, { type: 'teaching', deptId: 'pediatrics', weekday: 3, startDate: '2026-11-17' });
  assert.throws(() => data.saveRule(admin, { type: 'teaching', deptId: 'pediatrics', weekday: 2, startDate: '2026-12-01' }), { status: 409 });
  const tasks = data.state(admin, '2026-11-17', '2026-12-02').tasks
    .filter((item) => item.type === 'teaching' && item.deptId === 'pediatrics' && item.date <= '2026-12-02');
  assert.deepEqual(tasks.map((item) => item.date), ['2026-11-17', '2026-11-18', '2026-12-01', '2026-12-02']);
  data.state(admin, '2026-11-17', '2026-12-02');
  const again = data.state(admin).tasks.filter((item) => tasks.some((task) => task.id === item.id));
  assert.equal(again.length, 4);
  data.disableRule(admin, tuesday.id);
  assert.throws(() => data.audit(other), { status: 403 });
  assert.deepEqual(data.state(other).auditLogs, []);
  assert.equal(data.audit(admin)[0].action, 'rule.disable');
});

test('自定义活动只允许登记，按科室隔离，停用类型后历史可查',t=>{
  const {data,admin,staff,other}=fixture(t);
  const activity=data.saveActivityType(admin,{name:'每月小讲座'});
  const body={type:'other',deptId:'medicine',date:'2026-11-17',teacherId:staff.id,activityTypeId:activity.id,topic:'讲座',participants:'学员'};
  assert.throws(()=>data.calendarRules(admin,{...body,repeat:'once',dates:[body.date]}));
  const r=data.submit(staff,body);
  assert.equal(r.taskId,null);
  assert.equal(data.state(other).records.length,0);
  data.saveActivityType(admin,{...activity,active:false});
  assert.throws(()=>data.submit(staff,{...body,topic:'停用后'}));
  assert.equal(data.state(staff).records[0].id,r.id);
});

test('已停用的床头次数目标不会赋予额外的上报权限',t=>{
  const {data,admin,staff}=fixture(t);
  const body={type:'bedside',deptId:'medicine',teacherId:staff.id,topic:'实训',date:'2026-11-17'};
  assert.throws(()=>data.calendarRules(admin,{...body,mode:'count',cycle:'week',startDate:body.date,target:2}),{status:400});
  assert.throws(()=>data.submit(staff,body),{code:'TASK_REQUIRED'});
  assert.deepEqual(data.state(staff).activityPlans,[]);
});

test('非教学日查房只做留档，不可新建任务和目标', t=>{
  const {data,admin,staff}=fixture(t);
  const type='non-teaching', deptId=staff.deptId, date='2026-11-17';
  assert.throws(()=>data.saveRule(admin,{type,deptId,weekday:2,frequency:'weekly',startDate:date}),{status:400});
  assert.throws(()=>data.saveActivityPlan(admin,{type,deptId,from:date,to:date,target:3}),{status:400});
  const record=data.submit(staff,{type,date,teacherId:staff.id,topic:'自主查房'});
  assert.equal(record.taskId,null);
  assert.ok(!data.state(staff).tasks.some(t=>t.type===type));
});

test('停用双周排班后，历史月份应查与停用前是否查询无关', (t) => {
  const scenarios = [fixture(t), fixture(t)];
  const expected = ['2026-07-06', '2026-07-20'];
  for (const [index, { data, admin, setTime }] of scenarios.entries()) {
    setTime('2026-11-20T12:00:00+08:00');
    const rule = data.saveRule(admin, { type: 'teaching', deptId: 'pediatrics', weekday: 1, startDate: '2026-07-06' });
    const july = () => data.state(admin, '2026-07-01', '2026-07-31').tasks
      .filter(task => task.ruleId === rule.id && task.date.startsWith('2026-07-')).map(task => task.date);
    if (index === 0) assert.deepEqual(july(), expected);
    data.disableRule(admin, rule.id);
    assert.deepEqual(july(), expected);
    assert.ok(!data.state(admin, '2026-11-21', '2026-12-31').tasks
      .some(task => task.ruleId === rule.id && task.date > '2026-11-20'));
  }
});

test('床头排班改期保留本周及未加载的历周，下一周才使用新执行日', (t) => {
  const { data, admin, setTime } = fixture(t);
  setTime('2026-11-20T12:00:00+08:00');
  const rule = data.saveRule(admin, { type: 'bedside', deptId: 'pediatrics', weekday: 0, startDate: '2026-07-01' });
  const next = data.saveRule(admin, { ...rule, weekday: 5 });
  assert.equal(next.generateFrom, '2026-11-23');
  const dates = data.state(admin, '2026-07-01', '2026-11-30').tasks
    .filter(task => task.ruleId === rule.id).map(task => task.date);
  assert.deepEqual(dates.filter(date => date.startsWith('2026-07-')), ['2026-07-05', '2026-07-12', '2026-07-19', '2026-07-26']);
  assert.deepEqual(dates.filter(date => date >= '2026-11-16' && date <= '2026-11-30'), ['2026-11-22', '2026-11-27']);
  data.disableRule(admin, rule.id);
  const after = data.state(admin, '2026-11-16', '2026-11-30').tasks.filter(task => task.ruleId === rule.id && task.date >= '2026-11-16');
  assert.deepEqual(after.map(task => task.date), ['2026-11-22']);
});

test('旧库从规则操作日志恢复有效期，重启后不会重复迁移', (t) => {
  const { data, admin, setTime, close, open } = fixture(t);
  setTime('2026-11-20T12:00:00+08:00');
  const rule = data.saveRule(admin, { type: 'teaching', deptId: 'pediatrics', weekday: 1, startDate: '2026-07-06' });
  data.saveRule(admin, { ...rule, weekday: 3 });
  const legacy = data.read();
  delete legacy.ruleHistoryVersion;
  for (const item of legacy.rules) delete item.history;
  data.db.prepare('UPDATE app_state SET value = ?').run(JSON.stringify(legacy));
  close(data);

  const upgraded = open();
  assert.equal(upgraded.read().rules.find(item => item.id === rule.id).history.length, 1);
  assert.deepEqual(upgraded.state(admin, '2026-07-01', '2026-07-31').tasks
    .filter(task => task.ruleId === rule.id && task.date.startsWith('2026-07-')).map(task => task.date), ['2026-07-06', '2026-07-20']);
  close(upgraded);
  assert.equal(open().read().rules.find(item => item.id === rule.id).history.length, 1);
});

test('旧版 monthDays 仍覆盖所有周三、周五，每三周对齐，单次不重复', () => {
  const plan = {type:'teaching',deptId:'medicine',dates:['2026-11-18','2026-11-20'],endDate:'2026-12-31'};
  const dates = opts=>RoundStore.calendarPlan({...plan,...opts}).flatMap(r=>RoundStore.ruleDates(r,'2026-11-01','2027-01-31')).sort();
  assert.deepEqual(dates({repeat:'weeks',intervalWeeks:3}),['2026-11-18','2026-11-20','2026-12-09','2026-12-11','2026-12-30']);
  assert.deepEqual(dates({repeat:'once'}),plan.dates);
  assert.equal(dates({repeat:'monthDays'}).length,13);
  assert.throws(()=>dates({repeat:'weeks',intervalWeeks:0}));
});

test('钉钉多选只添加选中的带教人员，不能越权、重复提交或更改账号', async t=>{
  const {data,admin,staff}=fixture(t);
  const {readDirectory}=require('../backend/directory');
  await assert.rejects(readDirectory({}),{status:503});
  const mock = true;
  const directory = {departments:[{id:'fixture-dept',name:'内科'}],teachers:[
    {id:'fixture-teacher-1',deptId:'fixture-dept',name:'陈医生'},
    {id:'fixture-teacher-2',deptId:'fixture-dept',name:'孙医生'}
  ]};
  const before=data.read();
  assert.throws(()=>data.directoryTeachers(staff,directory),{status:403});
  const {rows,digest}=data.directoryTeachers(admin,directory);
  const selected=rows.filter(row=>['陈医生','孙医生'].includes(row.name));
  const ids=selected.map(r=>r.id);
  assert.equal(selected.length,2);
  assert.throws(()=>data.directoryTeachers(admin,directory,{ids:[...ids,'missing'],digest}),{status:409});
  assert.deepEqual(data.read().teachers,before.teachers);
  assert.throws(()=>data.directoryTeachers(admin,directory,{ids:[ids[0],ids[0]],digest}),{status:400});
  assert.equal(data.directoryTeachers(admin,directory,{ids,digest},mock).count,2);
  assert.throws(()=>data.directoryTeachers(admin,directory,{ids,digest}),{status:409});
  const next=data.directoryTeachers(admin,directory);
  assert.equal(next.rows.filter(r=>ids.includes(r.id)&&r.status==='已添加').length,2);
  assert.throws(()=>data.directoryTeachers(admin,directory,{ids,digest:next.digest}),{status:409});
  assert.equal(data.read().teachers.length,before.teachers.length+2);
  assert.deepEqual(data.read().users,before.users);
});

test('按月只选日号，已有按周次排班仍按原规则生成', () => {
  const options = { type:'teaching', deptId:'pediatrics', dates:['2026-12-18'], endDate:'2027-02-19' };
  function dates(repeat, intervalWeeks=1) {
    return RoundStore.calendarPlan({...options, repeat, intervalWeeks})
      .flatMap(rule => RoundStore.ruleDates(rule,'2026-12-01','2027-03-31'));
  }
  assert.deepEqual(dates('monthDate'),['2026-12-18','2027-01-18','2027-02-18']);
  assert.throws(()=>dates('monthly'),{status:400});
  const oldRule={frequency:'monthly',startDate:options.dates[0],endDate:options.endDate,weekday:5};
  assert.deepEqual(RoundStore.ruleDates(oldRule,'2026-12-01','2027-03-31'),['2026-12-18','2027-01-15','2027-02-19']);
  assert.deepEqual(dates('weeks',2),['2026-12-18','2027-01-01','2027-01-15','2027-01-29','2027-02-12']);
  assert.deepEqual(dates('monthDays'),dates('weeks'));
  assert.equal(RoundStore.monthlyLabel('monthly',options.dates),'每月第三个周五');
  assert.equal(RoundStore.monthlyLabel('monthDate',options.dates),'每月18日');
});

test('按月多选按日号去重，缺少日号时只跳过该场，旧版第五周规则仍可读取', () => {
  const plan = dates => RoundStore.calendarPlan({type:'teaching',deptId:'pediatrics',repeat:'monthDate',dates,endDate:'2029-12-31'});
  const list = (rules,from,to) => rules.flatMap(r=>RoundStore.ruleDates(r,from,to)).sort();
  const fixed = plan(['2027-01-31','2027-01-05','2027-01-15','2027-02-05']);
  assert.equal(fixed.length,3);
  assert.equal(RoundStore.recurrenceLabel(fixed),'每月5日、15日、31日');
  assert.deepEqual(list(fixed,'2027-01-30','2027-04-30'),
    ['2027-01-31','2027-02-05','2027-02-15','2027-03-05','2027-03-15','2027-03-31','2027-04-05','2027-04-15']);
  const leap = plan(['2027-01-29']);
  assert.deepEqual(list(leap,'2028-02-01','2028-02-29'),['2028-02-29']);
  assert.deepEqual(list(leap,'2029-02-01','2029-02-28'),[]);
  const nth = ['2027-01-01','2027-01-29'].map(startDate=>({frequency:'monthly',weekday:5,startDate}));
  assert.equal(RoundStore.recurrenceLabel(nth),'每月第一个周五、第五个周五');
  assert.deepEqual(list(nth,'2027-01-01','2027-04-30'),
    ['2027-01-01','2027-01-29','2027-02-05','2027-03-05','2027-04-02','2027-04-30']);
  assert.deepEqual(list([{...fixed[2],generateFrom:'2027-03-01',generateUntil:'2027-07-31',skipDates:['2027-03-31']}],
    '2027-01-01','2027-08-31'),['2027-05-31']);
});

test('按月固定日期的冲突检查以日号为准，首场星期相同仍可安排不同日号', t=>{
  const {data,admin}=fixture(t);
  const base={type:'teaching',deptId:'pediatrics',frequency:'monthDate',endDate:'2027-06-30'};
  data.saveRule(admin,{...base,startDate:'2026-12-05'});
  data.saveRule(admin,{...base,startDate:'2026-12-12'});
  assert.throws(()=>data.saveRule(admin,{...base,startDate:'2027-01-05'}),{code:'RULE_CONFLICT'});
});

test('月排班写入和重新打开后生成一致，提醒与预览相符，跨星期冲突需要确认', t=>{
  const {data,open,close,admin}=fixture(t);
  const base={type:'teaching',deptId:'pediatrics',mode:'date',repeat:'monthDate',dates:['2026-12-18','2026-12-31'],endDate:'2027-03-31'};
  const result=data.calendarRules(admin,base);
  const taskDates = db => db.state(admin,'2026-12-01','2027-04-30').tasks
    .filter(t=>!t.cancelledAt && result.rules.some(r=>r.id===t.ruleId)).map(t=>t.date);
  const expected=['2026-12-18','2026-12-31','2027-01-18','2027-01-31','2027-02-18','2027-03-18','2027-03-31'];
  assert.deepEqual(taskDates(data),expected);
  assert.ok(data.state(admin).notificationJobs.some(j=>j.message.includes('每月18日、31日')));
  const monday={...base,repeat:'weeks',dates:['2027-01-04']};
  assert.throws(()=>data.calendarRules(admin,monday),{code:'RULE_CONFLICT',message:/2027-01-18/});
  assert.throws(()=>data.calendarRules(admin,{...base,repeat:'once',dates:['2027-01-31']}),{code:'RULE_CONFLICT'});
  assert.equal(data.calendarRules(admin,{...monday,confirmDistinct:true}).rules.length,1);
  close(data);
  assert.deepEqual(taskDates(open()),expected);
});

test('按月排班可改本次或后续场次，取消整组保留已交历史', t=>{
  const {data,admin,setTime}=fixture(t);
  const base={type:'teaching',deptId:'pediatrics',mode:'date',teacherIds:['teacher3']};
  data.calendarRules(admin,{...base,repeat:'monthDate',dates:['2026-12-05','2026-12-18'],endDate:'2027-03-31'});
  const tasks=()=>data.state(admin,'2026-12-01','2027-03-31').tasks.filter(t=>t.deptId===base.deptId && !t.cancelledAt);
  const find=date=>tasks().find(t=>t.date===date);
  setTime('2026-12-18T10:00:00+08:00');
  const done=find('2026-12-18');
  data.submit(admin,{...base,teacherId:'teacher3',taskId:done.id,date:done.date,topic:'按月查房'});
  data.calendarRules(admin,{...base,taskId:find('2027-01-18').id,scope:'one',repeat:'once',dates:['2027-01-19']});
  assert.ok(!find('2027-01-18') && find('2027-01-19') && find('2027-02-18'));
  data.calendarRules(admin,{...base,taskId:find('2027-02-18').id,scope:'following',
    repeat:'monthDate',dates:['2027-02-19'],endDate:'2027-03-31'});
  assert.ok(!find('2027-02-18') && !find('2027-03-18') && find('2027-03-19'));
  assert.ok(data.state(admin).notificationJobs.some(j=>j.message.includes('每月19日')));
  data.calendarRules(admin,{taskId:find('2027-03-19').id,scope:'following',cancel:true});
  assert.ok(!find('2027-03-19') && !find('2027-02-19') && !find('2027-03-05') && !find('2027-01-19'));
  assert.equal(find(done.date).id,done.id);
  assert.equal(RoundStore.taskProgress(done,data.state(admin)).completed,1);
});
test('科室指定教师、草稿归属和提交权限', t=>{
  const {admin,staff,other,data,setTime}=fixture(t);
  const plan={type:'teaching',deptId:'medicine',teacherIds:['teacher1','teacher-medicine-1'],
    dates:['2026-11-18','2026-11-20'],repeat:'weeks',intervalWeeks:3,endDate:'2026-12-31'};
  assert.throws(()=>data.calendarRules(staff,plan),{status:403});
  assert.throws(()=>data.calendarRules(admin,{...plan,teacherIds:['teacher2']}),{status:400});
  assert.throws(()=>data.calendarRules(admin,plan),{status:400});
  plan.teacherIds=['teacher-medicine-1'];
  data.calendarRules(admin,plan);
  const date='2026-11-18';
  setTime(date+'T09:00:00+08:00');
  const tasks=data.state(staff,date,date).tasks.filter(t=>t.date===date && t.type==='teaching');
  assert.equal(tasks.length,1);
  assert.deepEqual(tasks[0].teacherIds,plan.teacherIds);
  const input={type:'teaching',deptId:'medicine',teacherId:staff.id,topic:'教学研讨',date,taskId:tasks[0].id};
  const draft=data.saveDraft(staff,input);
  assert.equal(data.state(admin).drafts.length,0);
  assert.equal(data.state(staff).records.length,0);
  assert.throws(()=>data.deleteDraft(other,draft.id,1),{status:404});
  assert.throws(()=>data.submit(staff,{...input,draftId:draft.id,draftVersion:0}),{status:409});
  const record=data.submit(staff,{...input,draftId:draft.id,draftVersion:1});
  assert.equal(data.state(staff).drafts.length,0);
  assert.equal(RoundStore.recordTeacherCount([record]),1);
  assert.equal(record.teacherId,plan.teacherIds[0]);
  assert.equal(RoundStore.taskProgress(tasks[0],data.state(staff)).completed,1);
  data.saveUser(admin,{...staff,canSubmit:false});
  assert.equal(data.state(staff).users.find(u=>u.id===staff.id).canSubmit,false);
  for(const fn of [()=>data.saveDraft(staff,input),()=>data.updateRecord(staff,record.id,{reason:'更正',topic:'修改'}),()=>data.submit(staff,input),()=>data.authorizeUpload(staff)]) assert.throws(fn,{status:403});
});
test('按日期排床头带教同周多日分别计次，名录预览、上限与模板',t=>{
  const {admin,data,setTime}=fixture(t);
  const directory={departments:[{id:'123',name:'新科室'}],teachers:[{id:'a',name:'新老师',deptId:'123'}]};
  assert.equal(data.syncDirectory(admin,directory).changes.length,2);
  assert.ok(!data.state(admin).teachers.some(t=>t.name==='新老师'));
  data.syncDirectory(admin,directory,true);
  assert.equal(data.syncDirectory(admin,directory).changes.length,0);
  const teacher=data.state(admin).teachers.find(t=>t.name==='新老师');
  const result=data.calendarRules(admin,{type:'bedside',deptId:teacher.deptId,teacherIds:[teacher.id],
    dates:['2026-11-18','2026-11-20'],repeat:'weeks',endDate:'2026-12-31'});
  const tasks=data.state(admin).tasks.filter(t=>result.rules.some(r=>r.id===t.ruleId) && t.week==='2026-11-16');
  assert.equal(tasks.length,2);
  setTime('2026-11-18T15:00:00+08:00');
  assert.equal(data.submit(admin,{type:'bedside',teacherId:teacher.id,taskId:tasks[0].id,date:'2026-11-18',topic:'床旁查体'}).completion,'done');
  const images=Array.from({length:9},()=>({name:'1.png',size:20,type:'image/png'}));
  assert.equal(RoundStore.validateAttachments([...images,{name:'a.webm',size:20,type:'audio/webm'}]).length,10);
  assert.throws(()=>RoundStore.validateAttachments([...images,...images]),/9/);
  assert.match(RoundStore.outlineDraft('bedside','主题','操作示范：演示'),/操作示范\n演示/);
});
