(function () {
  'use strict';

  const { addDays, weekStart } = window.RoundStore;
  const weekdays = ['日', '一', '二', '三', '四', '五', '六'];
  const statusOrder = ['overdue', 'grace', 'due', 'waiting', 'done', 'late'];
  const modules = [
    { id: 'teaching', title: '教学查房', color: 'blue', icon: 'calendar' },
    { id: 'non-teaching', title: '非教学日查房', color: 'mint', icon: 'report' },
    { id: 'bedside', title: '床头带教', color: 'amber', icon: 'bed' },
    { id: 'other', title: '其他教学活动', color: 'violet', icon: 'activity' },
    { id: 'statistics', title: '数据统计', color: 'cyan', icon: 'chart' },
    { id: 'settings', title: '管理设置', color: 'slate', icon: 'settings' }
  ];
  const paths = {
    calendar: '<rect x="3.5" y="5.5" width="17" height="15" rx="2.5"/><path d="M7.5 3.5v4m9-4v4M4 10h16m-12 4h1m3 0h1m3 0h1m-9 3h1m3 0h1"/>',
    report: '<path d="M6 3.5h8l4 4v12a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 19.5v-14A2 2 0 0 1 6 3.5Z"/><path d="M13.5 3.5V8H18M8 12h6m-6 4h6"/>',
    bed: '<path d="M3.5 18v-9m17 9v-5.5a2 2 0 0 0-2-2H10v5m-6.5 0h17m-11-2.5H6.5"/><circle cx="7" cy="10.5" r="1.5"/>',
    activity: '<path d="m2.5 9 9.5-4.5L21.5 9 12 13.5 2.5 9Zm4 2v5.5c3.8 2.8 7.2 2.8 11 0V11m4-2v6"/>',
    chart: '<path d="M4 4.5v14a1.5 1.5 0 0 0 1.5 1.5h14.5M8 16v-4m4 4V7m4 9V9m4 7v-5"/>',
    settings: '<path d="M4 7h8m4 0h4M4 12h3m4 0h9M4 17h10m4 0h2"/><circle cx="14" cy="7" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="16" cy="17" r="2"/>',
    bell: '<path d="M5 16.5h14l-2-2.8V9a5 5 0 1 0-10 0v4.7l-2 2.8Zm4.5 3a2.7 2.7 0 0 0 5 0"/>',
    left: '<path d="m14.5 5.5-6.5 6.5 6.5 6.5"/>',
    right: '<path d="m9.5 5.5 6.5 6.5-6.5 6.5"/>',
    arrow: '<path d="M4.5 12h14m-5.5-5.5 5.5 5.5-5.5 5.5"/>',
    plus: '<path d="M12 5v14M5 12h14"/>'
  };

  function icon(name, size = 22) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;
  }

  function button(label, action, value = '', style = 'secondary') {
    return `<button class="btn ${style}" type="button" data-action="${action}" data-value="${value}">${label}</button>`;
  }

  function pageHead(title, detail, actions = '') {
    return `<div class="page-head">
      <button type="button" class="back-link" data-action="navigate" data-value="home">${icon('left', 14)} 工作台</button>
      <div class="page-title-row">
        <div><h1>${title}</h1><p>${detail}</p></div>
        ${actions ? `<div class="page-actions">${actions}</div>` : ''}
      </div>
    </div>`;
  }

  function optionList(items, selected, empty = '') {
    const { escape } = currentApp;
    return (empty ? `<option value="">${escape(empty)}</option>` : '') + items.map(item =>
      `<option value="${escape(item.id)}"${selected === item.id ? ' selected' : ''}>${escape(item.name)}</option>`
    ).join('');
  }

  function nameOf(items, id, fallback = '—') {
    return currentApp.escape(items.find(item => item.id === id)?.name || fallback);
  }

  function dateValue(value, fallback) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return fallback;
    const parsed = new Date(value + 'T12:00:00Z');
    return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value ? fallback : value;
  }

  function monthStart(date) { return date.slice(0, 7) + '-01'; }
  function monthEnd(date) { return addDays(shiftMonth(date, 1), -1); }

  function shiftMonth(date, months) {
    const next = new Date(monthStart(date) + 'T12:00:00Z');
    next.setUTCMonth(next.getUTCMonth() + months);
    return next.toISOString().slice(0, 10);
  }

  function monthLabel(date) {
    return `${Number(date.slice(0, 4))} 年 ${Number(date.slice(5, 7))} 月`;
  }

  function shortDate(date) {
    return `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日`;
  }

  function businessDate(date) {
    return `${shortDate(date)} · 周${weekdays[new Date(date + 'T12:00:00Z').getUTCDay()]}`;
  }

  function taskStatus(task, state) {
    return currentApp.store.status(task, state);
  }

  function taskPill(status) {
    const app = currentApp;
    return `<span class="pill ${status}">${app.escape(app.statusLabel(status))}</span>`;
  }

  function empty(message) { return `<div class="empty">${message}</div>`; }

  function when(value) {
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short'
    }).format(new Date(value));
  }

  function lateGrant(task, state) {
    const now = Date.parse(state.asOf || new Date().toISOString());
    return (state.lateGrants || []).find(grant => grant.taskId === task.id && !grant.usedAt && Date.parse(grant.expiresAt) > now);
  }

  function allowedDepartment(actor, deptId) {
    return Boolean(actor && (actor.deptId === deptId || actor.deptIds?.includes(deptId)));
  }

  function mayRead(actor, record) {
    return actor?.role === 'admin' || allowedDepartment(actor, record.deptId);
  }

  function recordRow(record, state, showDate = true) {
    const app = currentApp;
    const type = state.activityTypes.find(item => item.id === record.activityTypeId);
    const classification = record.type === 'non-teaching'
      ? '<span class="pill blue">非教学日完成</span>'
      : record.unscheduled ? '<span class="pill amber">非查房日完成</span>'
        : type ? `<span class="pill violet">${app.escape(type.name)}</span>` : '';
    const detail = [
      nameOf(state.departments, record.deptId),
      app.escape(RoundStore.recordTeacherName(state, record) || '教师未填'),
      showDate ? app.escape(app.fmtDate(record.date)) : ''
    ].filter(Boolean).join(' · ');
    return `<button type="button" class="record-link" data-action="record" data-value="${app.escape(record.id)}">
      <span class="record-link-body"><strong>${app.escape(record.topic || '查房记录')}</strong>
      <span class="record-link-detail">${detail}</span></span>
      ${record.memo?.text || record.memo?.transcript ? `<span class="muted">${app.escape((record.memo.text || record.memo.transcript).slice(0, 100))}</span>` : ''}
      ${classification}${icon('right', 16)}
    </button>`;
  }

  function taskRecords(task, state) {
    return state.records.filter(record => !record.voidedAt && (record.taskId === task.id ||
      (task.type === 'bedside' && record.type === task.type && record.deptId === task.deptId &&
        record.date >= task.week && record.date <= addDays(task.week, 6))));
  }

  function taskRow(task, state, showDate = false, teacherId = '', includeRecords = true) {
    const app = currentApp;
    const actor = app.actor();
    const status = taskStatus(task, state);
    const records = includeRecords ? taskRecords(task, state).filter(record => mayRead(actor, record) && (!teacherId || record.teacherId === teacherId)) : [];
    const grant = task.type === 'teaching' && status === 'overdue' ? lateGrant(task, state) : undefined;
    const canReport = actor?.role === 'staff' && allowedDepartment(actor, task.deptId) &&
      (['due', 'grace'].includes(status) || grant || (task.type === 'bedside' && status === 'done' && task.week === weekStart(app.today())));
    return `<article class="task-list-row">
      <div class="task-row-main"><div class="task-heading"><strong>${nameOf(state.departments, task.deptId)}</strong>
      ${taskPill(status)}</div>
      <span class="muted">${showDate ? `${app.escape(app.label(task.type))} · ` : '计划日期 · '}${app.escape(app.fmtDate(task.date))}</span></div>
      ${canReport ? button(status === 'done' ? '新增带教记录' : '去上报', 'task-report', app.escape(task.id), 'primary') : ''}
      ${grant ? `<p class="task-grant">已授权补报，有效至 ${app.escape(when(grant.expiresAt))}。原因 ${app.escape(grant.reason)}</p>` : ''}
      ${task.type === 'teaching' && status === 'overdue' && actor?.role === 'admin' && app.remote && !grant ? `<form data-form="late" data-task-id="${app.escape(task.id)}" class="inline-reason-form">
        <label class="field"><span>补报授权原因</span><input name="reason" maxlength="500" required placeholder="填写原因，授权后48小时内可补报"></label>
        <button type="submit" class="btn secondary">授权补报</button></form>` : ''}
      ${records.length ? `<div class="task-record-links">${records.map(record => recordRow(record, state, showDate)).join('')}</div>` : ''}
    </article>`;
  }

  function home(state) {
    const app = currentApp;
    const today = app.today();
    const yesterday = addDays(today, -1);
    app.store.ensureTasks(yesterday < weekStart(today) ? yesterday : weekStart(today), addDays(today, 7));
    state = app.state();
    const actor = app.actor();
    const scoped = state.tasks.filter(task => (actor?.role === 'admin' || allowedDepartment(actor, task.deptId)) &&
      ((task.date >= addDays(today, -1) && task.date <= addDays(today, 7)) ||
        (task.type === 'bedside' && task.week === weekStart(today)) || lateGrant(task, state)));
    const notices = scoped.filter(task => ['due', 'grace', 'waiting'].includes(taskStatus(task, state)) ||
      (taskStatus(task, state) === 'overdue' && lateGrant(task, state)))
      .sort((first, second) => first.date.localeCompare(second.date));
    const scope = actor?.role === 'admin' ? '全院数据与排班管理' : `${nameOf(state.departments, actor?.deptId)}上报与记录`;
    const active = scoped.filter(task => ['due', 'grace'].includes(taskStatus(task, state)) ||
      (taskStatus(task, state) === 'overdue' && lateGrant(task, state))).length;
    return `<div class="home-layout">
      <section class="workbench-hero">
        <h1>教学查房工作台</h1>
        <p>${scope}</p>
      </section>
      <section class="card modules-card">
        <div class="card-head"><h2>教学查房管理</h2></div>
        <div class="module-grid">${modules.filter(module => {
          const config = state.applications?.find(item => item.id === module.id);
          return actor?.role === 'admin' || ((!config || (config.enabled !== false && config.allowedRoles.includes(actor?.role)))
            && (!config || !state.userApplications || !Object.hasOwn(state.userApplications, actor?.id) || state.userApplications[actor.id].includes(module.id)));
        }).map(module => `
          <button type="button" class="module-link" data-action="navigate" data-value="${module.id}">
            <span class="module-icon ${module.color}">${icon(module.icon, 24)}</span>
            <span class="module-copy"><strong>${app.escape(state.applications?.find(item => item.id === module.id)?.name || module.title)}</strong></span>
          </button>`).join('')}</div>
      </section>
      <section class="card notice-card">
        <div class="card-head"><h2>${icon('bell', 20)} ${app.remote ? '任务提醒' : '任务提醒预览'}</h2><span class="pill blue">待上报 ${active} 项</span></div>
        ${notices.length ? `<div class="notice-list">${notices.slice(0, 5).map(task => `
          <button type="button" class="record-link" data-action="open-task" data-value="${app.escape(task.id)}">
            <span class="record-link-body"><strong>${nameOf(state.departments, task.deptId)} · ${app.escape(app.label(task.type))}</strong>
            <span class="record-link-detail">${app.escape(app.fmtDate(task.date))}</span></span>
            ${taskPill(taskStatus(task, state))}${icon('right', 16)}
          </button>`).join('')}</div>` : empty('未来一周暂无待处理任务。')}
      </section>
    </div>`;
  }

  function monthButtons(year, selected) {
    return Array.from({ length: 12 }, (_, index) => {
      const value = `${year}-${String(index + 1).padStart(2, '0')}-01`;
      return `<button type="button" data-action="month-pick" data-value="${value}" aria-pressed="${selected === value}">${index + 1}月</button>`;
    }).join('');
  }

  function monthPicker(selected) {
    const start = monthStart(selected);
    const year = Number(start.slice(0, 4));
    return `<div class="month-picker-row">
      <button type="button" class="icon-btn" aria-label="上一月" data-action="period" data-value="${shiftMonth(start, -1)}">${icon('left', 18)}</button>
      <button type="button" class="month-picker-trigger" data-action="month-open" aria-haspopup="dialog">${monthLabel(selected)} ${icon('calendar', 16)}</button>
      <button type="button" class="icon-btn" aria-label="下一月" data-action="period" data-value="${shiftMonth(start, 1)}">${icon('right', 18)}</button>
    </div>
    <dialog class="month-picker-dialog" aria-labelledby="month-picker-title" data-month="${start}">
      <h2 id="month-picker-title">选择月份</h2>
      <div class="month-picker-row"><button type="button" class="icon-btn" aria-label="上一年" data-action="month-year" data-value="-1">${icon('left', 18)}</button>
      <strong data-month-year>${year} 年</strong><button type="button" class="icon-btn" aria-label="下一年" data-action="month-year" data-value="1">${icon('right', 18)}</button></div>
      <div class="month-picker-grid">${monthButtons(year, start)}</div>
      <div class="month-picker-actions">${button('取消', 'month-cancel')}${button('确定', 'month-submit', '', 'primary')}</div>
    </dialog>`;
  }

  function weekPicker(selected) {
    const start = weekStart(selected);
    const end = addDays(start, 6);
    return `<div class="month-picker-row">
      <button type="button" class="icon-btn" aria-label="上一周" data-action="period" data-value="${addDays(selected, -7)}">${icon('left', 18)}</button>
      <strong>${shortDate(start)} – ${shortDate(end)}</strong>
      <button type="button" class="icon-btn" aria-label="下一周" data-action="period" data-value="${addDays(selected, 7)}">${icon('right', 18)}</button>
    </div>`;
  }

  function calendar(selected, today, state, records, tasks = [], showWeek = false) {
    const app = currentApp;
    const start = showWeek ? weekStart(selected) : monthStart(selected);
    const end = showWeek ? addDays(start, 6) : monthEnd(selected);
    const weekday = date => new Date(date + 'T12:00:00Z').getUTCDay();
    const earliest = showWeek ? start : addDays(start, -weekday(start));
    const latest = showWeek ? end : addDays(end, 6 - weekday(end));
    const labels = showWeek ? [...weekdays.slice(1), weekdays[0]] : weekdays;
    let cells = '';
    for (let date = earliest; date <= latest; date = addDays(date, 1)) {
      if (date < start || date > end) {
        cells += '<span class="calendar-day empty-day" aria-hidden="true"></span>';
        continue;
      }
      const dayTasks = tasks.filter(task => task.date === date);
      const dayRecords = records.filter(record => record.date === date);
      const statuses = new Set([...dayTasks.map(task => taskStatus(task, state)), ...dayRecords.map(record => record.completion || 'done')]);
      const visibleStatuses = statusOrder.filter(status => statuses.has(status));
      const dots = visibleStatuses.map(status => `<i class="status-dot ${status}"></i>`).join('');
      const statusLabels = visibleStatuses.map(status => app.statusLabel(status));
      const label = [app.fmtDate(date), ...(tasks.length ? [dayTasks.length + ' 项任务'] : []),
        dayRecords.length + ' 条记录', ...statusLabels].join('，');
      cells += `<button type="button" data-action="date" data-value="${date}" aria-label="${app.escape(label)}"
        aria-pressed="${date === selected}" class="calendar-day${date === today ? ' today' : ''}">
        <span class="day-number">${Number(date.slice(8, 10))}</span><span class="day-dots" aria-hidden="true">${dots}</span></button>`;
    }
    return `<div class="calendar-grid${showWeek ? ' weekly' : ''}">${labels.map(day => `<span class="weekday">${day}</span>`).join('')}${cells}</div>`;
  }

  function calendarHead(title, back, actions = '') {
    return `<div class="calendar-page-head">
      ${back}<h1>${title}</h1><div class="calendar-head-actions">${actions}</div>
    </div>`;
  }

  function calendarFilters(state, deptId, choices = {}) {
    return `<section class="card calendar-filters">
      <label><span>科室</span><select data-filter="deptId" aria-label="筛选科室">${optionList(state.departments, deptId, '全部科室')}</select></label>
      ${choices.teachers ? `<label><span>记录教师</span><select data-filter="teacherId" aria-label="筛选记录教师">${optionList(choices.teachers, choices.teacher, '全部教师')}</select></label>` : ''}
      ${choices.showTypes ? `<label><span>活动类型</span><select data-filter="activityTypeId" aria-label="筛选活动类型">${optionList(state.activityTypes, choices.activityType, '全部类型')}</select></label>` : ''}
      ${choices.bedside ? `<div class="calendar-view-picker day-status" role="group" aria-label="日历视图">
        <button type="button" data-action="calendar-view" data-value="month" aria-pressed="${!choices.showWeek}">月历</button>
        <button type="button" data-action="calendar-view" data-value="week" aria-pressed="${Boolean(choices.showWeek)}">周历</button>
      </div>` : ''}
      ${choices.showWeek ? weekPicker(choices.date) : monthPicker(choices.date)}
    </section>`;
  }

  function calendarRecords(state, type, department, teacher, activityType) {
    return state.records.filter(record => !record.voidedAt && record.type === type && mayRead(currentApp.actor(), record)
      && (!department || record.deptId === department) && (!teacher || record.teacherId === teacher)
      && (!activityType || record.activityTypeId === activityType));
  }

  function recordsSection(title, state, records, showDate = true) {
    const ordered = [...records].sort((first, second) => second.date.localeCompare(first.date) || second.submittedAt.localeCompare(first.submittedAt));
    return `<div class="card-head calendar-record-heading">
      <h2>${title}</h2><span class="pill blue">${ordered.length} 条</span></div>
      <div class="task-list">${ordered.length ? ordered.map(record => recordRow(record, state, showDate)).join('')
        : empty('暂无符合条件的有效记录。')}</div>`;
  }

  function kpi(label, value, color) {
    return `<div class="kpi ${color}"><strong>${value}</strong><span>${label}</span></div>`;
  }

  function selectedDate(params, today) {
    return dateValue(params.date, dateValue(params.from, today));
  }

  function calendarContext(view, params, today) {
    const { day, from, to, deptId, teacherId, activityTypeId, status, calendar } = params;
    return { returnView: view, returnDate: selectedDate(params, today),
      day, from, to, deptId, teacherId, activityTypeId, status, calendar };
  }

  function dayHeading(view, date, showWeek = false) {
    const title = currentApp.escape(currentApp.label(view));
    return calendarHead(`${shortDate(date)} ${title}`, button(showWeek ? '‹ 周历' : '‹ 月历', 'day-back', date, 'quiet'));
  }

  function unscheduledAction(state, date, today) {
    const actor = currentApp.actor();
    const ownTask = state.tasks.some(task => task.type === 'teaching' && task.deptId === actor?.deptId
      && task.date === date && task.active !== false && !task.cancelledAt);
    if (actor?.role !== 'staff' || date > today || ownTask) return '';
    return `<section class="card calendar-note"><span>当天没有本科室排班。新建记录计入查房记录数。</span>
      ${button('无排班新建', 'unscheduled-report', date, 'primary')}</section>`;
  }

  function isComplete(status) { return status === 'done' || status === 'late'; }

  function scheduledDay(view, params, state, date, tasks, records, unscheduled) {
    const selectedStatus = ['completed', 'unfinished'].includes(params.status) ? params.status : 'all';
    const visibleTasks = tasks.filter(task => selectedStatus === 'all'
      || isComplete(taskStatus(task, state)) === (selectedStatus === 'completed'));
    const sameDay = records.filter(record => record.date === date);
    const sameWeek = view === 'bedside' && selectedStatus !== 'unfinished'
      ? records.filter(record => record.date !== date && visibleTasks.some(task =>
        task.deptId === record.deptId && task.week === (record.week || weekStart(record.date))))
      : [];
    const tabs = Object.entries({ all: '全部', completed: '已完成', unfinished: '未完成' }).map(([key, title]) =>
      `<button type="button" data-action="day-status" data-value="${key}" aria-pressed="${key === selectedStatus}">${title}</button>`).join('');
    return `<div class="calendar-page">${dayHeading(view, date, view === 'bedside' && params.calendar === 'week')}
      <div class="day-status" role="group" aria-label="按任务状态筛选">${tabs}</div>
      ${visibleTasks.length ? `<section class="card"><h2>计划任务</h2><div class="task-list">${visibleTasks.map(task => taskRow(task, state, false, '', false)).join('')}</div></section>` : ''}
      ${sameWeek.length ? `<section class="card">${recordsSection('本周其他日期的完成记录', state, sameWeek)}</section>` : ''}
      ${selectedStatus !== 'unfinished' ? `<section class="card">${recordsSection('当天记录', state, sameDay, false)}</section>` : ''}
      ${selectedStatus === 'unfinished' && !visibleTasks.length ? empty('当天没有未完成的计划任务。') : ''}
      ${selectedStatus !== 'completed' ? unscheduled : ''}</div>`;
  }

  function scheduled(view, params) {
    const app = currentApp;
    const today = app.today();
    const selected = selectedDate(params, today);
    const monthlyStart = monthStart(selected), monthlyEnd = monthEnd(selected);
    const weekly = view === 'bedside';
    const showWeek = weekly && params.calendar === 'week';
    const start = weekly ? weekStart(selected) : monthlyStart;
    const end = weekly ? addDays(start, 6) : monthlyEnd;
    app.store.ensureTasks(showWeek ? start : monthlyStart, showWeek ? end : monthlyEnd);
    const state = app.state();
    const department = state.departments.find(item => item.id === params.deptId)?.id || '';
    const teachers = weekly ? undefined : RoundStore.recordTeacherOptions(state, department);
    const teacher = teachers?.find(item => item.id === params.teacherId)?.id;
    const tasks = state.tasks.filter(task => task.type === view && task.active !== false && !task.cancelledAt
      && (!department || task.deptId === department));
    const records = calendarRecords(state, view, department, teacher);
    const unscheduled = weekly ? '' : unscheduledAction(state, selected, today);
    if (params.day === '1') {
      return scheduledDay(view, params, state, selected, tasks.filter(task => task.date === selected),
        records, unscheduled);
    }
    const scopedTasks = tasks.filter(task => weekly ? task.week === start : task.date >= start && task.date <= end);
    const scopedRecords = records.filter(record => record.date >= start && record.date <= end);
    const statuses = scopedTasks.map(task => taskStatus(task, state));
    const completed = statuses.filter(isComplete).length;
    const late = statuses.filter(status => status === 'late').length;
    const overdue = statuses.filter(status => status === 'overdue').length;
    const remaining = scopedTasks.length - completed - overdue;
    const rate = scopedTasks.length ? `${Math.round(completed / scopedTasks.length * 100)}%` : '—';
    const extraAction = !weekly && app.actor()?.role === 'staff' ? button('新建非教学日查房', 'new-report', 'non-teaching') : '';
    const metrics = `<div class="kpi-grid">
      ${kpi(weekly ? '应做科室' : '总共应查', scopedTasks.length, 'blue')}
      ${kpi(weekly ? '已达标' : '已完成', completed, 'green')}
      ${kpi(weekly ? '尚未达标' : '逾期未完成', weekly ? remaining + overdue : overdue, 'red')}
      ${kpi(weekly ? '完成率' : '待完成', weekly ? rate : remaining, 'slate')}
      ${weekly ? '' : kpi('其中补报', late, 'amber')}
      </div>`;
    return `<div class="calendar-page">${calendarHead(app.escape(app.label(view)), button('‹ 工作台', 'navigate', 'home', 'quiet'),
      button('数据统计', 'stats', view, 'quiet'))}
      ${calendarFilters(state, department, { teachers, teacher, date: selected, bedside: weekly, showWeek })}
      ${weekly ? `<p class="calendar-period-note">统计周期 ${shortDate(start)} – ${shortDate(end)} · 每科室每周一次</p>` : ''}
      ${metrics}
      ${!weekly && teacher ? '<p class="calendar-period-note">教师筛选只影响记录，排班按科室统计</p>' : ''}
      <section class="card calendar-card">${calendar(selected, today, state, records, tasks, showWeek)}
        <div class="calendar-legend">${['waiting', 'due', ...(!weekly ? ['grace'] : []), 'done', ...(!weekly ? ['late'] : []), 'overdue'].map(status =>
          `<span><i class="status-dot ${status}"></i>${app.escape(app.statusLabel(status))}</span>`).join('')}</div></section>
      ${weekly ? `<section class="card"><div class="card-head"><h2>所选周科室任务</h2></div><div class="task-list">
        ${scopedTasks.length ? scopedTasks.map(task => taskRow(task, state, true)).join('') : empty('所选周暂无带教任务。')}
        </div></section>` : `<div class="calendar-overview-actions">${button(`查看${shortDate(selected)}任务`, 'date', selected)}${extraAction}</div>`}
      ${unscheduled}
      <section class="card history-card">${recordsSection(weekly ? '所选周带教记录' : '本月查房记录', state, scopedRecords)}</section></div>`;
  }

  function historyRange(params, date) {
    const from = dateValue(params.from, monthStart(date));
    const to = dateValue(params.to, monthEnd(date));
    return { from, to: to < from ? from : to };
  }

  function history(view, params, state) {
    const app = currentApp;
    const actor = app.actor();
    const today = app.today();
    const selected = selectedDate(params, today);
    const isOther = view === 'other';
    const department = state.departments.find(item => item.id === params.deptId)?.id;
    const activityType = isOther ? state.activityTypes.find(item => item.id === params.activityTypeId)?.id : undefined;
    const records = calendarRecords(state, view, department, undefined, activityType);
    const newLabel = isOther ? '新建教学活动记录' : '新建查房记录';
    const canReport = actor?.role === 'staff' && (actor.deptId || actor.deptIds?.length);
    if (params.day === '1') {
      return `<div class="calendar-page">${dayHeading(view, selected)}
        ${canReport && selected <= today ? `<div class="calendar-primary">${button(icon('plus', 16) + newLabel, 'day-report', selected, 'primary')}</div>` : ''}
        <section class="card history-card">${recordsSection('当天记录', state, records.filter(record => record.date === selected), false)}</section></div>`;
    }
    const { from, to } = historyRange(params, selected);
    const monthly = records.filter(record => record.date >= monthStart(selected) && record.date <= monthEnd(selected));
    const isTodayMonth = monthStart(today) === monthStart(selected);
    return `<div class="calendar-page">${calendarHead(app.escape(app.label(view)), button('‹ 工作台', 'navigate', 'home', 'quiet'),
      button('数据统计', 'stats', view, 'quiet'))}
      ${calendarFilters(state, department, { showTypes: isOther, activityType, date: selected })}
      <div class="kpi-grid">
        ${isTodayMonth ? kpi('今日记录', monthly.filter(record => record.date === today).length, 'blue') : ''}
        ${kpi(isOther ? '本月活动' : '本月累计', monthly.length, 'green')}
        ${kpi('参与科室', new Set(monthly.map(record => record.deptId)).size, 'slate')}
      </div>
      ${canReport ? `<div class="calendar-primary">${button(icon('plus', 16) + newLabel, 'new-report', view, 'primary')}</div>` : ''}
      <section class="card calendar-card">${calendar(selected, today, state, monthly)}</section>
      <section class="card history-card">
        <div class="card-head"><h2>上报记录</h2></div>
        <details class="calendar-range"${params.from || params.to ? ' open' : ''}><summary>按日期范围查询</summary>
          <form data-form="history-range" class="calendar-range-form">
            <div class="field-grid">
              <label class="field"><span>开始日期</span><input type="date" name="from" value="${from}" aria-label="记录开始日期" required></label>
              <label class="field"><span>结束日期</span><input type="date" name="to" value="${to}" aria-label="记录结束日期" required></label>
            </div>
            <p class="flow-error" role="alert" hidden></p>
            <button type="submit" class="btn secondary">查询</button>
          </form>
        </details><div data-history-list></div>
      </section></div>`;
  }

  function userSettings(state, params) {
    const app = currentApp;
    if (!app.remote) return '<section class="card record-section"><h2>账号管理</h2><p class="muted">连接服务端后可管理实名账号、密码及启用状态。</p></section>';
    const editing = state.users.find(user => user.id === params.userEdit);
    return `<section class="card record-section">
      <div class="card-head"><h2>${editing ? '编辑用户' : '新增用户'}</h2>${editing ? button('新增用户', 'user-edit', '', 'quiet') : ''}</div>
      <form data-form="user" data-user-id="${app.escape(editing?.id || '')}" class="stack">
        <label class="field"><span>登录用户名</span><input ${editing ? 'readonly' : 'name="username" required pattern="[A-Za-z0-9._\\-]{3,64}" placeholder="例如 li.medicine"'} value="${app.escape(editing?.id || '')}" minlength="3" maxlength="64"></label>
        <div class="field-grid">
          <label class="field"><span>姓名</span><input name="name" value="${app.escape(editing?.name || '')}" maxlength="80" required></label>
          <label class="field"><span>科室</span><select name="deptId" required>${optionList(state.departments, editing?.deptId || '', '请选择科室')}</select></label>
          <label class="field"><span>角色</span><select name="role">${optionList([{ id: 'staff', name: '科室人员' }, { id: 'admin', name: '教务管理员' }], editing?.role || 'staff')}</select></label>
          <label class="field"><span>状态</span><select name="active"><option value="true"${editing?.active !== false ? ' selected' : ''}>已启用</option><option value="false"${editing?.active === false ? ' selected' : ''}>已停用</option></select></label>
        </div>
        <fieldset><legend>可使用的应用</legend>${modules.filter(item => ['teaching', 'non-teaching', 'bedside', 'other'].includes(item.id)).map(item => `<label class="check-field"><input type="checkbox" name="applicationIds" value="${item.id}"${!editing || !state.userApplications || !Object.hasOwn(state.userApplications, editing.id) || state.userApplications[editing.id].includes(item.id) ? ' checked' : ''}>${app.escape(item.title)}</label>`).join('')}<p class="muted">科室人员按勾选结果授权；教务管理员保留全院管理权限。</p></fieldset>
        <label class="field"><span>${editing ? '新密码，留空保留原密码' : '登录密码'}</span><input name="password" type="password" autocomplete="new-password" minlength="8" maxlength="1024"${editing ? '' : ' required'}></label>
        <div class="form-actions"><button type="submit" class="btn primary">保存用户</button></div>
      </form>
      <div class="account-list">${state.users.map(user => `<div class="rule-row">
        <div class="rule-main"><strong>${app.escape(user.name)}</strong> <span class="pill ${user.active === false ? 'gray' : 'green'}">${user.active === false ? '已停用' : '已启用'}</span>
        <p>${nameOf(state.departments, user.deptId)} · ${user.role === 'admin' ? '教务管理员' : '科室人员'}</p>
        <p class="user-login-id">用户名 ${app.escape(user.id)}</p></div>
        <div class="rule-actions">${button('编辑', 'user-edit', app.escape(user.id), 'quiet')}${user.active !== false ? button('停用', 'user-disable', app.escape(user.id), 'danger') : ''}</div>
      </div>`).join('')}</div>
    </section>`;
  }

  function auditSection(state) {
    const app = currentApp;
    if (!app.remote) return '';
    const labels = {
      'rule.create': '新增排班', 'rule.update': '修改排班', 'rule.disable': '停用排班',
      'activity-type.create': '新增活动类型', 'user.create': '新增用户', 'user.update': '修改用户',
      'record.submit': '提交记录', 'record.update': '更正记录', 'record.void': '撤销记录',
      'record.authorize-late': '授权补报', 'memo.save': '保存纪要', 'memo.confirm': '确认纪要'
    };
    const events = state.auditLogs || [];
    return `<section class="card record-section"><div class="card-head"><h2>最近操作日志</h2><span class="pill gray">最近100条</span></div>
      ${events.length ? `<ol class="audit-list">${events.map(event => `<li><div class="task-heading"><strong>${app.escape(labels[event.action] || event.action)}</strong><span class="muted">${app.escape(when(event.at || event.createdAt))}</span></div>
        <p>${app.escape(event.actorName || state.users.find(user => user.id === event.actorId)?.name || event.actorId)} · ${event.entityType === 'record' ? `<button class="flow-inline audit-target" type="button" data-action="record" data-value="${app.escape(event.entityId || event.targetId)}">查看记录</button>` : `<span class="audit-target">${app.escape(event.entityId || event.targetId)}</span>`}</p>
        ${event.reason ? `<p class="muted">原因 ${app.escape(event.reason)}</p>` : ''}</li>`).join('')}</ol>` : empty('暂无操作日志。')}
    </section>`;
  }

  function previewDates(rule, start, end) {
    const result = [];
    const anchor = Date.parse(weekStart(rule.startDate) + 'T00:00:00Z');
    for (let date = start; date <= end; date = addDays(date, 1)) {
      if (date < rule.startDate || (rule.generateFrom && date < rule.generateFrom)) continue;
      if (new Date(date + 'T12:00:00Z').getUTCDay() !== Number(rule.weekday)) continue;
      const weeks = (Date.parse(weekStart(date) + 'T00:00:00Z') - anchor) / (7 * 86_400_000);
      if (rule.type === 'bedside' || weeks % 2 === 0) result.push(date);
    }
    return result;
  }

  function updateSchedulePreview(form, app) {
    const display = form.querySelector('[data-schedule-preview]');
    const fields = Object.fromEntries(new FormData(form));
    if (!fields.deptId || !dateValue(fields.startDate, '')) {
      display.textContent = '选择科室、生效日期和执行日后，可预览未来8周的任务日期。';
      return;
    }
    const today = app.today();
    const candidate = {
      ...fields, weekday: Number(fields.weekday),
      generateFrom: form.dataset.ruleId ? (fields.type === 'bedside' ? addDays(weekStart(today), 7) : addDays(today, 1)) : undefined
    };
    const others = app.state().rules.filter(rule => rule.active && rule.id !== form.dataset.ruleId &&
      rule.type === candidate.type && rule.deptId === candidate.deptId);
    const end = addDays(today, 55);
    const added = previewDates(candidate, today, end);
    const preserved = app.state().tasks.filter(task => task.type === candidate.type && task.deptId === candidate.deptId &&
      task.date >= today && task.date <= end && task.startDate <= today).map(task => task.date);
    const all = [...new Set([...added, ...preserved, ...others.flatMap(rule => previewDates(rule, today, end))])].sort();
    display.innerHTML = `<strong>未来8周排班预览</strong><p>当前规则 ${added.map(date => app.escape(app.fmtDate(date))).join('、') || '无任务'}</p>
      ${others.length ? `<p>本科室已有 ${others.length} 条同类规则，将合并生成任务。</p>` : ''}
      <p>合并后共 ${all.length} 次 · ${all.map(date => app.escape(app.fmtDate(date))).join('、') || '无任务'}</p>`;
  }

  function updateBatchSchedulePreview(form, app) {
    const display = form.querySelector('[data-schedule-preview]');
    const fields = new FormData(form);
    const startDate = dateValue(fields.get('startDate'), '');
    const deptIds = fields.getAll('deptIds');
    const days = fields.getAll('weekdays').map(Number);
    if (!startDate || !deptIds.length || !days.length) {
      display.textContent = '选择科室、执行日和生效日期，预览未来 8 周。';
      return;
    }
    const today = app.today();
    const end = addDays(today, 55);
    const state = app.state();
    const type = fields.get('type');
    const weekdayDates = days.flatMap(weekday => previewDates({ type, weekday, startDate }, today, end)).sort();
    const list = deptIds.map(deptId => {
      const hasBedsideRule = type === 'bedside' && state.rules.some(rule => rule.type === type && rule.deptId === deptId && rule.active);
      const dates = hasBedsideRule ? '已有每周排班，可编辑现有规则' : weekdayDates.map(date => app.escape(app.fmtDate(date))).join('、') || '本期无任务';
      return `<p><b>${nameOf(state.departments, deptId)}</b> · ${dates}</p>`;
    });
    display.innerHTML = '<strong>未来 8 周排班预览</strong>' + list.join('');
  }

  const settingsTabs = [
    ['departments', '科室'], ['teachers', '教师'], ['activity', '活动类型'], ['schedule', '周期配置']
  ];
  const catalogSections = new Map([['teachers', 'teachers'], ['activityTypes', 'activity'],
    ['activityPlans', 'activity'], ['applications', 'system']]);

  function settingsSection(params) {
    if (params.edit || params.ruleType) return 'schedule';
    if (params.userEdit) return 'system';
    if (params.section === 'system' || settingsTabs.some(([key]) => key === params.section)) return params.section;
    return catalogSections.get(params.adminSection) || 'departments';
  }

  function periodSettings(state, params) {
    const app = currentApp;
    const editing = state.rules.find(rule => rule.id === params.edit && rule.active);
    const departments = state.departments.filter(item => item.active !== false);
    const days = [1, 2, 3, 4, 5, 6, 0];
    const activeDepartments = departments.map(({ id, name }) => ({ id, name }));
    function weekdayFields(selected, multi, name) {
      return `<fieldset class="settings-weekdays"><legend>固定执行日${multi ? '（可多选）' : ''}</legend>
        <div class="settings-weekday-grid">${days.map(day => `<label>
          <input type="${multi ? 'checkbox' : 'radio'}" name="${name}" value="${day}"${selected === day ? ' checked' : ''}${multi ? '' : ' required'}>
          <span>周${weekdays[day]}</span></label>`).join('')}</div></fieldset>`;
    }
    function effectiveDate(value) {
      return `<label class="field"><span>生效日期</span><input name="startDate" type="date" value="${app.escape(value)}" required></label>`;
    }
    function scheduleForm(type, rule, isBatch) {
      const multi = isBatch && type === 'teaching';
      const formType = isBatch ? 'batch-rule' : 'rule';
      const types = ['teaching', 'bedside'].map(id => ({ id, name: app.label(id) }));
      return `<form data-form="${formType}" class="stack settings-period-form" data-rule-id="${app.escape(rule?.id || '')}">
        ${rule ? `<label class="field"><span>业务类型</span><select name="type" required>${optionList(types, type)}</select></label>`
          : `<input type="hidden" name="type" value="${type}">`}
        ${isBatch ? `<fieldset class="settings-departments"><legend>科室（可多选）</legend>
          <div>${activeDepartments.map(item => `<label class="check-field">
            <input type="checkbox" name="deptIds" value="${app.escape(item.id)}">${app.escape(item.name)}</label>`).join('') || empty('无可排班科室。')}</div></fieldset>`
          : `<label class="field"><span>科室</span><select name="deptId" required>${optionList(activeDepartments, rule?.deptId || '', '请选择科室')}</select></label>`}
        ${weekdayFields(rule?.weekday ?? 3, multi, isBatch ? 'weekdays' : 'weekday')}
        ${effectiveDate(rule?.startDate || app.today())}
        <div class="schedule-preview" data-schedule-preview aria-live="polite"></div>
        <div class="form-actions"><button class="btn primary" type="submit">${rule ? '保存变更' : '保存排班'}</button>
          ${rule ? button('取消编辑', 'edit', '', 'quiet') : ''}</div>
      </form>`;
    }
    return `<div class="settings-periods stack">${[
      { type: 'teaching', cadence: '每两周', note: '从生效周起按双周生成应查任务，同一科室可选多个执行日。' },
      { type: 'bedside', cadence: '每周', note: '每个科室每周生成一次任务，每条规则设置一个带教日。' }
    ].map(({ type, cadence, note }) => {
      const rules = state.rules.filter(rule => rule.type === type);
      const active = rules.filter(rule => rule.active);
      const weekdaysUsed = new Set(active.map(rule => rule.weekday));
      const rule = editing?.type === type ? editing : undefined;
      return `<section class="card settings-period-card ${type}">
        <div class="settings-period-heading"><h2>${app.escape(app.label(type))}</h2>
          <span class="pill ${type === 'teaching' ? 'blue' : 'green'}">${cadence}</span></div>
        <p class="muted">${note}</p>
        <div class="settings-period-days"><h3>已配置的执行日</h3>
          <div class="settings-weekday-grid">${days.map(day => `<span class="${weekdaysUsed.has(day) ? 'is-configured' : ''}"
            aria-label="周${weekdays[day]}${weekdaysUsed.has(day) ? '已配置' : '未配置'}">周${weekdays[day]}</span>`).join('')}</div></div>
        ${rule ? scheduleForm(type, rule, false) : `<details class="settings-period-editor"${params.ruleType === type ? ' open' : ''}>
          <summary>＋ 新增排班</summary>${scheduleForm(type, undefined, app.remote)}</details>`}
        <div class="settings-rules"><div class="settings-period-heading"><h3>排班规则</h3><span class="muted">${active.length} 条启用</span></div>
          ${rules.map(item => `<div class="rule-row">
            <div class="rule-main"><div class="task-heading"><strong>${nameOf(state.departments, item.deptId)}</strong>
              <span class="pill ${item.active ? 'green' : 'gray'}">${item.active ? '已启用' : '已停用'}</span></div>
              <p>周${weekdays[item.weekday]} · ${app.escape(item.startDate)} 起</p></div>
            ${item.active ? `<div class="rule-actions">${button('编辑', 'edit', app.escape(item.id), 'quiet')}${button('停用', 'disable', app.escape(item.id), 'danger')}</div>` : ''}
          </div>`).join('') || '<p class="muted">当前暂无排班规则。</p>'}
        </div>
      </section>`;
    }).join('')}
      ${['non-teaching', 'other'].map(type => `<section class="card settings-period-card">
        <div class="settings-period-heading"><h2>${app.escape(app.label(type))}</h2><span class="pill gray">按需上报</span></div>
      </section>`).join('')}
    </div>`;
  }

  function settings(state, params) {
    const app = currentApp;
    const section = settingsSection(params);
    if (app.actor()?.role !== 'admin') {
      const message = app.remote ? '管理设置需要教务管理员权限。' : '管理设置需要教务管理员权限。可从顶部切换演示身份。';
      return `${pageHead('管理设置', '')}<section class="card">${empty(message)}</section>`;
    }
    let content;
    if (section === 'schedule') {
      content = periodSettings(state, params);
    } else if (section === 'system') {
      content = `<div class="stack">${userSettings(state, params)}
        ${app.remote ? '<div data-admin-extension></div><div data-reminder-extension></div><div data-backup-extension></div>' : ''}
        ${auditSection(state)}</div>`;
    } else if (app.remote) {
      content = '<div data-admin-extension></div>';
    } else if (section === 'activity') {
      content = `<section class="card activity-config">
        <div class="activity-types">${state.activityTypes.map(item => `<span class="pill violet">${app.escape(item.name)}</span>`).join('')}</div>
        <form data-form="activity" class="type-form">
          <label class="field"><span>新活动类型</span><input name="name" placeholder="输入类型名称" maxlength="36" required></label>
          <button class="btn primary" type="submit">添加类型</button>
        </form>
      </section>`;
    } else {
      const teachers = section === 'teachers';
      const items = teachers ? state.teachers : state.departments;
      content = `<section class="card">${items.map(item => `<div class="admin-item"><div class="admin-item-main">
        <strong>${app.escape(item.name)}</strong>${teachers ? `<p class="muted">${nameOf(state.departments, item.deptId)}</p>` : ''}
        </div></div>`).join('') || empty('暂无资料。')}</section>`;
    }
    return `<div class="settings-view">
      <header class="settings-heading">
        <button type="button" class="back-link" data-action="navigate" data-value="home">${icon('left', 16)} 工作台</button>
        <h1>管理设置</h1>
        <button class="btn quiet settings-system" type="button" data-action="settings-tab" data-value="system"
          ${section === 'system' ? ' aria-current="page"' : ''}>系统管理</button>
      </header>
      <nav class="settings-tabs" aria-label="管理设置分类">${settingsTabs.map(([key, label]) =>
        `<button type="button" data-action="settings-tab" data-value="${key}"${section === key ? ' aria-current="page"' : ''}>${label}</button>`
      ).join('')}</nav>
      <div class="settings-content" data-settings-section="${section}">${content}</div>
    </div>`;
  }

  function attach(view, host, params, app) {
    let writing = false;
    const monthDialog = host.querySelector('.month-picker-dialog');
    let pickedMonth = monthDialog?.dataset.month;
    let shownYear = Number(pickedMonth?.slice(0, 4));
    const paintMonths = () => {
      monthDialog.querySelector('[data-month-year]').textContent = `${shownYear} 年`;
      monthDialog.querySelector('.month-picker-grid').innerHTML = monthButtons(shownYear, pickedMonth);
    };
    const movePeriod = date => app.go(view, { ...params, date, from: '', to: '', day: '', status: '' });
    const returnContext = calendarContext(view, params, app.today());
    const section = view === 'settings' ? settingsSection(params) : undefined;
    async function save(control, operation, message, next = () => app.go('settings', { section })) {
      if (writing) return;
      writing = true;
      if (control) control.disabled = true;
      try {
        const result = await operation();
        if (!app.isCurrent()) return;
        app.toast(typeof message === 'function' ? message(result) : message);
        next(result);
      } catch (error) {
        if (app.isCurrent() && !app.handleError(error)) app.toast(error.message);
      } finally {
        writing = false;
        if (control) control.disabled = false;
      }
    }

    host.onclick = (event) => {
      const el = event.target.closest('[data-action]');
      if (!el) return;
      const value = el.dataset.value;
      const task = () => app.state().tasks.find(item => item.id === value);
      const actions = {
        navigate: () => app.go(value),
        stats: () => app.go('statistics', { type: value }),
        date: () => app.go(view, { ...params, date: value, day: '1', status: '' }),
        period: () => movePeriod(value),
        'day-back': () => app.go(view, { ...params, day: '', status: '' }),
        'day-status': () => app.go(view, { ...params, status: value === 'all' ? '' : value }),
        'calendar-view': () => app.go(view, { ...params, calendar: value === 'week' ? 'week' : '' }),
        'month-open': () => {
          if (!monthDialog) return;
          pickedMonth = monthDialog.dataset.month;
          shownYear = Number(pickedMonth.slice(0, 4));
          paintMonths();
          monthDialog.showModal();
        },
        'month-cancel': () => monthDialog?.close(),
        'month-year': () => {
          const year = shownYear + Number(value);
          if (year >= 1000 && year <= 9998) { shownYear = year; paintMonths(); }
        },
        'month-pick': () => {
          pickedMonth = value;
          for (const month of monthDialog.querySelectorAll('[data-action="month-pick"]')) {
            month.setAttribute('aria-pressed', String(month.dataset.value === pickedMonth));
          }
        },
        'month-submit': () => {
          monthDialog.close();
          const today = app.today();
          movePeriod(monthStart(today) === pickedMonth ? today : pickedMonth);
        },
        record: () => app.go('record', { id: value, ...returnContext }),
        'new-report': () => app.go('report', { type: value, date: app.today(), ...returnContext }),
        'day-report': () => app.go('report', { type: view, date: value, ...returnContext }),
        'unscheduled-report': () => app.go('report', { type: 'teaching', date: value, unscheduled: '1', ...returnContext }),
        'task-report': () => {
          const item = task();
          if (!item) return;
          const followUp = item.type === 'bedside' && taskStatus(item, app.state()) === 'done';
          app.go('report', {
            type: item.type,
            taskId: followUp ? undefined : item.id,
            date: item.type === 'bedside' ? app.today() : item.date,
            ...returnContext
          });
        },
        'open-task': () => { const item = task(); if (item) app.go(item.type, { date: item.date, deptId: item.deptId, day: '1' }); },
        'settings-tab': () => app.go('settings', { section: value }),
        edit: () => app.go('settings', { section: 'schedule', edit: value }),
        'user-edit': () => app.go('settings', { section: 'system', userEdit: value }),
        'user-disable': () => {
          if (writing || app.actor()?.role !== 'admin' || !window.confirm('停用该账号？停用后该用户将无法登录。')) return;
          const user = app.state().users.find(item => item.id === value);
          if (user) save(el, () => app.store.saveUser({ ...user, active: false }), '用户已停用');
        },
        disable: () => {
          if (writing || app.actor()?.role !== 'admin' || !window.confirm('停用排班规则？已提交的记录会保留。')) return;
          save(el, () => app.store.disableRule(value), '排班规则已停用');
        }
      };
      actions[el.dataset.action]?.();
    };
    host.onchange = (event) => {
      const key = event.target.dataset.filter;
      if (key) {
        const next = { ...params, [key]: event.target.value, ...(key === 'deptId' ? { teacherId: '' } : {}) };
        app.go(view, next);
      }
      const ruleForm = event.target.closest('form[data-form="rule"]');
      if (ruleForm) updateSchedulePreview(ruleForm, app);
      const batchForm = event.target.closest('form[data-form="batch-rule"]');
      if (batchForm) updateBatchSchedulePreview(batchForm, app);
    };
    host.onsubmit = (event) => {
      const kind = event.target.dataset.form;
      if (!kind) return;
      event.preventDefault();
      const data = new FormData(event.target);
      if (kind === 'history-range') {
        const from = dateValue(data.get('from'), null);
        const to = dateValue(data.get('to'), null);
        const tooLong = app.remote && Date.parse(to) - Date.parse(from) >= 366 * 86_400_000;
        const error = event.target.querySelector('[role="alert"]');
        if (!from || !to || from > to || tooLong) {
          error.textContent = tooLong ? '一次最多查询 366 天。' : '请选择有效的开始和结束日期，结束日期不能早于开始日期。';
          error.hidden = false;
          return;
        }
        error.hidden = true;
        app.go(view, { ...params, from, to, date: '' });
        return;
      }
      if (writing || app.actor()?.role !== 'admin') return;
      const control = event.submitter || event.target.querySelector('[type="submit"]');
      if (kind === 'batch-rule') {
        const deptIds = data.getAll('deptIds');
        const weekdays = data.getAll('weekdays').map(Number);
        if (!deptIds.length || !weekdays.length) {
          app.toast('请选择至少一个科室和一个执行日。');
          return;
        }
        save(control, () => app.store.saveRules({ type: data.get('type'), deptIds, weekdays, startDate: data.get('startDate') }),
          result => `已新增 ${result.rules.length} 条排班${result.skipped.length ? `，跳过 ${result.skipped.length} 条已有规则` : ''}。`);
      } else if (kind === 'rule') {
        save(control, () => app.store.saveRule({
          id: event.target.dataset.ruleId || undefined, type: data.get('type'),
          deptId: data.get('deptId'), weekday: Number(data.get('weekday')), startDate: data.get('startDate')
        }), '排班规则已保存');
      } else if (kind === 'activity') {
        save(control, () => app.store.saveActivityType(String(data.get('name')).trim()), '活动类型已添加');
      } else if (kind === 'user') {
        save(control, () => app.store.saveUser({
          id: event.target.dataset.userId || undefined,
          username: data.get('username') || undefined,
          name: String(data.get('name')).trim(), deptId: data.get('deptId'), role: data.get('role'),
          active: data.get('active') === 'true', password: data.get('password'), applicationIds: data.getAll('applicationIds')
        }), '用户已保存', user => app.go('settings', { section: 'system', userEdit: user.id }));
      } else if (kind === 'late') {
        save(control, () => app.store.authorizeLate(event.target.dataset.taskId, { reason: String(data.get('reason')).trim() }),
          '已授权48小时补报', () => app.go(view, params));
      }
    };
    host.querySelectorAll('form[data-form="rule"]').forEach(form => updateSchedulePreview(form, app));
    host.querySelectorAll('form[data-form="batch-rule"]').forEach(form => updateBatchSchedulePreview(form, app));
  }

  let currentApp;
  function render(view, host, params = {}, app) {
    currentApp = app;
    const state = app.state();
    const content = {
      home: () => home(state),
      teaching: () => scheduled(view, params),
      bedside: () => scheduled(view, params),
      'non-teaching': () => history(view, params, state),
      other: () => history(view, params, state),
      settings: () => settings(state, params)
    };
    host.innerHTML = content[view]();
    attach(view, host, params, app);
    const releases = [];
    const adminHost = host.querySelector('[data-admin-extension]');
    if (adminHost && window.RoundAdmin) releases.push(RoundAdmin.render(adminHost, settingsSection(params), params, app));
    const reminderHost = host.querySelector('[data-reminder-extension]');
    if (reminderHost && window.RoundReminders) releases.push(RoundReminders.render(reminderHost, params, app));
    const backupHost = host.querySelector('[data-backup-extension]');
    if (backupHost && window.RoundBackup) releases.push(RoundBackup.render(backupHost, params, app));
    const historyHost = host.querySelector('[data-history-list]');
    if (historyHost) {
      const query = { type: view, ...historyRange(params, selectedDate(params, app.today())),
        deptId: state.departments.find(item => item.id === params.deptId)?.id,
        activityTypeId: view === 'other' ? state.activityTypes.find(item => item.id === params.activityTypeId)?.id : undefined };
      const records = calendarRecords(state, view, query.deptId, undefined, query.activityTypeId)
        .filter(item => item.date >= query.from && item.date <= query.to)
        .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
      releases.push(RoundLists.render(historyHost, { app, query, records, row: record => recordRow(record, state),
        onRecord: id => app.go('record', { id, ...calendarContext(view, params, app.today()) }) }));
    }
    return () => releases.forEach(release => release?.());
  }

  window.RoundPages = { render };
}());
