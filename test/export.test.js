'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { buildWorkbook, buildRecordHtml, buildRecordPdfHtml, buildRecordArchive } = require('../backend/export');
const insights = require('../web/insights');

function fixture() {
  const record = {
    id: 'record-a', type: 'teaching', date: '2026-11-18', deptId: 'medicine',
    teacherId: 'teacher-a', userId: 'staff-a', taskId: 'task-a',
    topic: '=HYPERLINK("https://example.invalid","测试")',
    participants: ' +SUM(1,2)', notes: '<script>alert(1)</script>&"\u0001',
    submittedAt: '2026-11-18T08:30:00Z', completion: 'done',
    memo: { status: 'confirmed', transcript: '原始口述\n含中文与符号 < > &', text: '纪要正文\n第二行' },
    attachments: [{ id: 'attachment-a', name: '<img src=x onerror=alert(1)>.png', type: 'image/png', size: 100 }],
  };
  return {
    departments: [{ id: 'medicine', name: '内科' }, { id: 'surgery', name: '外科' }],
    teachers: [{ id: 'teacher-a', name: '张老师', deptId: 'medicine' }, { id: 'teacher-b', name: '王老师', deptId: 'surgery' }],
    users: [{ id: 'staff-a', name: '李老师', deptId: 'medicine' }],
    activityTypes: [{ id: 'lecture', name: '小讲座' }],
    asOf: '2026-11-18T09:00:00Z',
    records: [
      record,
      { ...record, id: 'voided', topic: '已撤销主题', voidedAt: '2026-11-18T08:45:00Z' },
      { ...record, id: 'outside-date', date: '2026-10-01', topic: '范围外主题' },
      { ...record, id: 'outside-dept', deptId: 'surgery', teacherId: 'teacher-b', topic: '外科主题' },
      { ...record, id: 'lecture', type: 'other', activityTypeId: 'lecture', topic: '讲座主题', date: '2026-11-19' },
      { ...record, id: 'unauthorized', deptId: 'hidden-department', topic: '未授权隐藏主题' },
    ],
  };
}

test('PDF 版式带已有照片，未确认纪要显示状态，已确认纪要显示正文', () => {
  const state = fixture();
  const record = state.records[0];
  const photoUrls = new Map([['attachment-a', 'file:///allowed/photo.media']]);
  record.memo = { status: 'draft', text: '未经确认的草稿', transcript: '原始口述' };
  const draft = buildRecordPdfHtml({ record, state, photoUrls });
  assert.match(draft, /纪要待确认/);
  assert.doesNotMatch(draft, /未经确认的草稿|原始口述/);
  assert.match(draft, /<img src="file:\/\/\/allowed\/photo\.media"/);
  assert.doesNotMatch(draft, /<img src=x onerror=/);
  record.memo = { status: 'confirmed', text: '已确认纪要 <复核>' };
  assert.match(buildRecordPdfHtml({ record, state, photoUrls }), /已确认纪要 &lt;复核&gt;/);
  record.memo = null;
  record.attachments = [];
  const empty = buildRecordPdfHtml({ record, state, photoUrls: new Map() });
  assert.match(empty, /纪要待确认/);
  assert.match(empty, /未上传照片/);
});

function checksum(bytes) {
  let result = 0xffffffff;
  for (const byte of bytes) {
    result ^= byte;
    for (let index = 0; index < 8; index++) result = (result >>> 1) ^ ((result & 1) ? 0xedb88320 : 0);
  }
  return (result ^ 0xffffffff) >>> 0;
}

function readZip(bytes, binary = false) {
  assert.equal(bytes.readUInt32LE(bytes.length - 22), 0x06054b50);
  const count = bytes.readUInt16LE(bytes.length - 12);
  const size = bytes.readUInt32LE(bytes.length - 10);
  const start = bytes.readUInt32LE(bytes.length - 6);
  assert.equal(start + size, bytes.length - 22);
  const files = new Map();
  let offset = start;
  for (let index = 0; index < count; index++) {
    assert.equal(bytes.readUInt32LE(offset), 0x02014b50);
    assert.equal(bytes.readUInt16LE(offset + 10), 0, '工作簿采用标准 ZIP store 方法。');
    const length = bytes.readUInt32LE(offset + 24);
    const nameLength = bytes.readUInt16LE(offset + 28);
    const extraLength = bytes.readUInt16LE(offset + 30);
    const commentLength = bytes.readUInt16LE(offset + 32);
    const local = bytes.readUInt32LE(offset + 42);
    const name = bytes.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
    assert.equal(bytes.readUInt32LE(local), 0x04034b50);
    assert.equal(bytes.readUInt32LE(local + 22), length);
    const dataOffset = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    const data = bytes.subarray(dataOffset, dataOffset + length);
    assert.equal(data.length, length);
    assert.equal(checksum(data), bytes.readUInt32LE(offset + 16));
    assert.equal(checksum(data), bytes.readUInt32LE(local + 14));
    assert.equal(files.has(name), false);
    files.set(name, binary ? data : data.toString('utf8'));
    offset += 46 + nameLength + extraLength + commentLength;
  }
  assert.equal(offset, start + size);
  return files;
}

