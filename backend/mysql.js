'use strict';
const { Worker, MessageChannel, receiveMessageOnPort } = require('node:worker_threads');
const { readFileSync } = require('node:fs');

function mysqlConfig(file = process.env.WARD_ROUND_MYSQL_CONFIG) {
  if (!file) return;
  const {host, port=3306, database, user, password, caFile, publicKeyFile} = JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''));
  if (![host,database,user,password].every(s=>typeof s==='string' && s) || !Number.isInteger(port) || port<1 || port>65535) {
    throw new Error('请检查 MySQL 连接配置。');
  }
  return {host,port,database,user,password,...(publicKeyFile?{serverPublicKey:readFileSync(publicKeyFile,'utf8')}:{}),
    ...(caFile?{ssl:{ca:readFileSync(caFile,'utf8'),rejectUnauthorized:true,verifyIdentity:true}}:{})};
}

// Existing domain operations use synchronous reads inside a transaction. Keep one
// MySQL connection on a worker so operations cannot interleave before COMMIT.
function createMysql(config) {
  const {port1,port2} = new MessageChannel();
  const signal = new Int32Array(new SharedArrayBuffer(4));
  const worker = new Worker(require.resolve('./mysql-worker'),{
    workerData:{channel:port2,signal,config},transferList:[port2]
  });
  let closed=false, inTransaction=false;
  function stop() {
    closed=true;
    port1.close();
    worker.terminate();
  }
  worker.on('error',stop);
  function call(op,sql,args=[]) {
    if(closed) throw new Error('MySQL 连接已关闭。');
    Atomics.store(signal,0,0);
    port1.postMessage({op,sql,args});
    const response=Atomics.wait(signal,0,0,20000)==='timed-out' ? null : receiveMessageOnPort(port1)?.message;
    if (!response) {
      stop();
      throw new Error('MySQL 响应超时，请核对数据库连接并重启服务。');
    }
    if(response.failure) throw Object.assign(new Error('MySQL 操作失败 ('+response.failure+')'),{code:response.failure});
    return response.result;
  }
  function exec(sql) {
    const op = {'BEGIN IMMEDIATE':'begin','COMMIT':'commit','ROLLBACK':'rollback'}[sql];
    if (!op) return call('execute',sql);
    if(op==='begin' && inTransaction) throw new Error('MySQL 不支持嵌套事务。');
    try { call(op); inTransaction=op==='begin'; }
    finally { if(op==='rollback') inTransaction=false; }
  }
  function prepare(sql) {
    let bigInts=false;
    function all(...args) {
      const rows=call('execute',sql,args);
      if(bigInts) for(const row of rows) for(const [k,v] of Object.entries(row)) {
        if(typeof v==='number' && Number.isSafeInteger(v) && k!=='duration') row[k]=BigInt(v);
      }
      return rows;
    }
    return {run:(...args)=>call('execute',sql,args),all,get:(...args)=>all(...args)[0],
      setReadBigInts(flag){bigInts=flag;}};
  }
  function columns(table) {
    const types={tinyint:'INTEGER',bigint:'INTEGER',int:'INTEGER',varbinary:'BLOB',double:'REAL',
      text:'TEXT',longtext:'TEXT',varchar:'TEXT',char:'TEXT'};
    const rows=prepare(`SELECT COLUMN_NAME AS name, DATA_TYPE AS columnType, IS_NULLABLE AS nullable, COLUMN_KEY AS kind
      FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name=? ORDER BY ordinal_position`).all(table);
    return rows.map(r=>({name:r.name,type:types[r.columnType],notnull:r.nullable==='NO',pk:r.kind==='PRI'}));
  }
  try {call('init');} catch(e) {stop();throw e;}
  return {dialect:'mysql',exec,prepare,columns,get isTransaction(){return inTransaction && !closed;},
    close(){if(!closed)try {call('close');} finally {stop();}}};
}

module.exports={mysqlConfig,createMysql};
