'use strict';

const { randomUUID } = require('node:crypto');
const RoundStore = require('../web/store');

module.exports = function teaching({ enroll, store, writeSnapshot, transaction, userFor, requireApplication, adminWrite, time,
  auditEntry, canonicalAttachments, fail, applyStore }) {
  function calendarRules(actor, input) {
    return adminWrite(actor, () => {
      if (!input || typeof input!=='object' || Array.isArray(input)) fail(400,'请选择有效的任务安排。');
      const user = userFor(actor);
      const original = store.read().tasks.find(t=>t.id===input.taskId);
      const result = store.calendarRules(input);
      const next = store.read();
      require('./reminders').notifyChange(next,original,result.rules,input,time(),result.effective,result.cancelled);
      writeSnapshot(next);
      const action = input.cancel ? 'task.cancel' : original ? 'task.change' : 'task.create';
      auditEntry(user,action,'task',original?.id || result.rules[0].id,original,result.rules,input.scope || '');
      return result;
    });
  }

  function owned(s, user, id, version) {
    const draft = (s.drafts || []).find(d => d.id === id && d.userId === user.id);
    if (!draft) fail(404, '未找到本人的草稿。');
    if (version !== draft.version) fail(409, '草稿已变更，请重新打开。');
    return draft;
  }

  function consumeDraft(state, user, fields, type, deptId) {
    const draft = owned(state, user, fields.draftId, fields.draftVersion);
    if (draft.type !== type || draft.deptId !== deptId) fail(409, '草稿与上报的活动或科室不一致。');
    state.drafts = state.drafts.filter(d => d.id !== draft.id);
  }

  function saveDraft(actor, body, resolve) {
    return transaction(() => {
      const user = userFor(actor);
      const s = store.read();
      const { type, deptId, taskId, id } = body;
      requireApplication(user, type);
      if (user.role !== 'admin' && user.deptId !== deptId) fail(403, '只能暂存本科室的上报。');
      if (!s.departments.some(d => d.id === deptId && d.active !== false)) fail(400, '请先选择科室。');
      const task=taskId && s.tasks.find(t=>t.id===taskId && t.deptId===deptId && t.type===type);
      if (RoundStore.scheduledTypes.includes(type)) {
        if (!task || task.weeklyTarget) fail(400,'请从科室排班进入上报。');
        if (!['due','grace','overdue'].includes(store.status(task,s))) fail(409,'当前排班不能继续暂存。');
      } else if(taskId) fail(400,'自主登记不能关联排班。');
      const prior = id ? owned(s, user, id, body.version) : null;
      if (prior && (prior.type !== type || prior.deptId !== deptId || prior.taskId !== taskId)) fail(409, '原草稿的任务、类型和科室不能变更。');
      const draft = { id: prior?.id || randomUUID(), userId: user.id, type, deptId, taskId, unscheduled: body.unscheduled === true,
        updatedAt: new Date(time()).toISOString(), version: (prior?.version || 0) + 1 };
      for (const key of ['topic','notes','date','performedDate','activityTypeId','teacherId']) {
        if (body[key] !== undefined && (typeof body[key] !== 'string' || body[key].length > 2000)) fail(400, '草稿字段格式无效。');
        draft[key] = body[key] || '';
      }
      if (draft.date && !/^\d{4}-\d{2}-\d{2}$/.test(draft.date)) fail(400, '活动日期无效。');
      if(body.coTeacherIds?.length)fail(400,'只支持一位带教教师。');
      if(task) Object.assign(draft,{teacherId:RoundStore.assignedTeacher(s,task,user).id,date:task.date,performedDate:''});
      const refs = canonicalAttachments(body.attachments || [], user, resolve, {state:s, deptId, draftId:draft.id});
      draft.attachments = refs;
      const hasMemo = Object.hasOwn(body,'recordingMemo');
      const recordingMemo = hasMemo ? body.recordingMemo : prior?.recordingMemo;
      if (recordingMemo != null) {
        const attachmentId = recordingMemo.attachmentId;
        if (refs.some(a => a.id === attachmentId && a.type.startsWith('audio/'))) {
          draft.recordingMemo = { attachmentId, ...RoundStore.memoFields(recordingMemo,{draftOnly:true}) };
        } else if (hasMemo) fail(400, '请保留生成这份总结的录音。');
      }
      s.drafts = [...(s.drafts || []).filter(d => d.id !== id), draft];
      writeSnapshot(s);
      return draft;
    });
  }

  function deleteDraft(actor, id, version) {
    return transaction(() => {
      const s = store.read();
      const draft = owned(s, userFor(actor), id, version);
      s.drafts = s.drafts.filter(d => d.id !== id);
      writeSnapshot(s);
      return draft.attachments;
    });
  }

  function saveGoals(actor,{anchor,teaching,bedside}) {
    return adminWrite(actor,()=>{
      if(typeof anchor!=='string'||!/^\d{4}-\d\d-\d\d$/.test(anchor)||!Number.isFinite(Date.parse(anchor))||
        RoundStore.weekStart(anchor)!==anchor || ![teaching,bedside].every(i=>Number.isInteger(i)&&i>0&&i<=100))
        fail(400,'请选择一个周一作为双周起点，并填入 1 到 100 的整数。');
      const state=store.read(),prev=state.goals || RoundStore.defaultGoals;
      state.goals={anchor,teaching,bedside};
      writeSnapshot(state);
      auditEntry(userFor(actor),'goals.update','settings','goals',prev,state.goals);
      return state.goals;
    });
  }

  function saveUploadSettings(actor, { allowAlbum, watermarkFields, materials }) {
    return adminWrite(actor, () => {
      if (allowAlbum===undefined && watermarkFields===undefined && materials===undefined)
        fail(400,'请选择要保存的设置。');
      if (allowAlbum!==undefined && typeof allowAlbum!=='boolean') fail(400,'请选择上传来源。');
      if (watermarkFields!==undefined &&
          (!Array.isArray(watermarkFields) || !watermarkFields.length || new Set(watermarkFields).size!==watermarkFields.length ||
           !watermarkFields.every(key=>typeof key==='string' && Object.hasOwn(RoundStore.watermarkOptions,key))))
        fail(400,'请勾选至少一项有效的水印内容。');
      const state=store.read();
      const settings=()=>({
        allowAlbum:state.allowAlbum!==false,
        watermarkFields:state.watermarkFields || RoundStore.defaultWatermark
      });
      const prior=settings();
      if (allowAlbum!==undefined) state.allowAlbum=allowAlbum;
      if (watermarkFields!==undefined) state.watermarkFields=watermarkFields;
      // Imported policies are maintained separately from these two settings.
      if (materials!==undefined) state.legacyMaterialOverrides=materials;
      const saved=settings();
      auditEntry(userFor(actor),'upload.settings','settings','materials',prior,saved);
      writeSnapshot(state);
      return saved;
    });
  }

  function directoryTeachers(actor,directory,selection,mock=false) {
    return adminWrite(actor,()=>{
      const state=store.read();
      const result=require('./directory').candidates(state,directory);
      if(!selection)return result;
      const {ids,digest}=selection;
      if(!Array.isArray(ids)||!ids.length||ids.length>100||ids.some(id=>typeof id!=='string')||new Set(ids).size!==ids.length)
        fail(400,'请一次选择 1 至 100 位不同的教师。');
      if(digest!==result.digest)fail(409,'通讯录或名册已变更，请重新选择。');
      const added=[];
      const linkedDepartments=new Map();
      for(const id of ids){
        const row=result.rows.find(r=>r.id===id);
        if (!row || row.status) fail(409,'所选人员无法添加，请核对名册。');
        let dept=state.departments.find(d=>d.id===row.deptId) || linkedDepartments.get(row.externalDepartmentId);
        if (!dept) {
          if (state.departments.some(d=>d.name===row.department)) fail(409,'存在同名科室，请核对组织资料。');
          dept={id:randomUUID(),name:row.department,externalId:row.externalDepartmentId,active:true};
          state.departments.push(dept);
        } else if (!dept.externalId && !mock) {
          dept.externalId=row.externalDepartmentId;
        }
        linkedDepartments.set(row.externalDepartmentId,dept);
        if (state.teachers.some(t=>t.deptId===dept.id && t.name===row.name))
          fail(409,'科室内有同名教师，请核对名册。');
        const teacher={id:'teacher-'+randomUUID(),name:row.name,deptId:dept.id,externalId:id,title:row.title,mock,active:true};
        if(!mock)enroll(state,teacher);
        state.teachers.push(teacher);
        added.push(teacher);
      }
      writeSnapshot(state);
      auditEntry(userFor(actor),'directory.add-teachers','settings','directory',undefined,added);
      return {count:added.length};
    });
  }

  // The enterprise connector supplies stable external IDs; a missing entry is never a deletion.
  function syncDirectory(actor, directory, commit = false, selectedOnly=false, mock=false) {
    return adminWrite(actor, () => {
      const s = store.read();
      const changes = [];
      const keys = new Set();
      const mapping = new Map();
      const selected = new Set(s.teachers.filter(t=>Boolean(t.mock)===mock).map(t=>t.externalId));
      const selectedDepartments = new Set((Array.isArray(directory?.teachers) ? directory.teachers : [])
        .filter(t=>t && selected.has(String(t.id).trim())).map(t=>String(t.deptId).trim()));
      for (const kind of ['departments','teachers']) {
        const rows = directory?.[kind];
        if (!Array.isArray(rows) || rows.length > 10000) fail(400, '请提供科室和教师列表。');
        for (const row of rows) {
          const externalId = String(row?.id ?? '').trim();
          const name = typeof row?.name === 'string' && row.name.trim();
          const key = kind + ':' + externalId;
          if (!externalId || externalId.length > 160 || !name || name.length > 80 || keys.has(key)
            || (row.active !== undefined && typeof row.active !== 'boolean')) fail(400, '组织数据缺少姓名、编号或存在重复编号。');
          keys.add(key);
          const deptId = kind === 'teachers' ? mapping.get(String(row.deptId).trim()) : undefined;
          const active = row.active !== false;
          const old = s[kind].find(i => i.externalId === externalId);
          if(selectedOnly && kind==='teachers' && (!old || Boolean(old.mock)!==mock))continue;
          if(kind==='teachers' && !deptId) fail(400,name+' 所在科室不在同步范围。');
          const same = s[kind].find(i => i.name === name && (!deptId || i.deptId === deptId) && i !== old);
          if (selectedOnly && kind==='departments' && !old && !same && !selectedDepartments.has(externalId)) continue;
          if (old && same) fail(409, name + ' 与现有资料重名，请先核对。');
          const item = old || same || {id: randomUUID()};
          if (!old && same?.externalId) fail(409, name + ' 已对应其他组织编号。');
          if (kind === 'departments') mapping.set(externalId,item.id);
          if (same && kind === 'teachers') {
            changes.push({ kind, name, skipped:true, action:'同名教师，保留本地资料' });
            continue;
          }
          if (!deptId && !active && (s.users.some(u=>u.active && u.deptId===item.id)
            || s.rules.some(r=>r.active && r.deptId===item.id))) fail(409, name + ' 还有账号或排班，请先调整。');
          if (old && old.name === name && old.active === active && old.deptId === deptId) continue;
          changes.push({ kind, name, action: !active ? '停用' : old && item.deptId !== deptId ? '调科' : old ? '更新' : same ? '关联' : '新增' });
          Object.assign(item, { externalId, name, active }, deptId ? {deptId} : {});
          if(kind==='teachers' && selectedOnly && commit && !mock)enroll(s,item);
          if (!old && !same) s[kind].push(item);
        }
      }
      if (commit) {
        writeSnapshot(s);
        auditEntry(userFor(actor), 'directory.sync', 'settings', 'directory', undefined, { count:changes.filter(c=>!c.skipped).length });
      }
      return {changes};
    });
  }
  return { saveGoals, saveDraft, deleteDraft, consumeDraft, saveUploadSettings, calendarRules, syncDirectory, directoryTeachers };
};
