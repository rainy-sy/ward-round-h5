'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createData}=require('../backend/data');
const Store=require('../web/store');
const {buildWorkbook}=require('../backend/export');
const {createDingtalkDelivery}=require('../backend/dingtalk-delivery');
const admin={id:'admin'},staff={id:'teacher3'},other={id:'teacher1'};
const image={id:'photo',type:'image/jpeg',name:'photo.jpg',size:512};
const video={id:'movie',type:'video/mp4',name:'movie.mp4',size:1024,duration:12};
const audio={id:'voice',type:'audio/wav',name:'voice.wav',size:50};
const day='2026-12-16';
function fixture(t){
  let current=day+'T10:00:00';
  const clock=()=>new Date(current+'+08:00');
  const data=createData({databasePath:':memory:',clock,passwords:{admin:'dept-admin-pass',teacher3:'dept-user-pass',teacher1:'other-dept-pass'}});
  t.after(()=>data.close());
  const plan=(type,params={})=>data.calendarRules(admin,{mode:'date',type,deptId:'pediatrics',dates:[day],repeat:'once',...params});
  const tasks=()=>data.read().tasks.filter(t=>t.deptId==='pediatrics'&&!t.cancelledAt);
  const status=task=>Store.create({},clock).status(task,data.read());
  const submit=(task,actor=staff,fields={})=>data.submit(actor,{deptId:task.deptId,taskId:task.id,type:task.type,date:task.date,
    teacherId:'teacher1',topic:'查房 '+task.id,notes:'教学要点',attachments:[image],...fields},refs=>refs);
  return {data,plan,tasks,submit,status,at:v=>{current=v;}};
}
for(const type of ['teaching','bedside']) test(type+' · 北京时间当天、次日最后一秒和宽限期截止',t=>{
  const {plan,data,tasks,submit,status,at}=fixture(t);
  plan(type,{dates:[day,'2026-12-17','2026-12-18','2026-12-19']});
  const [a,b,c,d]=tasks();
  assert.equal(status(a),'due');
  assert.throws(()=>submit(a,other),{status:403});
  assert.throws(()=>submit(b));
  assert.equal(submit(a).teacherId,staff.id);
  at('2026-12-18T23:59:59');
  assert.equal(submit(b,staff,{attachments:[video]}).completion,'done');
  assert.equal(status(b),'done');
  at('2026-12-20T00:00:00');
  assert.equal(status(c),'overdue');
  assert.equal(submit(c,staff,{notes:'',attachments:[image,audio]}).completion,'expired');
  assert.equal(status(c),'expired');
  assert.throws(()=>submit(c,staff,{topic:'重复'}),{code:'TASK_ALREADY_REPORTED'});
  at('2026-12-21T08:00:00');
  assert.equal(status(d),'overdue');
  const snapshot=data.state(other,'2026-12-14','2026-12-27',type);
  assert.ok(!snapshot.tasks.some(task=>task.deptId==='pediatrics'));
  assert.ok(!snapshot.records.some(r=>r.deptId==='pediatrics'));
  const row=snapshot.ranking.find(r=>r.department.id==='pediatrics');
  assert.deepEqual([row.total,row.done,row.expired,row.missed,row.fullRate],[4,2,1,1,0.5]);
  assert.ok(!row.records && !row.tasks);
  const state=data.state(staff,'2026-12-14','2026-12-27',type);
  const opts={type,state,from:'2026-12-14',to:'2026-12-27',origin:'https://example.invalid'};
  const book=buildWorkbook(opts);
  assert.ok(book.includes('https://example.invalid/api/attachments/photo'));
  assert.ok(book.includes('逾期完成') && book.includes('50%'));
  assert.ok(book.includes('正常完成') && !book.includes('延迟完成'));
  const summary=buildWorkbook({...opts,kind:'summary'});
  assert.ok(!summary.includes('sheet2.xml') && !summary.includes('/api/attachments/') && !summary.includes('photo.jpg'));
});
test('整组取消保留已交和超期，跨星期多条规则不复活',t=>{
  const {data,plan,tasks,submit,at}=fixture(t);
  plan('teaching',{dates:[day,'2026-12-17'],repeat:'weeks',endDate:'2027-02-01'});
  const [first,second,third]=tasks();
  submit(first);
  at('2026-12-24T12:00:00');
  data.calendarRules(admin,{taskId:third.id,cancel:true,scope:'one'});
  data.state(staff,day,'2027-02-01');
  assert.deepEqual(tasks().map(t=>t.id),[first.id,second.id]);
  assert.equal(data.read().records.length,1);
  assert.throws(()=>submit(third));
});
test('指定一人时科内可代交，人员归属不被请求覆盖，排班限两类',t=>{
  const {plan,submit,tasks,data}=fixture(t);
  for(const invalid of [{mode:'count',target:1},{teacherIds:['teacher1','teacher2']}])assert.throws(()=>plan('teaching',invalid));
  for(const kind of ['other','non-teaching'])assert.throws(()=>plan(kind));
  data.saveTeacher(admin,{name:'任老师',deptId:'pediatrics',active:true});
  const id=data.read().teachers.find(t=>t.name==='任老师').id;
  plan('teaching',{teacherIds:[id]});
  const saved=submit(tasks()[0]);
  assert.equal(saved.teacherId,id);
  assert.equal(saved.userId,'teacher3');
  assert.throws(()=>submit(tasks()[0],admin,{topic:'冲突'}));
});
test('材料各组至少一项，图片与视频不互相强制，职称和水印独立保存',t=>{
  const {data}=fixture(t);
  const p=Store.materialPolicy({},'teaching');
  for(const visual of [image,video]){
    Store.checkMaterials(p,[visual],'文字');
    Store.checkMaterials(p,[visual,audio],'');
    assert.throws(()=>Store.checkMaterials(p,[visual],' '));
  }
  assert.throws(()=>Store.checkMaterials(p,[audio],'文字'));
  data.saveUploadSettings(admin,{allowAlbum:false,watermarkFields:['date','topic']});
  assert.deepEqual(data.state(staff).watermarkFields,['date','topic']);
  assert.throws(()=>data.saveUploadSettings(admin,{allowAlbum:true,watermarkFields:[]}));
  data.changeMember(admin,{id:staff.id,title:'主治医师'});
  assert.equal(data.state(admin).memberTitles[staff.id],'主治医师');
  assert.throws(()=>data.changeMember(staff,{id:staff.id,role:'admin'}));
  data.saveGoals(admin,{anchor:'2026-12-14',teaching:2,bedside:1});
  assert.equal(data.state(staff).goals.teaching,2);
});
test('钉钉免登与 Excel 文件通知仅使用服务端获取的员工编号',async()=>{
  const calls=[];
  const channel=createDingtalkDelivery({env:{WARD_ROUND_DINGTALK_APP_KEY:'demo',WARD_ROUND_DINGTALK_APP_SECRET:'test',
    WARD_ROUND_DINGTALK_AGENT_ID:'101',WARD_ROUND_DINGTALK_CORP_ID:'org'},fetchImpl:async(url,o)=>{
      calls.push([url,o]);
      return Response.json({errcode:0,access_token:'test-token',expires_in:7200,result:{userid:'employeeA'},media_id:'attachment',task_id:123});
    }});
  assert.equal(await channel.employee('auth-code'),'employeeA');
  await channel.sendFile('employeeA',Buffer.from('test'),'明细.xlsx');
  const msg=JSON.parse(calls.at(-1)[1].body);
  assert.equal(msg.userid_list,'employeeA');
  assert.equal(msg.msg.file.media_id,'attachment');
  await assert.rejects(()=>channel.sendFile('x,y',Buffer.from(''),'x'));
});

