const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const RoundStore = require('../web/store');

function render({ params = {}, role = 'admin', today = '2026-12-16', tasks = [], records = [], activityTypes = [], drafts = [], remote = false, view = 'teaching' } = {}) {
  const context = { window: { RoundStore }, RoundStore };
  for (const file of ['lists', 'pages']) {
    runInNewContext(readFileSync(require.resolve('../web/' + file + '.js'), 'utf8'), context);
  }
  const state = {
    departments: [{ id: 'medicine', name: '内科' }, { id: 'surgery', name: '外科' }, { id: 'pediatrics', name: '儿科' }],
    teachers: [{ id: 'wang', name: '王老师', deptId: 'medicine' }],
    tasks, records, users: [], activityTypes, drafts
  };
  const before = structuredClone(state);
  const host = { querySelector: () => null, querySelectorAll: () => [] };
  context.window.RoundPages.render(view, host, params, {
    remote, actor: () => ({ id: 'user', role, deptId: 'medicine' }), state: () => state, today: () => today,
    store: { ensureTasks() {},status: task=>RoundStore.create({}).status(task,state,today) },
    label: id => RoundStore.labels[id], escape: String, fmtDate: String,
    statusLabel: RoundStore.statusLabel
  });
  assert.deepEqual(state, before);
  return host.innerHTML;
}

const submission = { id:'saved',type:'teaching',deptId:'medicine',teacherId:'wang',completion:'done',
  date:'2026-12-08',submittedAt:'2026-12-08T02:00:00Z',topic:'已保存查房' };