function decodeEntities(text) {
  assert.equal(/&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-f]+;)/i.test(text), false);
  return text.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);/gi, (match, name) => {
    if (name.startsWith('#x')) return String.fromCodePoint(parseInt(name.slice(2), 16));
    if (name.startsWith('#')) return String.fromCodePoint(Number(name.slice(1)));
    return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[name];
  });
}

function parseMarkup(source, html = false) {
  const document = { name: '#document', attrs: {}, children: [], text: '' };
  const stack = [document];
  const voidTags = new Set(html ? ['meta', 'link', 'br', 'hr', 'img', 'input'] : []);
  const tokens = source.match(/<\?[\s\S]*?\?>|<![^>]*>|<[^>]*>|[^<]+/g) || [];
  assert.equal(tokens.join(''), source);
  for (const token of tokens) {
    if (token.startsWith('<?') || token.startsWith('<!')) continue;
    if (token.startsWith('</')) {
      const name = token.slice(2, -1).trim();
      assert.equal(stack.at(-1).name, name, '开始标签与结束标签应匹配。');
      stack.pop();
      continue;
    }
    if (!token.startsWith('<')) {
      stack.at(-1).text += decodeEntities(token);
      continue;
    }
    const selfClosing = token.endsWith('/>');
    const content = token.slice(1, selfClosing ? -2 : -1);
    const match = /^([a-z_][\w:.-]*)([\s\S]*)$/i.exec(content);
    assert.ok(match);
    const node = { name: match[1], attrs: {}, children: [], text: '' };
    const remaining = match[2].replace(/([a-z_][\w:.-]*)="([^"]*)"/gi, (attribute, name, value) => {
      assert.equal(Object.hasOwn(node.attrs, name), false);
      node.attrs[name] = decodeEntities(value);
      return '';
    });
    assert.equal(remaining.trim(), '', '每个属性均须完整引用。');
    stack.at(-1).children.push(node);
    if (!selfClosing && !voidTags.has(node.name)) stack.push(node);
  }
  assert.equal(stack.length, 1);
  assert.equal(document.children.length, 1);
  return document.children[0];
}

function descendants(node, name) {
  return [
    ...(name === '*' || node.name === name ? [node] : []),
    ...node.children.flatMap(child => descendants(child, name)),
  ];
}

function textContent(node) {
  return node.text + node.children.map(textContent).join('');
}

function sheetRows(xml) {
  return descendants(parseMarkup(xml), 'row').map(row => row.children.map(cell => {
    const value = textContent(cell);
    return cell.attrs.t === 'inlineStr' ? value : Number(value);
  }));
}

test('导出为完整 XLSX ZIP 包，解析工作簿关系和明细，公式内容保持为文字', () => {
  const state = fixture();
  const files = readZip(buildWorkbook({
    state, type: 'teaching', from: '2026-11-01', to: '2026-11-30',
    deptId: 'medicine', teacherId: 'teacher-a',
  }));
  for (const xml of files.values()) parseMarkup(xml);
  const workbook = parseMarkup(files.get('xl/workbook.xml'));
  assert.deepEqual(descendants(workbook, 'sheet').map(sheet => sheet.attrs.name), ['汇总', '记录明细']);
  const relationships = descendants(parseMarkup(files.get('xl/_rels/workbook.xml.rels')), 'Relationship');
  assert.deepEqual(relationships.map(relationship => relationship.attrs.Target),
    ['worksheets/sheet1.xml', 'worksheets/sheet2.xml', 'styles.xml']);
  assert.ok(files.get('[Content_Types].xml').includes('spreadsheetml.sheet.main+xml'));
  const summary = sheetRows(files.get('xl/worksheets/sheet1.xml'));
  assert.equal(summary[1][4], 1);
  assert.equal(summary[1][0], '内科');
  assert.equal(summary[1][2],'2026-11-01');
  assert.equal(summary[1][3],'2026-11-30');
  const rows = sheetRows(files.get('xl/worksheets/sheet2.xml'));
  assert.equal(rows.length, 2);
  assert.equal(rows[1][0], 'record-a');
  assert.equal(rows[1][6], state.records[0].topic);
  assert.equal(rows[1][7], ' +SUM(1,2)');
  assert.equal(rows[1][10], '<script>alert(1)</script>&"');
  assert.equal(rows[1][12], state.records[0].memo.transcript);
  assert.equal(rows[1][13], state.records[0].memo.text);
  assert.equal(rows[1][14], 1);
  assert.equal(descendants(parseMarkup(files.get('xl/worksheets/sheet2.xml')), 'f').length, 0);
  assert.equal([...files.values()].join('').includes('已撤销主题'), false);
  assert.equal([...files.values()].join('').includes('未授权隐藏主题'), false);
});

