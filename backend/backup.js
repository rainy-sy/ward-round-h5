'use strict';

const { createHash, randomUUID } = require('node:crypto');
const {
  closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync,
  readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync
} = require('node:fs');
const path = require('node:path');
const { gzipSync, gunzipSync } = require('node:zlib');

const maximumBytes = 512 * 1024 * 1024;
const uuid = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
const idPattern = new RegExp('^' + uuid + '$', 'i');
const mediaPattern = new RegExp('^' + uuid + '\\.media$', 'i');
const archivePattern = new RegExp('^(' + uuid + ')\\.json\\.gz$', 'i');
const format = 'ward-round-backup';
const tableColumns = {
  app_state: ['key', 'value'],
  app_users: ['id', 'name', 'dept_id', 'role', 'active'],
  app_credentials: ['user_id', 'salt', 'password_hash'],
  app_meta: ['key', 'value'],
  app_audit: ['id', 'actor_id', 'actor_name', 'action', 'entity_type', 'entity_id', 'at', 'reason', 'before_json', 'after_json'],
  app_late_grants: ['id', 'task_id', 'dept_id', 'authorized_by', 'authorized_at', 'expires_at', 'reason', 'used_at', 'record_id'],
  attachments: ['id', 'owner_id', 'owner_dept_id', 'name', 'type', 'size', 'duration', 'file_name']
};
const deletionOrder = ['app_credentials', 'app_late_grants', 'app_audit', 'attachments', 'app_users', 'app_state', 'app_meta'];

function fail(status, message) {
  throw Object.assign(new Error(message), { status, code: 'BACKUP_ERROR' });
}

function assert(condition, message) {
  if (!condition) fail(400, message);
}

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function keysMatch(value, expected) {
  if (!object(value)) return false;
  const keys = Object.keys(value);
  return keys.length === expected.length && expected.every(key => Object.hasOwn(value, key));
}

