'use strict';
const { Worker, isMainThread, workerData, parentPort } = require('node:worker_threads');
const { readFileSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const { recordTeacherName, defaultWatermark, formatWatermark, today } = require('../web/store');

// Expensive transcoding runs on a disposable worker, never holding the app database lock.
if (!isMainThread && workerData?.wardWatermark) {
  const { DatabaseSync } = require('node:sqlite');
  const { createMedia } = require('./media');
  const db = new DatabaseSync(':memory:');
  const media = createMedia(db);
  try {
    const actor = {id:'worker',deptId:'isolated'};
    const { source, watermark } = workerData;
    const item = media.save(actor,{name:source.name,type:source.type,bytes:readFileSync(source.path),watermark});
    const bytes = readFileSync(media.get(actor,item.id,{records:[]}).path);
    parentPort.postMessage({item,bytes});
  } catch (error) {
    parentPort.postMessage({error:error.status ? error.message : '水印处理失败，请检查媒体服务。'});
  } finally { media.cleanup(); db.close(); }
}

function refs(record) {
  return [...record.attachments,...(record.revisions || []).flatMap(r=>r.previous.attachments || [])];
}

function recordWatermark(state, record, job) {
  const values = {
    teacher:recordTeacherName(state,record), date:today(new Date(record.submittedAt)),
    reporter:job.by, department:job.department, topic:record.topic
  };
  return formatWatermark(record.watermarkFields || defaultWatermark, values);
}

function createWatermarks(data, media) {
  let active = false, closed = false;
  function schedule() {
    if (active || closed) return;
    active = true;
    setImmediate(run);
  }
  function run() {
    if (closed) return;
    try {
      const state = data.read();
      const pending = state.watermarks || {};
      const record = state.records.find(r=>refs(r).some(a=>pending[a.id]?.status==='pending'));
      if (!record) {active=false;return;}
      const id = refs(record).find(a=>pending[a.id]?.status==='pending').id;
      const job = pending[id];
      const watermark=recordWatermark(state,record,job);
      let finished = false;
      function finish(result) {
        if (finished || closed) return;
        finished = true;
        try {
          data.mediaTransaction(state=>{
            const current = state.watermarks?.[id];
            if (current?.nonce !== job.nonce || current.status!=='pending') return;
            if (result.error) {
              current.status = 'failed';
              current.error = result.error;
              return;
            }
            const updated = media.publish(id,result.item,Buffer.from(result.bytes));
            for (const r of state.records) for (const ref of refs(r)) {
              if (ref.id===id) Object.assign(ref,updated);
            }
            delete state.watermarks[id];
          });
        } catch {
          try { data.mediaTransaction(s=>{
            if(s.watermarks?.[id]?.nonce===job.nonce) Object.assign(s.watermarks[id],{status:'failed',error:'保存水印文件失败，请重试。'});
          }); } catch { active=false;return; }
        }
        active=false;schedule();
      }
      const source = media.source(id);
      if (!source) return finish({error:'找不到原件。'});
      const worker = new Worker(__filename,{workerData:{wardWatermark:true,source,watermark}});
      worker.once('message',finish);
      worker.once('error',()=>finish({error:'水印处理失败。'}));
      worker.once('exit',()=>finish({error:'水印处理已中断。'}));
    } catch (err) { active=false; console.error('水印任务检查失败',err.message); }
  }
  function defer(id, info) {
    data.mediaTransaction(s=>{
      s.watermarks ??= {};
      s.watermarks[id]={status:'pending',nonce:randomUUID(),...info};
    });
  }
  function retry(actor,id) {
    data.authorizeUpload(actor);
    const visible=data.state(actor).records.find(r=>!r.voidedAt && r.attachments.some(a=>a.id===id));
    if(!visible || (actor.role!=='admin' && visible.userId!==actor.id)) throw Object.assign(new Error('仅上报人或教务可以重试。'),{status:403});
    data.mediaTransaction(s=>{
      const job=s.watermarks?.[id];
      if(job?.status!=='failed') throw Object.assign(new Error('该附件无需重试。'),{status:409});
      job.status='pending';delete job.error;
    });
    schedule();
  }
  return {schedule,defer,retry,close(){closed=true;}};
}
module.exports = {createWatermarks,recordWatermark};
