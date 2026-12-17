'use strict';

const path = require('node:path');
const { mysqlConfig } = require('../backend/mysql');

const sourceRoot = path.resolve(__dirname, '..');

function deploymentPath(value, name) {
  if (!value || !path.isAbsolute(value)) throw new Error(name + ' 必须指向项目目录外的绝对路径。');
  const relative = path.relative(sourceRoot, path.resolve(value));
  if (!relative || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))) {
    throw new Error(name + ' 必须放在源码目录之外。');
  }
  return path.resolve(value);
}

function productionOptions(env = process.env, loadMysql = mysqlConfig) {
  const publicOrigin = env.WARD_ROUND_PUBLIC_ORIGIN;
  let origin;
  try { origin = new URL(publicOrigin); } catch {}
  if (origin?.protocol !== 'https:' || origin.pathname !== '/' || origin.username || origin.password || origin.search || origin.hash) {
    throw new Error('请配置 WARD_ROUND_PUBLIC_ORIGIN 为可信 HTTPS 站点地址。');
  }
  const mysqlFile = deploymentPath(env.WARD_ROUND_MYSQL_CONFIG, 'WARD_ROUND_MYSQL_CONFIG');
  const dataDirectory = deploymentPath(env.WARD_ROUND_DATA_DIR, 'WARD_ROUND_DATA_DIR');
  const mysql = loadMysql(mysqlFile);
  if (!mysql?.database || /(?:^|[_-])(?:test|demo|preview)(?:$|[_-])/i.test(mysql.database)) {
    throw new Error('交接版需配置独立的业务 MySQL 数据库，不能使用演示或测试库。');
  }
  const bootstrapPassword = env.WARD_ROUND_ADMIN_PASSWORD;
  if (bootstrapPassword !== undefined &&
      (bootstrapPassword.trim().length < 16 || Buffer.byteLength(bootstrapPassword) > 1024)) {
    throw new Error('初始管理员密码必须至少 16 个字符，且不超过 1024 字节。');
  }
  return {
    mysql, publicOrigin, dataDirectory, requireIndividualPasswords: true,
    host: env.WARD_ROUND_HOST || '127.0.0.1',
    port: Number(env.WARD_ROUND_PORT ?? 8787),
    tlsKey: env.WARD_ROUND_TLS_KEY, tlsCert: env.WARD_ROUND_TLS_CERT,
    passwords: bootstrapPassword ? { admin: bootstrapPassword } : undefined,
    initialState() {
      if (!bootstrapPassword) throw new Error('首次建库需提供 WARD_ROUND_ADMIN_PASSWORD。');
      const deptName = env.WARD_ROUND_INITIAL_DEPARTMENT?.trim();
      if (!deptName || deptName.length > 80) throw new Error('首次建库需配置 WARD_ROUND_INITIAL_DEPARTMENT（最多 80 字）。');
      const deptId = 'initial-department';
      return {
        sequence: 0, departments: [{ id: deptId, name: deptName }],
        users: [{ id: 'admin', name: '教务管理员', deptId, role: 'admin' }],
        teachers: [], activityTypes: [], rules: [], tasks: [], records: [], ruleHistoryVersion: 1
      };
    }
  };
}

async function main() {
  const { startServer } = require('../server');
  const server = await startServer(productionOptions());
  console.log('教学查房服务已启动：' + server.wardRoundUrl + '/');
}

module.exports = { productionOptions, main };
