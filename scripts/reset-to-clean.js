#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createBackups } = require('../backend/backup');
const { createUploads } = require('../backend/uploads');

const stateKey = 'teaching-rounds-demo-v1';
const keepUsers = [
  { id: 'admin', name: '教务管理员', deptId: 'medicine', role: 'admin', active: true },
  { id: 'teacher1', name: '李老师', deptId: 'medicine', role: 'staff', active: true },
  { id: 'teacher2', name: '周老师', deptId: 'surgery', role: 'staff', active: true },
  { id: 'teacher3', name: '赵老师', deptId: 'pediatrics', role: 'staff', active: true }
];
const keepIds = new Set(keepUsers.map(user => user.id));

function resetToClean({ directory, dryRun = false, log = console.log }) {
  const root = fs.realpathSync(directory);
  const databasePath = path.join(root, 'ward-round.sqlite');
  if (!fs.lstatSync(databasePath).isFile()) throw new Error('联调数据库路径无效。');
  const db = new DatabaseSync(databasePath, { readOnly: dryRun });
  try {
    const version = db.prepare('PRAGMA data_version');
    const dataVersion = version.get().data_version;
    const row = db.prepare('SELECT value FROM app_state WHERE key = ?').get(stateKey);
    if (!row) throw new Error('联调库尚未初始化。');
    const state = JSON.parse(row.value);
    const accounts = db.prepare(`SELECT u.id, u.name, u.role, u.active,
      length(c.salt) AS saltLength, length(c.password_hash) AS hashLength
      FROM app_users u LEFT JOIN app_credentials c ON u.id = c.user_id`).all();
    const hasPassword = account => account?.saltLength === 16 && account?.hashLength === 32;
    const missing = keepUsers.filter(user => !hasPassword(accounts.find(account => account.id === user.id)));
    if (missing.length) throw new Error('以下保留账号缺失或没有密码，清理已停止：' + missing.map(user => user.id).join('、'));
    for (const user of keepUsers) {
      if (!state.departments.some(item => item.id === user.deptId && item.active !== false)) {
        throw new Error('保留账号的目标科室不存在或已停用，清理已停止：' + user.deptId);
      }
    }
    const admin = accounts.find(account => account.role === 'admin' && account.active && hasPassword(account));
    if (!admin) throw new Error('没有可用的管理员账号，无法创建清理前备份。');
    const removeIds = accounts.filter(user => !keepIds.has(user.id)).map(user => user.id);
    const mediaFiles = db.prepare('SELECT file_name FROM attachments').all().map(item => item.file_name);
    const tables = ['app_audit', 'app_sessions', 'attachments', 'app_late_grants'];
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'upload_receipts'").get()) tables.push('upload_receipts');
    log('将清空排班、任务、上报和提醒队列，清理', mediaFiles.length, '个已登记附件。');
    log('保留账号：', [...keepIds].join('、'), '；删除账号：', removeIds.join('、') || '无');
    if (dryRun) return { dryRun, removeIds, mediaCount: mediaFiles.length };
    if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('数据库完整性检查失败。');

    const backups = createBackups({ db, directory: root, authorize: () => admin });
    let backup;
    try { backup = backups.create(admin); } finally { backups.close(); }
    log('已创建完整备份（含附件）：', path.join(root, 'backups', backup.id + '.json.gz'));

    db.exec('BEGIN IMMEDIATE');
    try {
      if (version.get().data_version !== dataVersion) throw new Error('数据库仍有其他进程写入。请停服务后重试。');
      const updateAccount = db.prepare('UPDATE app_users SET name = ?, dept_id = ?, role = ?, active = 1 WHERE id = ?');
      for (const user of keepUsers) updateAccount.run(user.name, user.deptId, user.role, user.id);
      for (const table of tables) db.exec('DELETE FROM ' + table);
      for (const id of removeIds) {
        db.prepare('DELETE FROM app_credentials WHERE user_id = ?').run(id);
        db.prepare('DELETE FROM app_users WHERE id = ?').run(id);
      }
      state.rules = [];
      state.tasks = [];
      state.records = [];
      state.notificationJobs = [];
      delete state.notificationQueueInfo;
      state.users = keepUsers.map(user => ({ ...user }));
      state.teachers = keepUsers.filter(user => user.role === 'staff')
        .map(({ id, name, deptId, active }) => ({ id, name, deptId, active }));
      if (state.userApplications) state.userApplications = Object.fromEntries(Object.entries(state.userApplications)
        .filter(([id]) => keepIds.has(id)));
      db.prepare('UPDATE app_state SET value = ? WHERE key = ?').run(JSON.stringify(state), stateKey);
      db.exec('COMMIT');
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }

    const warnings = [];
    const attachments = path.join(root, 'attachments');
    for (const file of mediaFiles) {
      try {
        if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.media$/i.test(file)) throw new Error('附件文件名无效。');
        const target = path.join(attachments, file);
        if (fs.realpathSync(attachments) !== attachments || !fs.lstatSync(target).isFile()) throw new Error('附件存储路径已变化。');
        fs.unlinkSync(target);
      } catch (error) { warnings.push('附件文件清理失败 ' + file + '：' + error.message); }
    }
    const uploads = path.join(root, 'uploads');
    if (fs.existsSync(uploads)) {
      try { createUploads({ directory: uploads, save() {} }).invalidate(); }
      catch (error) { warnings.push('上传临时目录清理失败：' + error.message); }
    }
    return { dryRun, backupId: backup.id, removeIds, mediaCount: mediaFiles.length, warnings };
  } finally { db.close(); }
}

if (require.main === module) {
  try {
    const args = process.argv.slice(2);
    if (args.some(arg => arg !== '--dry-run')) throw new Error('用法：node scripts/reset-to-clean.js [--dry-run]');
    const result = resetToClean({ directory: path.resolve(__dirname, '..', '.ward-round-data'), dryRun: args.includes('--dry-run') });
    if (result.dryRun) console.log('预览完成。');
    else if (result.warnings.length) {
      console.warn('数据库已清理，部分磁盘文件需要检查：\n' + result.warnings.join('\n'));
      process.exitCode = 1;
    } else console.log('清理完成。');
  } catch (error) {
    console.error('清理失败：' + error.message);
    process.exitCode = 1;
  }
}

module.exports = { resetToClean };
