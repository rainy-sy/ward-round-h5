'use strict';
// Run with the source service stopped. A populated MySQL database is never overwritten.
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs');
const path=require('node:path');
const {createMysql,mysqlConfig}=require('../backend/mysql');
const {deepStrictEqual}=require('node:assert');
const tables=['app_state','app_users','app_credentials','app_meta','app_audit','app_late_grants','attachments','upload_receipts'];
function migrate(source,destination,config) {
  if(!source || !destination || !config || path.resolve(source)===path.resolve(destination)) {
    throw Error('请指定原数据目录、新数据目录和 WARD_ROUND_MYSQL_CONFIG。');
  }
  const src=new DatabaseSync(path.resolve(source,'ward-round.sqlite'),{readOnly:true});
  let target;
  const copied=[];
  const counts={};
  try {
    src.exec('BEGIN');
    target=createMysql(config);
    target.exec('BEGIN IMMEDIATE');
    for(const table of [...tables,'app_sessions']){
      if(target.prepare('SELECT 1 FROM "'+table+'" LIMIT 1').get()) throw Error('目标库已有数据，停止迁移。');
    }
    for(const table of tables){
      const columns=target.columns(table).map(c=>c.name);
      const sourceColumns=src.prepare('PRAGMA table_info("'+table+'")').all().map(c=>c.name);
      if(!sourceColumns.length && table==='upload_receipts') continue;
      deepStrictEqual(sourceColumns,columns);
      const names=columns.map(name=>'"'+name+'"').join(',');
      const insert=target.prepare('INSERT INTO "'+table+'" ('+names+') VALUES ('+columns.map(()=>'?').join(',')+')');
      const read=target.prepare('SELECT * FROM "'+table+'" WHERE "'+columns[0]+'"=?');
      counts[table]=0;
      for(const row of src.prepare('SELECT * FROM "'+table+'"').iterate()){
        insert.run(...columns.map(key=>row[key]));
        const saved=read.get(row[columns[0]]);
        for(const key of columns) {
          const a=saved?.[key],b=row[key];
          if(a instanceof Uint8Array && b instanceof Uint8Array ? !Buffer.from(a).equals(b) : a!==b)
            throw Error('迁移校验失败 '+table+'.'+key);
        }
        counts[table]++;
        if(table==='attachments'){
          if(!/^[a-f0-9-]+\.media$/i.test(row.file_name))throw Error('附件文件名无效');
          const file=path.join(source,'attachments',row.file_name);
          const dest=path.join(destination,'attachments',row.file_name);
          if(!fs.lstatSync(file).isFile() || fs.statSync(file).size!==row.size)throw Error('原附件缺失或大小错误');
          fs.mkdirSync(path.dirname(dest),{recursive:true});
          fs.copyFileSync(file,dest,fs.constants.COPYFILE_EXCL);
          copied.push(dest);
          if(!fs.readFileSync(dest).equals(fs.readFileSync(file)))throw Error('附件校验失败');
        }
      }
    }
    target.exec('COMMIT');
    return counts;
  } catch(e) {
    if(target?.isTransaction){
      target.exec('ROLLBACK');
      for(const file of copied) fs.unlinkSync(file);
    }
    throw e;
  } finally {target?.close();src.close();}
}
if(require.main===module)console.log(migrate(process.argv[2],process.argv[3],mysqlConfig()));
module.exports={migrate};
