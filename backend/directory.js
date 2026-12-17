'use strict';
const {createHash}=require('node:crypto');
const fail=(status,message)=>{throw Object.assign(new Error(message),{status});};

async function readDirectory(env=process.env) {
  const url=env.WARD_ROUND_DINGTALK_DIRECTORY_URL;
  if(!url){
    fail(503,'尚未配置钉钉通讯录接口，请联系系统管理员。');
  }
  const headers={Accept:'application/json'};
  if(env.WARD_ROUND_DINGTALK_DIRECTORY_TOKEN)headers.Authorization='Bearer '+env.WARD_ROUND_DINGTALK_DIRECTORY_TOKEN;
  try {
    const res=await fetch(url,{headers,redirect:'error',signal:AbortSignal.timeout(15000)});
    if(!res.ok)throw Error();
    return {directory:await res.json(),mock:false};
  } catch {fail(502,'无法读取钉钉通讯录，请联系管理员检查接口。');}
}

function candidates(state, directory) {
  const deps=new Map(),ids=new Set();
  const {departments,teachers}=directory || {};
  for(const rows of [departments,teachers]){
    if(!Array.isArray(rows)||rows.length>10000)fail(502,'钉钉通讯录格式不正确。');
  }
  function check(row,set){
    const id=String(row?.id??'').trim();
    if(!id||id.length>160||set.has(id)||typeof row.name!=='string'||!row.name.trim()||row.name.trim().length>80
      || (row.active!==undefined&&typeof row.active!=='boolean'))fail(502,'通讯录包含无效姓名或重复编号，请核对。');
    return id;
  }
  for(const row of departments){
    const id=check(row,deps), name=row.name.trim();
    const linked=state.departments.find(d=>d.externalId===id);
    const sameName=state.departments.find(d=>d.name===name && d!==linked);
    const local=linked || (!sameName?.externalId ? sameName : undefined);
    const nameConflict=Boolean(sameName && (linked || sameName.externalId));
    const blocked=nameConflict ? '科室名称冲突' : local?.active===false ? '科室已停用' : '';
    deps.set(id,{id,name,active:row.active!==false,deptId:local?.id,blocked});
  }
  const rows=[];
  for(const row of teachers){
    const id=check(row,ids);
    ids.add(id);
    const dep=deps.get(String(row.deptId).trim());
    if(!dep)fail(502,'通讯录中有教师缺少对应科室。');
    if(!dep.active||row.active===false)continue;
    const name=row.name.trim();
    const bound=state.teachers.find(t=>t.externalId===id);
    const existing=bound||state.teachers.find(t=>t.deptId===dep.deptId&&t.name===name);
    const status=existing ? (existing.active===false?'已停用':bound && (bound.name!==name||bound.deptId!==dep.deptId)?'待同步':'已添加')
      : dep.blocked;
    rows.push({id,name,deptId:dep.deptId,externalDepartmentId:dep.id,department:dep.name,status,
      title:typeof row.title==='string'?row.title.trim().slice(0,50):''});
  }
  const digest=createHash('sha256').update(JSON.stringify(rows)).digest('hex');
  return {rows,digest};
}
module.exports={readDirectory,candidates};
