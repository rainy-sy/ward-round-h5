'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, unlinkSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { gzipSync, gunzipSync } = require('node:zlib');
const { createData } = require('../backend/data');
const { createMedia } = require('../backend/media');
const { createBackups } = require('../backend/backup');
const { resetToClean } = require('../scripts/reset-to-clean');

const passwords = { admin: 'backup-admin-test-only', 'staff-medicine': 'backup-staff-test-only' };
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a4XkAAAAASUVORK5CYII=', 'base64');

function fixture(t) {
  const temporary = realpathSync(tmpdir());
  const directory = mkdtempSync(path.join(temporary, 'ward-backup-test-'));
  const data = createData({
    databasePath: path.join(directory, 'ward-round.sqlite'), passwords,
    clock: () => new Date('2026-11-17T18:00:00+08:00')
  });
  const media = createMedia(data.db, { directory: path.join(directory, 'attachments') });
  const adminSession = data.login('admin', passwords.admin);
  const staffSession = data.login('staff-medicine', passwords['staff-medicine']);
  const admin = adminSession.user;
  const staff = staffSession.user;
  const authorize = actor => {
    const user = data.read().users.find(item => item.id === actor?.id && item.active !== false);
    if (!user) throw Object.assign(new Error('请先登录。'), { status: 401 });
    if (user.role !== 'admin') throw Object.assign(new Error('需要管理员权限。'), { status: 403 });
    return user;
  };
  let rejectRestoreAudit = false;
  const backup = createBackups({
    db: data.db, directory, authorize,
    audit(actor, action, id) {
      if (action === 'backup.restore' && rejectRestoreAudit) throw new Error('模拟审计写入失败');
      data.db.prepare(`INSERT INTO app_audit
        (actor_id,actor_name,action,entity_type,entity_id,at,reason)
        VALUES (?,?,?,?,?,?,?)`).run(actor.id, actor.name, action, 'backup', id, new Date().toISOString(), '');
    }
  });
  const attachment = media.save(staff, { name: '现场.png', type: 'image/png', bytes: png });
  const record = data.submit(staff, {
    type: 'non-teaching', date: '2026-11-17', teacherId: 'teacher-medicine-1',
    topic: '备份原始记录', attachments: [attachment], requestId: 'backup-original'
  }, media.canonicalize);
  t.after(() => {
    backup.close();
    data.close();
    assert.equal(path.dirname(realpathSync(directory)), temporary);
    rmSync(directory, { recursive: true, force: true });
  });
  return {
    data, media, backup, admin, staff, directory, attachment, record, adminSession, staffSession,
    rejectRestoreAudit() { rejectRestoreAudit = true; }
  };
}

function archive(f, id) {
  return path.join(f.directory, 'backups', id + '.json.gz');
}

function readPacket(f, id) {
  return JSON.parse(gunzipSync(readFileSync(archive(f, id))).toString('utf8'));
}

function writePacket(f, id, packet) {
  writeFileSync(archive(f, id), gzipSync(Buffer.from(JSON.stringify(packet))));
}

test('备份包只包含允许表与关联附件，凭证保留二进制标记且不包含会话', t => {
  const f = fixture(t);
  const saved = f.backup.create(f.admin);
  const packet = readPacket(f, saved.id);
  assert.deepEqual(Object.keys(packet.tables).sort(), [
    'app_audit', 'app_credentials', 'app_late_grants', 'app_meta', 'app_state', 'app_users', 'attachments'
  ]);
  assert.equal(Object.hasOwn(packet.tables, 'app_sessions'), false);
  const credential = packet.tables.app_credentials.rows[0];
  assert.equal(credential[1].type, 'blob');
  assert.equal(Buffer.from(credential[1].base64, 'base64').length, 16);
  assert.equal(credential[2].type, 'blob');
  assert.equal(packet.files.length, 1);
  assert.deepEqual(Buffer.from(packet.files[0].base64, 'base64'), png);
  assert.equal(f.backup.list(f.admin)[0].id, saved.id);
  const download = f.backup.download(f.admin, saved.id);
  assert.equal(download.path, archive(f, saved.id));
  assert.match(download.name, /\.json\.gz$/);
  assert.ok(f.data.audit(f.admin).some(row => row.action === 'backup.create' && row.entityId === saved.id));
});

