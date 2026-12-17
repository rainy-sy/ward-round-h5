'use strict';
const { workerData: { channel, signal, config } } = require('node:worker_threads');
const mysql = require('mysql2/promise');
const { readFileSync } = require('node:fs');
const path = require('node:path');

let db;
async function connect() {
  const conn = await mysql.createConnection({ ...config, charset: 'UTF8MB4_BIN', enableKeepAlive: true,
    multipleStatements: false, connectTimeout: 8000 });
  conn.on('error', () => { if (db === conn) db = undefined; });
  await conn.query("SET SESSION sql_mode = CONCAT_WS(',', @@sql_mode, 'ANSI_QUOTES', 'STRICT_TRANS_TABLES')");
  await conn.query('SET SESSION innodb_lock_wait_timeout=8');
  db = conn;
}
let inTransaction = false;
async function command({ op, sql, args }) {
  if (op === 'close') return db?.end();
  if (!db) {
    if (inTransaction) {
      if (op === 'rollback') { inTransaction = false; return; }
      throw new Error('MySQL connection lost during transaction');
    }
    await connect();
  }
  if (op === 'init') {
    const schema = readFileSync(path.join(__dirname,'mysql-schema.sql'),'utf8');
    for (const ddl of schema.split(';').map(s=>s.trim()).filter(Boolean)) await db.query(ddl);
    return;
  }
  if (op === 'begin') {
    await db.beginTransaction();
    try {
      await db.query('SELECT id FROM ward_lock WHERE id=1 FOR UPDATE');
      inTransaction = true;
    } catch (err) { await db.rollback(); throw err; }
    return;
  }
  if (op === 'commit' || op === 'rollback') {
    try { await db[op](); } finally { inTransaction = false; }
    return;
  }
  const params = args.map(v => v instanceof Uint8Array ? Buffer.from(v) :
    typeof v === 'bigint' ? v.toString() : v);
  const [result] = await db.execute(sql, params);
  return Array.isArray(result) ? result : { changes: result.affectedRows, lastInsertRowid: result.insertId };
}

channel.on('message',async request => {
  try { channel.postMessage({ result: await command(request) }); }
  catch (err) {
    // Avoid printing credentials, SQL or bound values in the web service.
    channel.postMessage({ failure: err.code || 'MYSQL_ERROR' });
  } finally {
    Atomics.store(signal,0,1);
    Atomics.notify(signal,0);
  }
});
