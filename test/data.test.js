'use strict';

const assert = require('node:assert/strict');
const { mkdtempSync, realpathSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createData } = require('../backend/data');
const RoundStore = require('../demo/store');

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

test('每周次数按科室任务窗口累计，次日补报计入原周，下一周重新开始', (t) => {
  const { data, admin, staff, setTime } = fixture(t);
  const before = data.read().rules.find(rule => rule.type === 'bedside' && rule.deptId === staff.deptId);
  const rule = data.saveRule(admin, { id: before.id, type: 'bedside', deptId: staff.deptId,
    startDate: '2026-11-23', endDate: '2026-12-01', weeklyTarget: 2, windowStart: 1, windowEnd: 5, frequency: 'weekly' });
  assert.equal(rule.weeklyTarget, 2);
  const read = () => data.state(staff, '2026-11-16', '2026-12-08');
  let snapshot = read();
  const weekly = snapshot.tasks.filter(task => task.weeklyTarget);
  assert.deepEqual(weekly.map(task => [task.startDate, task.endDate]), [
    ['2026-11-23', '2026-11-27'], ['2026-11-30', '2026-12-01']
  ]);
  assert.ok(snapshot.tasks.some(task => task.type === 'bedside' && !task.weeklyTarget && task.week === '2026-11-16'));
  const [first, second] = weekly;
  const stateReader = RoundStore.create({}, () => new Date(snapshot.asOf));
  const status = task => stateReader.status(task, snapshot, snapshot.asOf);
  const input = (date, requestId, task = first) => ({ type: 'bedside', taskId: task.id, date,
    teacherId: snapshot.teachers[0].id, topic: '床头带教次数验证', requestId });
  assert.equal(status(first), 'waiting');
  setTime('2026-11-24T14:00:00+08:00');
  assert.throws(() => data.submit(staff, input('2026-11-22', 'outside')), { status: 400 });
  assert.equal(data.submit(staff, input('2026-11-24', 'first')).id, data.submit(staff, input('2026-11-24', 'first')).id);
  snapshot = read();
  assert.deepEqual(RoundStore.taskProgress(first, snapshot), { completed: 1, target: 2 });
  assert.equal(status(first), 'due');
  const reminder = data.saveReminder(admin, { type: 'bedside', deptId: staff.deptId, at: '09:00', offsetDays: 0, atWindowEnd: true });
  data.runReminders(admin);
  assert.equal(data.read().notificationJobs.some(job => job.ruleId === reminder.id), false);
  setTime('2026-11-27T23:59:59+08:00');
  data.runReminders(admin);
  assert.ok(data.read().notificationJobs.some(job => job.ruleId === reminder.id && job.reminderDate === '2026-11-27'));
  const secondRecord = data.submit(staff, input('2026-11-27', 'second'));
  snapshot = read();
  assert.equal(status(first), 'done');
  setTime('2026-11-28T00:00:00+08:00');
  data.voidRecord(admin, secondRecord.id, { reason: '撤销重复带教' });
  snapshot = read();
  assert.equal(status(first), 'grace');
  const late = data.submit(staff, input('2026-11-27', 'late'));
  assert.equal(late.completion, 'late');
  snapshot = read();
  assert.equal(status(first), 'late');
  assert.deepEqual(RoundStore.taskProgress(first, snapshot), { completed: 2, target: 2 });
  setTime('2026-11-29T00:00:00+08:00');
  assert.throws(() => data.submit(staff, { ...input('2026-11-27', 'expired'), topic: '截止后另一次带教' }),
    { code: 'TASK_EXPIRED' });
  setTime('2026-11-30T08:00:00+08:00');
  snapshot = read();
  assert.equal(status(second), 'due');
  assert.deepEqual(RoundStore.taskProgress(second, snapshot), { completed: 0, target: 2 });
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
  const first = local.submit({ type: 'non-teaching', deptId: 'medicine', userId: 'teacher1',
    date: '2026-11-17', teacherId: 'teacher-medicine-1', topic: '本地演示原主题' });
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
  data.finishTranscription(merged, [{ transcript: '旧任务只处理第一段', summary: '' }]);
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
  const { rules: [rule] } = data.saveRules(admin, { type: 'non-teaching', deptIds: ['medicine'], weekdays: [3],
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

test('补报恰好截止、管理员48小时单次授权和幂等消费', (t) => {
  const f = fixture(t);
  const { data, staff, other, admin } = f;
  const input = teachingInput(data, staff);
  f.setTime('2026-11-19T00:00:00+08:00');
  assert.throws(() => data.submit(staff, input), { status: 409 });
  assert.throws(() => data.authorizeLate(staff, input.taskId, { reason: '逾期' }), { status: 403 });
  assert.throws(() => data.authorizeLate(admin, input.taskId, {}), { status: 400 });
  const grant = data.authorizeLate(admin, input.taskId, { reason: '批准补交材料' });
  assert.equal(Date.parse(grant.expiresAt) - Date.parse(grant.authorizedAt), 48 * 60 * 60 * 1000);
  assert.equal(data.authorizeLate(admin, input.taskId, { reason: '重复点击' }).id, grant.id);
  assert.ok(!data.state(other).lateGrants.some((item) => item.id === grant.id));
  const otherClient = f.open();
  const saved = otherClient.submit(staff, input);
  assert.equal(saved.completion, 'late');
  assert.equal(saved.lateGrantId, grant.id);
  assert.equal(data.submit(staff, input).id, saved.id);
  const used = data.state(staff).lateGrants.find((item) => item.id === grant.id);
  assert.equal(used.recordId, saved.id);
  assert.equal(used.usedAt, saved.submittedAt);
  assert.throws(() => data.submit(staff, { ...input, requestId: 'another' }), { status: 409 });
  data.voidRecord(admin, saved.id, { reason: '撤销后重新核查' });
  assert.throws(() => data.submit(staff, { ...input, requestId: 'after-void' }), { status: 409 });
  const renewal = data.authorizeLate(admin, input.taskId, { reason: '重新授权' });
  f.setTime(renewal.expiresAt);
  assert.throws(() => data.submit(staff, { ...input, requestId: 'expired' }), { status: 409 });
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
  assert.equal(data.submit(staff, input).completion, 'late');
});

test('床头同周保留任一有效记录仍达标，全部撤销后恢复待办', (t) => {
  const f = fixture(t);
  const { data, staff, admin } = f;
  const snapshot = data.state(staff);
  const task = snapshot.tasks.find((item) => item.type === 'bedside' && item.week === '2026-11-16');
  const fields = {
    type: 'bedside', date: '2026-11-17', teacherId: 'teacher-medicine-1', topic: '周内带教'
  };
  const first = data.submit(staff, { ...fields, taskId: task.id });
  const extra = data.submit(staff, { ...fields, topic: '周内第二场带教' });
  const statusStore = RoundStore.create({}, f.clock);
  data.voidRecord(admin, first.id, { reason: '原记录需要撤销' });
  assert.equal(statusStore.status(task, data.state(staff)), 'done');
  data.voidRecord(admin, extra.id, { reason: '追加记录需要撤销' });
  assert.equal(statusStore.status(task, data.state(staff)), 'due');
  assert.throws(() => data.authorizeLate(admin, task.id, { reason: '周任务' }), { status: 409 });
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

test('同一自定义活动可按月排班或按次数统计，各科室独立且停用后保留历史', (t) => {
  const { data, admin, staff, other, setTime } = fixture(t);
  const activity = data.saveActivityType(admin, { name: '每月小讲座' });
  const rule = data.saveRule(admin, {
    type: 'other', activityTypeId: activity.id, deptId: 'medicine', weekday: 2, frequency: 'monthly', startDate: '2026-11-17'
  });
  const goals = [data.saveActivityPlan(admin, {
    type: 'other', activityTypeId: activity.id, deptId: 'medicine', from: '2026-11-01', to: '2026-11-30', target: 2
  })];
  const activityTasks = (actor, from, to) => data.state(actor, from, to).tasks.filter(task => task.ruleId === rule.id);
  const tasks = activityTasks(staff, '2026-11-01', '2027-01-31');
  assert.deepEqual(tasks.map(task => [task.date, task.source]),
    [['2026-11-17', 'recurring'], ['2026-12-15', 'recurring'], ['2027-01-19', 'recurring']]);
  assert.deepEqual(activityTasks(other, '2026-11-01', '2027-01-31'), []);
  const input = { type: 'other', taskId: tasks[0].id, date: tasks[0].date, activityTypeId: activity.id,
    teacherId: data.state(staff).teachers[0].id, topic: '第 3 个周二讲座', participants: '内科' };
  assert.throws(() => data.submit(staff, { ...input, date: '2026-11-16' }), { status: 400 });
  const record = data.submit(staff, input);
  assert.equal(record.taskId, tasks[0].id);
  assert.deepEqual(RoundStore.activityPlanProgress(goals, [record]), { target: 2, completed: 1 });
  setTime('2026-11-18T13:00:00+08:00');
  data.disableRule(admin, rule.id);
  assert.deepEqual(activityTasks(staff, '2026-11-01', '2027-01-31').map(task => task.id), [tasks[0].id]);
});

test('床头带教可设置次数目标，覆盖的无排班日期可上报并独立累计', (t) => {
  const { data, admin, other } = fixture(t);
  const plan = data.saveActivityPlan(admin, {
    type: 'bedside', deptId: other.deptId, from: '2026-10-01', to: '2026-10-31', target: 2
  });
  const input = { type: 'bedside', teacherId: data.state(other).teachers[0].id, topic: '床头带教记录' };
  assert.throws(() => data.submit(other, { ...input, date: '2026-09-30' }), { status: 400 });
  const record = data.submit(other, { ...input, date: '2026-10-15' });
  assert.equal(record.taskId, null);
  assert.deepEqual(RoundStore.activityPlanProgress([plan], [record, { ...record, type: 'teaching' }]), { target: 2, completed: 1 });
});

test('非教学日查房可同时配置周期和次数目标，直接记录独立于周期任务', (t) => {
  const { data, admin, staff, other } = fixture(t);
  const type = 'non-teaching';
  const date = '2026-11-17';
  const from = '2026-11-01';
  const to = '2026-11-30';
  const rule = data.saveRule(admin, { type, deptId: staff.deptId, weekday: 2, frequency: 'weekly', startDate: date });
  const goal = data.saveActivityPlan(admin, { type, deptId: staff.deptId, from, to, target: 3 });
  const staffState = data.state(staff, from, to);
  const task = staffState.tasks.find(item => item.ruleId === rule.id && item.date === date);
  assert.equal(task.source, 'recurring');
  assert.ok(staffState.activityPlans.some(plan => plan.id === goal.id));
  assert.ok(!data.state(other, from, to).tasks.some(item => item.ruleId === rule.id));
  const input = { type, date, teacherId: staffState.teachers[0].id, topic: '科室额外查房' };
  const directRecord = data.submit(staff, input);
  assert.equal(directRecord.taskId, null);
  assert.throws(() => data.submit(staff, { ...input, taskId: task.id, date: '2026-11-16' }), { status: 400 });
  const taskRecord = data.submit(staff, { ...input, topic: '科室计划内查房', taskId: task.id });
  assert.equal(taskRecord.taskId, task.id);
  assert.equal(taskRecord.completion, 'done');
  assert.throws(() => data.updateRecord(admin, taskRecord.id, { date: '2026-11-16', reason: '核验计划日期约束' }), { status: 400 });
  assert.deepEqual(RoundStore.activityPlanProgress([goal], [directRecord, taskRecord]), { target: 3, completed: 2 });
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
