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
  const directReportTypes = Object.freeze(['non-teaching', 'other']);
  const statusInfo = Object.freeze({
    waiting: { label: '等待查房', color: '#64748b' },
    due: { label: '待上报', color: '#2563eb' },
    grace: { label: '待补报', color: '#b45309' },
    done: { label: '按时完成', color: '#15803d' },
    late: { label: '补报完成', color: '#b45309' },
    overdue: { label: '逾期未完成', color: '#b91c1c' },
    cancelled: { label: '已取消', color: '#64748b' }
  });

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

  function recordTeacherName(state, record) {
    return record.teacherName || (state.teachers || []).find(item => item.id === record.teacherId)?.name || '';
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
        || !record.teacherId || options.has(record.teacherId)) continue;
      options.set(record.teacherId, { id: record.teacherId, name: recordTeacherName(state, record) || record.teacherId,
        deptId: record.deptId, active: false });
    }
    return [...options.values()];
  }

  function recordTeacherCount(records) {
    return new Set(records.map(record => record.teacherId).filter(Boolean)).size;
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

  const frequencies = Object.freeze({ weekly: '每周', biweekly: '每两周', monthly: '每月' });

  function ruleFrequency(rule) {
    return rule.frequency || (['bedside', 'non-teaching'].includes(rule.type) ? 'weekly' : 'biweekly');
  }

  function firstWeekday(date, day) {
    return addDays(date, (day - weekday(date) + 7) % 7);
  }

  function monthlyOrdinal(rule) {
    return Math.ceil(Number(firstWeekday(rule.startDate, rule.weekday).slice(-2)) / 7);
  }

  function ruleDates(rule, from, to) {
    const start = [ruleGenerationStart(rule), from].sort().at(-1);
    const frequency = ruleFrequency(rule);
    const anchor = dateStart(weekStart(rule.startDate));
    const ordinal = frequency === 'monthly' ? monthlyOrdinal(rule) : 0;
    const dates = [];
    for (let date = firstWeekday(start, rule.weekday); date <= to && (!rule.generateUntil || date < rule.generateUntil); date = addDays(date, 7)) {
      if (frequency === 'biweekly' && (dateStart(weekStart(date)) - anchor) % (dayMilliseconds * 14) !== 0) continue;
      if (frequency === 'monthly' && Math.ceil(Number(date.slice(-2)) / 7) !== ordinal) continue;
      dates.push(date);
    }
    return dates;
  }

  function canReportBedsideGoal(state, deptId, date) {
    return (state.activityPlans || []).some(plan => plan.type === 'bedside' && plan.deptId === deptId
      && plan.active !== false && plan.target > 0 && plan.from <= date && date <= plan.to);
  }

  function buildActivityPlan(state, existing, fields, id) {
    const type = fields.type === undefined ? existing?.type || 'other' : fields.type;
    assert(types.includes(type), '请选择有效的教学业务。');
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
    const department = state.departments.find(item => item.id === plan.deptId);
    assert(department, '请选择有效科室。');
    assert(!plan.active || department.active !== false, '该科室已停用，请先启用科室。');
    if (type === 'other') {
      const activity = state.activityTypes.find(item => item.id === plan.activityTypeId);
      assert(activity, '请选择有效的活动类型。');
      assert(!plan.active || activity.active !== false, '该活动类型已停用，请先启用活动类型。');
    }
    assert(validDate(plan.from) && validDate(plan.to) && plan.from <= plan.to
      && dateStart(plan.to) - dateStart(plan.from) < 366 * dayMilliseconds, '活动计划须为有效日期范围，含首尾最多 366 天。');
    assert(Number.isSafeInteger(plan.target) && plan.target >= 0 && plan.target <= 100000, '计划次数须为 0–100000 的整数。');
    assert(!plan.active || !(state.activityPlans || []).some(item => item.id !== plan.id && item.active !== false
      && item.deptId === plan.deptId && (item.type || 'other') === type && (item.activityTypeId ?? null) === plan.activityTypeId
      && item.from <= plan.to && item.to >= plan.from),
    '该科室与活动类型已有重叠的启用计划，请调整日期范围。', 409, 'ACTIVITY_PLAN_OVERLAP');
    return plan;
  }

  function assert(condition, message, status = 400, code = 'VALIDATION_ERROR') {
    if (!condition) throw Object.assign(new Error(message), { status, code });
  }

  function asText(value) {
    return typeof value === 'string' ? value.trim() : '';
  }

  function memoFields(input, { previous, draftOnly = false } = {}) {
    assert(input && typeof input === 'object' && !Array.isArray(input), '纪要格式不正确。');
    const { transcript = previous?.transcript ?? '', text = previous?.text ?? '', status } = input;
    assert(typeof transcript === 'string' && typeof text === 'string' && transcript.length <= 8000 && text.length <= 10000,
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

  function taskTime(task) {
    const start = dateStart(task.startDate || task.date);
    const normalEnd = task.type === 'bedside'
      ? dateStart(addDays(task.week, 7))
      : dateStart(addDays(task.date, 1));
    const end = task.type === 'teaching' ? normalEnd + dayMilliseconds : normalEnd;
    return { start, normalEnd, end };
  }

  function getTaskStatus(task, state, timestamp) {
    if (task.cancelledAt) return 'cancelled';
    const record = state.records.find((item) => (
      (item.taskId === task.id || (
        task.type === 'bedside' && item.type === 'bedside' && item.deptId === task.deptId
        && (item.week || weekStart(item.date)) === task.week
      )) && !item.voidedAt && Date.parse(item.submittedAt) <= timestamp
    ));
    if (record) return record.completion;

    const { start, normalEnd, end } = taskTime(task);
    if (timestamp < start) return 'waiting';
    if (timestamp >= end) return 'overdue';
    return timestamp >= normalEnd ? 'grace' : 'due';
  }

  function belongsToRange(task, from, to) {
    return task.type === 'bedside'
      ? task.week <= to && task.endDate >= from
      : task.date >= from && task.date <= to;
  }

  function ruleChangeDate(type, date) {
    return type === 'bedside' ? addDays(weekStart(date), 7) : addDays(date, 1);
  }

  function ruleGenerationStart(rule) {
    return rule.generateFrom && rule.generateFrom > rule.startDate ? rule.generateFrom : rule.startDate;
  }

  function preserveRulePeriod(rule, history, date) {
    if (!rule?.active) return;
    const generateUntil = ruleChangeDate(rule.type, date);
    if (ruleGenerationStart(rule) >= generateUntil) return;
    const { id, type, deptId, weekday, startDate, generateFrom, frequency, activityTypeId, title } = rule;
    history.push({ id, type, deptId, weekday, startDate, generateFrom, frequency, activityTypeId, title, generateUntil });
  }

  function makeTasks(state, from, to) {
    const taskIds = new Set(state.tasks.map((task) => task.id));
    // A newly backdated rule must not replace the original task for an already closed period.
    const historical = state.rules.flatMap(rule => rule.history || []);
    for (const rule of [...historical, ...state.rules.filter(item => item.active)]) {
      const isBedside = rule.type === 'bedside';
      const rangeStart = isBedside ? weekStart(from) : from;
      const rangeEnd = isBedside ? addDays(weekStart(to), 6) : to;
      const isActivity = rule.type === 'other';
      for (const date of ruleDates(rule, rangeStart, rangeEnd)) {
        const week = weekStart(date);
        const id = taskIdFor(isActivity ? 'other:' + rule.activityTypeId : rule.type, rule.deptId, isBedside ? week : date);
        if (taskIds.has(id)) continue;

        taskIds.add(id);
        state.tasks.push({
          id,
          ruleId: rule.id,
          type: rule.type,
          deptId: rule.deptId,
          date,
          week,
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

  function create(storage, clock = () => new Date(), readPreviousRuleChanges = () => []) {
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
        const state = seed(today(timestamp()));
        write(state);
        return state;
      }
      let state;
      try {
        state = JSON.parse(raw);
      } catch (error) {
        throw new Error('本地演示数据无法读取。', { cause: error });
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
      assert(String(input.weekday).match(/^[0-6]$/), '请选择有效的星期。');
      assert(validDate(input.startDate), '请选择有效的生效日期。');
      const dayOfWeek = Number(input.weekday);
      const anchor = dateStart(weekStart(input.startDate));
      const candidate = { frequency, weekday: dayOfWeek, startDate: input.startDate };
      const duplicate = state.rules.some((rule) => (
        rule.active && rule.id !== input.id && rule.type === input.type && rule.deptId === input.deptId &&
        (rule.activityTypeId ?? undefined) === activityTypeId &&
        (input.type === 'bedside' || (rule.weekday === dayOfWeek && ruleFrequency(rule) === frequency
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
        ...(frequency !== ruleFrequency({ type: input.type }) ? { frequency } : {}),
        ...(activity ? { activityTypeId, title: activity.name } : {})
      };
      if (existing) {
        rule.generateFrom = ruleChangeDate(input.type, date);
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

    function disableRule(id) {
      const state = read();
      const rule = state.rules.find((item) => item.id === id);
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

    function recordTask(state, input, now, activityDate, options) {
      if (input.taskId) {
        const task = state.tasks.find((item) => item.id === input.taskId);
        assert(task && task.deptId === input.deptId && task.type === input.type, '任务与业务类型或科室不匹配。');
        const status = getTaskStatus(task, state, now);
        assert(status !== 'done' && status !== 'late', '这项任务已经上报。', 409, 'TASK_ALREADY_REPORTED');
        assert(status !== 'waiting', '该任务尚未开始。', 409, 'TASK_NOT_STARTED');
        assert(task.active !== false && status !== 'cancelled', '该任务已取消，无法上报。', 409, 'TASK_CANCELLED');
        if (directReportTypes.includes(task.type)) {
          assert(activityDate === task.date, '活动日期须与任务日期一致。');
          assert(task.type !== 'other' || input.activityTypeId === task.activityTypeId, '活动类型须与任务一致。');
          return task;
        }
        const authorizedLate = task.type === 'teaching' && options.allowLate === true
          && typeof options.lateExpiresAt === 'string' && now < Date.parse(options.lateExpiresAt);
        assert(status !== 'overdue' || authorizedLate, '上报期限已结束。', 409, 'TASK_EXPIRED');
        if (task.type === 'teaching') {
          assert(activityDate === task.date, '教学查房发生日期须与计划日期一致。');
        } else {
          assert(weekStart(activityDate) === task.week, '带教日期须在此任务所属周内。');
        }
        return task;
      }
      if (input.type === 'teaching') {
        assert(input.unscheduled === true, '教学查房须从查房任务进入上报；当天无排班时请使用“无排班新建”。', 409, 'TASK_REQUIRED');
        makeTasks(state, activityDate, activityDate);
        const scheduled = state.tasks.some((item) => item.type === 'teaching' && item.deptId === input.deptId
          && item.date === activityDate && item.active !== false && !item.cancelledAt);
        assert(!scheduled, '当天已有本科室教学查房排班，请从任务进入上报。', 409, 'SCHEDULED_TASK_EXISTS');
      }
      if (input.type === 'bedside') {
        const week = weekStart(activityDate);
        makeTasks(state, activityDate, activityDate);
        const task = state.tasks.find((item) => (
          item.type === 'bedside' && item.deptId === input.deptId && item.week === week
        ));
        if (!task && canReportBedsideGoal(state, input.deptId, activityDate)) return null;
        assert(week === weekStart(today(now)), '床头带教只能补充本周的活动记录。');
        assert(task && getTaskStatus(task, state, now) === 'done', '请先完成本周的床头带教任务。', 409, 'WEEKLY_TASK_REQUIRED');
      }
      return null;
    }

    function submit(input, options = {}) {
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
            previous.type === input.type && previous.deptId === input.deptId && previous.taskId === (input.taskId || null),
            '这次上报请求编号已使用，请重新打开表单。', 409, 'REQUEST_ID_CONFLICT'
          );
          return previous;
        }
      }

      const activityDate = input.date;
      assert(validDate(activityDate) && activityDate <= today(now), '请选择有效的活动日期，日期不能晚于今天。');
      const task = recordTask(state, input, now, activityDate, options);
      const teacher = state.teachers.find((item) => item.id === input.teacherId && item.deptId === input.deptId);
      assert(teacher, '请选择本科室的带教教师。');
      const topic = asText(input.topic);
      assert(topic, '请填写主题。');
      const participants = Array.isArray(input.participants)
        ? input.participants.map(asText).filter(Boolean).join('、')
        : asText(input.participants);
      if (input.type === 'other') {
        assert(state.activityTypes.some(({ id }) => id === input.activityTypeId), '请选择活动类型。');
        assert(participants, '请填写参与人员。');
      }
      const attachments = validateAttachments(input.attachments);
      const submittedAt = new Date(now).toISOString();
      const completion = task && now >= taskTime(task).normalEnd ? 'late' : 'done';
      const record = {
        id: nextId(state, 'record'),
        type: input.type,
        deptId: input.deptId,
        taskId: task ? task.id : null,
        date: activityDate,
        week: weekStart(activityDate),
        teacherId: teacher.id,
        teacherName: teacher.name,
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
        completion
      };
      if (requestId) record.requestId = requestId;
      if (input.type === 'teaching' && !task) record.unscheduled = true;
      state.records.push(record);
      write(state);
      return record;
    }

    function updateMemo(recordId, memo) {
      const state = read();
      const record = state.records.find((item) => item.id === recordId);
      assert(record, '找不到这条上报记录。', 404, 'RECORD_NOT_FOUND');
      assert(memo && typeof memo === 'object' && !Array.isArray(memo), '纪要格式不正确。');
      record.memo = { ...record.memo, ...memo };
      write(state);
      return record;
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
      const plan = buildActivityPlan(state, existing, fields, existing?.id || nextId(state, 'activity-plan'));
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

    return { read, ensureTasks, saveRule, disableRule, saveTemporaryTask, submit, updateMemo, saveActivityType, saveActivityPlan, status };
  }

  const api = {
    create,
    today,
    addDays,
    weekStart,
    frequencies,
    ruleFrequency,
    ruleDates,
    monthlyOrdinal,
    canReportBedsideGoal,
    buildActivityPlan,
    labels,
    types,
    directReportTypes,
    statusInfo,
    recordTeacherName,
    recordReporterName,
    recordTeacherOptions,
    recordTeacherCount,
    activityPlanProgress,
    validateAttachments,
    memoFields
  };
  root.RoundStore = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(globalThis);