function hash(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function binary(bytes) {
  return { type: 'blob', base64: Buffer.from(bytes).toString('base64') };
}

function encode(value) {
  if (value instanceof Uint8Array) return binary(value);
  if (typeof value === 'bigint') return { type: 'integer', decimal: value.toString() };
  return value;
}

function decodeBase64(text, limit, label) {
  assert(typeof text === 'string' && text.length <= Math.ceil(limit / 3) * 4, label + '大小无效。');
  assert(text.length % 4 === 0 && !/[^A-Za-z0-9+/=]/.test(text), label + '编码无效。');
  const bytes = Buffer.from(text, 'base64');
  assert(bytes.length <= limit && bytes.toString('base64') === text, label + '编码无效。');
  return bytes;
}

function decode(value, column) {
  if (value === null) {
    assert(!column.notnull && !column.pk, '备份中存在空的必填字段。');
    return null;
  }
  if (column.type === 'BLOB') {
    assert(keysMatch(value, ['type', 'base64']) && value.type === 'blob', '备份二进制字段格式无效。');
    return decodeBase64(value.base64, 1024 * 1024, '备份二进制字段');
  }
  if (column.type === 'INTEGER') {
    if (keysMatch(value, ['type', 'decimal']) && value.type === 'integer') {
      assert(typeof value.decimal === 'string' && /^-?(0|[1-9]\d{0,18})$/.test(value.decimal), '备份整数字段无效。');
      const integer = BigInt(value.decimal);
      assert(integer >= -(2n ** 63n) && integer < 2n ** 63n, '备份整数字段超出范围。');
      return integer;
    }
    assert(Number.isSafeInteger(value), '备份整数字段无效。');
    return value;
  }
  if (column.type === 'REAL') {
    assert(typeof value === 'number' && Number.isFinite(value), '备份数值字段无效。');
    return value;
  }
  assert(column.type === 'TEXT' && typeof value === 'string', '备份文字字段无效。');
  return value;
}

function createBackups({ db, directory, authorize, audit }) {
  if (!db || typeof authorize !== 'function' || !path.isAbsolute(directory || '')) {
    throw new Error('备份服务需要数据库、绝对存储目录及权限校验。');
  }
  mkdirSync(directory, { recursive: true });
  const root = realpathSync(directory);
  const backups = path.join(root, 'backups');
  const attachments = path.join(root, 'attachments');
  for (const child of [backups, attachments]) {
    mkdirSync(child, { recursive: true });
    if (realpathSync(child) !== child || lstatSync(child).isSymbolicLink()) throw new Error('备份存储目录无效。');
  }
  let closed = false;
  let busy = false;

  function authorized(actor) {
    if (closed) fail(503, '备份服务已关闭。');
    const user = authorize(actor) || actor;
    if (!user || user.role !== 'admin') fail(403, '备份恢复需要教务管理员权限。');
    return user;
  }

  function schemas() {
    return Object.fromEntries(Object.entries(tableColumns).map(([table, names]) => {
      const columns = db.prepare('PRAGMA table_info("' + table + '")').all();
      assert(columns.length === names.length && names.every((name, index) => columns[index].name === name),
        '数据库结构与备份版本不兼容，请联系管理员。');
      assert(columns.every(column => ['TEXT', 'INTEGER', 'REAL', 'BLOB'].includes(column.type)), '数据库字段类型不兼容。');
      return [table, columns];
    }));
  }

  function archivePath(id) {
    if (typeof id !== 'string' || !idPattern.test(id)) fail(404, '找不到这份备份。');
    return path.join(backups, id + '.json.gz');
  }

  function safeFile(file, limit) {
    const stats = lstatSync(file);
    assert(stats.isFile() && !stats.isSymbolicLink() && stats.size > 0 && stats.size <= limit,
      '备份文件大小或类型无效。');
    return stats;
  }

  function atomicWrite(destination, bytes) {
    const temporary = destination + '.' + randomUUID() + '.tmp';
    let descriptor;
    try {
      descriptor = openSync(temporary, 'wx');
      writeFileSync(descriptor, bytes);
      fsyncSync(descriptor);
      closeSync(descriptor);
      descriptor = undefined;
      renameSync(temporary, destination);
    } catch (error) {
      if (descriptor !== undefined) closeSync(descriptor);
      if (existsSync(temporary)) unlinkSync(temporary);
      throw error;
    }
  }

  function rowsFrom(tables, table) {
    return tables[table].rows.map(values => Object.fromEntries(tables[table].columns.map((name, index) => [name, values[index]])));
  }

  function validate(packet, expectedId) {
    assert(keysMatch(packet, ['format', 'version', 'id', 'createdAt', 'tables', 'files']), '备份包结构无效。');
    assert(packet.format === format && packet.version === 1 && packet.id === expectedId && idPattern.test(packet.id), '备份格式或版本不受支持。');
    assert(typeof packet.createdAt === 'string' && Number.isFinite(Date.parse(packet.createdAt))
      && new Date(packet.createdAt).toISOString() === packet.createdAt, '备份时间无效。');
    assert(keysMatch(packet.tables, Object.keys(tableColumns)), '备份包含缺失或不允许的数据表。');
    const current = schemas();
    const tables = {};
    for (const [table, columns] of Object.entries(current)) {
      const data = packet.tables[table];
      assert(keysMatch(data, ['columns', 'rows']) && Array.isArray(data.columns) && Array.isArray(data.rows), '备份数据表结构无效。');
      assert(data.columns.length === columns.length && columns.every((column, index) => data.columns[index] === column.name), '备份数据表字段不匹配。');
      const rows = data.rows.map(row => {
        assert(Array.isArray(row) && row.length === columns.length, '备份数据行无效。');
        return row.map((value, index) => decode(value, columns[index]));
      });
      tables[table] = { columns: [...data.columns], rows };
    }
    assert(Array.isArray(packet.files), '备份附件清单无效。');
    const media = rowsFrom(tables, 'attachments');
    assert(media.length === packet.files.length, '备份附件数量与元数据不一致。');
    const packagedFiles = new Map();
    for (const file of packet.files) {
      assert(keysMatch(file, ['fileName', 'attachmentId', 'size', 'sha256', 'base64'])
        && typeof file.fileName === 'string' && mediaPattern.test(file.fileName)
        && !packagedFiles.has(file.fileName), '备份附件清单无效或重复。');
      packagedFiles.set(file.fileName, file);
    }
    const files = new Map();
    const attachmentIds = new Set();
    for (const row of media) {
      assert(typeof row.id === 'string' && idPattern.test(row.id) && !attachmentIds.has(row.id), '备份附件编号无效或重复。');
      attachmentIds.add(row.id);
      assert(typeof row.file_name === 'string' && mediaPattern.test(row.file_name) && !files.has(row.file_name), '备份附件路径无效或重复。');
      const file = packagedFiles.get(row.file_name);
      assert(file && file.attachmentId === row.id, '备份附件内容与元数据不匹配。');
      const size = Number(row.size);
      assert(typeof row.type === 'string' && /^(image|audio|video)\/[a-z0-9.+-]+$/.test(row.type), '备份附件类型无效。');
      const limit = typeof row.type === 'string' && row.type.startsWith('image/') ? 10 * 1024 * 1024 : 50 * 1024 * 1024;
      assert(Number.isSafeInteger(size) && size > 0 && size <= limit && file.size === size, '备份附件大小无效。');
      assert(typeof file.sha256 === 'string' && /^[a-f0-9]{64}$/.test(file.sha256), '备份附件校验值无效。');
      const bytes = decodeBase64(file.base64, limit, '备份附件');
      assert(bytes.length === size && hash(bytes) === file.sha256, '备份附件损坏或不完整。');
      files.set(row.file_name, bytes);
    }
    const snapshots = rowsFrom(tables, 'app_state');
    assert(snapshots.length === 1 && snapshots[0].key === 'teaching-rounds-demo-v1', '备份业务状态无效。');
    let snapshot;
    try { snapshot = JSON.parse(snapshots[0].value); } catch { fail(400, '备份业务状态无法读取。'); }
    assert(object(snapshot) && ['departments', 'users', 'teachers', 'activityTypes', 'rules', 'tasks', 'records']
      .every(key => Array.isArray(snapshot[key])), '备份业务状态结构无效。');
    for (const record of snapshot.records) {
      assert(object(record) && Array.isArray(record.attachments) && (!record.revisions || Array.isArray(record.revisions)), '备份记录结构无效。');
      const refs = [...record.attachments, ...(record.revisions || []).flatMap(revision => {
        assert(object(revision) && object(revision.previous) && Array.isArray(revision.previous.attachments), '备份更正历史结构无效。');
        return revision.previous.attachments;
      })];
      assert(refs.every(ref => object(ref) && attachmentIds.has(ref.id)), '备份记录存在缺失附件。');
    }
    const users = rowsFrom(tables, 'app_users');
    const credentials = rowsFrom(tables, 'app_credentials');
    assert(snapshot.users.length === users.length && snapshot.users.every(user => users.some(row =>
      row.id === user.id && row.name === user.name && row.dept_id === user.deptId
      && row.role === user.role && Boolean(Number(row.active)) === (user.active !== false))), '备份用户资料与身份表不一致。');
    assert(credentials.every(credential => users.some(user => user.id === credential.user_id)
      && credential.salt.length === 16 && credential.password_hash.length === 32), '备份登录凭证不完整。');
    assert(users.some(user => user.role === 'admin' && Number(user.active) === 1
      && credentials.some(credential => credential.user_id === user.id)), '备份中没有可用的管理员账号。');
    assert(rowsFrom(tables, 'app_meta').some(row => row.key === 'credentials_initialized' && row.value === '1'), '备份账号初始化信息缺失。');
    return { tables, files };
  }

  function metadata(packet, size) {
    return { id: packet.id, createdAt: packet.createdAt, size,
      name: 'ward-round-' + packet.createdAt.replace(/[:.]/g, '-') + '.json.gz' };
  }

  function load(id) {
    const file = archivePath(id);
    let packet;
    let stats;
    try {
      stats = safeFile(file, maximumBytes);
      const bytes = gunzipSync(readFileSync(file), { maxOutputLength: maximumBytes });
      packet = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch (error) {
      if (error.status) throw error;
      if (error.code === 'ENOENT') fail(404, '找不到这份备份。');
      fail(400, '备份文件损坏或超出支持大小。');
    }
    const decoded = validate(packet, id);
    return { packet, decoded, metadata: metadata(packet, stats.size), path: file };
  }

  function writeArchive(actor) {
    const id = randomUUID();
    const packet = { format, version: 1, id, createdAt: new Date().toISOString(), tables: {}, files: [] };
    for (const [table, columns] of Object.entries(schemas())) {
      const statement = db.prepare('SELECT * FROM "' + table + '"');
      statement.setReadBigInts(true);
      packet.tables[table] = {
        columns: columns.map(column => column.name),
        rows: statement.all().map(row => columns.map(column => encode(row[column.name])))
      };
    }
    for (const row of db.prepare('SELECT id, file_name, size FROM attachments').all()) {
      assert(mediaPattern.test(row.file_name), '附件存储路径无效，无法创建备份。');
      const file = path.join(attachments, row.file_name);
      assert(safeFile(file, 50 * 1024 * 1024).size === row.size, '附件文件不完整，无法创建备份。');
      const bytes = readFileSync(file);
      packet.files.push({ fileName: row.file_name, attachmentId: row.id, size: row.size, sha256: hash(bytes), base64: bytes.toString('base64') });
    }
    validate(packet, id);
    const json = Buffer.from(JSON.stringify(packet));
    if (json.length > maximumBytes) fail(413, '备份数据超过512MB，请联系管理员调整存储方案。');
    const compressed = gzipSync(json);
    if (compressed.length > maximumBytes) fail(413, '备份文件超过512MB。');
    const destination = archivePath(id);
    atomicWrite(destination, compressed);
    try { audit?.(actor, 'backup.create', id); } catch (error) { unlinkSync(destination); throw error; }
    return metadata(packet, compressed.length);
  }

  function transaction(operation) {
    if (busy || db.isTransaction) fail(409, '当前正在处理数据，请稍后重试备份操作。');
    busy = true;
    try {
      db.exec('BEGIN IMMEDIATE');
      const result = operation();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    } finally { busy = false; }
  }

  function create(actor) {
    const user = authorized(actor);
    let backup;
    try {
      return transaction(() => { backup = writeArchive(user); return backup; });
    } catch (error) {
      if (backup) unlinkSync(archivePath(backup.id));
      throw error;
    }
  }

  function list(actor) {
    authorized(actor);
    return readdirSync(backups).flatMap(name => {
      const match = archivePattern.exec(name);
      if (!match) return [];
      try { return [load(match[1]).metadata]; } catch { return []; }
    }).sort((first, second) => second.createdAt.localeCompare(first.createdAt));
  }

  function download(actor, id) {
    authorized(actor);
    const backup = load(id);
    return { path: backup.path, name: backup.metadata.name };
  }

  function restore(actor, id, confirmation) {
    const user = authorized(actor);
    assert(confirmation === '恢复备份', '请输入“恢复备份”确认本次恢复。');
    const backup = load(id);
    const createdFiles = [];
    let safetyBackup;
    try {
      return transaction(() => {
        safetyBackup = writeArchive(user);
        const restoredMedia = rowsFrom(backup.decoded.tables, 'attachments');
        for (const row of restoredMedia) {
          const newName = randomUUID() + '.media';
          const destination = path.join(attachments, newName);
          atomicWrite(destination, backup.decoded.files.get(row.file_name));
          createdFiles.push(destination);
          row.file_name = newName;
        }
        for (const table of deletionOrder) db.exec('DELETE FROM "' + table + '"');
        for (const [table, data] of Object.entries(backup.decoded.tables)) {
          const insert = db.prepare('INSERT INTO "' + table + '" (' + data.columns.map(column => '"' + column + '"').join(',') + ') VALUES (' + data.columns.map(() => '?').join(',') + ')');
          const rows = table === 'attachments' ? restoredMedia.map(row => data.columns.map(column => row[column])) : data.rows;
          for (const row of rows) insert.run(...row);
        }
        db.exec('DELETE FROM app_sessions');
        if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get('upload_receipts')) {
          db.exec('DELETE FROM upload_receipts');
        }
        assert(!db.prepare('PRAGMA foreign_key_check').all().length, '恢复数据关联不完整。');
        audit?.(user, 'backup.restore', id);
        return { restored: true, id, safetyBackupId: safetyBackup.id };
      });
    } catch (error) {
      for (const file of createdFiles) if (existsSync(file)) unlinkSync(file);
      throw error;
    }
  }

  return { create, list, download, restore, close() { closed = true; } };
}

module.exports = { createBackups };