test('筛选只在已授权快照中缩小范围，并拒绝无效日期及越界筛选', () => {
  const state = fixture();
  const records = sheetRows(readZip(buildWorkbook({
    state, type: 'other', activityTypeId: 'lecture', from: '2026-11-19', to: '2026-11-19',
  })).get('xl/worksheets/sheet2.xml'));
  assert.equal(records.length, 2);
  assert.equal(records[1][0], 'lecture');
  for (const filter of [
    { type: 'unknown' }, { deptId: 'hidden-department' }, { deptId: 'medicine', teacherId: 'teacher-b' },
    { teacherId: 'missing' }, { activityTypeId: 'missing' }, { type: 'teaching', activityTypeId: 'lecture' },
    { from: '2026-02-30' }, { from: '2026-11-30', to: '2026-11-01' },
    { from: '2025-01-01', to: '2026-11-30' },
  ]) assert.throws(() => buildWorkbook({ state, ...filter }), { status: 400 });
  const empty = sheetRows(readZip(buildWorkbook({
    state, type: 'bedside', from: '2026-11-01', to: '2026-11-30',
  })).get('xl/worksheets/sheet2.xml'));
  assert.equal(empty.length, 1);
  const limitedState = { ...state, departments: [state.departments[0]], teachers: [state.teachers[0]] };
  const limitedRows = sheetRows(readZip(buildWorkbook({
    state: limitedState, from: '2026-11-01', to: '2026-11-30',
  })).get('xl/worksheets/sheet2.xml'));
  assert.deepEqual(limitedRows.slice(1).map(row => row[0]), ['record-a', 'lecture']);
});