test('只纳入所选组织人员和科室，授权管理员后仍可免登',t=>{
  const {data}=fixture(t);
  const directory={
    departments:[{id:'dep-new',name:'教学门诊'},{id:'dep-unselected',name:'未参与科室'}],
    teachers:[{id:'member-selected',deptId:'dep-new',name:'带教赵老师'},
      {id:'member-unselected',deptId:'dep-unselected',name:'未参与老师'}]
  };
  const preview=data.directoryTeachers(admin,directory);
  assert.equal(preview.rows.length,2);
  assert.equal(preview.rows[0].status,'');
  assert.equal(data.directoryTeachers(admin,directory,{ids:['member-selected'],digest:preview.digest}).count,1);
  const member=data.loginByEmployee('member-selected')?.user;
  assert.equal(member?.role,'staff');
  assert.equal(data.loginByEmployee('member-unselected'),null);
  assert.ok(!data.read().departments.some(d=>d.name==='未参与科室'));
  data.changeMember(admin,{id:member.id,role:'admin'});
  assert.equal(data.loginByEmployee('member-selected')?.user.role,'admin');
  const changed={...directory,teachers:[{...directory.teachers[0],name:'赵主任'},directory.teachers[1]]};
  const result=data.syncDirectory(admin,changed,true,true);
  assert.equal(result.changes.length,1);
  assert.equal(data.loginByEmployee('member-selected')?.user.name,'赵主任');
  assert.ok(!data.read().departments.some(d=>d.name==='未参与科室'));
});
