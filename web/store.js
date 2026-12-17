(function (root) {
  'use strict';

  const storageKey = 'teaching-rounds-demo-v1';
  const dayMilliseconds = 86_400_000;
  const dateFormat = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'
  });
  const labels = Object.freeze({
    teaching: '教学查房',
    'non-teaching': '非教学日查房',
    bedside: '床头带教',
    other: '其他教学活动'
  });
  const types = Object.freeze(Object.keys(labels));
  function summaryFramework(type) {
    if (type === 'bedside') return {title:'带教总结',parts:['床旁查体','操作示范','要点讲解','学员互动','问题与改进']};
    if (type === 'other') return {title:'教学活动总结',parts:['主题与目标','内容提纲','重难点','参与情况','效果小结']};
    return {title:'查房总结',parts:['病例汇报','诊断与分析','治疗方案','教学要点','小结']};
  }
  function summarySections(type, text) {
    const { parts } = summaryFramework(type);
    const heading = new RegExp('^(' + parts.join('|') + ')(?:\\s*[：:]\\s*(.*))?$');
    const sections = [];
    for (const line of String(text || '').split(/\r?\n/)) {
      const plain = line.trim().replace(/\*\*/g, '').replace(/^#{1,6}\s*/, '').replace(/^\d+[.、)）]\s*/, '');
      const match = heading.exec(plain);
      if (match) {
        if (match[1] !== parts[sections.length]) return null;
        sections.push({ heading: match[1], content: match[2] || '' });
      } else if (sections.length) {
        sections.at(-1).content += '\n' + line;
      }
    }
    for (const section of sections) section.content = section.content.trim();
    return sections.length === parts.length && sections.every(section => section.content) ? sections : null;
  }
  function outlineDraft(type,topic,raw) {
    const {title,parts} = summaryFramework(type);
    const lines = String(raw || '').split(/[。！？；\n]+/).map(t=>t.trim()).filter(Boolean);
    const sections = parts.map(()=>[]);
    const unmatched=[];
    for (const line of lines) {
      const index=parts.findIndex(label=>line.startsWith(label));
      if (index===-1) unmatched.push(line);
      else sections[index].push(line.slice(parts[index].length).replace(/^[：:\s]+/,''));
    }
    return [title+' · '+(topic||''),...parts.map((p,i)=>p+'\n'+(sections[i].join('。') || '待补充')),
      ...(unmatched.length?['待整理原文\n'+unmatched.join('。')]:[])].join('\n\n');
  }

  const directReportTypes = Object.freeze(['non-teaching', 'other']);
  const taskStatuses = Object.freeze(['done','overdue','pending','expired']);
  const statusInfo = Object.freeze({
    pending: { label: '等待完成', color: '#64748b' },
    done: { label: '正常完成', color: '#15803d' },
    expired: { label:'逾期完成', color:'#c2410c' },
    overdue: { label: '未完成', color: '#b91c1c' },
    cancelled: { label: '已取消', color: '#64748b' }
  });

  function displayStatus(status) {
    if (status==='waiting' || status==='due' || status==='grace') return 'pending';
    return status==='late' ? 'done' : status;
  }

  function statusLabel(status) {
    return statusInfo[displayStatus(status)]?.label || status;
  }

  function today(date = new Date()) {
    const parts = Object.fromEntries(
      dateFormat.formatToParts(date).map(({ type, value }) => [type, value])
    );
    return [parts.year, parts.month, parts.day].join('-');
  }

  function dateStart(date) {
    return Date.parse(date + 'T00:00:00+08:00');
  }

  function validDate(date) {
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
    const start = dateStart(date);
    return Number.isFinite(start) && today(start) === date;
  }

  function addDays(date, days) {
    return today(dateStart(date) + days * dayMilliseconds);
  }

  function weekday(date) {
    return new Date(date + 'T00:00:00Z').getUTCDay();
  }

  function teacherIds(record) {
    return [record.teacherId, ...(record.coTeachers || []).map(t => t.id)].filter(Boolean);
  }

  function staffNames(state, item) {
    return (item.teacherIds || []).map(id => state.teachers.find(t => t.id === id && t.deptId === item.deptId)?.name
      || item.teacherNames?.[item.teacherIds.indexOf(id)] || '原教师').join('、');
  }

  function selectedTeachers(state, deptId, ids) {
    assert(Array.isArray(ids) && ids.length <= 100 && new Set(ids).size === ids.length, '请选择有效且不重复的带教教师。');
    return ids.map(id => {
      const teacher = state.teachers.find(t => t.id === id && t.deptId === deptId && t.active !== false);
      assert(teacher, '请重新选择本科室在用的带教教师。');
      return { id, name: teacher.name };
    });
  }

  function recordTeacherName(state, record) {
    return [record.teacherName || (state.teachers || []).find(item => item.id === record.teacherId)?.name,
      ...(record.coTeachers || []).map(t => t.name)].filter(Boolean).join('、');
  }

  function recordReporterName(state, record) {
    return record.reporterName || (state.users || []).find(item => item.id === record.userId)?.name || '';
  }

  function recordTeacherOptions(state, deptId) {
    const options = new Map((state.teachers || []).filter(item => !deptId || item.deptId === deptId)
      .map(item => [item.id, item]));
    const departments = new Set((state.departments || []).map(item => item.id));
    for (const record of state.records || []) {
      if (record.voidedAt || !departments.has(record.deptId) || (deptId && record.deptId !== deptId)
        || !record.teacherId) continue;
      for (const t of [{id:record.teacherId, name:record.teacherName}, ...(record.coTeachers || [])]) {
        if (!options.has(t.id)) options.set(t.id, { id: t.id, name: t.name || t.id, deptId: record.deptId, active: false });
      }
    }
    return [...options.values()];
  }

  function recordTeacherCount(records) {
    return new Set(records.flatMap(teacherIds)).size;
  }

  function activityPlanProgress(plans, records) {
    let target = 0;
    let completed = 0;
    for (const plan of plans) {
      const planned = Number(plan.target);
      if (!(planned > 0)) continue;
      const actual = records.filter(record => record.deptId === plan.deptId
        && (record.type || 'other') === (plan.type || 'other')
        && ((plan.type || 'other') !== 'other' || record.activityTypeId === plan.activityTypeId)
        && record.date >= plan.from && record.date <= plan.to).length;
      target += planned;
      completed += Math.min(planned, actual);
    }
    return { target, completed };
  }

  function weekStart(date) {
    return addDays(date, -((weekday(date) + 6) % 7));
  }

  // monthDays 是旧版“每月全部选定星期”，保留原来每周执行的含义。
  const frequencies = Object.freeze({ weekly: '每周', biweekly: '每两周', monthly: '每月固定周次', monthDate: '每月固定日期', monthDays: '每周', once: '不重复' });

  const cycleLabels = Object.freeze({ week:'每周', fortnight:'每两周', month:'每月', quarter:'每季度', custom:'自定义时间段' });

  // Calendar boundaries are inclusive, in China Standard Time. Never split a target at query boundaries.
  function cycleEnd(rule, date) {
    let end;
    if (rule.cycle === 'custom') return rule.endDate;
    if (rule.cycle === 'week' || rule.cycle === 'fortnight') {
      const width = rule.cycle === 'week' ? 7 : 14;
      const anchor = weekStart(rule.anchor || rule.startDate);
      const days = (dateStart(date) - dateStart(anchor)) / dayMilliseconds;
      end = addDays(date, width - 1 - ((days % width + width) % width));
    } else {
      const month = Number(date.slice(5,7));
      const boundary = rule.cycle === 'quarter' ? Math.ceil(month / 3) * 3 : month;
      end = today(Date.UTC(Number(date.slice(0,4)), boundary, 0));
    }
    return rule.endDate && rule.endDate < end ? rule.endDate : end;
  }

  function periodWindows(rule, from, to) {
    let cursor = [from, ruleGenerationStart(rule)].sort().at(-1);
    const result = [];
    if (rule.cycle === 'custom') cursor = rule.startDate;
    else if (['month','quarter'].includes(rule.cycle)) {
      const month = Number(cursor.slice(5,7)) - 1;
      cursor = today(Date.UTC(Number(cursor.slice(0,4)), rule.cycle === 'quarter' ? month - month % 3 : month, 1));
    } else {
      cursor = addDays(cycleEnd({...rule,endDate:''},cursor),rule.cycle === 'week' ? -6 : -13);
    }
    cursor = [cursor,ruleGenerationStart(rule)].sort().at(-1);
    while (cursor <= to && (!rule.endDate || cursor <= rule.endDate) && (!rule.generateUntil || cursor < rule.generateUntil)) {
      const endDate = cycleEnd(rule,cursor);
      if (!endDate || endDate < cursor) break;
      if (endDate >= from) result.push({week:weekStart(cursor), startDate:cursor, endDate});
      if (endDate >= to || rule.cycle === 'custom') break;
      cursor = addDays(endDate,1);
    }
    return result;
  }

  const scheduledTypes = ['teaching','bedside'];
  const watermarkOptions = {department:'科室',teacher:'带教教师',date:'提交日期',reporter:'上报人',topic:'主题'};
  const defaultWatermark = ['department','teacher','date','reporter'];
  function formatWatermark(fields, values) {
    return fields.map(key => watermarkOptions[key] + ' ' + values[key]).join('\n');
  }
  function materialPolicy(state,type) {
    if(state?.legacyMaterialOverrides?.[type])return state.legacyMaterialOverrides[type];
    return {visualRequired:true,image:'optional',video:'optional',summary:'required',audio:true,text:true};
  }

  function checkMaterials(policy, files, summary) {
    const labels = {image:'现场照片',video:'现场视频',summary:'活动总结'};
    const has = kind => files.some(f => f.type.startsWith(kind + '/'));
    const text = asText(summary);
    assert(text.length <= 2000, '文字总结最多 2000 字。');
    const present = {image:has('image'), video:has('video'), summary:Boolean(text || has('audio'))};
    for (const key of Object.keys(present)) {
      assert(policy[key] !== 'hidden' || !present[key], labels[key]+'已关闭，请移除后提交。');
    }
    assert(!policy.visualRequired || present.image || present.video,'请至少拍摄一张照片或一段视频，也可以先暂存草稿。',400,'MATERIAL_REQUIRED');
    const missing = Object.keys(present).filter(k=>policy[k]==='required' && !present[k]);
    assert(!missing.length, '请补全'+missing.map(k=>labels[k]).join('、')+'，也可以先暂存草稿。', 400, 'MATERIAL_REQUIRED');
    assert(!text || policy.text, '该活动未开启文字总结。');
    assert(!has('audio') || policy.audio, '该活动未开启录音总结。');
  }

  function sameActivity(a,b) {
    return a.type === b.type && a.deptId === b.deptId && (a.type !== 'other' || a.activityTypeId === b.activityTypeId);
  }

  function isCountTask(task) {
    return Boolean(task?.weeklyTarget);
  }

  function sessionSuffix(state, task) {
    if (!task || isCountTask(task)) return '';
    const sameDay = state.tasks.filter(t => t.date === task.date && t.active !== false && !t.cancelledAt
      && sameActivity(t,task) && !isCountTask(t));
    if (sameDay.length < 2) return '';
    sameDay.sort((a,b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
    const index = sameDay.findIndex(t => t.id === task.id);
    return index < 0 ? '' : ' · 第' + (index + 1) + '场';
  }

  function dateOverlap(a,b) {
    return (a.endDate || '9999-12-31') >= ruleGenerationStart(b)
      && (b.endDate || '9999-12-31') >= ruleGenerationStart(a);
  }

  function checkArrangement(state, spec, confirmDistinct) {
    for (const plan of spec.mode==='date' ? [] : (state.activityPlans || [])) {
      if (plan.active !== false && plan.target && sameActivity({...plan,type:plan.type || 'other'},spec)
        && dateOverlap(spec,{startDate:plan.from,endDate:plan.to})) {
        assert(false,'该时段已有次数目标，请先调整原目标或选择其他日期。',409,'PLAN_OVERLAP');
      }
    }
    for (const r of state.rules) {
      if (!r.active || (spec.mode==='date' && isCountTask(r)) || !sameActivity(r,spec) || !dateOverlap(r,spec)) continue;
      assert(!isCountTask(r) && !isCountTask(spec),'同一科室、同一活动的次数目标不能与其他安排重叠。',409,'PLAN_OVERLAP');
      if (confirmDistinct) continue;
      // 同一个日号在不同月份可以落在不同星期，不能只比较首场的星期。
      const fixed = r.frequency === 'monthDate', nextFixed = spec.frequency === 'monthDate';
      if (fixed && nextFixed && r.startDate.slice(-2) !== spec.startDate.slice(-2)) continue;
      if (!fixed && !nextFixed && r.weekday !== spec.weekday) continue;
      if (r.frequency === 'monthly' && spec.frequency === 'monthly' && monthlyOrdinal(r) !== monthlyOrdinal(spec)) continue;
      const start = [ruleGenerationStart(spec),ruleGenerationStart(r)].sort().at(-1);
      const stop = [r.endDate,spec.endDate,addDays(start,7*52*52)].filter(Boolean).sort()[0];
      const occupied = new Set(ruleDates(r,start,stop));
      const collision = ruleDates(spec,start,stop).find(d=>occupied.has(d));
      assert(!collision,collision+' 已有同类任务。确认另外安排一场并分别考核吗？',409,'RULE_CONFLICT');
    }
    for (const t of state.tasks) {
      if (t.cancelledAt || t.source !== 'temporary' || !sameActivity(t,spec) || !dateOverlap(t,spec)) continue;
      assert(!spec.weeklyTarget,'该时段已有单次安排。',409,'PLAN_OVERLAP');
      assert(confirmDistinct || !ruleDates(spec,t.date,t.date).length,t.date+' 已有任务，确认另外安排一场吗？',409,'RULE_CONFLICT');
    }
  }

  function availableTasks(state, fields, now) {
    if (!scheduledTypes.includes(fields.type)) return [];
    const date = fields.performedDate || fields.date;
    return state.tasks.filter(t => {
      if (!sameActivity(t,fields) || t.active === false || t.cancelledAt || date < (t.startDate || t.date)) return false;
      const status = getTaskStatus(t,state,now);
      return ['due','grace'].includes(status) || (status === 'done' && t.weeklyTarget && today(now) <= t.endDate && t.type !== 'teaching');
    });
  }

  function ruleFrequency(rule) {
    return rule.frequency || (['bedside', 'non-teaching'].includes(rule.type) ? 'weekly' : 'biweekly');
  }

  function firstWeekday(date, day) {
    return addDays(date, (day - weekday(date) + 7) % 7);
  }

  function monthlyOrdinal(rule) {
    return Math.ceil(Number(firstWeekday(rule.startDate, rule.weekday).slice(-2)) / 7);
  }

  function monthlyKey(frequency, date) {
    const day = Number(date.slice(-2));
    return frequency === 'monthDate' ? day : (Math.ceil(day / 7) - 1) * 7 + (weekday(date) + 6) % 7;
  }

  function monthlyLabel(frequency, dates) {
    const keys = [...new Set(dates.map(date => monthlyKey(frequency, date)))].sort((a,b) => a-b);
    return '每月' + keys.map(key => frequency === 'monthDate' ? key + '日'
      : '第' + '一二三四五'[Math.floor(key / 7)] + '个周' + '一二三四五六日'[key % 7]).join('、');
  }

  // 预览、已排场次与通知共用一套描述。
  function recurrenceLabel(rules) {
    const rule = rules[0], frequency = ruleFrequency(rule);
    if (frequency === 'once') return '不重复';
    if (frequency === 'monthDate' || frequency === 'monthly') {
      return monthlyLabel(frequency, rules.map(r => frequency === 'monthly' ? firstWeekday(r.startDate, r.weekday) : r.startDate));
    }
    const interval = frequency === 'biweekly' ? 2 : rule.intervalWeeks || 1;
    const days = [...new Set(rules.map(r => (r.weekday + 6) % 7))].sort();
    return (interval === 1 ? '每周的' : '每 ' + interval + ' 周的') + days.map(d => '周' + '一二三四五六日'[d]).join('、');
  }

  function ruleDates(rule, from, to) {
    const start = [ruleGenerationStart(rule), from].sort().at(-1);
    const frequency = ruleFrequency(rule);
    if (frequency === 'monthDate') {
      const result = [];
      const stop = rule.endDate && rule.endDate < to ? rule.endDate : to;
      // 从月初推进月份，避免 1 月 31 日直接加一个月后滚入 3 月。
      const monthIndex = d => Number(d.slice(0,4)) * 12 + Number(d.slice(5,7)) - 1;
      const last = monthIndex(stop);
      for (let m = monthIndex(start); m <= last; m++) {
        const date = Math.floor(m / 12) + '-' + String(m % 12 + 1).padStart(2,'0') + rule.startDate.slice(-3);
        if (date > stop || (rule.generateUntil && date >= rule.generateUntil)) break;
        if (date >= start && validDate(date) && !rule.skipDates?.includes(date)) result.push(date);
      }
      return result;
    }
    const anchor = dateStart(weekStart(rule.startDate));
    const ordinal = frequency === 'monthly' ? monthlyOrdinal(rule) : 0;
    const dates = [];
    for (let date = firstWeekday(start, rule.weekday); date <= to && (!rule.endDate || date <= rule.endDate)
      && (!rule.generateUntil || date < rule.generateUntil); date = addDays(date, 7)) {
      const interval = frequency === 'biweekly' ? 2 : rule.intervalWeeks || 1;
      if (frequency === 'once' && date !== rule.startDate) continue;
      if (interval > 1 && (dateStart(weekStart(date)) - anchor) % (dayMilliseconds * 7 * interval) !== 0) continue;
      if (frequency === 'monthly' && Math.ceil(Number(date.slice(-2)) / 7) !== ordinal) continue;
      if (!rule.skipDates?.includes(date)) dates.push(date);
    }
    return dates;
  }

  // 周重复以首周周一为基准。按月多选时，每个日号从选中的首场开始。
  function calendarPlan(input) {
    const { type, deptId, teacherIds, repeat, intervalWeeks = 1, endDate = '' } = input;
    assert(types.includes(type) && deptId, '请选择活动和负责科室。');
    assert(Array.isArray(input.dates) && input.dates.length && input.dates.length <= 62
      && input.dates.every(validDate), '请在日历上选择执行日期（最多 62 天）。');
    const dates = [...new Set(input.dates)].sort();
    const startDate = dates[0];
    assert(['once', 'weeks', 'monthDays', 'monthDate'].includes(repeat),
      '请选择不重复、按周重复或每月固定日期。');
    if (repeat !== 'once') {
      assert(endDate, '请选择重复截止日期。', 400, 'END_DATE_REQUIRED');
      assert(validDate(endDate) && endDate >= dates.at(-1), '截止日期必须有效，且不能早于最后一个所选日期。');
      assert(Number.isInteger(intervalWeeks) && intervalWeeks >= 1 && intervalWeeks <= 52, '请输入 1 至 52 周。');
      if (repeat === 'weeks') assert(dates.every(d => (dateStart(weekStart(d)) - dateStart(weekStart(startDate))) % (intervalWeeks * 7 * dayMilliseconds) === 0),
        '所选日期不在同一个重复节奏内，请只选首周的执行日。');
    }
    const monthly = repeat === 'monthDate';
    const seen = new Set();
    return dates.flatMap(date => {
      const key = monthly ? monthlyKey(repeat, date) : repeat === 'once' ? date : weekday(date);
      if (seen.has(key)) return [];
      seen.add(key);
      const frequency = repeat === 'weeks' ? intervalWeeks === 2 ? 'biweekly' : 'weekly' : repeat;
      return [{ type, deptId, teacherIds, activityTypeId: input.activityTypeId, weekday: weekday(date),
        startDate: monthly || repeat === 'once' ? date : startDate, endDate: repeat === 'once' ? date : endDate, frequency,
        intervalWeeks: frequency === 'weekly' ? intervalWeeks : 1 }];
    });
  }

  function canReportBedsideGoal(state, deptId, date) {
    return (state.activityPlans || []).some(plan => plan.type === 'bedside' && plan.deptId === deptId
      && plan.active !== false && plan.target > 0 && plan.from <= date && date <= plan.to);
  }

  function countsInPlanStatistics(plan) {
    return plan.active !== false || plan.retiredAfterEnd === true;
  }

  function buildActivityPlan(state, existing, fields, id, instant = new Date(), actorId) {
    const type = fields.type === undefined ? existing?.type || 'other' : fields.type;
    assert(types.includes(type), '请选择有效的教学业务。');
    assert(type!=='non-teaching' || (existing && fields.active===false),'非教学日查房不设考核目标。');
    const plan = {
      ...existing, id, type,
      deptId: fields.deptId === undefined ? existing?.deptId : fields.deptId,
      activityTypeId: type === 'other' ? (fields.activityTypeId === undefined ? existing?.activityTypeId : fields.activityTypeId) : null,
      from: fields.from === undefined ? existing?.from : fields.from,
      to: fields.to === undefined ? existing?.to : fields.to,
      target: fields.target === undefined ? existing?.target : fields.target,
      active: fields.active === undefined ? existing?.active ?? true : fields.active
    };
    assert(typeof plan.active === 'boolean', '启用状态须为布尔值。');
    const closed = existing && existing.to < today(instant);
    if (closed) {
      assert(plan.from === existing.from && plan.to === existing.to && plan.deptId === existing.deptId
        && plan.type === (existing.type || 'other') && plan.activityTypeId === (existing.activityTypeId ?? null),
      '该目标已结算。调整后续日期、活动或科室请新建下一期目标。', 409, 'PLAN_PERIOD_CLOSED');
      assert(existing.active !== false || !plan.active, '已结束的停用目标不能重新启用。', 409, 'PLAN_PERIOD_CLOSED');
      if (existing.active !== false && !plan.active) plan.retiredAfterEnd = true;
      if (plan.target !== existing.target) {
        const reason = typeof fields.correctionReason === 'string' ? fields.correctionReason.trim() : '';
        assert(countsInPlanStatistics(existing) && reason && reason.length <= 500,
          '更正已结算目标须填写 1 至 500 字原因。', 409, 'PLAN_CORRECTION_REQUIRED');
        plan.corrections = [...(existing.corrections || []), {
          at: new Date(instant).toISOString(), actorId, fromTarget: existing.target, toTarget: plan.target, reason
        }];
      }
    }
    const department = state.departments.find(item => item.id === plan.deptId);
    assert(department, '请选择有效科室。');
    assert(closed || !plan.active || department.active !== false, '该科室已停用，请先启用科室。');
    if (type === 'other') {
      const activity = state.activityTypes.find(item => item.id === plan.activityTypeId);
      assert(activity, '请选择有效的活动类型。');
      assert(closed || !plan.active || activity.active !== false, '该活动类型已停用，请先启用活动类型。');
    }
    assert(validDate(plan.from) && validDate(plan.to) && plan.from <= plan.to
      && dateStart(plan.to) - dateStart(plan.from) < 366 * dayMilliseconds, '活动计划须为有效日期范围，含首尾最多 366 天。');
    assert(Number.isSafeInteger(plan.target) && plan.target >= 0 && plan.target <= 100000, '计划次数须为 0–100000 的整数。');
    assert(!countsInPlanStatistics(plan) || !(state.activityPlans || []).some(item => item.id !== plan.id && countsInPlanStatistics(item)
      && item.deptId === plan.deptId && (item.type || 'other') === type && (item.activityTypeId ?? null) === plan.activityTypeId
      && item.from <= plan.to && item.to >= plan.from),
    '该科室与活动类型已有重叠的启用或已结算目标，请调整日期范围。', 409, 'ACTIVITY_PLAN_OVERLAP');
    if (existing && existing.active!==false && !closed && existing.from<=today(instant) && existing.target!==plan.target)
      assert(false,'当前周期已开始，目标调整请从下个周期生效。',409,'PLAN_PERIOD_STARTED');
    if (plan.active && plan.target && (state.rules||[]).some(r=>r.active && sameActivity(r,plan)
      && dateOverlap(r,{startDate:plan.from,endDate:plan.to}))) assert(false,'该时段已有任务。',409,'PLAN_OVERLAP');
    return plan;
  }

  function assert(condition, message, status = 400, code = 'VALIDATION_ERROR') {
    if (!condition) throw Object.assign(new Error(message), { status, code });
  }

  function asText(value) {
    return typeof value === 'string' ? value.trim() : '';
  }

  function possibleDuplicate(state, input, activityDate = input.performedDate || input.date) {
    const title = asText(input.topic).replace(/\s+/g, '').toLocaleLowerCase();
    if (!title) return null;
    return (state.records || []).find(record => !record.voidedAt
      && record.type === input.type && record.deptId === input.deptId && record.date === activityDate
      && teacherIds(record).includes(input.teacherId) && (record.activityTypeId || null) === (input.activityTypeId || null)
      && asText(record.topic).replace(/\s+/g, '').toLocaleLowerCase() === title) || null;
  }

  const memoLimits = { transcript: 120000, text: 30000 };
  function memoFields(input, { previous, draftOnly = false } = {}) {
    assert(input && typeof input === 'object' && !Array.isArray(input), '纪要格式不正确。');
    const { transcript = previous?.transcript ?? '', text = previous?.text ?? '', status } = input;
    assert(typeof transcript === 'string' && typeof text === 'string' && transcript.length <= memoLimits.transcript && text.length <= memoLimits.text,
      '纪要文字格式不正确或超过长度限制。');
    assert(status === 'draft' || (!draftOnly && status === 'confirmed'), '请选择有效的纪要状态。');
    assert(status !== 'confirmed' || text.trim(), '请填写纪要正文再确认。');
    assert(transcript.trim() || text.trim(), '请填写原文或纪要正文。');
    return { transcript: transcript.trim(), text: text.trim(), status };
  }

  function nextId(state, prefix) {
    state.sequence += 1;
    return prefix + '-' + state.sequence;
  }

  function taskIdFor(type, deptId, day) {
    return [type, deptId, day].join(':');
  }

  function assignedTeacher(state, task, actor) {
    if (!task || !scheduledTypes.includes(task.type)) return null;
    if (task.teacherIds?.length) {
      return state.teachers.find(t=>t.id===task.teacherIds[0] && t.deptId===task.deptId)
        || {id:task.teacherIds[0],name:task.teacherNames?.[0] || '排班教师'};
    }
    return state.teachers.find(t=>t.deptId===task.deptId && (t.id===actor.id ||
      (actor.externalId && t.externalId===actor.externalId))) || {id:actor.id,name:actor.name,deptId:task.deptId};
  }

  function taskTime(task) {
    const start = dateStart(task.weeklyTarget ? task.startDate : task.date);
    const normalEnd = dateStart(addDays(task.weeklyTarget ? task.endDate : task.date,1));
    return { start, normalEnd, end:normalEnd+dayMilliseconds };
  }

  function submissionStatus(task, submittedAt) {
    if (!task) return 'done';
    const {end} = taskTime(task);
    const time = typeof submittedAt === 'number' ? submittedAt : Date.parse(submittedAt);
    return time >= end ? 'expired' : 'done';
  }

  function recordCompletion(record, task) {
    if (task && scheduledTypes.includes(task.type) && !task.weeklyTarget && Number.isFinite(Date.parse(record.submittedAt))) {
      return submissionStatus(task,record.submittedAt);
    }
    return record.completion==='late' ? 'done' : record.completion;
  }

  function recordBelongsToTask(task, record) {
    if (record.voidedAt) return false;
    if (record.taskId && record.taskId !== task.id) return false;
    if (task.mode || record.periodLinked || task.type==='bedside' && !task.weeklyTarget) return record.taskId === task.id;
    if (task.weeklyTarget) return record.taskId === task.id && record.date >= task.startDate && record.date <= task.endDate
      && Date.parse(record.submittedAt) < taskTime(task).end;
    return record.taskId === task.id || (task.type === 'bedside' && record.type === task.type && record.deptId === task.deptId
      && (record.week || weekStart(record.date)) === task.week);
  }

  function taskProgress(task, state, timestamp = Infinity) {
    const records = state.records.filter(record => recordBelongsToTask(task, record)
      && recordCompletion(record,task)!=='expired' && Date.parse(record.submittedAt)<=timestamp);
    return { target: task.weeklyTarget || 1, completed: records.length };
  }

  function taskStatisticsDate(task) {
    return task.date;
  }

  function weeklyTaskProgress(tasks, state, timestamp = Infinity) {
    return tasks.filter(task => task.weeklyTarget).reduce((total, task) => {
      const progress = taskProgress(task, state, timestamp);
      total.target += progress.target;
      total.completed += Math.min(progress.target, progress.completed);
      return total;
    }, { target: 0, completed: 0 });
  }

  function getTaskStatus(task, state, timestamp) {
    if (task.cancelledAt) return 'cancelled';
    if (task.weeklyTarget) {
      const progress = taskProgress(task, state, timestamp);
      if (progress.completed >= progress.target) return 'done';
    }
    const record = !task.weeklyTarget && state.records.find(item =>
      recordBelongsToTask(task, item) && Date.parse(item.submittedAt) <= timestamp);
    if (record) return recordCompletion(record,task);

    const { start, normalEnd, end } = taskTime(task);
    if (timestamp < start) return 'waiting';
    if (timestamp >= end) return 'overdue';
    return timestamp >= normalEnd ? 'grace' : 'due';
  }

  const defaultGoals = {anchor:'2026-01-05',teaching:1,bedside:1};
  // Windows are shared across departments and month boundaries. A window is reported in the period it ends in.
  function assessment(state,type,from,to,asOf) {
    if(!scheduledTypes.includes(type) || !validDate(from)||!validDate(to)||to<from) return [];
    const now=new Date(asOf ?? state.asOf ?? Date.now()).getTime();
    const day=today(now), goals=state.goals || defaultGoals;
    const width=type==='teaching'?14:7;
    const offset=Math.round((dateStart(from)-dateStart(goals.anchor))/dayMilliseconds);
    const first=addDays(from,-((offset%width+width)%width));
    const groups=new Map();
    const history=new Map();
    for(const record of state.records||[]){
      if(record.type!==type || record.voidedAt || !record.taskId || Date.parse(record.submittedAt)>now) continue;
      if(!history.has(record.taskId)) history.set(record.taskId,record);
    }
    for(const task of state.tasks||[]) {
      if(task.type!==type || task.weeklyTarget || task.active===false || task.cancelledAt || task.date<first || task.date>to) continue;
      const records=history.has(task.id)?[history.get(task.id)]:[];
      if(!groups.has(task.deptId))groups.set(task.deptId,[]);
      groups.get(task.deptId).push({date:task.date,status:getTaskStatus(task,{records},now)});
    }
    const rows=state.departments.filter(d=>d.active!==false||groups.has(d.id)).map(d=>{
      const all=groups.get(d.id)||[], tasks=all.filter(t=>t.date>=from && t.date<=day);
      const count=status=>tasks.filter(t=>t.status===status).length;
      const done=count('done'),total=tasks.length;
      let periods=0,met=0,unplanned=0;
      for(let start=first;start<=to;start=addDays(start,width)){
        const end=addDays(start,width-1);
        if(end>to || addDays(end,1)>=day)break;
        const shifts=all.filter(t=>t.date>=start && t.date<=end);
        periods++;
        if(!shifts.length)unplanned++;
        if(shifts.filter(t=>t.status==='done').length>=goals[type])met++;
      }
      return {department:{id:d.id,name:d.name},total,done,expired:count('expired'),missed:count('overdue'),
        wait:count('due')+count('grace'),fullRate:total?done/total:-1,periods,met,unplanned};
    });
    rows.sort((a,b)=>b.fullRate-a.fullRate);
    rows.forEach((r,i)=>{r.rank=!r.total?0:i && r.fullRate===rows[i-1].fullRate?rows[i-1].rank:i+1;});
    return rows;
  }

  function belongsToRange(task, from, to) {
    if (!task.weeklyTarget) return task.date >= from && task.date <= to;
    return task.startDate <= to && task.endDate >= from;
  }

  function ruleChangeDate(type, date) {
    return type === 'bedside' ? addDays(weekStart(date), 7) : addDays(date, 1);
  }

  function ruleGenerationStart(rule) {
    return rule.generateFrom && rule.generateFrom > rule.startDate ? rule.generateFrom : rule.startDate;
  }

  function preserveRulePeriod(rule, history, date) {
    if (!rule?.active) return;
    const generateUntil = rule.weeklyTarget ? addDays(weekStart(date), 7) : ruleChangeDate(rule.type, date);
    if (ruleGenerationStart(rule) >= generateUntil) return;
    const { history: previous, ...version } = rule;
    history.push({ ...version, generateUntil });
  }

  function weeklyWindows(rule, from, to) {
    if (rule.cycle) return periodWindows(rule,from,to);
    const effective = ruleGenerationStart(rule);
    const windows = [];
    for (let week = weekStart(from); week <= to && week <= rule.endDate; week = addDays(week, 7)) {
      if (rule.generateUntil && week >= rule.generateUntil) break;
      const startDate = [addDays(week, rule.windowStart - 1), effective].sort().at(-1);
      const endDate = [addDays(week, rule.windowEnd - 1), rule.endDate].sort()[0];
      if (startDate <= endDate && endDate >= from && startDate <= to) windows.push({ week, startDate, endDate });
    }
    return windows;
  }

  function makeTasks(state, from, to) {
    const taskIds = new Set(state.tasks.map((task) => task.id));
    // A newly backdated rule must not replace the original task for an already closed period.
    const historical = state.rules.flatMap(rule => rule.history || []);
    for (const rule of [...historical, ...state.rules.filter(item => item.active)]) {
      if (rule.weeklyTarget) {
        for (const { week, startDate, endDate } of weeklyWindows(rule, from, to)) {
          const id = rule.mode ? rule.id+':'+startDate : taskIdFor('weekly:' + rule.type + ':' + (rule.activityTypeId || ''), rule.deptId, week);
          if (taskIds.has(id)) continue;
          taskIds.add(id);
          state.tasks.push({ id, ruleId: rule.id, type: rule.type, deptId: rule.deptId, date: startDate,
            week, startDate, endDate, weeklyTarget: rule.weeklyTarget, source: 'recurring',
            ...(rule.mode ? {mode:rule.mode,cycle:rule.cycle,teacherIds:rule.teacherIds,teacherNames:rule.teacherNames,title:rule.title} : {}),
            ...(rule.activityTypeId ? { activityTypeId: rule.activityTypeId, title: rule.title } : {}) });
        }
        continue;
      }
      const isBedside = rule.type === 'bedside' && !rule.mode;
      const rangeStart = isBedside ? weekStart(from) : from;
      const rangeEnd = isBedside ? addDays(weekStart(to), 6) : to;
      const isActivity = rule.type === 'other';
      for (const date of ruleDates(rule, rangeStart, rangeEnd)) {
        const week = weekStart(date);
        const id = rule.mode ? rule.id+':'+date : taskIdFor(isActivity ? 'other:' + rule.activityTypeId : rule.type, rule.deptId, isBedside ? week : date);
        if (taskIds.has(id)) continue;

        taskIds.add(id);
        state.tasks.push({
          id,
          ruleId: rule.id,
          type: rule.type,
          deptId: rule.deptId,
          date,
          week,
          ...(rule.mode ? {mode:rule.mode,title:rule.title} : {}),
          ...(rule.teacherIds?.length ? { teacherIds: rule.teacherIds, teacherNames: rule.teacherNames } : {}),
          startDate: isBedside ? week : date,
          endDate: isBedside ? addDays(week, 6) : date,
          ...(directReportTypes.includes(rule.type) ? { source: 'recurring' } : {}),
          ...(isActivity ? { activityTypeId: rule.activityTypeId, title: rule.title } : {})
        });
      }
    }
    state.tasks.sort((left, right) => left.date.localeCompare(right.date) || left.id.localeCompare(right.id));
  }

  function seed(date) {
    const departments = [
      { id: 'medicine', name: '内科' },
      { id: 'surgery', name: '外科' },
      { id: 'pediatrics', name: '儿科' }
    ];
    const users = [
      { id: 'teacher1', name: '李老师', deptId: 'medicine', role: 'staff' },
      { id: 'admin', name: '教务管理员', deptId: 'medicine', role: 'admin' },
      { id: 'teacher2', name: '周老师', deptId: 'surgery', role: 'staff' },
      { id: 'teacher3', name: '赵老师', deptId: 'pediatrics', role: 'staff' }
    ];
    const teachers = [
      { id: 'teacher-medicine-1', name: '张老师', deptId: 'medicine' },
      { id: 'teacher-medicine-2', name: '王老师', deptId: 'medicine' },
      { id: 'teacher-surgery', name: '周老师', deptId: 'surgery' },
      { id: 'teacher-pediatrics', name: '赵老师', deptId: 'pediatrics' }
    ];
    const activityTypes = ['小讲座', '病例讨论', '教学查房示范', '临床技能操作培训'].map((name, index) => ({
      id: 'activity-default-' + (index + 1), name
    }));
    const rules = [
      {
        id: 'rule-teaching',
        type: 'teaching',
        deptId: 'medicine',
        weekday: weekday(date),
        startDate: addDays(date, -14),
        active: true
      },
      {
        id: 'rule-bedside',
        type: 'bedside',
        deptId: 'medicine',
        weekday: weekday(date),
        startDate: weekStart(date),
        active: true
      },
      {
        id: 'rule-surgery',
        type: 'teaching',
        deptId: 'surgery',
        weekday: weekday(addDays(date, -3)),
        startDate: addDays(date, -17),
        active: true
      }
    ];
    const state = { sequence: 0, departments, users, teachers, activityTypes, rules, tasks: [], records: [], ruleHistoryVersion: 1 };
    makeTasks(state, addDays(date, -35), addDays(date, 56));
    return state;
  }

  function validateAttachments(input) {
    const attachments = input || [];
    assert(Array.isArray(attachments), '附件列表格式不正确。');
    assert(attachments.filter(a => /^(image|video)\//.test(a?.type)).length <= 9, '图片和视频合计最多 9 个。');
    return attachments.map((attachment, index) => {
      assert(attachment && typeof attachment === 'object', '附件信息格式不正确。');
      const name = asText(attachment.name);
      const type = asText(attachment.type);
      const category = type.toLowerCase().split('/')[0];
      const size = Number(attachment.size);
      assert(name && ['image', 'video', 'audio'].includes(category), '请选择图片、视频或音频文件。');
      const limit = category === 'image' ? 10 : 50;
      assert(Number.isFinite(size) && size > 0, '附件「' + name + '」为空或无法读取。');
      assert(size <= limit * 1024 * 1024, '附件「' + name + '」超过 ' + limit + ' MB。');
      const metadata = { id: asText(attachment.id) || 'attachment-' + (index + 1), name, type, size };
      if (category === 'video') {
        const duration = Number(attachment.duration ?? attachment.durationSeconds);
        assert(Number.isFinite(duration) && duration > 0, '无法读取视频「' + name + '」的时长。');
        assert(duration <= 15, '视频「' + name + '」最长可上传 15 秒。');
        metadata.duration = duration;
      }
      if (typeof attachment.url === 'string') metadata.url = attachment.url;
      if (typeof attachment.dataUrl === 'string') metadata.dataUrl = attachment.dataUrl;
      return metadata;
    });
  }

  function create(storage, clock = () => new Date(), readPreviousRuleChanges = () => [], initialState = seed) {
    function timestamp() {
      const value = new Date(clock()).getTime();
      assert(Number.isFinite(value), '当前时间无效。');
      return value;
    }

    function write(state) {
      try {
        storage.setItem(storageKey, JSON.stringify(state));
      } catch (error) {
        throw new Error('无法保存到本地浏览器。请检查存储空间后重试。', { cause: error });
      }
    }

    function read() {
      let raw;
      try {
        raw = storage.getItem(storageKey);
      } catch (error) {
        throw new Error('当前浏览器无法读取本地存储。', { cause: error });
      }
      if (raw === null || raw === undefined) {
        const state = initialState(today(timestamp()));
        write(state);
        return state;
      }
      let state;
      try {
        state = JSON.parse(raw);
      } catch (error) {
        throw new Error('系统数据无法读取。', { cause: error });
      }
      if (!state.ruleHistoryVersion) {
        const rules = new Map(state.rules.map(rule => [rule.id, rule]));
        for (const { before, date } of readPreviousRuleChanges()) {
          const rule = rules.get(before?.id);
          if (rule) preserveRulePeriod(before, rule.history ??= [], date);
        }
        state.ruleHistoryVersion = 1;
        write(state);
      }
      return state;
    }

    function ensureTasks(from, to) {
      assert(validDate(from) && validDate(to) && from <= to, '请选择有效的查询日期范围。');
      const state = read();
      const count = state.tasks.length;
      makeTasks(state, from, to);
      if (state.tasks.length !== count) write(state);
      return state.tasks.filter((task) => belongsToRange(task, from, to));
    }

    function removeUpcomingTasks(state, ruleId, date) {
      const reportedIds = new Set(state.records.map((record) => record.taskId));
      state.tasks = state.tasks.filter((task) => (
        task.ruleId !== ruleId || task.startDate <= date || reportedIds.has(task.id)
      ));
    }

    function saveRule(input) {
      const state = read();
      const date = today(timestamp());
      const existing = input.id && state.rules.find((rule) => rule.id === input.id);
      assert(!input.id || existing, '找不到这条排班规则。', 404, 'RULE_NOT_FOUND');
      assert(types.includes(input.type), '请选择有效的教学业务。');
      const frequency = input.frequency === undefined
        ? ruleFrequency({ type: input.type, frequency: existing?.type === input.type ? existing.frequency : undefined }) : input.frequency;
      assert(Object.hasOwn(frequencies, frequency), '请选择有效的重复频率。');
      const activityTypeId = input.type === 'other' ? input.activityTypeId ?? existing?.activityTypeId : undefined;
      const activity = input.type === 'other' && state.activityTypes.find(item => item.id === activityTypeId && item.active !== false);
      assert(input.type !== 'other' || activity, '请选择启用的活动类型。');
      assert(state.departments.some(({ id }) => id === input.deptId), '请选择有效科室。');
      assert(validDate(input.startDate), '请选择有效的生效日期。');
      const endDate = frequency === 'once' ? input.startDate : input.endDate === undefined ? existing?.endDate : input.endDate;
      const intervalWeeks = frequency === 'weekly' ? (input.intervalWeeks ?? existing?.intervalWeeks ?? 1) : 1;
      assert(Number.isInteger(intervalWeeks) && intervalWeeks >= 1 && intervalWeeks <= 52, '重复间隔应为 1 至 52 周。');
      const assigned = selectedTeachers(state, input.deptId, input.teacherIds ?? existing?.teacherIds ?? []);
      const weeklyTarget = input.weeklyTarget === undefined ? existing?.weeklyTarget : input.weeklyTarget;
      const windowStart = input.windowStart ?? existing?.windowStart;
      const windowEnd = input.windowEnd ?? existing?.windowEnd;
      assert(!endDate || (validDate(endDate) && endDate >= input.startDate), '规则结束日期不能早于生效日期。');
      if (frequency === 'monthDate') {
        assert(weeklyTarget === undefined && input.type !== 'bedside', '请从排班的按日期安排中设置固定日期。');
      } else if (weeklyTarget !== undefined) {
        assert(Number.isSafeInteger(weeklyTarget) && weeklyTarget > 0 && weeklyTarget <= 100000, '请填写有效的每周目标次数。');
        assert(endDate && [windowStart, windowEnd].every(day => Number.isInteger(day) && day >= 1 && day <= 7)
          && windowStart <= windowEnd, '请选择每周窗口（周一至周日，同一周内）和规则结束日期。');
        const firstWeek = weekStart(input.startDate);
        const firstDay = addDays(firstWeek, windowStart - 1);
        const lastDay = addDays(firstWeek, windowEnd - 1);
        assert((input.startDate <= lastDay ? firstDay : addDays(firstDay, 7)) <= endDate,
          '规则起止日期内没有可执行的每周窗口。');
      } else {
        assert(/^[0-6]$/.test(String(input.weekday)), '请选择有效的星期。');
      }
      const dayOfWeek = frequency === 'monthDate' ? weekday(input.startDate) : weeklyTarget ? windowStart % 7 : Number(input.weekday);
      assert(frequency !== 'once' || weekday(input.startDate) === dayOfWeek, '日期与执行星期不一致。');
      const anchor = dateStart(weekStart(input.startDate));
      const candidate = { frequency, weekday: dayOfWeek, startDate: input.startDate };
      assert(input.type!=='non-teaching','非教学日查房只用于自主记录。');
      assert(!existing?.mode,'请从排班中修改本次或后续安排。',409);
      checkArrangement({...state,rules:state.rules.filter(r=>r.id!==input.id &&
        (r.mode || r.frequency==='monthDate' || frequency==='monthDate'))},
        {...input, ...candidate, intervalWeeks, activityTypeId,endDate},false);
      const duplicate = state.rules.some((rule) => (
        rule.active && rule.id !== input.id && rule.type === input.type && rule.deptId === input.deptId &&
        rule.frequency !== 'monthDate' && frequency !== 'monthDate' &&
        (rule.activityTypeId ?? undefined) === activityTypeId &&
        (input.type === 'bedside' || weeklyTarget || rule.weeklyTarget
          || (rule.startDate <= (endDate || '9999-12-31') && input.startDate <= (rule.endDate || '9999-12-31'))) &&
        weekStart(rule.startDate) <= (endDate ? weekStart(endDate) : '9999-12-31') &&
        weekStart(input.startDate) <= (rule.endDate ? weekStart(rule.endDate) : '9999-12-31') &&
        (rule.weeklyTarget || weeklyTarget || input.type === 'bedside' || (rule.weekday === dayOfWeek && (ruleFrequency(rule) === frequency
          || [ruleFrequency(rule), frequency].every(f => ['weekly','monthDays'].includes(f)))
          && (rule.intervalWeeks || 1) === intervalWeeks
          && (intervalWeeks === 1 || (dateStart(weekStart(rule.startDate)) - anchor) % (dayMilliseconds * 7 * intervalWeeks) === 0)
          && (frequency !== 'biweekly' || (dateStart(weekStart(rule.startDate)) - anchor) % (dayMilliseconds * 14) === 0)
          && (frequency !== 'monthly' || monthlyOrdinal(rule) === monthlyOrdinal(candidate))))
      ));
      assert(!duplicate, '该科室已有相同周期的有效排班。', 409, 'RULE_CONFLICT');
      const rule = {
        id: existing ? existing.id : nextId(state, 'rule'),
        type: input.type,
        deptId: input.deptId,
        weekday: dayOfWeek,
        startDate: input.startDate,
        active: true,
        ...(endDate ? { endDate } : {}),
        ...(weeklyTarget ? { weeklyTarget, windowStart, windowEnd } : {}),
        ...(assigned.length ? { teacherIds: assigned.map(t => t.id), teacherNames: assigned.map(t => t.name) } : {}),
        ...(intervalWeeks > 1 ? { intervalWeeks } : {}),
        ...(frequency !== ruleFrequency({ type: input.type }) ? { frequency } : {}),
        ...(activity ? { activityTypeId, title: activity.name } : {})
      };
      if (existing) {
        rule.generateFrom = weeklyTarget ? addDays(weekStart(date), 7) : ruleChangeDate(input.type, date);
        const history = existing.history || [];
        preserveRulePeriod(existing, history, date);
        if (history.length) rule.history = history;
        removeUpcomingTasks(state, existing.id, date);
        state.rules[state.rules.indexOf(existing)] = rule;
      } else {
        state.rules.push(rule);
      }
      makeTasks(state, existing ? addDays(date, 1) : date, addDays(date, 56));
      write(state);
      return rule;
    }

    function calendarRules(input) {
      const state = read();
      const date = today(timestamp());
      const before = input.taskId && state.tasks.find(t=>t.id === input.taskId);
      const old = before && state.rules.find(r=>r.id === before.ruleId);
      let startDate = input.startDate;
      let effective = date;
      if (input.cancel===true && before && old && !before.weeklyTarget) {
        const now=timestamp();
        assert(!before.cancelledAt && taskTime(before).end>now &&
          !state.records.some(r=>r.taskId===before.id && !r.voidedAt),'已提交或已过期的排班不可取消。',409);
        const group=state.rules.filter(r=>r.id===old.id || (old.groupId && r.groupId===old.groupId));
        const groupIds=new Set(group.map(r=>r.id));
        const done=new Set(state.records.filter(r=>!r.voidedAt).map(r=>r.taskId));
        // Retain the original historical range so a later query can still materialize past shifts.
        const cutoff=addDays(date,-2);
        for (const r of group) {
          if(r.startDate>cutoff) r.active=false;
          else if(!r.endDate || r.endDate>cutoff) r.endDate=cutoff;
        }
        const cancelled = state.tasks.filter(t => groupIds.has(t.ruleId) && !t.cancelledAt && !done.has(t.id)
          && taskTime(t).end > now);
        for (const task of cancelled) task.cancelledAt = new Date(now).toISOString();
        write(state);
        return {rules:[],before,effective:addDays(date,-1),cancelled};
      }
      if (input.taskId) {
        assert(before && !before.cancelledAt && (old?.active || before.source === 'temporary'), '任务已变更，请刷新。',409);
        assert(['one','following'].includes(input.scope),'请选择修改范围。');
        assert(!isCountTask(before) || input.scope==='following','次数目标从下个周期调整。');
        if (isCountTask(before) && before.startDate <= date) {
          assert(before.endDate >= date, '已结束的周期不可修改。');
          effective = addDays(before.endDate,1);
          startDate = effective;
        } else {
          assert(before.date >= date && !state.records.some(r=>r.taskId===before.id),'已有记录或已过期的任务不能修改或取消。',409);
          effective = before.startDate;
          if (isCountTask(before)) startDate = effective;
        }
        if (old) {
          if (input.scope === 'one') old.skipDates = [...(old.skipDates || []),before.date];
          else if (old.startDate < effective) old.endDate = addDays(effective,-1);
          else old.active = false;
        }
        for (const item of state.tasks) {
          if (old ? item.ruleId !== old.id : item.id !== before.id) continue;
          if (input.scope === 'one' ? item.id !== before.id : item.startDate < effective) continue;
          assert(!state.records.some(r=>r.taskId===item.id),'已有上报的任务不能撤销。',409);
          item.cancelledAt ||= new Date(timestamp()).toISOString();
        }
        if (input.cancel === true) {
          write(state);
          return {rules:[],before, effective};
        }
      }
      const {type,deptId,cycle,endDate = '',target} = input;
      assert(scheduledTypes.includes(type) && (input.mode??'date')==='date','仅教学查房和床头带教可按日期排班。');
      assert(!input.teacherIds || input.teacherIds.length<=1,'每个科室最多指定一位带教教师。');
      assert(state.departments.some(d=>d.id===deptId && d.active!==false),'请选择启用的科室。');
      const activity = null;
      const teachers = selectedTeachers(state,deptId,input.teacherIds ?? []);
      const title = asText(input.title) || activity?.name || '';
      assert(title.length<=100,'任务名称最多 100 字。');
      const groupId = old ? (old.groupId ||= old.id) : nextId(state,'group');
      const common = {type,deptId,groupId, ...(activity ? {activityTypeId:activity.id} : {}),
        ...(title ? {title} : {}), active:true, teacherIds:teachers.map(t=>t.id), teacherNames:teachers.map(t=>t.name)};
      const specs = [];
      {
        assert(!isCountTask(before),'请先停止原次数目标，再新建日期安排。');
        if (input.scope==='one') assert(input.repeat==='once' && input.dates?.length===1,'仅修改本次时请选一个日期。');
        for (const plan of calendarPlan(input)) {
          assert(plan.startDate>=date,'排班日期不能早于今天。');
          if (before && input.scope==='following') assert(plan.startDate>=effective,'本次及以后的排班不能早于所选场次。');
          specs.push({...plan,...common,mode:'date'});
        }
      }
      const rules = specs.map(spec=>{
        checkArrangement(state,spec,input.confirmDistinct===true);
        const rule={...spec,id:nextId(state,'rule')};
        state.rules.push(rule);
        return rule;
      });
      makeTasks(state,date,addDays(date,56));
      for (const rule of rules) makeTasks(state,rule.startDate,addDays(rule.startDate,7));
      write(state);
      return {rules,before,effective};
    }

    function disableRule(id) {
      const state = read();
      const rule = state.rules.find((item) => item.id === id);
      assert(!rule?.mode,'请在排班中选择停止后续安排。',409);
      assert(rule, '找不到这条排班规则。', 404, 'RULE_NOT_FOUND');
      if (rule.active) {
        const date = today(timestamp());
        preserveRulePeriod(rule, rule.history ??= [], date);
        rule.active = false;
        removeUpcomingTasks(state, id, date);
        write(state);
      }
      return rule;
    }

    function saveTemporaryTask(input) {
      assert(input && typeof input === 'object' && !Array.isArray(input), '临时任务格式不正确。');
      const { id, cancel } = input;
      assert(id === undefined || (typeof id === 'string' && id), '临时任务编号无效。');
      assert(cancel === undefined || typeof cancel === 'boolean', '临时任务取消状态无效。');
      assert(!cancel || id, '请选择要取消的临时任务。');
      const state = read();
      const existing = id && state.tasks.find(task => task.id === id && task.source === 'temporary');
      assert(!id || existing, '找不到这项临时任务。', 404, 'TEMPORARY_TASK_NOT_FOUND');
      if (cancel && existing.cancelledAt) return existing;
      assert(!existing?.cancelledAt, '已取消的临时任务不能编辑。', 409, 'TASK_CANCELLED');
      assert(!existing || !state.records.some(record => record.taskId === id && !record.voidedAt),
        '已有有效上报的临时任务不能编辑或取消。', 409, 'TASK_ALREADY_REPORTED');

      const now = timestamp();
      if (cancel) {
        existing.cancelledAt = new Date(now).toISOString();
        write(state);
        return existing;
      }

      const deptId = input.deptId === undefined ? existing?.deptId : input.deptId;
      const activityTypeId = input.activityTypeId === undefined ? existing?.activityTypeId : input.activityTypeId;
      const date = input.date === undefined ? existing?.date : input.date;
      const title = asText(input.title === undefined ? existing?.title : input.title);
      const note = input.note === undefined ? existing?.note ?? '' : input.note;
      assert(state.departments.some(item => item.id === deptId && item.active !== false), '请选择启用的科室。');
      assert(state.activityTypes.some(item => item.id === activityTypeId && item.active !== false), '请选择启用的活动类型。');
      assert(validDate(date) && (date === existing?.date || date >= today(now)), '请选择有效的任务日期，日期不能早于今天。');
      assert(!state.rules.some(rule=>rule.active && rule.mode==='count' &&
        sameActivity(rule,{type:'other',deptId,activityTypeId}) && dateOverlap(rule,{startDate:date,endDate:date})),
        '该时段已有次数目标，请先调整原目标或选择其他日期。',409,'PLAN_OVERLAP');
      assert(title && title.length <= 80, '任务名称须为 80 字以内的文字。');
      assert(typeof note === 'string' && note.trim().length <= 500, '任务说明须为 500 字以内的文字。');
      const task = {
        id: existing?.id || nextId(state, 'temporary-task'), type: 'other', source: 'temporary',
        deptId, activityTypeId, date, startDate: date, endDate: date, title, note: note.trim(),
        createdAt: existing?.createdAt ?? new Date(now).toISOString()
      };
      if (existing) state.tasks[state.tasks.indexOf(existing)] = task;
      else state.tasks.push(task);
      state.tasks.sort((left, right) => left.date.localeCompare(right.date) || left.id.localeCompare(right.id));
      write(state);
      return task;
    }

    function recordTask(state, input, now, activityDate) {
      if (!scheduledTypes.includes(input.type)) {
        assert(!input.taskId,'自主登记不能关联排班。');
        return null;
      }
      let task = input.taskId && state.tasks.find(t=>t.id === input.taskId);
      assert(input.type!=='non-teaching' || !input.taskId,'非教学日查房只用于自主记录。');
      assert(input.type!=='teaching' || !input.unscheduled,'额外查房请在非教学日查房中记录。',409,'TASK_REQUIRED');
      if (input.taskId) {
        assert(task && task.deptId===input.deptId && task.type===input.type,'任务与业务类型或科室不匹配。');
        assert(sameActivity(task,input),'活动类型须与任务一致。');
      } else {
        if (input.type === 'non-teaching') return null;
        makeTasks(state,addDays(activityDate,-1),activityDate);
        const matches = availableTasks(state, input,now);
        assert(matches.length<=1,'有多项可上报任务，请选择本次完成的任务。',409,'TASK_CHOICE_REQUIRED');
        task = matches[0];
        if (!task) {
          assert(input.type!=='teaching','请选择未完成的教学查房任务，额外查房请在非教学日查房中记录。',409,'TASK_REQUIRED');
          return null;
        }
      }
      const status = getTaskStatus(task,state,now);
      const extra = task.weeklyTarget && task.type!=='teaching' && today(now)<=task.endDate;
      assert(extra || !['done','expired'].includes(status),'这项任务已经上报。',409,'TASK_ALREADY_REPORTED');
      assert(status !== 'waiting','该任务尚未开始。',409,'TASK_NOT_STARTED');
      assert(task.active !== false && status !== 'cancelled','该任务已取消，无法上报。',409,'TASK_CANCELLED');
      assert(!task.weeklyTarget || status!=='overdue','原次数任务已结束。',409,'TASK_EXPIRED');
      if (task.teacherIds?.length) assert(input.teacherId===task.teacherIds[0],'带教教师已由排班指定，代报时不得更换。');
      if (task.mode==='date') assert(input.date===task.date,'请按排班日期上报。');
      assert(activityDate >= (task.startDate || task.date),'活动日期不能早于任务开始日期。');
      return task;
    }

    function submit(input) {
      const state = read();
      const now = timestamp();
      const actor = state.users.find((user) => user.id === input.userId);
      assert(actor, '请选择有效的上报人。');
      assert(Object.hasOwn(labels, input.type), '请选择有效的业务类型。');
      assert(state.departments.some(({ id }) => id === input.deptId), '请选择有效科室。');
      assert(actor.role === 'admin' || actor.deptId === input.deptId, '当前上报人无权提交此科室记录。', 403, 'FORBIDDEN');
      const requestId = asText(input.requestId);
      if (requestId) {
        const previous = state.records.find((record) => record.requestId === requestId && record.userId === actor.id);
        if (previous) {
          assert(
            previous.type === input.type && previous.deptId === input.deptId && (previous.taskId === (input.taskId || null) || (!input.taskId && previous.autoLinked)),
            '这次上报请求编号已使用，请重新打开表单。', 409, 'REQUEST_ID_CONFLICT'
          );
          return previous;
        }
      }

      const linked = input.taskId && state.tasks.find(t=>t.id===input.taskId);
      const assigned=assignedTeacher(state,linked,actor);
      if (assigned) input={...input,teacherId:assigned.id,...(!linked.weeklyTarget ? {date:linked.date,performedDate:undefined} : {})};
      if (directReportTypes.includes(input.type)) input={...input,date:today(now),performedDate:undefined};
      const activityDate = input.performedDate ?? input.date;
      assert(validDate(activityDate) && activityDate <= today(now), '请选择有效的活动日期，日期不能晚于今天。');
      const duplicate = possibleDuplicate(state, input, activityDate);
      if (duplicate) {
        assert(input.confirmDistinct === true && asText(input.distinctReason).length > 0
          && asText(input.distinctReason).length <= 200,
        '发现同科室、同日期、同教师、同主题的记录。请查看已有记录，或说明两场活动的区别后另行提交。',
        409, 'POSSIBLE_DUPLICATE');
      }
      const task = recordTask(state,input,now,activityDate);
      if (input.performedDate !== undefined) {
        assert(task?.type === 'teaching' && !task.weeklyTarget && input.date===task.date && activityDate>=task.date,
          '实际查房日期不能早于固定任务的计划日期。');
      }
      const teacher = assigned || state.teachers.find((item) => item.id === input.teacherId && item.deptId === input.deptId);
      assert(teacher, '请选择本科室的带教教师。');
      const topic = asText(input.topic);
      assert(topic, '请填写主题。');
      const participants = Array.isArray(input.participants)
        ? input.participants.map(asText).filter(Boolean).join('、')
        : asText(input.participants);
      if (input.type === 'other') {
        assert(state.activityTypes.some(({ id }) => id === input.activityTypeId), '请选择活动类型。');
      }
      assert(!input.coTeacherIds?.length,'每次上报只能选择一名带教教师。');
      const coTeachers = selectedTeachers(state, input.deptId, (task?.teacherIds || []).filter(id => id !== teacher.id));
      assert(!coTeachers.some(t => t.id === teacher.id), '带教教师不能重复。');
      const attachments = validateAttachments(input.attachments);
      const policy = materialPolicy(state,input.type);
      checkMaterials(policy,attachments,input.notes);
      const submittedAt = new Date(now).toISOString();
      const completion = submissionStatus(task,now);
      const record = {
        id: nextId(state, 'record'),
        type: input.type,
        deptId: input.deptId,
        taskId: task ? task.id : null,
        date: activityDate,
        materialPolicy:policy, periodLinked:true,watermarkFields:state.watermarkFields || defaultWatermark,
        ...(task && !input.taskId ? {autoLinked:true} : {}),
        ...(task && !task.weeklyTarget ? { plannedDate: task.date } : {}),
        week: weekStart(activityDate),
        teacherId: teacher.id,
        teacherName: teacher.name,
        ...(coTeachers.length ? { coTeachers } : {}),
        userId: actor.id,
        reporterName: actor.name,
        topic,
        activityTypeId: input.type === 'other' ? input.activityTypeId : null,
        participants,
        notes: asText(input.notes),
        attachments,
        memo: input.memo === undefined ? null : {
          ...memoFields(input.memo, { draftOnly: true }), updatedBy: actor.id, updatedAt: submittedAt
        },
        submittedAt,
        completion,
        ...(duplicate ? { distinctReason: asText(input.distinctReason) } : {})
      };
      if (requestId) record.requestId = requestId;

      state.records.push(record);
      write(state);
      return record;
    }

    function updateRecord(recordId, patch) {
      const state = read();
      const index = state.records.findIndex(record => record.id === recordId);
      assert(index >= 0, '找不到这条上报记录。', 404, 'RECORD_NOT_FOUND');
      const record = state.records[index];
      assert(!record.voidedAt, '已撤销的记录不能补充。', 409, 'RECORD_VOIDED');
      if (Object.hasOwn(patch, 'expectedRevision')) {
        assert(Number.isInteger(patch.expectedRevision) && patch.expectedRevision >= 0, '记录版本号无效。');
        assert(patch.expectedRevision === (record.revisions || []).length,
          '记录已被其他人更新，请重新打开核对后再保存。', 409, 'RECORD_VERSION_CHANGED');
      }
      const reason = asText(patch.reason);
      assert(reason && reason.length <= 1000, '请填写 1000 字以内的更正原因。');
      const next = { ...record };
      if (Object.hasOwn(patch, 'topic')) {
        assert(typeof patch.topic === 'string' && asText(patch.topic).length > 0
          && patch.topic.length <= 100, '请填写 100 字以内的主题。');
        next.topic = asText(patch.topic);
      }
      if (Object.hasOwn(patch, 'teacherId')) {
        if (patch.teacherId !== record.teacherId) {
          const teacher = state.teachers.find(item => item.id === patch.teacherId && item.deptId === record.deptId
            && item.active !== false);
          assert(teacher, '请选择本科室的带教教师。');
          next.teacherId = teacher.id;
          next.teacherName = teacher.name;
        }
      }
      if (Object.hasOwn(patch, 'date')) {
        assert(validDate(patch.date) && patch.date <= today(timestamp()), '请选择有效的活动日期，日期不能晚于今天。');
        next.date = patch.date;
      }
      if (Object.hasOwn(patch, 'notes')) {
        assert(typeof patch.notes === 'string' && patch.notes.length <= 2000, '活动说明须为 2000 字以内。');
        next.notes = patch.notes.trim();
      }
      if (Object.hasOwn(patch, 'participants')) {
        assert(record.type === 'other' && typeof patch.participants === 'string' && patch.participants.trim()
          && patch.participants.length <= 240, '参与人员须为 240 字以内。');
        next.participants = patch.participants.trim();
      }
      if (Object.hasOwn(patch, 'activityTypeId')) {
        assert(record.type === 'other' && state.activityTypes.some(item => item.id === patch.activityTypeId),
          '请选择有效的活动类型。');
        next.activityTypeId = patch.activityTypeId;
      }
      const task = record.taskId ? state.tasks.find(item => item.id === record.taskId) : null;
      assert(!record.taskId || task, '原上报任务不可用，请联系教务管理员。', 409, 'TASK_NOT_FOUND');
      if (task?.weeklyTarget) {
        assert(next.date >= task.startDate && next.date <= task.endDate, '活动日期须在原任务规定的日期范围内。');
      } else if (task?.type === 'bedside') {
        assert(weekStart(next.date) === record.week, '带教日期须在原记录所属周内。');
      } else if (task?.type === 'teaching' && record.plannedDate) {
        assert(next.date >= task.date && next.date <= today(Date.parse(record.submittedAt)),
          '实际查房日期须在原计划日期与首次提交日期之间。');
      } else if (task) {
        assert(next.date === task.date, '活动日期须与原任务日期一致。');
      }
      if (task?.type === 'other') {
        assert(next.activityTypeId === task.activityTypeId, '活动类型须与原任务一致。');
      }
      if (record.type === 'teaching' && record.unscheduled === true && !task && next.date !== record.date) {
        makeTasks(state, next.date, next.date);
        assert(!state.tasks.some(item => item.type === 'teaching' && item.deptId === record.deptId
          && (item.weeklyTarget ? item.startDate <= next.date && next.date <= item.endDate : item.date === next.date)
          && item.active !== false && !item.cancelledAt),
        '当天已有本科室教学查房排班，不能将无排班记录改到此日期。', 409, 'SCHEDULED_TASK_EXISTS');
      }
      if (record.type === 'bedside') {
        assert(weekStart(next.date) === record.week, '带教日期须在原记录所属周内。');
      }
      if (Object.hasOwn(patch, 'attachments')) {
        assert(!Object.hasOwn(patch, 'appendAttachments'), '请选择追加或替换材料中的一种。');
        next.attachments = validateAttachments(patch.attachments);
      }
      if (patch.appendAttachments?.length) {
        const additions = validateAttachments(patch.appendAttachments);
        const existing = new Set((record.attachments || []).map(item => item.id));
        next.attachments = [...record.attachments, ...additions.filter(item => !existing.has(item.id))];
      }
      checkMaterials(record.materialPolicy || materialPolicy(state,record.type),next.attachments,next.notes);
      const changed = ['topic', 'teacherId', 'date', 'notes', 'participants', 'activityTypeId', 'attachments'].some(key =>
        JSON.stringify(next[key]) !== JSON.stringify(record[key]));
      if (!changed) return record;
      const at = new Date(timestamp()).toISOString();
      next.week = weekStart(next.date);
      next.revisions = [...(record.revisions || []), { id: nextId(state, 'revision'), actorId: asText(patch.updatedBy) || record.userId,
        at, reason, previous: { ...record, revisions: undefined } }];
      next.updatedAt = at;
      next.updatedBy = asText(patch.updatedBy) || record.userId;
      state.records[index] = next;
      write(state);
      return next;
    }

    function updateMemo(recordId, memo) {
      const state = read();
      const record = state.records.find((item) => item.id === recordId);
      assert(record, '找不到这条上报记录。', 404, 'RECORD_NOT_FOUND');
      assert(memo && typeof memo === 'object' && !Array.isArray(memo), '纪要格式不正确。');
      const previous = record.memo;
      if (memo.expectedVersion !== undefined && memo.expectedVersion !== (previous?.version || 0)) {
        assert(false, '纪要已有新版本，请重新打开后核对。', 409, 'MEMO_VERSION_CHANGED');
      }
      const values = memoFields(memo, { previous });
      if (previous && Object.entries(values).every(([key, value]) => previous[key] === value)) return record;
      if (previous?.status === 'confirmed') {
        const reason = asText(memo.reason);
        assert(reason && reason.length <= 1000, '请填写 1000 字以内的纪要更正原因。');
        (record.memoRevisions ??= []).push({ previous: { ...previous }, reason, actorId: memo.updatedBy, at: memo.updatedAt });
      }
      record.memo = { ...values, updatedBy: memo.updatedBy, updatedAt: memo.updatedAt, version: (previous?.version || 0) + 1 };
      write(state);
      return record;
    }

    function saveDraft(input) {
      const state = read();
      const drafts = state.drafts ||= [];
      const prev = drafts.find(d=>d.id===input.id && d.userId===input.userId);
      assert(!input.id || (prev && prev.version === input.version),'草稿已变更，请重新打开。');
      const draft = {...input, id:prev?.id || nextId(state,'draft'), updatedAt:new Date(timestamp()).toISOString(), version:(prev?.version||0)+1};
      if(prev) drafts.splice(drafts.indexOf(prev),1);
      drafts.push(draft);
      write(state);
      return draft;
    }
    function deleteDraft(draft) {
      const state=read();
      state.drafts=(state.drafts||[]).filter(d=>d.id!==draft.id || d.userId!==draft.userId);
      write(state);
    }

    function saveActivityType(name) {
      const state = read();
      const trimmedName = asText(name);
      assert(trimmedName, '请填写活动类型名称。');
      assert(!state.activityTypes.some((item) => item.name === trimmedName), '该活动类型已存在。', 409, 'ACTIVITY_TYPE_EXISTS');
      const type = { id: nextId(state, 'activity'), name: trimmedName };
      state.activityTypes.push(type);
      write(state);
      return type;
    }

    function saveActivityPlan(fields) {
      const state = read();
      state.activityPlans ??= [];
      const existing = fields.id && state.activityPlans.find(plan => plan.id === fields.id);
      assert(!fields.id || existing, '找不到这条活动计划。', 404, 'CATALOG_NOT_FOUND');
      const plan = buildActivityPlan(state, existing, fields, existing?.id || nextId(state, 'activity-plan'), clock(), 'admin');
      if (existing) state.activityPlans[state.activityPlans.indexOf(existing)] = plan;
      else state.activityPlans.push(plan);
      write(state);
      return plan;
    }

    function status(task, state, date) {
      let now;
      if (date === undefined) now = timestamp();
      else if (validDate(date)) now = dateStart(date);
      else if (date instanceof Date || (typeof date === 'string' && /T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(date))) {
        now = new Date(date).getTime();
      }
      assert(Number.isFinite(now), '状态查询时间无效。');
      return getTaskStatus(task, state, now);
    }

    return { read, ensureTasks, saveDraft, deleteDraft, calendarRules, saveRule, disableRule, saveTemporaryTask, submit, updateRecord,
      updateMemo, saveActivityType, saveActivityPlan, status };
  }

  const api = {
    create,
    today,
    addDays,
    weekStart,
    frequencies,
    ruleFrequency,
    recurrenceLabel, monthlyLabel,
    ruleDates, calendarPlan, summaryFramework, summarySections, outlineDraft, cycleEnd, cycleLabels, materialPolicy, checkMaterials, availableTasks, checkArrangement,
    monthlyOrdinal,
    canReportBedsideGoal,
    buildActivityPlan,
    countsInPlanStatistics,
    labels,
    types,
    directReportTypes,
    statusInfo, taskStatuses, displayStatus, statusLabel,
    teacherIds, staffNames, selectedTeachers,
    recordTeacherName,
    recordReporterName,
    possibleDuplicate,
    recordTeacherOptions,
    recordTeacherCount,
    activityPlanProgress,
    recordBelongsToTask,
    taskProgress,
    taskStatisticsDate, isCountTask, sessionSuffix,
    belongsToRange,
    weeklyTaskProgress,
    taskTime, assessment, defaultGoals, assignedTeacher, submissionStatus, recordCompletion, scheduledTypes, watermarkOptions, defaultWatermark, formatWatermark,
    weeklyWindows,
    validateAttachments,
    memoFields, memoLimits
  };
  root.RoundStore = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(globalThis);