test('单条打印 HTML 只使用授权记录和同源附件，解析后无注入标签或事件', () => {
  const state = fixture();
  const html = buildRecordHtml({ record: { id: 'record-a', topic: '伪造主题' }, state });
  const document = parseMarkup(html, true);
  assert.equal(descendants(document, 'script').length, 0);
  assert.equal(descendants(document, 'img').length, 0);
  assert.equal(textContent(descendants(document, 'title')[0]), state.records[0].topic);
  const links = descendants(document, 'a');
  assert.equal(links.length, 1);
  assert.equal(links[0].attrs.href, '/api/attachments/attachment-a');
  assert.equal(links[0].attrs.download, state.records[0].attachments[0].name);
  for (const node of descendants(document, '*')) {
    assert.equal(Object.keys(node.attrs).some(attribute => /^on/i.test(attribute)), false);
  }
  assert.match(html, /文字可离线保存，附件需另行下载/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.throws(() => buildRecordHtml({ record: { id: 'missing' }, state }), { status: 404 });
  assert.throws(() => buildRecordHtml({
    record: { id: 'outside-dept' }, state: { ...state, departments: [state.departments[0]] },
  }), { status: 404 });
});

test('趋势按相同条件统计有效记录次数，下载链接固定同源路径', () => {
  const state = fixture();
  const host = { innerHTML: '' };
  const app = { escape: value => String(value).replace(/[&<>"']/g, character =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]) };
  insights.renderTrend(host, {
    state, type: 'teaching', from: '2026-11-18', to: '2026-11-18',
    deptId: 'medicine', teacherId: 'teacher-a', app,
  });
  assert.match(host.innerHTML, /合计 1 次/);
  assert.match(host.innerHTML, /role="img"/);
  assert.match(host.innerHTML, /<td>1<\/td>/);
  assert.match(host.innerHTML, /每日有效记录次数/);
  insights.renderTrend(host, {
    state, type: 'teaching', from: '2026-11-01', to: '2026-12-31', deptId: 'medicine', app,
  });
  assert.match(host.innerHTML, /每周有效记录次数/);
  assert.match(host.innerHTML, /2026-11-16 至 2026-11-22<\/th><td>1/);
  insights.renderTrend(host, {
    state, type: 'teaching', from: '2026-11-01', to: '2026-11-30', deptId: 'hidden-department', app,
  });
  assert.match(host.innerHTML, /role="alert"/);
  const url = insights.exportLink({ type: 'other', deptId: 'medicine', activityTypeId: '<script>', host: 'https://evil.invalid' });
  assert.equal(url, '/api/exports/records.xlsx?type=other&deptId=medicine&activityTypeId=%3Cscript%3E');
  assert.equal(insights.recordExportLink('a/"><script>'), '/api/records/a%2F%22%3E%3Cscript%3E/export');
});

test('带教任务趋势按执行日汇总到周并比较已完成数，没有应做任务时显示空态', () => {
  const host = { innerHTML: '' };
  const options = {
    state: fixture(), type: 'bedside', from: '2026-11-17', to: '2026-11-29',
    app: { escape: String }, tasks: [
      { week: '2026-11-16', date: '2026-11-18', status: 'done' },
      { week: '2026-11-23', date: '2026-11-25', status: 'done' },
      { week: '2026-11-23', date: '2026-11-26', status: 'waiting' },
    ],
  };
  insights.renderTrend(host, options);
  assert.match(host.innerHTML, /2026-11-23 至 2026-11-29<\/th><td>2<\/td><td>1<\/td>/);
  assert.match(host.innerHTML, /2026-11-17 至 2026-11-22<\/th><td>1<\/td><td>1<\/td>/);
  insights.renderTrend(host, { ...options, to: '2026-11-17' });
  assert.match(host.innerHTML, /data-trend-empty/);
  assert.doesNotMatch(host.innerHTML, /<svg/);
});

function summary(options) {
  const rows = sheetRows(readZip(buildWorkbook(options)).get('xl/worksheets/sheet1.xml'));
  return rows.slice(1).map(row => Object.fromEntries(rows[0].map((header, index) => [header, row[index]])));
}

test('旧活动计划不会影响登记统计，原记录仍计入',()=>{
  const state=fixture();
  state.activityPlans=[{deptId:'medicine',type:'other',activityTypeId:'lecture',from:'2026-11-01',to:'2026-11-30',target:4}];
  const rows=summary({state,type:'other',deptId:'medicine',from:'2026-11-01',to:'2026-11-30'});
  assert.equal(rows[0]['上报记录'],1);
  assert.ok(!('活动计划达成率' in rows[0]));
});

test('月底床头带教只在执行月份显示任务，次日宽限不跨月记账', () => {
  const RoundStore = require('../web/store');
  const { readFileSync } = require('node:fs');
  const { runInNewContext } = require('node:vm');
  const window = { RoundStore };
  runInNewContext(readFileSync(require.resolve('../web/pages.js'), 'utf8'), { window, RoundStore });
  const state = fixture();
  state.asOf = '2026-12-01T09:00:00+08:00';
  state.tasks = [{ id: 'weekly', type: 'bedside', deptId: 'medicine', date: '2026-11-30',
    week: '2026-11-30', startDate: '2026-11-30', endDate: '2026-11-30', mode:'date' }];
  state.records = [];
  const host = { querySelector: () => null, querySelectorAll: () => [] };
  const app = { today: () => '2026-12-01', actor: () => ({ id: 'admin', role: 'admin' }), state: () => state,
    store: { ensureTasks() {}, status: () => 'due' }, label: id => RoundStore.labels[id],
    statusLabel: RoundStore.statusLabel, escape: String, fmtDate: String };
  for (const [from, to, expected] of [['2026-11-01', '2026-11-30', 1], ['2026-12-01', '2026-12-31', 0]]) {
    window.RoundPages.render('bedside', host, { date: from }, app);
    assert.ok(host.innerHTML.includes('<strong>' + expected + '</strong><span>应完成</span>'));
    assert.equal(host.innerHTML.includes('data-value="weekly"'),Boolean(expected));
    assert.equal(summary({ state, type: 'bedside', deptId: 'medicine', from, to })[0]['应做'], expected);
  }
  assert.doesNotMatch(host.innerHTML, /上月延续/);
});

function taskFixture() {
  const state = fixture();
  const base = state.records[0];
  state.tasks = [
    ['done', '2026-11-14'], ['late', '2026-11-15'], ['missed', '2026-11-16'],
    ['grace', '2026-11-17'], ['due', '2026-11-18'], ['waiting', '2026-11-19'],
  ].map(([id, date]) => ({ id, date, startDate: date, endDate: date, type: 'teaching', deptId: 'medicine' }));
  state.records = [
    { ...base, id: 'done-record', taskId: 'done', date: '2026-11-14', submittedAt: '2026-11-14T10:00:00+08:00', completion: 'done' },
    { ...base, id: 'late-record', taskId: 'late', date: '2026-11-15', submittedAt: '2026-11-16T10:00:00+08:00', completion: 'late' },
  ];
  state.asOf = '2026-11-18T00:00:00+08:00';
  return state;
}

test('Excel 合并限期内提交，区分逾期完成、待报与未完成，教师筛选只汇总记录', () => {
  const state=taskFixture();
  state.records.push({...state.records[0],id:'overdue-record',taskId:'grace',date:'2026-11-17',submittedAt:'2026-11-19T00:00:00+08:00'});
  const filter={state,type:'teaching',from:'2026-11-01',to:'2026-11-30',deptId:'medicine'};
  function values(row){
    assert.ok(!('其中延迟完成' in row));
    return ['应做','正常完成','等待完成','未完成','逾期完成','完成率'].map(k=>row[k]);
  }
  assert.deepEqual(values(summary(filter)[0]),[5,2,2,1,0,'40%']);
  const earlier=summary({...filter,asOf:'2026-11-17T23:59:59+08:00'})[0];
  assert.deepEqual(values(earlier),[4,2,2,0,0,'50%']);
  const later=summary({...filter,asOf:'2026-11-19T00:00:00+08:00'})[0];
  assert.deepEqual(values(later),[6,2,2,1,1,'33%']);
  const teacher=summary({...filter,teacherId:'teacher-a'})[0];
  assert.equal(teacher['上报记录'],3);
  assert.ok(!('应做' in teacher));
  assert.deepEqual(summary({...filter,deptId:undefined,sort:'fullRate'}).map(r=>r['科室']),['内科','外科']);
});

test('统计页按原型展示筛选、汇总和导出，科室人员只可打开本科室', () => {
  const { runInNewContext }=require('node:vm');
  const { readFileSync }=require('node:fs');
  const RoundStore=require('../web/store');
  const RoundInsights=require('../web/insights');
  const all=taskFixture();
  const state={...all,departments:[all.departments[0]],teachers:[all.teachers[0]]};
  const from='2026-11-01',to='2026-11-30';
  state.ranking=RoundStore.assessment(all,'teaching',from,to,all.asOf);
  const navigation=[], handlers={}, error={hidden:true,scrollIntoView(){}};
  const elements=Object.fromEntries(Object.entries({deptId:'',teacherId:'',from,to})
    .map(([name,value])=>[name,{value}]));
  const filters={elements,querySelector:()=>error,addEventListener:(event,handler)=>{handlers[event]=handler;}};
  const period={dataset:{statPeriod:'week'}};
  const rank={dataset:{sort:'rank'}};
  const host={
    querySelector:selector=>selector==='#statistics-filters' ? filters : selector==='[data-excel]' ? null : {},
    querySelectorAll:selector=>({
      '[data-stat-period]':[period],
      '[data-sort]':[rank]
    })[selector] || []
  };
  const context={RoundStore,RoundInsights:{exportLink:RoundInsights.exportLink,renderTrend(){}},
    FormData:function(form){return Object.entries(form.elements).map(([key,el])=>[key,el.value]);}};
  runInNewContext(readFileSync(require.resolve('../web/workflow.js'),'utf8'),context);
  context.RoundWorkflow.render('statistics',host,{type:'teaching',from,to},{
    remote:true,actor:()=>({id:'staff-a',role:'staff',deptId:'medicine'}),
    state:()=>state,store:{ensureTasks(){},status:task=>RoundStore.create({}).status(task,state,new Date(all.asOf))},
    today:()=> '2026-11-18',label:id=>RoundStore.labels[id],statusLabel:RoundStore.statusLabel,
    escape:String,go:(view,params)=>navigation.push({view,params})
  });
  const html=host.innerHTML;
  assert.match(html,/data-close-statistics/);
  assert.match(html,/stats-selector-row.*筛选科室.*筛选教师.*stats-periods.*本月.*开始日期.*结束日期/s);
  assert.match(html,/kind=detail">导出明细.*kind=summary">导出汇总表/s);
  assert.match(html,/<strong>40%<\/strong><h2>总体完成率/);
  assert.match(html,/全院科室完成率排名.*点击表头排序/s);
  assert.match(html,/data-dept="medicine"/);
  assert.match(html,/<th scope="row">外科<\/th>/);
  assert.doesNotMatch(html,/data-dept="surgery"|rate-ring|stats-advanced/);
  assert.equal(html.indexOf('查看趋势')>html.indexOf('科室统计表'),true);
  elements.teacherId.value='teacher-a';
  handlers.change({target:elements.teacherId});
  assert.equal(navigation.at(-1).params.teacherId,'teacher-a');
  elements.from.value='2026-12-20';
  handlers.change({target:elements.from});
  assert.equal(error.hidden,false);
  assert.equal(navigation.length,1);
  period.onclick();
  assert.equal(navigation.at(-1).params.from,'2026-11-16');
  assert.equal(navigation.at(-1).params.teacherId,'teacher-a');
  rank.onclick();
  assert.equal(navigation.at(-1).params.dir,'asc');
});

test('床头带教按排班日归属，次日最后一秒计入完成',()=>{
  const state=taskFixture(),date='2026-11-19';
  state.tasks=[{id:'shift',type:'bedside',deptId:'medicine',date,week:'2026-11-16'}];
  state.records=[{...state.records[0],id:'round',type:'bedside',date,taskId:'shift',submittedAt:'2026-11-20T23:59:59+08:00'}];
  const options={state,type:'bedside',deptId:'medicine',from:date,to:date,asOf:'2026-11-21T00:00:00+08:00'};
  const row=summary(options)[0];
  assert.deepEqual([row['应做'],row['正常完成'],row['逾期完成']],[1,1,0]);
  assert.equal(summary({...options,from:'2026-11-16',to:'2026-11-18'})[0]['应做'],0);
});

test('非排班活动汇总计入期内实际记录，跨期、作废及其他类型均排除',()=>{
  const state=fixture(), base={...state.records[0],type:'other',activityTypeId:'lecture'};
  state.records=[{...base,id:'earlier',date:'2026-10-31'},{...base,id:'in-range',date:'2026-11-16'},
    {...base,id:'voided',voidedAt:state.asOf},{...base,id:'other-type',activityTypeId:'case'}];
  state.activityPlans=[{type:'other',deptId:'medicine',activityTypeId:'lecture',from:'2026-11-01',to:'2026-11-30',target:9}];
  const row=summary({state,type:'other',from:'2026-11-01',to:'2026-11-30',deptId:'medicine',activityTypeId:'lecture'})[0];
  assert.deepEqual([row['上报记录'],row['参与教师'],row['科室占比']],[1,1,'100%']);
});

test('实际登记可以超过旧目标次数，目标不再限制导出数量',()=>{
  const state=fixture();
  state.records=Array.from({length:5},(_,i)=>({...state.records[0],id:String(i),type:'other',activityTypeId:'lecture'}));
  state.activityPlans=[{type:'other',deptId:'medicine',activityTypeId:'lecture',from:'2026-11-01',to:'2026-11-30',target:3}];
  const row=summary({state,type:'other',deptId:'medicine',from:'2026-11-01',to:'2026-11-30'})[0];
  assert.equal(row['上报记录'],5);
  assert.equal(row['参与教师'],1);
});

test('其他活动只导出登记记录并支持按活动类型筛选，旧任务链接保留在明细中',()=>{
  const state=fixture(),date='2026-11-20';
  const base={...state.records[0],date,type:'other'};
  state.activityTypes.push({id:'case',name:'病例讨论'});
  state.records=[{...base,id:'lecture-1',activityTypeId:'lecture',taskId:'legacy'},
    {...base,id:'lecture-2',activityTypeId:'lecture',taskId:null},{...base,id:'case-1',activityTypeId:'case'}];
  const options={state,type:'other',from:date,to:date,activityTypeId:'lecture',deptId:'medicine'};
  const row=summary(options)[0];
  assert.equal(row['上报记录'],2);
  assert.ok(!('临时任务总数' in row));
  const rows=sheetRows(readZip(buildWorkbook(options)).get('xl/worksheets/sheet2.xml'));
  assert.equal(rows.length,3);
  assert.equal(rows[1][rows[0].indexOf('排班编号')],'legacy');
});

test('非教学日和其他活动导出按筛选范围统计去重教师及科室占比', () => {
  const state = fixture();
  const base = state.records[0];
  for (const type of ['non-teaching', 'other']) {
    state.records = [
      { ...base, id: 'a1', type, activityTypeId: 'lecture' },
      { ...base, id: 'a2', type, activityTypeId: 'lecture' },
      { ...base, id: 'a3', type, activityTypeId: 'lecture', teacherId: 'teacher-c' },
      { ...base, id: 'b1', type, activityTypeId: 'case', deptId: 'surgery', teacherId: 'teacher-b' },
      { ...base, id: 'voided', type, activityTypeId: 'lecture', teacherId: 'teacher-d', voidedAt: state.asOf },
    ];
    const options = { state, type, from: '2026-11-01', to: '2026-11-30', sort: 'share', dir: 'asc' };
    const counts = rows => rows.map(row => [row['科室'], row['参与教师'], row['科室占比']]);
    assert.deepEqual(counts(summary(options)), [['外科', 1, '25%'], ['内科', 2, '75%']]);
    assert.deepEqual(counts(summary({ ...options, deptId: 'medicine' })), [['内科', 2, '100%']]);
    assert.deepEqual(counts(summary({ ...options, teacherId: 'teacher-a' })), [['外科', 0, '0%'], ['内科', 1, '100%']]);
    if (type === 'other') {
      assert.deepEqual(counts(summary({ ...options, activityTypeId: 'lecture' })), [['外科', 0, '0%'], ['内科', 2, '100%']]);
    }
    assert.deepEqual(counts(summary({ ...options, from: '2026-10-01', to: '2026-10-31' })), [['内科', 0, '—'], ['外科', 0, '—']]);
  }
});

test('综合导出仅对教学查房和床头带教计算完成率',()=>{
  const state=taskFixture();
  state.tasks.push({id:'retired',type:'other',deptId:'medicine',date:'2026-11-16'});
  const rows=summary({state,type:'all',from:'2026-11-01',to:'2026-11-30',deptId:'medicine'});
  assert.equal(rows.length,4);
  const byType=Object.fromEntries(rows.map(row=>[row['活动'],row]));
  assert.equal(byType['教学查房']['完成率'],'40%');
  assert.equal(byType['床头带教']['完成率'],'—');
  assert.equal(byType['其他教学活动']['完成率'],'');
  assert.equal(byType['非教学日查房']['完成率'],'');
});

test('非教学日查房不因历史排班或次数目标产生考核数据',()=>{
  const state=fixture();
  const day='2026-11-18', type='non-teaching';
  state.tasks=[{id:'legacy-task',deptId:'medicine',type,date:day}];
  state.activityPlans=[{type,deptId:'medicine',from:day,to:day,target:2}];
  state.records=[{...state.records[0],type,date:day,taskId:null}];
  const row=summary({state,type,deptId:'medicine',from:day,to:day})[0];
  assert.equal(row['上报记录'],1);
  assert.ok(!('应做' in row) && !('计划内完成次数' in row));
});

test('离线打印页仅接受严格 HTTP 或 HTTPS origin，并生成绝对受控附件地址', () => {
  const state = fixture();
  for (const baseUrl of ['https://ward.example.test:8443', 'http://127.0.0.1:8787/']) {
    const html = buildRecordHtml({ record: state.records[0], state, baseUrl });
    const link = descendants(parseMarkup(html, true), 'a')[0];
    assert.equal(link.attrs.href, new URL(baseUrl).origin + '/api/attachments/attachment-a');
  }
  for (const baseUrl of [
    'javascript:alert(1)', 'file:///tmp/report', '//example.test', 'https://user:secret@example.test',
    'https://example.test/path', 'https://example.test/?query=1', 'https://example.test/#fragment',
    'https://example.test/path/..', 'https://example.test/\n', 'https://example.test/" onclick="alert(1)',
  ]) assert.throws(() => buildRecordHtml({ record: state.records[0], state, baseUrl }), { status: 400 });
});

test('完整记录 ZIP 包含当前材料原始字节、离线相对链接及单记录 JSON', () => {
  const state = fixture();
  const record = state.records[0];
  const image = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x12, 0xa4, 0x00]);
  const audio = Buffer.from([0x52, 0x49, 0x46, 0x46, 0x00, 0x03, 0xfe, 0xff]);
  record.attachments[0].name = '../../outside<script>.png';
  record.attachments[0].size = image.length;
  record.attachments.push({ id: 'audio-a', name: '..\\..\\voice.wav', type: 'audio/wav', size: audio.length });
  record.revisions = [{ id: 'revision-a', previous: {
    topic: '修订前主题', attachments: [{ id: 'old-image', name: '旧版.png', type: 'image/png', size: 20 }],
  } }];
  state.users[0].passwordHash = 'PRIVATE-CREDENTIAL-HASH';
  state.secret = 'PRIVATE-SNAPSHOT';
  const attachments = record.attachments.map((item, index) => ({ ...item, bytes: index ? audio : image }));
  const files = readZip(buildRecordArchive({ record: { id: record.id, topic: '伪造的主题' }, state, attachments }), true);
  assert.equal(files.size, 4);
  assert.ok(files.has('record.html'));
  assert.ok(files.has('record.json'));
  const packed = JSON.parse(files.get('record.json').toString('utf8'));
  assert.equal(packed.record.id, record.id);
  assert.equal(packed.record.topic, record.topic);
  assert.equal(packed.record.departmentName, '内科');
  assert.equal(packed.record.teacherName, '张老师');
  assert.equal(packed.record.uploaderName, '李老师');
  assert.equal(packed.historyAttachmentsIncluded, false);
  assert.equal(packed.record.revisions[0].previous.topic, '修订前主题');
  assert.equal(packed.attachments.length, 2);
  assert.equal(JSON.stringify(packed).includes('PRIVATE-CREDENTIAL-HASH'), false);
  assert.equal(JSON.stringify(packed).includes('PRIVATE-SNAPSHOT'), false);
  assert.equal(JSON.stringify(packed).includes('外科主题'), false);
  for (let index = 0; index < packed.attachments.length; index++) {
    const item = packed.attachments[index];
    assert.match(item.path, /^attachments\/[a-f0-9-]{36}\.(png|wav)$/);
    assert.equal(item.path.includes('..'), false);
    assert.equal(item.path.includes('\\'), false);
    assert.deepEqual(files.get(item.path), attachments[index].bytes);
  }
  const html = files.get('record.html').toString('utf8');
  const document = parseMarkup(html, true);
  assert.match(html, /更正历史中的旧版材料请回系统查阅/);
  assert.equal(descendants(document, 'script').length, 0);
  assert.equal(descendants(document, 'img').length, 0);
  for (const anchor of descendants(document, 'a')) {
    assert.ok(files.has(anchor.attrs.href), '每个离线链接必须对应包内真实文件。');
    assert.equal(anchor.attrs.download, anchor.attrs.href.slice('attachments/'.length));
  }
  assert.deepEqual(descendants(document, 'a').map(anchor => anchor.attrs.href),
    packed.attachments.map(item => item.path));
});

test('完整归档拒绝缺失、重复、其他记录附件和超出访问范围的记录', () => {
  const state = fixture();
  const record = state.records[0];
  const attachment = { ...record.attachments[0], bytes: Buffer.from([0, 1, 2, 0xff]) };
  assert.throws(() => buildRecordArchive({ record, state, attachments: [] }), { status: 400 });
  assert.throws(() => buildRecordArchive({ record, state, attachments: [{ ...attachment, id: 'foreign' }] }), { status: 400 });
  assert.throws(() => buildRecordArchive({ record, state, attachments: [{ ...attachment, bytes: Buffer.alloc(0) }] }), { status: 400 });
  record.attachments.push({ ...record.attachments[0], id: 'second-id' });
  assert.throws(() => buildRecordArchive({ record, state, attachments: [attachment, attachment] }), { status: 400 });
  assert.throws(() => buildRecordArchive({
    record: state.records.find(item => item.id === 'outside-dept'),
    state: { ...state, departments: [state.departments[0]] },
    attachments: [attachment],
  }), { status: 404 });
});

test('归档路径不使用上传文件名，未知脚本类型只能保存为二进制材料', () => {
  const state = fixture();
  const record = state.records[0];
  const id = record.attachments[0].id;
  for (const file of [
    '../escape.png', 'attachments/../escape.png', 'https://evil.invalid/escape.png',
    'attachments/12345678-1234-1234-1234-123456789012.svg',
    'attachments/12345678-1234-1234-1234-123456789012.png?redirect=1',
  ]) assert.throws(() => buildRecordHtml({ record, state, attachmentLinks: { [id]: file } }), { status: 400 });
  record.attachments[0].name = 'attack.svg';
  record.attachments[0].type = 'image/svg+xml';
  const bytes = Buffer.from('<svg onload="alert(1)"></svg>');
  const files = readZip(buildRecordArchive({ record, state, attachments: [{ ...record.attachments[0], bytes }] }), true);
  const name = [...files.keys()].find(file => file.startsWith('attachments/'));
  assert.match(name, /\.bin$/);
  assert.deepEqual(files.get(name), bytes);
  const document = parseMarkup(files.get('record.html').toString('utf8'), true);
  assert.equal(descendants(document, 'svg').length, 0);
  assert.equal(descendants(document, 'img').length, 0);
  assert.equal(descendants(document, 'script').length, 0);
  assert.equal(descendants(document, 'a')[0].attrs.download.endsWith('.bin'), true);
});

test('归档在累计材料达到 200 MiB 时先拒绝，避免生成超限 ZIP', () => {
  const state = fixture();
  const record = state.records[0];
  const bytes = Buffer.alloc(50 * 1024 * 1024);
  record.attachments = Array.from({ length: 4 }, (_, index) => ({
    id: 'large-' + index, name: '音频.wav', type: 'audio/wav', size: bytes.length,
  }));
  assert.throws(() => buildRecordArchive({
    record, state, attachments: record.attachments.map(item => ({ ...item, bytes })),
  }), { status: 413, code: 'EXPORT_ARCHIVE_TOO_LARGE' });
});