test('没有上报的月份不显示任何写死的记录和完成标记', () => {
  for (const today of ['2026-12-16','2027-01-01']) {
    const html=render({today});
    assert.doesNotMatch(html,/上报示例|record-example|糖尿病患者的综合管理|data-action="record"/);
    assert.match(html,/record-hint">0 条/);
    assert.match(html,/202[67]-[01][12]-08，0 条记录/);
  }
});

test('近期记录、日期标记与当日详情使用相同的有效上报，作废记录不计入',()=>{
  const records=[submission,{...submission,id:'second',deptId:'surgery',completion:'late'},
    {...submission,id:'voided',voidedAt:'2026-12-09'}];
  const html=render({records});
  assert.match(html,/2026-12-08，2 条记录，正常完成"/);
  assert.match(html,/class="day-total">2条/);
  assert.match(html,/record-hint">2 条/);
  assert.equal(html.match(/data-action="record"/g).length,2);
  const day=render({records,params:{day:'1',date:'2026-12-08'}});
  assert.equal(day.match(/data-action="record"/g).length,2);
  assert.doesNotMatch(day,/data-value="voided"/);
});

test('科室、角色、教师、月份筛选同步作用于上报标记和列表',()=>{
  const records=[submission,{...submission,deptId:'surgery',teacherId:'li',id:'second'}];
  for(const opts of [{role:'staff'},{params:{teacherId:'wang'}},{params:{deptId:'medicine'}}]){
    const html=render({records,...opts});
    assert.match(html,/2026-12-08，1 条记录，正常完成/);
    assert.match(html,/data-action="record" data-value="saved"/);
    assert.doesNotMatch(html,/data-action="record" data-value="second"/);
  }
  assert.doesNotMatch(render({records,params:{date:'2026-11-20'}}),/data-action="record"/);
});

test('筛选教师只筛上报记录，月历卡片和日详情明确标明科室口径',()=>{
  const first={id:'a',type:'teaching',deptId:'medicine',date:'2026-12-08',mode:'date',teacherIds:['wang']};
  const second={...first,id:'b',teacherIds:['li']};
  const records=[{...submission,taskId:'a'},{...submission,id:'other',teacherId:'li',taskId:'b',topic:'另一教师记录'}];
  const monthly=render({tasks:[first,second],records,params:{teacherId:'wang'}});
  assert.match(monthly,/筛选上报记录/);
  assert.match(monthly,/科室合计 · 教师筛选仅影响上报记录/);
  assert.match(monthly,/<strong>2<\/strong><span>总共应查/);
  assert.doesNotMatch(monthly,/另一教师记录/);
  const daily=render({tasks:[first,second],records,params:{day:'1',date:first.date,teacherId:'wang'}});
  assert.match(daily,/任务仍显示所选科室的排班/);
  assert.doesNotMatch(daily,/另一教师记录/);
});

test('取消的排班草稿仅可查看，不再显示继续填写按钮',()=>{
  const pending={id:'draft-active',taskId:'active',type:'teaching',deptId:'medicine',userId:'user',topic:'正常草稿',
    updatedAt:'2026-12-16',attachments:[]};
  const cancelled={...pending,id:'draft-cancelled',taskId:'older-cancelled',topic:'取消草稿',taskCancelled:true,notes:'老师原有文字',
    attachments:[{id:'fixture-audio',name:'录音.wav'}],recordingMemo:{text:'已保留总结',transcript:'已保留原文'}};
  const html=render({drafts:[pending,cancelled],remote:true});
  assert.match(html,/排班已取消，草稿不能提交/);
  assert.match(html,/查看草稿内容（可复制）/);
  assert.match(html,/老师原有文字/);
  assert.match(html,/已保留总结/);
  assert.match(html,/\/api\/attachments\/fixture-audio/);
  assert.match(html,/data-action="resume-draft" data-value="draft-active"/);
  assert.doesNotMatch(html,/data-action="resume-draft" data-value="draft-cancelled"/);
});

function metricCards(html) {
  return [...html.matchAll(/<div class="kpi (\w+)"><strong>([^<]+)<\/strong><span>([^<]+)<\/span>/g)]
    .map(([,color,count,label])=>[color,count,label]);
}

test('教学查房和床头带教保留统一状态，床头带教显示原型的四张主卡',()=>{
  for (const view of ['teaching','bedside']) {
    const tasks=[4,5,6,7,15,17].map(day=>{
      const date='2026-12-'+String(day).padStart(2,'0');
      return {id:date,type:view,deptId:'medicine',date,mode:'date'};
    });
    const submitted=(task,submissionDay,completion)=>({...submission,id:task.id,type:view,date:task.date,taskId:task.id,
      submittedAt:submissionDay+'T13:00:00+08:00',completion});
    const records=[
      submitted(tasks[0],'2026-12-04','done'),
      submitted(tasks[1],'2026-12-06','late'),
      submitted(tasks[2],'2026-12-08','late')
    ];
    const html=render({tasks,records,view});
    if (view==='bedside') {
      assert.deepEqual(metricCards(html),[['blue','6','应完成'],['green','2','正常完成'],
        ['red','1','未完成'],['gray','40%','完成率']]);
      assert.match(html,/查房科室.*查询月份.*床头带教按日历排班/s);
      assert.match(html,/等待完成 2 场.*逾期完成 1 场/s);
      assert.match(html,/data-value="week"/);
    } else {
      assert.deepEqual(metricCards(html),[['blue','6','总共应查'],['green','2','正常完成'],
        ['red','1','未完成'],['gray','2','等待完成'],['amber','1','逾期完成']]);
      assert.match(html,/等待完成的场次中，1 场尚未到排班日，1 场可上报/);
    }
    assert.match(html,/class="calendar-legend" data-count="4"/);
    assert.match(html,/class="status-dot pending"><\/i>等待完成/);
    assert.doesNotMatch(html,/延迟完成|已排班|待上报|等待查房|等待带教/);
    for (const [date,canReport] of [['2026-12-15',true],['2026-12-17',false]]) {
      const detail=render({tasks,records,view,params:{day:'1',date,status:'pending'}});
      assert.match(detail,/class="pill pending">等待完成/);
      assert.equal(detail.includes('data-action="task-report"'),canReport);
    }
  }
});

test('两个自主上报活动沿用原型筛选顺序，以真实记录计算卡片并保留新建入口',()=>{
  const direct=(type,id,date,submittedAt,deptId='medicine')=>({
    ...submission,type,id,date,deptId,submittedAt,taskId:null,activityTypeId:type==='other'?'case':undefined
  });
  for(const view of ['non-teaching','other']){
    const records=[
      direct(view,'a','2026-12-15','2026-12-16T02:30:00Z'),
      direct(view,'b','2026-12-15','2026-12-15T02:30:00Z','surgery'),
      {...direct(view,'voided','2026-12-13','2026-12-16T03:00:00Z'),voidedAt:'2026-12-16T04:00:00Z'}
    ];
    const html=render({view,records,activityTypes:[{id:'case',name:'病例讨论'}]});
    const expected=view==='other'
      ? [['blue','2','本月活动'],['green','1','今日提交'],['gray','2','参与科室']]
      : [['blue','1','今日提交'],['green','2','本月累计'],['gray','2','参与科室']];
    assert.deepEqual(metricCards(html),expected);
    const filters=html.slice(html.indexOf('class="prototype-filters"'),html.indexOf('class="kpi-grid prototype-kpis"'));
    assert.match(filters,view==='other' ? /活动类型.*科室.*查询月份/s : /查房科室.*查询月份/s);
    assert.match(html,/aria-label="关闭当前页面"/);
    assert.match(html,view==='other'
      ? /data-action="new-report"[^>]*>.*新建教学活动记录/
      : /data-action="new-report"[^>]*>.*新建查房记录/);
    assert.ok(html.indexOf('data-action="new-report"')<html.indexOf('class="card draft-box"'));
  }
});
