'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Store = require('../web/store');
const {createData} = require('../backend/data');

const base = {type:'bedside',deptId:'pediatrics'};
const datePlan = {...base,dates:['2026-11-30'],repeat:'once'};
const countPlan = {...base,mode:'count',startDate:'2026-11-30',target:2,cycle:'month'};
const files = [
  {id:'photo',name:'现场.jpg',type:'image/jpeg',size:2048},
  {id:'video',name:'示范.mp4',type:'video/mp4',duration:10,size:10240}
];
const report = {...base,date:'2026-11-30',teacherId:'teacher3',topic:'技能示范',attachments:files,notes:'完成现场操作与讲解'};
const resolve = refs=>refs;
function fixture(t) {
  let current='2026-11-30T08:00:00+08:00';
  const clock=()=>new Date(current);
  const data=createData({databasePath:':memory:',clock,passwords:{admin:'policy-admin-test',teacher3:'policy-staff-test'}});
  t.after(()=>data.close());
  const admin={id:'admin'}, staff={id:'teacher3'};
  const create=body=>data.calendarRules(admin,body);
  const reportAs=(fields={},actor=staff)=>data.submit(actor,{...report,...fields},resolve,{autoTranscribe:true});
  const tasks=()=>data.read().tasks.filter(item=>item.deptId===base.deptId && !item.cancelledAt);
  const status=task=>Store.create({},clock).status(task,data.read());
  return {data,admin,staff,create,reportAs,tasks,status,at:value=>{current=value+'+08:00';}};
}

test('正式提交校验服务端材料，文字或录音均可，草稿不占用任务',t=>{
  const {create,reportAs,tasks,status,data,admin,staff}=fixture(t);
  create(datePlan);
  const task=tasks()[0];
  data.saveDraft(staff,{...base,taskId:task.id,topic:'未完成'});
  for (const body of [{attachments:[]},{notes:'   '}])
    assert.throws(()=>reportAs({...body,taskId:task.id}),{code:'MATERIAL_REQUIRED'});
  assert.equal(status(task),'due');
  const audio={id:'voice',type:'audio/wav',name:'总结.wav',size:123};
  const saved=reportAs({taskId:task.id,notes:'',attachments:[...files,audio]});
  assert.equal(saved.transcription.status,'queued');
  assert.equal(status(task),'done');
  assert.throws(()=>data.updateRecord(staff,saved.id,{reason:'材料不全',attachments:files},resolve),{code:'MATERIAL_REQUIRED'});
  assert.equal(data.read().records.length,1);
  const next=data.updateRecord(admin,saved.id,{reason:'核对总结',notes:'核对后更正',attachments:files},resolve);
  assert.equal(next.revisions.length,1);
  assert.equal(next.revisions[0].previous.attachments.length,3);
});

test('取消排班仍保留本人草稿和录音总结，标记为不可继续提交',t=>{
  const {create,tasks,data,staff}=fixture(t);
  create(datePlan);
  const task=tasks()[0];
  const audio={id:'voice',type:'audio/wav',name:'总结.wav',size:123};
  const saved=data.saveDraft(staff,{...base,taskId:task.id,topic:'测试草稿',attachments:[audio],
    recordingMemo:{attachmentId:audio.id,status:'draft',transcript:'原文',text:'总结'}},resolve);
  create({taskId:task.id,cancel:true,scope:'one'});
  const draft=data.state(staff).drafts.find(d=>d.id===saved.id);
  assert.equal(draft.taskCancelled,true);
  assert.equal(draft.recordingMemo.text,'总结');
  assert.equal(draft.attachments[0].id,audio.id);
  assert.throws(()=>data.saveDraft(staff,draft,resolve),{status:409});
});

test('恢复草稿后提交沿用与同一录音绑定的真实纪要，移除录音不会沿用',t=>{
  const {create,reportAs,tasks,data,staff}=fixture(t);
  create(datePlan);
  const task=tasks()[0];
  const audio={id:'voice',type:'audio/wav',name:'总结.wav',size:123};
  const memo={attachmentId:audio.id,status:'draft',transcript:'原文',text:'总结'};
  const input={...base,taskId:task.id,topic:'技能示范',attachments:[...files,audio]};
  assert.throws(()=>data.saveDraft(staff,{...input,attachments:files,recordingMemo:memo},resolve),{status:400});
  const saved=data.saveDraft(staff,{...input,recordingMemo:memo},resolve);
  assert.deepEqual(saved.recordingMemo,memo);
  const edited=data.saveDraft(staff,{...input,id:saved.id,version:saved.version},resolve);
  assert.deepEqual(edited.recordingMemo,memo);
  const removed=data.saveDraft(staff,{...input,attachments:files,id:edited.id,version:edited.version},resolve);
  assert.equal(removed.recordingMemo,undefined);
  const restored=data.saveDraft(staff,{...input,id:removed.id,version:removed.version,recordingMemo:memo},resolve);
  const final=reportAs({taskId:task.id,draftId:restored.id,draftVersion:restored.version,attachments:[...files,audio]});
  assert.equal(final.memo.transcript,'原文');
  assert.equal(final.memo.text,'总结');
  assert.equal(final.transcription,undefined,'已有配对真实转写，不重复入队');
  assert.equal(data.state(staff).drafts.length,0);
});