test('恢复包含密码、业务记录与历史附件，自动留当前快照并使所有会话失效', t => {
  const f = fixture(t);
  const firstPath = f.media.get(f.admin, f.attachment.id, f.data.read()).path;
  const saved = f.backup.create(f.admin);
  f.data.saveUser(f.admin, { ...f.staff, password: 'changed-after-backup' });
  f.data.updateRecord(f.admin, f.record.id, { topic: '备份后更正', reason: '验证恢复' }, f.media.canonicalize);
  const result = f.backup.restore(f.admin, saved.id, '恢复备份');
  assert.equal(result.restored, true);
  assert.ok(result.safetyBackupId);
  assert.ok(existsSync(archive(f, result.safetyBackupId)));
  assert.equal(f.data.read().records.find(row => row.id === f.record.id).topic, '备份原始记录');
  assert.equal(f.data.authenticate(f.adminSession.token), null);
  assert.equal(f.data.authenticate(f.staffSession.token), null);
  assert.equal(f.data.login(f.staff.id, 'changed-after-backup'), null);
  assert.equal(f.data.login(f.staff.id, passwords['staff-medicine']).user.id, f.staff.id);
  const restored = f.media.get(f.admin, f.attachment.id, f.data.read());
  assert.deepEqual(readFileSync(restored.path), png);
  assert.notEqual(restored.path, firstPath);
  assert.equal(existsSync(firstPath), true);
  const safety = readPacket(f, result.safetyBackupId);
  const stateValue = safety.tables.app_state.rows[0][1];
  assert.equal(JSON.parse(stateValue).records[0].topic, '备份后更正');
  assert.ok(f.data.audit(f.admin).some(row => row.action === 'backup.restore'));
});

test('恢复保留修订历史引用的附件，当前及历史材料可核对', t => {
  const f = fixture(t);
  const replacement = f.media.save(f.admin, { name: '更正图.png', type: 'image/png', bytes: png });
  f.data.updateRecord(f.admin, f.record.id, { attachments: [replacement], reason: '替换材料' }, f.media.canonicalize);
  const saved = f.backup.create(f.admin);
  assert.equal(readPacket(f, saved.id).files.length, 2);
  f.backup.restore(f.admin, saved.id, '恢复备份');
  const restored = f.data.read().records[0];
  assert.equal(restored.attachments[0].id, replacement.id);
  assert.equal(restored.revisions[0].previous.attachments[0].id, f.attachment.id);
  assert.deepEqual(readFileSync(f.media.get(f.admin, f.attachment.id, f.data.read()).path), png);
  assert.deepEqual(readFileSync(f.media.get(f.admin, replacement.id, f.data.read()).path), png);
});

test('清理预览保持原库，清理保留约定账号口令并可从自动备份恢复记录和附件', t => {
  const f = fixture(t);
  const options = { directory: f.directory, log() {} };
  const teacherPassword = 'reset-teacher-test-only';
  for (const [index, deptId] of ['medicine', 'surgery', 'pediatrics'].entries()) {
    f.data.saveUser(f.admin, { username: 'teacher' + (index + 1), name: '测试教师 ' + index,
      role: 'staff', deptId, password: teacherPassword });
  }
  const attachmentPath = f.media.get(f.admin, f.attachment.id, f.data.read()).path;
  const preview = resetToClean({ ...options, dryRun: true });
  assert.equal(preview.mediaCount, 1);
  assert.ok(preview.removeIds.includes(f.staff.id));
  assert.ok(existsSync(attachmentPath));
  assert.equal(f.backup.list(f.admin).length, 0);

  const result = resetToClean(options);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(f.data.read().users.map(user => user.id).sort(), ['admin', 'teacher1', 'teacher2', 'teacher3']);
  assert.deepEqual(f.data.read().records, []);
  assert.equal(existsSync(attachmentPath), false);
  assert.equal(f.data.authenticate(f.adminSession.token), null);
  assert.equal(f.data.login('teacher2', teacherPassword).user.id, 'teacher2');
  assert.equal(f.data.login('admin', passwords.admin).user.id, 'admin');

  assert.equal(f.backup.restore(f.admin, result.backupId, '恢复备份').restored, true);
  assert.equal(f.data.read().records[0].id, f.record.id);
  assert.deepEqual(readFileSync(f.media.get(f.admin, f.attachment.id, f.data.read()).path), png);
  assert.equal(f.data.login(f.staff.id, passwords['staff-medicine']).user.id, f.staff.id);
});

