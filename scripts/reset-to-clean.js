#!/usr/bin/env node
// 把已运行过的联调库重置为干净初始环境。
// 保留：系统基础配置（科室、活动类型、上报入口）、4 个正式账号、证书。
// 清空：全部演示业务数据（排班规则、任务、记录）、多余账号、附件、日志、会话、上传收据。
//
// 用法：
//   node scripts/reset-to-clean.js --dry-run   仅打印将要执行的动作，不落库
//   node scripts/reset-to-clean.js             正式执行（需先停服务并备份）

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const dryRun = process.argv.includes('--dry-run');
const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT, '.ward-round-data');
const DB_PATH = path.join(DATA_DIR, 'ward-round.sqlite');
const STATE_KEY = 'teaching-rounds-demo-v1';

// 干净环境保留的账号（ID -> 姓名、科室、角色、启用）
const KEEP_USERS = [
  { id: 'admin', name: '教务管理员', deptId: 'medicine', role: 'admin', active: true },
  { id: 'teacher1', name: '李老师', deptId: 'medicine', role: 'staff', active: true },
  { id: 'teacher2', name: '周老师', deptId: 'surgery', role: 'staff', active: true },
  { id: 'teacher3', name: '赵老师', deptId: 'pediatrics', role: 'staff', active: true }
];

// app_state 顶层字段：保留基础配置，清空业务数据
const KEEP_STATE_KEYS = [
  'departments', 'activityTypes', 'applications',
  'activityPlans', 'reminderRules', 'notificationJobs', 'notificationQueueInfo'
];

function main() {
  if (!fs.existsSync(DB_PATH)) throw new Error('数据库不存在：' + DB_PATH);
  const db = new DatabaseSync(DB_PATH);
  const log = (...a) => console.log(...a);

  log(dryRun ? '=== DRY RUN（不落库）===' : '=== 正式清理 ===');

  // ---- 读取现状并计算将要做的改动 ----
  const stateRow = db.prepare('SELECT value FROM app_state WHERE key = ?').get(STATE_KEY);
  if (!stateRow) throw new Error('app_state 缺少 key=' + STATE_KEY);
  const state = JSON.parse(stateRow.value);

  const cleared = {};
  for (const key of Object.keys(state)) {
    if (KEEP_STATE_KEYS.includes(key) || !Array.isArray(state[key])) continue;
    cleared[key] = state[key].length;
    state[key] = [];
  }
  state.teachers = KEEP_USERS
    .filter((u) => u.role !== 'admin' && u.id !== 'phone')
    .map((u) => ({ id: u.id, name: u.name, deptId: u.deptId, active: u.active }));
  state.users = KEEP_USERS.map((u) => ({ ...u }));

  const allUsers = db.prepare('SELECT id FROM app_users').all().map((r) => r.id);
  const keepIds = KEEP_USERS.map((u) => u.id);
  const removeIds = allUsers.filter((id) => !keepIds.includes(id));

  const tables = ['app_audit', 'app_sessions', 'attachments', 'upload_receipts', 'app_late_grants'];
  const tableCounts = {};
  for (const t of tables) tableCounts[t] = db.prepare('SELECT COUNT(*) n FROM ' + t).get().n;

  const attachmentsDir = path.join(DATA_DIR, 'attachments');
  const uploadsDir = path.join(DATA_DIR, 'uploads');
  const mediaFiles = fs.existsSync(attachmentsDir)
    ? fs.readdirSync(attachmentsDir).filter((f) => f.endsWith('.media')) : [];
  const uploadDirs = fs.existsSync(uploadsDir)
    ? fs.readdirSync(uploadsDir).filter((d) => fs.statSync(path.join(uploadsDir, d)).isDirectory()) : [];

  log('业务数据清空:', JSON.stringify(cleared));
  log('教师名录重建:', state.teachers.map((t) => t.name + '(' + t.id + ')').join(', '));
  log('删除账号:', removeIds.join(', ') || '(无)');
  log('关联表清空:', JSON.stringify(tableCounts));
  log('删除媒体文件:', mediaFiles.length, '个；上传残留目录:', uploadDirs.length, '个');

  // ---- 写操作：全部包在事务里，且受 dry-run 控制 ----
  if (!dryRun) {
    db.exec('BEGIN');
    db.prepare('UPDATE app_state SET value = ? WHERE key = ?').run(JSON.stringify(state), STATE_KEY);
    for (const u of KEEP_USERS) {
      db.prepare('UPDATE app_users SET name = ?, dept_id = ?, role = ?, active = ? WHERE id = ?')
        .run(u.name, u.deptId, u.role, u.active ? 1 : 0, u.id);
    }
    for (const id of removeIds) {
      db.prepare('DELETE FROM app_credentials WHERE user_id = ?').run(id);
      db.prepare('DELETE FROM app_users WHERE id = ?').run(id);
    }
    for (const t of tables) db.exec('DELETE FROM ' + t);
    db.exec('COMMIT');

    for (const f of mediaFiles) fs.unlinkSync(path.join(attachmentsDir, f));
    for (const d of uploadDirs) fs.rmSync(path.join(uploadsDir, d), { recursive: true, force: true });
  }

  const integrity = db.prepare('PRAGMA integrity_check').get().integrity_check;
  log('数据库完整性:', integrity);
  log('最终账号:', db.prepare('SELECT id FROM app_users ORDER BY id').all().map((r) => r.id).join(', '));
  db.close();
  log(dryRun ? '=== DRY RUN 结束，未做任何改动 ===' : '=== 清理完成 ===');
}

try {
  main();
} catch (err) {
  console.error('清理失败:', err.message);
  process.exitCode = 1;
}
