'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const test = require('node:test');
const { createData } = require('../backend/data');
const { productionOptions } = require('../scripts/start-production.cjs');

const settings = {
  WARD_ROUND_PUBLIC_ORIGIN: 'https://ward.example.org',
  WARD_ROUND_MYSQL_CONFIG: path.join(os.tmpdir(), 'ward-config.json'),
  WARD_ROUND_DATA_DIR: path.join(os.tmpdir(), 'ward-data'),
  WARD_ROUND_ADMIN_PASSWORD: 'synthetic-password-for-check',
  WARD_ROUND_INITIAL_DEPARTMENT: '验收科室'
};
const mysql = () => ({ database: 'ward_round' });

test('正式入口拒绝非 HTTPS、仓库内配置和演示数据库', () => {
  assert.throws(() => productionOptions({ ...settings, WARD_ROUND_PUBLIC_ORIGIN: 'http://ward.example.org' }, mysql), /HTTPS/);
  assert.throws(() => productionOptions({ ...settings, WARD_ROUND_MYSQL_CONFIG: path.resolve(__dirname, '../config/mysql.example.json') }, mysql), /源码目录之外/);
  assert.throws(() => productionOptions(settings, () => ({ database: 'ward_round_test' })), /测试库/);
  assert.throws(() => productionOptions({ ...settings, WARD_ROUND_ADMIN_PASSWORD: 'short' }, mysql), /16/);
  const withoutPassword = productionOptions({ ...settings, WARD_ROUND_ADMIN_PASSWORD: undefined }, mysql);
  assert.throws(withoutPassword.initialState, /首次建库/);
});

test('正式初始化仅创建配置中的科室与管理员，无演示教师、排班或记录', t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ward-handoff-seed-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const {initialState, passwords} = productionOptions(settings, mysql);
  const db = createData({databasePath:path.join(folder,'clean.sqlite'),initialState,passwords});
  try {
    const snapshot = db.read();
    assert.deepEqual(snapshot.departments.map(d=>d.name),['验收科室']);
    assert.deepEqual(snapshot.users.map(u=>u.id),['admin']);
    for (const key of ['teachers','rules','tasks','records']) assert.deepEqual(snapshot[key],[]);
    assert.ok(db.login('admin', settings.WARD_ROUND_ADMIN_PASSWORD));
    assert.equal(db.hasDefaultCredentials(),false);
  } finally { db.close(); }
});
