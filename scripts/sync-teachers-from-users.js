// 一次性迁移：教师名录改为登录账号的派生视图。
// 1) 为历史名录里存在、但账号表里缺失的教师补建 staff 账号（沿用原 ID，保住历史记录里的教师姓名）
// 2) 把历史记录里指向旧教师 ID 的引用迁移到现有账号 ID
// 3) 重建 app_state.teachers，使其与账号表一致
// 用法：node scripts/sync-teachers-from-users.js [--dry-run]
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const root = path.resolve(__dirname, '..');
const dbPath = path.join(root, '.ward-round-data', 'ward-round.sqlite');
const dryRun = process.argv.includes('--dry-run');

const ID_ALIASES = {
  'teacher-pediatrics': 'teacher3',
  'teacher-surgery': 'teacher2'
};
const MISSING_ACCOUNTS = [
  { id: 'teacher-medicine-1', name: '张老师', deptId: 'medicine' },
  { id: 'teacher-medicine-2', name: '王老师', deptId: 'medicine' }
];
const DEFAULT_PASSWORD = '123456';

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  return { salt, hash: crypto.scryptSync(password, salt, 32) };
}

const db = new DatabaseSync(dbPath);
try {
  db.exec('BEGIN IMMEDIATE');
  let stateRow = db.prepare("SELECT value FROM app_state WHERE key = 'teaching-rounds-demo-v1'").get();
  if (!stateRow) throw new Error('找不到业务数据 app_state。');
  const snapshot = JSON.parse(stateRow.value);

  // 1) 补建缺失账号
  let accountsAdded = 0;
  for (const item of MISSING_ACCOUNTS) {
    if (db.prepare('SELECT id FROM app_users WHERE id = ?').get(item.id)) continue;
    if (!dryRun) {
      db.prepare('INSERT INTO app_users (id, name, dept_id, role, active) VALUES (?, ?, ?, ?, 1)')
        .run(item.id, item.name, item.deptId, 'staff');
      const { salt, hash } = hashPassword(DEFAULT_PASSWORD);
      db.prepare('INSERT INTO app_credentials (user_id, salt, password_hash) VALUES (?, ?, ?)')
        .run(item.id, salt, hash);
    }
    accountsAdded++;
  }

  // 2) 迁移历史记录里的教师 ID
  let refsMigrated = 0;
  const migrate = (record) => {
    if (!record || !Object.hasOwn(ID_ALIASES, record.teacherId)) return;
    if (!dryRun) record.teacherId = ID_ALIASES[record.teacherId];
    refsMigrated++;
  };
  for (const record of snapshot.records || []) {
    migrate(record);
    for (const revision of record.revisions || []) migrate(revision.previous);
  }

  // 3) 从账号表重建教师名录
  const users = db.prepare('SELECT id, name, dept_id AS deptId, role, active FROM app_users ORDER BY rowid').all()
    .map((user) => ({ ...user, active: Boolean(user.active) }));
  const derived = users
    .filter((user) => user.role !== 'admin' && user.id !== 'phone')
    .map((user) => ({ id: user.id, name: user.name, deptId: user.deptId, active: user.active }));
  const accountIds = new Set(users.map((user) => user.id));
  const legacy = (snapshot.teachers || []).filter((teacher) => teacher?.id && !accountIds.has(teacher.id));
  const teachers = [...derived, ...legacy];
  if (!dryRun) {
    snapshot.teachers = teachers;
    db.prepare("UPDATE app_state SET value = ? WHERE key = 'teaching-rounds-demo-v1'")
      .run(JSON.stringify(snapshot));
  }

  if (dryRun) db.exec('ROLLBACK');
  else db.exec('COMMIT');

  console.log(JSON.stringify({
    dryRun, accountsAdded, refsMigrated,
    accounts: users.map((u) => ({ id: u.id, name: u.name, role: u.role, deptId: u.deptId, active: u.active })),
    teachers: teachers.map((t) => ({ id: t.id, name: t.name, deptId: t.deptId }))
  }, null, 2));
} catch (error) {
  db.exec('ROLLBACK');
  throw error;
} finally {
  db.close();
}