test('清理遇到缺失的保留账号或无法读取的附件时保留原业务数据', t => {
  const f = fixture(t);
  const options = { directory: f.directory, log() {} };
  assert.throws(() => resetToClean(options), /保留账号缺失或没有密码/);
  assert.equal(f.backup.list(f.admin).length, 0);
  for (const [index, deptId] of ['medicine', 'surgery', 'pediatrics'].entries()) {
    f.data.saveUser(f.admin, { username: 'teacher' + (index + 1), name: '测试教师 ' + index,
      role: 'staff', deptId, password: 'reset-teacher-test-only' });
  }
  const attachment = f.media.get(f.admin, f.attachment.id, f.data.read());
  rmSync(attachment.path);
  const original = f.data.read();
  assert.throws(() => resetToClean(options), /附件|ENOENT/);
  assert.deepEqual(f.data.read(), original);
  assert.equal(f.data.authenticate(f.staffSession.token).id, f.staff.id);
});

test('临时上传回执不进入备份，恢复时在同一事务中清空', t => {
  const f = fixture(t);
  f.data.db.exec('CREATE TABLE upload_receipts (request_id TEXT PRIMARY KEY, attachment_id TEXT NOT NULL)');
  f.data.db.prepare('INSERT INTO upload_receipts VALUES (?, ?)').run('before-backup', f.attachment.id);
  const saved = f.backup.create(f.admin);
  assert.equal(Object.hasOwn(readPacket(f, saved.id).tables, 'upload_receipts'), false);
  f.data.db.prepare('INSERT INTO upload_receipts VALUES (?, ?)').run('after-backup', randomUUID());
  f.backup.restore(f.admin, saved.id, '恢复备份');
  assert.equal(f.data.db.prepare('SELECT count(*) AS count FROM upload_receipts').get().count, 0);
});

test('未登录及科室人员不能读写备份，路径穿越与错误确认被拒绝', t => {
  const f = fixture(t);
  for (const actor of [null, f.staff]) {
    const status = actor ? 403 : 401;
    assert.throws(() => f.backup.list(actor), { status });
    assert.throws(() => f.backup.create(actor), { status });
    assert.throws(() => f.backup.download(actor, randomUUID()), { status });
    assert.throws(() => f.backup.restore(actor, randomUUID(), '恢复备份'), { status });
  }
  const saved = f.backup.create(f.admin);
  assert.throws(() => f.backup.download(f.admin, '../test.sqlite'), { status: 404 });
  assert.throws(() => f.backup.restore(f.admin, saved.id, '确认'), { status: 400 });
  assert.equal(f.data.read().records[0].topic, '备份原始记录');
});

test('损坏包、额外表列、路径、二进制和附件关联无效时不会修改数据库', t => {
  const f = fixture(t);
  const saved = f.backup.create(f.admin);
  const original = readFileSync(archive(f, saved.id));
  const rawState = f.data.db.prepare('SELECT value FROM app_state').get().value;
  const mutations = [
    packet => { packet.tables.app_sessions = { columns: [], rows: [] }; },
    packet => { packet.tables.app_users.columns.push('injected'); },
    packet => { packet.tables.app_credentials.rows[0][1] = { type: 'blob', base64: '!!!!' }; },
    packet => { packet.files[0].fileName = '../escape.media'; },
    packet => { packet.files[0].sha256 = '0'.repeat(64); },
    packet => { packet.files[0].size = 50 * 1024 * 1024 + 1; },
    packet => { packet.tables.app_state.rows[0][1] = '{invalid'; },
    packet => {
      const state = JSON.parse(packet.tables.app_state.rows[0][1]);
      state.records[0].attachments[0].id = randomUUID();
      packet.tables.app_state.rows[0][1] = JSON.stringify(state);
    }
  ];
  for (const mutate of mutations) {
    const packet = JSON.parse(gunzipSync(original).toString('utf8'));
    mutate(packet);
    writePacket(f, saved.id, packet);
    assert.throws(() => f.backup.restore(f.admin, saved.id, '恢复备份'), { status: 400 });
    assert.equal(f.data.db.prepare('SELECT value FROM app_state').get().value, rawState);
    assert.ok(f.data.authenticate(f.adminSession.token));
  }
  writeFileSync(archive(f, saved.id), 'not gzip');
  assert.throws(() => f.backup.restore(f.admin, saved.id, '恢复备份'), { status: 400 });
  writeFileSync(archive(f, saved.id), original);
});