test('同日同类二次安排须确认，必须指定一场，合并和重试不重复计分',t=>{
  const {create,reportAs,tasks,status}=fixture(t);
  create({...datePlan,title:'上午'});
  assert.throws(()=>create(datePlan),{code:'RULE_CONFLICT'});
  assert.equal(tasks().length,1);
  create({...datePlan,confirmDistinct:true,title:'下午'});
  const [a,b]=tasks();
  assert.notEqual(a.id,b.id);
  assert.deepEqual([a,b].map(t=>Store.sessionSuffix({tasks:[a,b]},t)),[' · 第1场',' · 第2场']);
  assert.throws(()=>reportAs(),{code:'TASK_REQUIRED'});
  const saved=reportAs({taskId:a.id,requestId:'first'});
  assert.equal(saved.id,reportAs({taskId:a.id,requestId:'first'}).id);
  assert.equal(status(a),'done');
  assert.equal(status(b),'due');
  assert.throws(()=>reportAs({taskId:b.id}),{code:'POSSIBLE_DUPLICATE'});
  reportAs({taskId:b.id,topic:'下午技能示范'});
  assert.equal(status(b),'done');
});

test('修改本次保留其他日期，取消后续不移除已完成记录',t=>{
  const {create,reportAs,tasks,status,data}=fixture(t);
  create({...datePlan,repeat:'weeks',endDate:'2027-01-31'});
  const [first,second,third]=tasks();
  reportAs({taskId:first.id});
  assert.throws(()=>create({taskId:first.id,scope:'one',cancel:true}),{status:409});
  create({...datePlan,dates:['2026-12-08'],taskId:second.id,scope:'one'});
  assert.deepEqual(tasks().slice(0,3).map(t=>t.date),['2026-11-30','2026-12-08','2026-12-14']);
  create({taskId:third.id,scope:'following',cancel:true});
  assert.equal(tasks().length,1,'调整过的单场仍属于同一组');
  assert.equal(status(first),'done');
  assert.ok(data.read().notificationJobs.some(j=>j.event==='cancel'));
});

test('月末场次次日提交计入原月，不能把排班日期改到次月',t=>{
  const {create,tasks,at,reportAs,data,staff}=fixture(t);
  assert.throws(()=>create(countPlan),{status:400});
  create({...datePlan,repeat:'monthDate',endDate:'2026-12-31'});
  const task=tasks()[0];
  at('2026-12-01T23:59:59');
  const saved=reportAs({taskId:task.id,date:'2026-12-01',performedDate:'2026-12-01'});
  assert.equal(saved.date,'2026-11-30');
  assert.equal(saved.completion,'done');
  const rank=(a,b)=>data.state(staff,a,b,'bedside').ranking.find(r=>r.department.id===base.deptId);
  assert.equal(rank('2026-11-01','2026-11-30').done,1);
  assert.equal(rank('2026-12-01','2026-12-31').done,0);
});

test('逾期无需授权，不能以草稿日期或伪造状态骗取分数',t=>{
  const {create,tasks,at,reportAs,data,staff,status}=fixture(t);
  create(datePlan);
  const task=tasks()[0];
  const draft=data.saveDraft(staff,{...base,taskId:task.id});
  at('2026-12-02T00:00:00');
  assert.equal(status(task),'overdue');
  const saved=reportAs({taskId:task.id,draftId:draft.id,draftVersion:1,completion:'done',submittedAt:report.date});
  assert.equal(saved.completion,'expired');
  assert.equal(status(task),'expired');
  assert.equal(data.read().drafts.length,0);
  assert.throws(()=>reportAs({taskId:task.id,topic:'再次提交'}),{code:'TASK_ALREADY_REPORTED'});
});

test('非上报教师与可上报人员同时收到通知，其他成员不能更正，逾期汇总每天只发一条',t=>{
  const {create,reportAs,tasks,data,admin,staff,at}=fixture(t);
  const teacher=data.saveUser(admin,{username:'instructor',name:'主带教',role:'staff',deptId:base.deptId,
    password:'test-only-example',canSubmit:false,canTeach:true});
  const deputy=data.saveUser(admin,{username:'deputy',name:'同科室',role:'staff',deptId:base.deptId,password:'test-only-example'});
  create({...datePlan,teacherIds:[teacher.id]});
  const [task]=tasks();
  const jobs=()=>data.read().notificationJobs;
  assert.deepEqual(jobs().filter(j=>j.event==='create').map(j=>j.userId).sort(),[staff.id,teacher.id,deputy.id].sort());
  at('2026-11-30T09:00:00');
  data.runReminders(admin);
  assert.equal(jobs().filter(j=>j.taskId===task.id && !j.event).length,3);
  const saved=reportAs({taskId:task.id,coTeacherIds:[]});
  assert.throws(()=>data.updateRecord(deputy,saved.id,{topic:'更正',reason:'复核'}),{status:403});
  assert.ok(jobs().filter(j=>j.taskId===task.id).every(j=>j.status==='cancelled'));
  create({...datePlan,dates:['2026-12-01'],teacherIds:[staff.id]});
  at('2026-12-02T09:00:00');
  data.runReminders(admin);
  assert.deepEqual(jobs().filter(j=>j.taskId===tasks()[1].id && !j.event).map(j=>j.userId),[staff.id]);
  at('2026-12-03T09:00:00');
  data.runReminders(admin);
  data.runReminders(admin);
  assert.equal(jobs().filter(j=>j.event==='digest' && j.reminderDate==='2026-12-03').length,1);
});