test('数据库恢复中途失败会回滚全部表及会话，保留安全快照和原文件', t => {
  const f = fixture(t);
  const saved = f.backup.create(f.admin);
  f.data.updateRecord(f.admin, f.record.id, { topic: '恢复前最新记录', reason: '测试回滚' }, f.media.canonicalize);
  const before = f.data.db.prepare('SELECT value FROM app_state').get().value;
  const mediaFiles = readdirSync(path.join(f.directory, 'attachments')).sort();
  f.data.db.exec(`CREATE TRIGGER reject_restore BEFORE INSERT ON app_state
    BEGIN SELECT RAISE(ABORT, 'restore test failure'); END;`);
  assert.throws(() => f.backup.restore(f.admin, saved.id, '恢复备份'), /restore test failure/);
  assert.equal(f.data.db.prepare('SELECT value FROM app_state').get().value, before);
  assert.ok(f.data.authenticate(f.adminSession.token));
  assert.deepEqual(readdirSync(path.join(f.directory, 'attachments')).sort(), mediaFiles);
  assert.equal(f.backup.list(f.admin).length, 2);
});

test('审计失败时恢复整体回滚，备份锁释放后仍可再次创建', t => {
  const f = fixture(t);
  f.data.db.exec('CREATE TABLE upload_receipts (request_id TEXT PRIMARY KEY, attachment_id TEXT NOT NULL)');
  f.data.db.prepare('INSERT INTO upload_receipts VALUES (?, ?)').run('pending', f.attachment.id);
  const saved = f.backup.create(f.admin);
  f.data.updateRecord(f.admin, f.record.id, { topic: '仍须保留', reason: '验证审计回滚' }, f.media.canonicalize);
  f.rejectRestoreAudit();
  assert.throws(() => f.backup.restore(f.admin, saved.id, '恢复备份'), /模拟审计写入失败/);
  assert.equal(f.data.read().records[0].topic, '仍须保留');
  assert.ok(f.data.authenticate(f.adminSession.token));
  assert.equal(f.data.db.prepare('SELECT count(*) AS count FROM upload_receipts').get().count, 1);
  assert.ok(f.backup.create(f.admin).id);
});

test('列表忽略非系统文件，外部事务或关闭状态不执行备份', t => {
  const f = fixture(t);
  const saved = f.backup.create(f.admin);
  writeFileSync(path.join(f.directory, 'backups', 'notes.json.gz'), 'not a backup');
  writeFileSync(archive(f, randomUUID()), 'invalid gzip');
  assert.deepEqual(f.backup.list(f.admin).map(row => row.id), [saved.id]);
  f.data.db.exec('BEGIN IMMEDIATE');
  assert.throws(() => f.backup.create(f.admin), { status: 409 });
  f.data.db.exec('ROLLBACK');
  assert.ok(f.backup.create(f.admin).id);
  f.backup.close();
  assert.throws(() => f.backup.list(f.admin), { status: 503 });
});

test('自动备份跨服务重启使用最近成功时间，到期和文件丢失时创建新备份', t => {
  const f = fixture(t);
  const day = 24 * 60 * 60 * 1000;
  const initial = Date.parse('2026-11-17T18:00:00+08:00');
  let now = initial;
  const settings = { db: f.data.db, directory: f.directory, authorize: f.data.authorizeAdmin, clock: () => now };
  const first = createBackups(settings);
  const saved = first.createIfDue(f.admin, day);
  assert.equal(saved.createdAt, new Date(initial).toISOString());
  first.close();
  now += day / 2;
  const restarted = createBackups(settings);
  assert.equal(restarted.createIfDue(f.admin, day), null);
  now += day / 2;
  const due = restarted.createIfDue(f.admin, day);
  assert.equal(due.createdAt, new Date(initial + day).toISOString());
  assert.equal(restarted.createIfDue(f.admin, day), null);
  unlinkSync(archive(f, due.id));
  assert.ok(restarted.createIfDue(f.admin, day).id);
  restarted.close();
});