test('每周阈值3次，四周实做5、3、2、2次仅两周达标，超额不抵扣',t=>{
  const {create,tasks,at,reportAs,data,admin,staff}=fixture(t);
  data.saveGoals(admin,{anchor:'2026-11-30',teaching:1,bedside:3});
  const dates=[5,3,2,2].flatMap((n,w)=>Array.from({length:n},(_,d)=>Store.addDays(report.date,7*w+d)));
  create({...datePlan,dates});
  for(const task of tasks()){
    at(task.date+'T10:00:00');
    reportAs({taskId:task.id});
  }
  at('2026-12-29T00:00:00');
  const row=data.state(staff,report.date,'2026-12-27','bedside').ranking.find(x=>x.department.id===base.deptId);
  assert.deepEqual([row.periods,row.met,row.done,row.unplanned],[4,2,12,0]);
});

test('旧的床头带教以排班日为准，同周的不同日期不能互相抵扣',()=>{
  const old={id:'legacy',type:'bedside',week:'2026-11-30',date:'2026-12-02',startDate:'2026-11-30',endDate:'2026-12-06'};
  assert.equal(Store.isCountTask(old),false);
  assert.equal(Store.taskStatisticsDate(old),old.date);
  assert.equal(Store.belongsToRange(old,old.week,old.week),false);
  assert.equal(Store.submissionStatus(old,'2026-12-04T00:00:00+08:00'),'expired');
  assert.equal(Store.taskProgress(old,{records:[{...old,taskId:'another',submittedAt:'2026-12-02T11:00:00Z'}]}).completed,0);
});

test('从排班次日取消整组，尚在可交时间内的场次一并取消并停止提醒',t=>{
  const {create,tasks,at,data,admin}=fixture(t);
  create({...datePlan,repeat:'weeks',endDate:'2027-01-31'});
  const first=tasks()[0];
  at('2026-12-01T11:00:00');
  create({taskId:first.id,cancel:true,scope:'one'});
  assert.equal(tasks().length,0);
  data.state(admin,'2026-11-30','2027-03-01');
  assert.equal(tasks().length,0);
  assert.ok(data.read().notificationJobs.some(j=>j.event==='cancel'));
  assert.ok(!data.read().notificationJobs.some(j=>j.status==='pending' && j.event!=='cancel'));
});

test('床头带教的排班日提醒与次日提醒各触发一次，次日不再发前日积压条目',t=>{
  const {create,tasks,at,data,admin}=fixture(t);
  create(datePlan);
  const id=tasks()[0].id;
  function check(date) {
    at(date+'T09:00:00'); data.runReminders(admin);
    assert.equal(data.runReminders(admin).created,0);
    return data.read().notificationJobs.filter(j=>j.taskId===id && !j.event && j.status==='pending');
  }
  assert.equal(check('2026-11-30').length,1);
  assert.deepEqual(check('2026-12-01').map(j=>j.reminderDate),['2026-12-01']);
  assert.equal(check('2026-12-02').length,0);
});

test('同一场改派只通知原教师和新教师',t=>{
  const {create,tasks,data,admin,staff}=fixture(t);
  const next=data.saveUser(admin,{username:'replacement',name:'新教师',role:'staff',deptId:base.deptId,
    password:'test-example-only',canSubmit:true,canTeach:true});
  data.saveUser(admin,{username:'other',name:'其他人员',role:'staff',deptId:base.deptId,password:'test-example-only'});
  create({...datePlan,teacherIds:[staff.id]});
  create({...datePlan,teacherIds:[next.id],taskId:tasks()[0].id,scope:'one'});
  const changes=data.read().notificationJobs.filter(j=>j.status==='pending').map(j=>[j.event,j.userId]);
  assert.deepEqual(changes,[['cancel',staff.id],['create',next.id]]);
});

test('每两周锚定周一，季度跨年和闰月按自然日结算，查询中段不拆分目标',()=>{
  for(const [cycle,startDate,from,expected] of [
    ['fortnight','2026-12-23','2027-01-01','2027-01-03'],
    ['quarter','2026-11-15','2026-12-25','2026-12-31'],
    ['month','2028-02-01','2028-02-22','2028-02-29'],
    ['custom','2026-12-12','2026-12-15','2027-02-01']
  ]){
    const windows=Store.weeklyWindows({cycle,startDate,endDate:cycle==='custom'?expected:''},from,from);
    assert.deepEqual(windows.map(w=>[w.startDate,w.endDate]),[[startDate,expected]]);
  }
});
