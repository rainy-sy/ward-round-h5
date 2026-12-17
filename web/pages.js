(function () {
  'use strict';

  const { addDays, weekStart } = window.RoundStore;
  const weekdays = ['日', '一', '二', '三', '四', '五', '六'];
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
    close: '<path d="m5 5 14 14M19 5 5 19"/>',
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

  function shortDate(date) {
    return `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日`;
  }

  function taskStatus(task, state) {
    return currentApp.store.status(task, state);
  }

  function taskPill(status, label) {
    const app = currentApp;
    return `<span class="pill ${RoundStore.displayStatus(status)}">${app.escape(label || app.statusLabel(status))}</span>`;
  }

  function empty(message) { return `<div class="empty">${message}</div>`; }

  function when(value) {
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short'
    }).format(new Date(value));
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
      ? (record.taskId ? taskPill(record.completion) : '<span class="pill blue">非教学日完成</span>')
      : record.unscheduled ? '<span class="pill amber">' + (app.teachingGoal(state, record.deptId, record.date) ? '次数目标上报' : '非查房日完成') + '</span>'
        : type ? `<span class="pill violet">${app.escape(type.name)}</span>` : '';
    const actor = currentApp.actor();
    const ownDept = actor && (actor.deptId === record.deptId || actor.deptIds?.includes(record.deptId));
    const ownLabel = ownDept ? '<span class="pill blue own-dept">我的科室</span>' : '';
    const detail = [
      nameOf(state.departments, record.deptId),
      app.escape(RoundStore.recordTeacherName(state, record) || '教师未填'),
      record.userId ? `上报人 ${record.reporterName ? app.escape(record.reporterName) : nameOf(state.users, record.userId, '未知')}` : '',
      showDate ? app.escape(app.fmtDate(record.date)) : ''
    ].filter(Boolean).join(' · ');
    return `<button type="button" class="record-link" data-action="record" data-value="${app.escape(record.id)}">
      <span class="record-link-body"><strong>${app.escape(record.topic || '查房记录')}</strong>
      <span class="record-link-detail">${detail}</span>${RoundLists.recordExcerpts(record).map(([label, text]) =>
        `<span class="record-link-detail">${app.escape(label)} · ${app.escape(text.slice(0, 100))}</span>`).join('')}</span>
      ${ownLabel}${classification}${icon('right', 16)}
    </button>`;
  }

  function recordCard(record, state, { showDate = true } = {}) {
    const app = currentApp;
    const actor = app.actor();
    const ownDept = actor && (actor.deptId === record.deptId || actor.deptIds?.includes(record.deptId));
    const type = state.activityTypes.find(item => item.id === record.activityTypeId);
    const tags = [
      ownDept ? '<span class="pill blue own-dept">我的科室</span>' : '',
      record.type === 'non-teaching' ? '<span class="pill blue">非教学日</span>' : '',
      record.unscheduled ? '<span class="pill amber">' + (app.teachingGoal(state, record.deptId, record.date) ? '次数目标上报' : '非查房日') + '</span>' : '',
      type ? `<span class="pill violet">${app.escape(type.name)}</span>` : ''
    ].filter(Boolean).join('');
    const excerpts = RoundLists.recordExcerpts(record);
    const completion=RoundStore.recordCompletion(record,state.tasks.find(task=>task.id===record.taskId));
    const content = `<span class="rc-head"><span class="rc-dept">${nameOf(state.departments, record.deptId)}${tags}</span>
        ${record.taskId && ['done','expired'].includes(completion) ? `<span class="record-status ${completion}">${app.escape(app.statusLabel(completion))} ${icon('right', 15)}</span>` : ''}</span>
      <span class="rc-info">
        <span class="ri-label">带教教师</span><span class="ri-value">${app.escape(RoundStore.recordTeacherName(state, record) || '未填写')}</span>
        ${showDate ? `<span class="ri-label">查房日期</span><span class="ri-value">${app.escape(record.date)}</span>` : ''}
        <span class="ri-label">上报人</span><span class="ri-value">${record.reporterName ? app.escape(record.reporterName) : nameOf(state.users, record.userId, '未知')}</span>
      </span>
      <span class="rc-topic">主题：${app.escape(record.topic || '未填写')}</span>
      ${excerpts.map(([label, text]) => `<span class="rc-ai"><span class="ai-label">${app.escape(label)}</span><span class="ai-text">${app.escape(text.slice(0, 160))}</span></span>`).join('')}`;
    return `<button type="button" class="record-card" data-action="record" data-value="${app.escape(record.id)}">${content}</button>`;
  }

  function taskRecords(task, records) {
    return records.filter(record => RoundStore.recordBelongsToTask(task, record));
  }

  function taskOnDate(task, date) {
    return task.weeklyTarget ? task.startDate <= date && date <= task.endDate : task.date === date;
  }

  function canReportTask(task, state) {
    const app = currentApp;
    const status = taskStatus(task, state);
    const actor = app.actor();
    return actor?.canSubmit !== false && (actor?.role === 'admin' || (actor?.role === 'staff' && allowedDepartment(actor, task.deptId))) && (
      ['due', 'grace'].includes(status)
      || (status === 'overdue' && !task.weeklyTarget)
      || (status === 'done' && task.type!=='teaching' && task.weeklyTarget && app.today()<=task.endDate)
    );
  }

  function taskRow(task, state, showDate = false, records = taskRecords(task, state.records)) {
    const app = currentApp;
    const actor = app.actor();
    const status = taskStatus(task, state);
    const visibleRecords = records.filter(record => mayRead(actor, record));
    const otherDays = task.type === 'bedside' ? visibleRecords.filter(record => record.date !== task.date) : [];
    const sameDay = otherDays.length ? visibleRecords.filter(record => record.date === task.date) : visibleRecords;
    const activity = task.type === 'other' ? nameOf(state.activityTypes, task.activityTypeId, '其他教学活动') : '';
    const department = nameOf(state.departments, task.deptId);
    const timing = task.weeklyTarget ? `${shortDate(task.startDate)} 至 ${shortDate(task.endDate)}` : app.fmtDate(task.date);
    const progress = task.weeklyTarget ? RoundStore.taskProgress(task, state) : undefined;
    const remaining = progress ? Math.max(0, progress.target - progress.completed) : 0;
    const action = status === 'done' ? (task.type === 'bedside' ? '新增带教记录' : '追加活动记录')
      : status === 'overdue' ? '逾期上报' : '去上报';
    const subtitle = [task.title ? department : '', activity || (showDate ? app.escape(app.label(task.type)) : '计划日期'),
      app.escape(timing)].filter(Boolean).join(' · ');
    return `<article class="task-list-row">
      <div class="task-row-main"><div class="task-heading"><strong>${task.title ? app.escape(task.title) : department}${RoundStore.sessionSuffix(state,task)}</strong>
      ${taskPill(status)}</div>
      <span class="muted">${subtitle}</span></div>
      ${canReportTask(task, state) ? button(action, 'task-report', app.escape(task.id), 'primary') : ''}
      ${progress ? `<p class="task-note muted" data-weekly-progress>已完成 ${Math.min(progress.completed, progress.target)}/${progress.target}${remaining ? ` · ${status === 'overdue' ? '逾期差' : '还需'} ${remaining} 次` : ' · 本期达标'}</p>` : ''}
      ${task.teacherIds?.length ? `<p class="task-note">带教教师 · ${app.escape(RoundStore.staffNames(state,task))}</p>` : ''}
      ${task.note ? `<p class="task-note muted">${app.escape(task.note)}</p>` : ''}
      ${status==='waiting' ? '<p class="task-note muted">到排班日后可上报。</p>' : ''}
      ${['expired','overdue'].includes(status) ? '<p class="task-note muted">已过提交期限，逾期上报只留档。</p>' : ''}
      ${visibleRecords.length ? `<div class="task-record-links">${sameDay.map(record => recordRow(record, state, showDate)).join('')}
        ${otherDays.length ? `<p class="muted">其他日期的上报记录</p>${otherDays.map(record => recordRow(record, state)).join('')}` : ''}</div>` : ''}
    </article>`;
  }

  function home(state) {
    const app = currentApp;
    const today = app.today();
    const yesterday = addDays(today, -1);
    app.store.ensureTasks(yesterday < weekStart(today) ? yesterday : weekStart(today), addDays(today, 7));
    state = app.state();
    const actor = app.actor();
    const scoped = state.tasks.filter(task => RoundStore.scheduledTypes.includes(task.type) && !task.weeklyTarget && task.active !== false && !task.cancelledAt &&
      (actor?.role === 'admin' || allowedDepartment(actor, task.deptId)) &&
      (task.source === 'temporary' || (task.date >= addDays(today, -1) && task.date <= addDays(today, 7)) ||
        (task.startDate<=today && task.endDate>=yesterday)));
    const pending = scoped.filter(task => ['due', 'grace'].includes(taskStatus(task, state)));
    const upcoming = scoped.filter(task => taskStatus(task, state) === 'waiting');
    const byDate = (first, second) => first.date.localeCompare(second.date);
    pending.sort(byDate);
    upcoming.sort(byDate);
    const noticeRow = task => `<button type="button" class="record-link" data-action="open-task" data-value="${app.escape(task.id)}">
      <span class="record-link-body"><strong>${task.title ? app.escape(task.title) : `${nameOf(state.departments, task.deptId)} · ${app.escape(app.label(task.type))}`}${RoundStore.sessionSuffix(state,task)}</strong>
      <span class="record-link-detail">${task.title ? `${nameOf(state.departments, task.deptId)} · ${app.escape(app.label(task.type))} · ` : ''}${app.escape(task.weeklyTarget ? shortDate(task.startDate)+' 至 '+shortDate(task.endDate) : app.fmtDate(task.date))}</span></span>
      ${taskPill(taskStatus(task, state))}${icon('right', 16)}
    </button>`;
    const scope = actor?.role === 'admin' ? '全院' : nameOf(state.departments, actor?.deptId);
    const weekLabel = weekdays[new Date(today + 'T00:00:00Z').getUTCDay()];
    return `<div class="home-layout">
      <section class="workbench-hero campus-banner">
        <p>${scope} · ${app.fmtDate(today)} 星期${weekLabel}</p>
        <h1>教学工作台</h1>
        <svg class="campus" aria-hidden="true"><use href="#campus"/></svg>
      </section>
      <section class="card modules-card" aria-label="工作台应用">
        <div class="module-grid">${modules.filter(module => {
          if (module.id === 'settings') return actor?.role === 'admin';
          const config = state.applications?.find(item => item.id === module.id);
          return actor?.role === 'admin' || ((!config || (config.enabled !== false && config.allowedRoles.includes(actor?.role)))
            && (!config || !state.userApplications || !Object.hasOwn(state.userApplications, actor?.id) || state.userApplications[actor.id].includes(module.id)));
        }).map(module => `
          <button type="button" class="module-link${['statistics','settings'].includes(module.id) ? ' utility' : ''}" data-action="navigate" data-value="${module.id}">
            <span class="module-icon ${module.color}">${icon(module.icon, 24)}</span>
            <span class="module-copy"><strong>${app.escape(state.applications?.find(item => item.id === module.id)?.name || module.title)}</strong></span>
            ${['statistics','settings'].includes(module.id) ? icon('right',16) : ''}
          </button>`).join('')}</div>
      </section>
      <section class="card notice-card">
        <div class="card-head"><h2>${icon('bell', 20)} 任务提醒</h2><span class="pill blue">可上报 ${pending.length} 项</span></div>
        ${pending.length ? `<div class="notice-list">${pending.slice(0, 5).map(noticeRow).join('')}</div>` : empty('当前没有可上报的任务。')}
        ${pending.length > 5 ? `<details class="calendar-range"><summary>查看其余 ${pending.length - 5} 项待办</summary>
          <div class="notice-list">${pending.slice(5).map(noticeRow).join('')}</div></details>` : ''}
        ${upcoming.length ? `<details class="calendar-range"><summary>即将开始 ${upcoming.length} 项</summary>
          <div class="notice-list">${upcoming.map(noticeRow).join('')}</div></details>` : ''}
      </section>
    </div>`;
  }

  function monthButtons(year, selected) {
    return Array.from({ length: 12 }, (_, index) => {
      const value = `${year}-${String(index + 1).padStart(2, '0')}-01`;
      return `<button type="button" data-action="month-pick" data-value="${value}" aria-pressed="${selected === value}">${index + 1}月</button>`;
    }).join('');
  }

  function monthPicker(selected, compact = false) {
    const start = monthStart(selected);
    const year = Number(start.slice(0, 4));
    const monthText=start.slice(0,7);
    const trigger=compact
      ? `<button type="button" class="prototype-filter prototype-month-trigger" data-action="month-open" aria-haspopup="dialog">
          <span class="prototype-filter-label">查询月份</span>
          <span class="prototype-filter-value">${monthText}${icon('right',13)}</span>
        </button>`
      : `<div class="month-picker-row">
      <span class="filter-label">查询月份</span>
      <span class="month-steps">
        <button type="button" class="icon-btn" aria-label="上一月" data-action="period" data-value="${shiftMonth(start, -1)}">${icon('left', 18)}</button>
        <button type="button" class="month-picker-trigger" data-action="month-open" aria-haspopup="dialog">${monthText}</button>
        <button type="button" class="icon-btn" aria-label="下一月" data-action="period" data-value="${shiftMonth(start, 1)}">${icon('right', 18)}</button>
      </span>
    </div>`;
    return `${trigger}<dialog class="month-picker-dialog" aria-labelledby="month-picker-title" data-month="${start}">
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
      <span class="filter-label">查询周</span>
      <span class="month-steps">
        <button type="button" class="icon-btn" aria-label="上一周" data-action="period" data-value="${addDays(selected, -7)}">${icon('left', 18)}</button>
        <strong class="month-picker-trigger">${shortDate(start)} – ${shortDate(end)}</strong>
        <button type="button" class="icon-btn" aria-label="下一周" data-action="period" data-value="${addDays(selected, 7)}">${icon('right', 18)}</button>
      </span>
    </div>`;
  }

  function calendar(selected, today, state, records, tasks = [], showWeek = false, completionLabel) {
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
      const recordDots = dayRecords.filter(record => !dayTasks.some(task => task.id === record.taskId));
      const statuses = new Set([
        ...dayTasks.map(task => RoundStore.displayStatus(taskStatus(task, state))),
        ...recordDots.map(record => RoundStore.recordCompletion(record) || 'done')
      ]);
      const visibleStatuses = RoundStore.taskStatuses.filter(status => statuses.has(status));
      const dots = visibleStatuses.map(status => `<i class="status-dot ${status}"></i>`).join('');
      const total = dayRecords.length>1 ? `<small class="day-total">${dayRecords.length}条</small>` : '';
      const statusLabels = visibleStatuses.map(status => status==='done' && completionLabel ? completionLabel : app.statusLabel(status));
      const label = [app.fmtDate(date), ...(tasks.length ? [dayTasks.length + ' 项任务'] : []),
        dayRecords.length + ' 条记录', ...statusLabels].join('，');
      cells += `<button type="button" data-action="date" data-value="${date}" aria-label="${app.escape(label)}"
        aria-pressed="${date === selected}" class="calendar-day${date === today ? ' today' : ''}">
        <span class="day-number">${Number(date.slice(8, 10))}</span><span class="day-dots" aria-hidden="true">${dots}${total}</span></button>`;
    }
    return `<div class="calendar-grid${showWeek ? ' weekly' : ''}">${labels.map(day => `<span class="weekday">${day}</span>`).join('')}${cells}</div>`;
  }

  function calendarHead(title, back, actions = '') {
    return `<div class="calendar-page-head">
      ${back}<h1>${title}</h1><div class="calendar-head-actions">${actions}</div>
    </div>`;
  }

  function headBack(action, value, label) {
    return `<button type="button" class="head-back" data-action="${action}" data-value="${value}" aria-label="${label}">${icon('left', 20)}</button>`;
  }

  function teachingFilters(state, department, teachers, teacher, selected) {
    return `<section class="card calendar-filters">
      <label><span>查房科室</span><select data-filter="deptId" aria-label="筛选科室">${optionList(state.departments,department,'全部科室')}</select></label>
      <label><span>筛选上报记录</span><select data-filter="teacherId" aria-label="筛选记录教师">${optionList(teachers,teacher,'全部教师')}</select></label>
      ${monthPicker(selected)}
    </section>`;
  }

  function prototypeFilters(state, value, { view, selected, activityType, showWeek }) {
    const selectRow=(label,key,items,selectedId)=>`<label class="prototype-filter">
      <span class="prototype-filter-label">${label}</span>
      <span class="prototype-filter-value" aria-hidden="true">${nameOf(items,selectedId,'全部')}${icon('right',13)}</span>
      <select data-filter="${key}" aria-label="${label}">${optionList(items,selectedId,'全部')}</select></label>`;
    return `<div class="prototype-filters">
      ${view==='other'?selectRow('活动类型','activityTypeId',state.activityTypes,activityType):''}
      ${selectRow(view==='other'?'科室':'查房科室','deptId',state.departments,value)}
      ${showWeek?weekPicker(selected):monthPicker(selected,true)}
    </div>`;
  }

  function prototypeOverview(view, filters, metrics, hint = '') {
    const app=currentApp;
    const close=`<button type="button" class="head-back" data-action="navigate" data-value="home" aria-label="关闭当前页面">${icon('close',21)}</button>`;
    return `<section class="prototype-overview">
      ${calendarHead(app.escape(app.label(view)),headBack('navigate','home','返回工作台'),close)}
      ${filters}
      ${hint}
      <div class="kpi-grid prototype-kpis" data-count="${metrics.length}">${metrics.map(args=>kpi(...args)).join('')}</div>
    </section>`;
  }

  function calendarFooter(view, markers) {
    return `<div class="calendar-card-footer">${markers}${button('数据统计','stats',view,'quiet')}</div>`;
  }

  function draftIsCancelled(draft,state) {
    return draft.taskCancelled === true || Boolean(draft.taskId && state.tasks?.some(task=>task.id===draft.taskId && task.cancelledAt));
  }
  function draftBox(state,type) {
    const app=currentApp, actor=app.actor();
    if (actor.canSubmit===false) return '';
    const drafts=(state.drafts||[]).filter(d=>d.type===type && d.userId===actor.id)
      .sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
    return `<details class="card draft-box"><summary class="draft-summary">我的草稿 <span>${drafts.length} 份 ›</span></summary>
      ${drafts.map(d=>{
        const attachments=d.attachments||[];
        const cancelled=draftIsCancelled(d,state);
        const content=cancelled ? [
          ['文字总结',d.notes],['转写原文',d.recordingMemo?.transcript],['录音总结',d.recordingMemo?.text]
        ].filter(([,value])=>value).map(([label,value])=>`<h4>${label}</h4><p class="record-notes">${app.escape(value)}</p>`).join('') : '';
        const files=cancelled && attachments.length ? '<ul>'+attachments.map(file=>'<li>'+(app.remote
          ? '<a target="_blank" rel="noopener" href="/api/attachments/'+encodeURIComponent(file.id)+'">'+app.escape(file.name)+'</a>'
          : app.escape(file.name))+'</li>').join('')+'</ul>' : '';
        const action=cancelled
          ? `<p class="muted">排班已取消，草稿不能提交，原内容和材料仍保留。</p>
            <details><summary>查看草稿内容（可复制）</summary>${content || '<p class="muted">草稿没有正文。</p>'}${files}</details>`
          : button('继续填写','resume-draft',app.escape(d.id),'secondary');
        return `<div class="plan-staff"><strong>${app.escape(d.topic||'未命名草稿')}</strong>
          <small>${nameOf(state.departments,d.deptId)} · ${attachments.length} 个附件 · ${app.escape(when(d.updatedAt))}</small>
          <div class="form-actions">${action}${button('删除','delete-draft',app.escape(d.id),'quiet')}</div></div>`;
      }).join('') || empty('暂无草稿。')}</details>`;
  }

  function calendarRecords(state, type, department, teacher, activityType) {
    return state.records.filter(record => !record.voidedAt && record.type === type && mayRead(currentApp.actor(), record)
      && (!department || record.deptId === department) && (!teacher || RoundStore.teacherIds(record).includes(teacher))
      && (!activityType || record.activityTypeId === activityType));
  }

  function recordsSection(title, state, records, { showDate = true } = {}) {
    const ordered = [...records].sort((first, second) => second.date.localeCompare(first.date) || second.submittedAt.localeCompare(first.submittedAt));
    return `<div class="card-head calendar-record-heading">
      <h2>${title}</h2><span class="record-hint">${ordered.length + ' 条'}</span></div>
      ${ordered.length ? `<div class="record-cards">${ordered.map(record => recordCard(record, state, { showDate })).join('')}</div>`
        : empty('暂无符合条件的有效记录。')}`;
  }

  function kpi(label, value, color) {
    return `<div class="kpi ${color}"><strong>${value}</strong><span>${label}</span></div>`;
  }

  function legend(statuses, completionLabel) {
    const app = currentApp;
    return `<div class="calendar-legend" data-count="${statuses.length}">${statuses.map(status =>
      `<span><i class="status-dot ${status}"></i>${app.escape(status==='done' && completionLabel ? completionLabel : app.statusLabel(status))}</span>`).join('')}</div>`;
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
    return calendarHead(`${shortDate(date)} ${title}`, headBack('day-back', date, showWeek ? '返回周历' : '返回月历'));
  }


  function isComplete(status) { return status === 'done' || status === 'late'; }
  function isPendingReport(status) { return status === 'due' || status === 'grace'; }

  function scheduledDay(view, params, state, date, tasks, records, unscheduled) {
    const bedside = view === 'bedside';
    const filters = {
      all: ['全部', () => true],
      completed: [currentApp.statusLabel('done'), isComplete],
      unfinished: [currentApp.statusLabel('overdue'), status => status==='overdue'],
      pending: [currentApp.statusLabel('pending'), status => RoundStore.displayStatus(status)==='pending'],
      expired: [currentApp.statusLabel('expired'), status => status==='expired']
    };
    const selectedStatus = Object.hasOwn(filters, params.status) ? params.status : 'all';
    const visibleTasks = tasks.filter(task => filters[selectedStatus][1](taskStatus(task, state)));
    const taskRows = visibleTasks.map(task => ({ task, records: taskRecords(task, records) }));
    const attached = new Set(taskRows.flatMap(row => row.records.map(record => record.id)));
    const sameDay = records.filter(record => record.date === date && !attached.has(record.id) && (selectedStatus==='all' || isComplete(record.completion)));
    const tabs = Object.entries(filters).map(([key, [title]]) =>
      `<button type="button" data-action="day-status" data-value="${key}" aria-pressed="${key === selectedStatus}">${title}</button>`).join('');
    const showRecords = selectedStatus === 'all' || selectedStatus === 'completed';
    const emptyMessage = '当天没有' + filters[selectedStatus][0] + '的计划任务。';
    return `<div class="calendar-page">${dayHeading(view, date, view === 'bedside' && params.calendar === 'week')}
      ${!bedside && params.teacherId ? '<p class="calendar-period-note">教师筛选仅影响上报记录；任务仍显示所选科室的排班。</p>' : ''}
      <div class="day-status${bedside ? ' bedside-day-status' : ''}" role="group" aria-label="按任务状态筛选">${tabs}</div>
      ${taskRows.length ? `<section class="card">${view === 'bedside' ? '<div class="card-head"><h2>科室任务</h2></div>' : ''}
      <div class="task-list">${taskRows.map(row => taskRow(row.task, state, false, row.records)).join('')}</div></section>` : ''}
      ${showRecords && (sameDay.length || !taskRows.length) ? `<section class="card">${recordsSection('当天记录', state, sameDay, { showDate: false })}</section>` : ''}
      ${!showRecords && !visibleTasks.length ? empty(emptyMessage) : ''}
      ${selectedStatus === 'all' && !tasks.some(t=>canReportTask(t,state)) ? unscheduled : ''}</div>`;
  }

  function scheduled(view, params) {
    const app = currentApp;
    const today = app.today();
    const selected = selectedDate(params, today);
    const weekly = view === 'bedside';
    const showWeek = weekly && params.calendar === 'week';
    const start = showWeek ? weekStart(selected) : monthStart(selected);
    const end = showWeek ? addDays(start, 6) : monthEnd(selected);
    app.store.ensureTasks(start, end);
    const state = app.state();
    const department = state.departments.find(item => item.id === params.deptId)?.id || '';
    const teachers = weekly ? undefined : RoundStore.recordTeacherOptions(state, department);
    const teacher = teachers?.find(item => item.id === params.teacherId)?.id;
    const tasks = state.tasks.filter(task => task.type === view && !task.weeklyTarget && task.active !== false && !task.cancelledAt
      && (!department || task.deptId === department));
    const records = calendarRecords(state, view, department, teacher);
    const unscheduled = '';
    if (params.day === '1') {
      const selectedTasks = tasks.filter(task => taskOnDate(task, selected));
      return scheduledDay(view, params, state, selected, selectedTasks, records, unscheduled);
    }
    const visibleTasks = tasks.filter(task => RoundStore.belongsToRange(task, start, end));
    const scopedTasks = visibleTasks.filter(task => {
      const attributedDate = RoundStore.taskStatisticsDate(task);
      return attributedDate >= start && attributedDate <= end;
    });
    const carriedTasks = visibleTasks.filter(task => RoundStore.taskStatisticsDate(task) < start);
    const carryLabel = !showWeek && carriedTasks.every(t => RoundStore.taskStatisticsDate(t) >= shiftMonth(start,-1))
      ? '上月延续' : '跨期任务';
    const countTasks = visibleTasks.filter(RoundStore.isCountTask);
    const scopedRecords = records.filter(record => record.date >= start && record.date <= end);
    const statuses = scopedTasks.map(task => taskStatus(task, state));
    const completed = statuses.filter(isComplete).length;
    const unreported = statuses.filter(isPendingReport).length;
    const notStarted = statuses.filter(status => status==='waiting').length;
    const expired = statuses.filter(status => status === 'expired').length;
    const overdue = statuses.filter(status => status === 'overdue').length;
    const period = showWeek ? '所选周' : '所选月';
    const teachingMetrics = `<div class="kpi-grid scheduled-kpis">
      ${kpi('总共应查', scopedTasks.length, 'blue')}
      ${kpi(app.statusLabel('done'), completed, 'green')}
      ${kpi(app.statusLabel('overdue'), overdue, 'red')}
      ${kpi(app.statusLabel('pending'), notStarted + unreported, 'gray')}
      ${kpi(app.statusLabel('expired'), expired,'amber')}
      </div>`;
    const started=scopedTasks.length-notStarted;
    const rate=started ? Math.round(completed/started*100)+'%' : '—';
    const overview=weekly ? prototypeOverview(view,prototypeFilters(state,department,{view,selected,showWeek}),[
      ['应完成',scopedTasks.length,'blue'],
      [app.statusLabel('done'),completed,'green'],
      [app.statusLabel('overdue'),overdue,'red'],
      ['完成率',rate,'gray']
    ],`<p class="prototype-period-hint">${icon('chart',16)} 床头带教按日历排班，次日结束前提交算正常完成。</p>`)
      : calendarHead(app.escape(app.label(view)),headBack('navigate','home','返回工作台'),button('数据统计','stats',view,'quiet'))
        + teachingFilters(state,department,teachers,teacher,selected)
        + '<p class="calendar-period-note">科室合计 · 教师筛选仅影响上报记录，不影响排班和考核。</p>'
        + teachingMetrics;
    const waitingNote=notStarted+unreported
      ? `${app.statusLabel('pending')}的场次中，${notStarted} 场尚未到排班日，${unreported} 场可上报。` : '';
    const secondaryCounts=weekly
      ? `<div class="bedside-status-note">
          <span><i class="status-dot pending"></i>${app.statusLabel('pending')} ${notStarted+unreported} 场</span>
          <span><i class="status-dot expired"></i>${app.statusLabel('expired')} ${expired} 场</span>
          <small>完成率按已到排班日的场次计算</small></div>`
      : waitingNote ? `<p class="calendar-period-note">${waitingNote}</p>` : '';
    const markers=legend(RoundStore.taskStatuses);
    return `<div class="calendar-page${weekly?' prototype-activity':''}">${overview}
      ${secondaryCounts}
      ${draftBox(state,view)}
      ${!weekly && teacher ? '<p class="calendar-period-note">教师筛选只影响记录，排班按科室统计</p>' : ''}
      ${carriedTasks.length ? `<p class="calendar-period-note">${carryLabel} ${carriedTasks.length} 项，已计入开始日期所在期。</p>` : ''}
      <section class="card calendar-card">
        ${weekly ? `<div class="calendar-view-picker day-status" role="group" aria-label="日历视图">
          <button type="button" data-action="calendar-view" data-value="month" aria-pressed="${!showWeek}">月历</button>
          <button type="button" data-action="calendar-view" data-value="week" aria-pressed="${showWeek}">周历</button>
        </div>` : ''}
        ${calendar(selected, today, state, scopedRecords, visibleTasks, showWeek)}
        ${weekly ? calendarFooter(view,markers) : markers}</section>
      ${weekly ? `<section class="card" data-bedside-tasks><div class="card-head"><h2>${period}科室任务</h2></div><div class="task-list">
        ${scopedTasks.map(task => taskRow(task, state, true)).join('')}
        ${carriedTasks.length ? '<h3>' + carryLabel + '</h3>' + carriedTasks.map(task => taskRow(task, state, true)).join('') : ''}
        ${visibleTasks.length ? '' : empty(period + '暂无带教任务。')}
        </div></section>` : `<div class="calendar-overview-actions">${button(`查看${shortDate(selected)}任务`, 'date', selected)}</div>`}
      ${!weekly && countTasks.length ? '<section class="card"><h2>查房次数目标</h2><div class="task-list">'
        + countTasks.map(task => taskRow(task, state, true)).join('') + '</div></section>' : ''}
      ${unscheduled}
      <section class="card history-card">${recordsSection(weekly ? period + '带教记录' : '近期查房记录', state, scopedRecords)}</section></div>`;
  }

  function historyRange(params, date, todayOnly) {
    const from = dateValue(params.from, todayOnly ? date : monthStart(date));
    const to = dateValue(params.to, todayOnly ? date : monthEnd(date));
    return { from, to: to < from ? from : to };
  }

  function defaultsToToday(view, params, date, today) {
    return view === 'non-teaching' && date === today && !params.from && !params.to;
  }

  function history(view, params, state) {
    const app = currentApp;
    const actor = app.actor();
    const today = app.today();
    const selected = selectedDate(params, today);
    const isOther = view === 'other';
    if (!app.remote) {
      app.store.ensureTasks(monthStart(selected), monthEnd(selected));
      state = app.state();
    }
    const department = state.departments.find(item => item.id === params.deptId)?.id;
    const activityType = isOther ? state.activityTypes.find(item => item.id === params.activityTypeId)?.id : undefined;
    const records = calendarRecords(state, view, department, undefined, activityType);
    const newLabel = isOther ? '新建教学活动记录' : '新建查房记录';
    const canReport = actor?.canSubmit !== false && ['staff', 'admin'].includes(actor?.role) && (actor.role==='admin' || actor.deptId || actor.deptIds?.length);
    if (params.day === '1') {
      const standalone = records.filter(record => record.date === selected);
      return `<div class="calendar-page">${dayHeading(view, selected)}
        ${canReport && selected <= today ? `<div class="calendar-primary">${button(icon('plus', 16) + newLabel, 'day-report', selected, 'primary')}</div>` : ''}
        <section class="card history-card">${recordsSection('当天记录', state, standalone, { showDate: false })}</section></div>`;
    }
    const todayOnly = defaultsToToday(view, params, selected, today);
    const { from, to } = historyRange(params, selected, todayOnly);
    const start = monthStart(selected), end = monthEnd(selected);
    const monthly = records.filter(record => record.date >= start && record.date <= end);
    const submittedToday=monthly.filter(record=>{
      const timestamp=Date.parse(record.submittedAt);
      return Number.isFinite(timestamp) && RoundStore.today(timestamp)===today;
    }).length;
    const departments=new Set(monthly.map(record=>record.deptId)).size;
    const metrics=isOther ? [['本月活动',monthly.length,'blue'],['今日提交',submittedToday,'green'],['参与科室',departments,'gray']]
      : [['今日提交',submittedToday,'blue'],['本月累计',monthly.length,'green'],['参与科室',departments,'gray']];
    return `<div class="calendar-page prototype-activity">
      ${prototypeOverview(view,prototypeFilters(state,department,{view,selected,activityType}),metrics)}
      ${canReport ? `<div class="calendar-primary prototype-primary">${button('<span aria-hidden="true">📝</span> '+newLabel,'new-report',view,'primary')}</div>` : ''}
      ${draftBox(state,view)}
      <section class="card calendar-card">${calendar(selected, today, state, monthly, [], false, '已上报')}
        ${calendarFooter(view,legend(['done'],'已上报'))}</section>
      <section class="card history-card">
        <div class="card-head calendar-record-heading"><h2>${isOther?'教学活动记录':todayOnly?'今日查房记录':'上报记录'}</h2></div>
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

  const auditLabels = {
    'directory.sync': '同步钉钉通讯录',
    'rule.create': '新增排班', 'rule.update': '修改排班', 'rule.disable': '停用排班',
    'temporary-task.create': '发布临时任务', 'temporary-task.update': '修改临时任务', 'temporary-task.cancel': '撤销临时任务',
    'department.create': '新增科室', 'department.update': '修改科室',
    'teacher.create': '新增教师', 'teacher.update': '修改教师',
    'activity-type.create': '新增活动类型', 'activity-type.update': '修改活动类型',
    'activity-plan.create': '新增活动目标', 'activity-plan.update': '修改活动目标', 'activity-plan.disable': '停用活动目标',
    'application.create': '修改应用配置', 'application.update': '修改应用配置',
    'user.create': '新增账号', 'user.update': '修改账号',
    'record.submit': '提交记录', 'record.update': '更正记录', 'record.void': '撤销记录',
    'record.authorize-late': '授权补报', 'memo.save': '保存纪要', 'memo.confirm': '确认纪要',
    'backup.create': '创建备份', 'backup.restore': '恢复备份', 'backup.delete': '删除备份',
    'reminder.create': '新增提醒规则', 'reminder.update': '修改提醒规则', 'reminder.disable': '停用提醒规则',
    'reminder.check': '自动检查提醒',
    'integration.dingtalk.bind': '绑定钉钉账号', 'integration.dingtalk.unbind': '解绑钉钉账号'
  };

  // 日志里只展示人能看懂的对象名，不再暴露内部 id。
  function auditTarget(event, state) {
    const id = event.entityId || event.targetId;
    const find = (items, map) => {
      const item = (items || []).find(row => row.id === id);
      return item ? map(item) : '';
    };
    switch (event.entityType) {
      case 'department': return find(state.departments, item => item.name);
      case 'teacher': return find(state.teachers, item => item.name);
      case 'activity-type': return find(state.activityTypes, item => item.name);
      case 'user': return find(state.users, item => item.name);
      case 'temporary-task': return find(state.tasks, item => item.title);
      case 'rule': return find(state.rules, item => nameOf(state.departments, item.deptId) + ' · ' +
        (RoundStore.isCountTask(item) ? '周' + weekdays[item.weekday] : RoundStore.recurrenceLabel([item])));
      case 'activity-plan': return find(state.activityPlans, item =>
        nameOf(state.departments, item.deptId) + ' · ' + ((item.type || 'other') === 'other'
          ? nameOf(state.activityTypes, item.activityTypeId) : currentApp.escape(currentApp.label(item.type))));
      default: return '';
    }
  }

  function auditSection(state) {
    const app = currentApp;
    if (!app.remote) return '';
    const events = state.auditLogs || [];
    return `<section class="card record-section"><div class="card-head"><h2>操作日志</h2><span class="pill gray">最近100条</span></div>
      ${events.length ? `<ol class="audit-list">${events.map(event => {
        const name = auditTarget(event, state);
        const target = event.entityType === 'record'
          ? `<button class="flow-inline audit-target" type="button" data-action="record" data-value="${app.escape(event.entityId || event.targetId)}">查看记录</button>`
          : (name ? `<span class="audit-target">${app.escape(name)}</span>` : '');
        return `<li><div class="task-heading"><strong>${app.escape(auditLabels[event.action] || '其他操作')}</strong><span class="muted">${app.escape(when(event.at || event.createdAt))}</span></div>
        <p>${app.escape(event.actorName || state.users.find(user => user.id === event.actorId)?.name || event.actorId)}${target ? ' · ' + target : ''}</p>
        ${event.reason ? `<p class="muted">原因 ${app.escape(event.reason)}</p>` : ''}</li>`;
      }).join('')}</ol>` : empty('暂无操作日志。')}
    </section>`;
  }


  const settingsTabs = [
    ['schedule', '排班'], ['basics', '科室与人员'], ['system', '业务设置']
  ];
  const settingsPanels = {
    basics: [['departments', '科室'], ['people','人员名册'],['admins','应用管理员']],
    system: [['activity','活动类型'],['upload','上传设置'],['reminders','任务提醒']]
  };
  // 兼容旧版教师、账号和活动类型入口。
  function settingsSection(params) {
    if (params.edit || params.editTask || params.goalId || params.ruleType || params.create === '1'
      || ['temporary', 'goals'].includes(params.section) || params.adminSection === 'temporaryTasks') return 'schedule';
    if (params.userEdit || params.teacher || ['people','teachers','accounts','departments'].includes(params.panel)
      || ['teachers','departments'].includes(params.section) || ['teachers','departments'].includes(params.adminSection)) return 'basics';
    if (params.section==='activity' || params.panel==='activity' || ['activityTypes','applications'].includes(params.adminSection)) return 'system';
    return settingsTabs.some(([key]) => key === params.section) ? params.section : 'schedule';
  }

  function settingsPanel(section, params) {
    if (section==='basics' && params.panel==='admins')return 'admins';
    if (section==='basics') return params.userEdit || params.teacher || params.section==='teachers' || params.adminSection==='teachers'
      || ['people','teachers','accounts'].includes(params.panel) ? 'people' : 'departments';
    if (section==='system') return ['apps','data','reminders','upload'].includes(params.panel) ? params.panel
      : params.adminSection==='applications' ? 'apps' : 'activity';
  }

  function settings(state, params) {
    const app = currentApp;
    const section = settingsSection(params);
    const group = section;
    const panel = settingsPanel(section, params);
    const panels = ['data','apps'].includes(panel) ? undefined : settingsPanels[group];
    if (app.actor()?.role !== 'admin') {
      const message = app.remote ? '管理设置需要教务管理员权限。' : '管理设置需要教务管理员权限。可从顶部切换演示身份。';
      return `${pageHead('管理设置', '')}<section class="card">${empty(message)}</section>`;
    }
    let content;
    if(section==='schedule') {
      content='<div data-plan></div>';
    } else if (panel === 'upload' || panel === 'people' || panel==='admins') {
      content = '<div data-catalog></div>';
    } else if (panel === 'apps') {
      content = app.remote ? '<div data-admin-extension></div>' : applicationPreview(state);
    } else if (panel === 'reminders') {
      content = app.remote ? '<div data-reminder-extension></div>'
        : '<section class="card"><p class="muted">连接共享服务后可配置任务提醒。</p></section>';
    } else if (panel === 'data') {
      content = `<div class="stack">${app.remote ? '<div data-backup-extension></div>'
        : '<section class="card"><p class="muted">连接共享服务后可创建与恢复备份。</p></section>'}${auditSection(state)}</div>`;
    } else {
      if (app.remote) {
        content = '<div data-admin-extension></div>';
      } else if (panel === 'activity') {
        content = `<section class="card activity-config">
        <div class="activity-types">${state.activityTypes.map(item => `<span class="pill violet">${app.escape(item.name)}</span>`).join('')}</div>
        <form data-form="activity" class="type-form">
          <label class="field"><span>新活动类型</span><input name="name" placeholder="输入类型名称" maxlength="36" required></label>
          <button class="btn primary" type="submit">添加类型</button>
        </form>
      </section>`;
      } else {
        const items = state.departments;
        content = `<section class="card"><div class="plan-head"><strong>共 ${items.length} 个科室</strong><div data-local-sync></div></div>${items.map(item => `<div class="admin-item"><div class="admin-item-main">
          <strong>${app.escape(item.name)}</strong>
          </div>${button('查看名册 ›','view-people',app.escape(item.id),'quiet')}</div>`).join('') || empty('暂无资料。')}</section>`;
      }
    }
    return `<div class="settings-view">
      <header class="settings-heading">
        <button type="button" class="back-link" aria-label="返回工作台" data-action="navigate" data-value="home">${icon('left', 20)}</button>
        <h1>管理设置</h1>
      </header>
      <nav class="settings-tabs" aria-label="管理设置分类">${settingsTabs.map(([key, label]) =>
        `<button type="button" data-action="settings-tab" data-value="${key}"${group === key ? ' aria-current="page"' : ''}>${label}</button>`
      ).join('')}</nav>
      ${panels ? `<nav class="settings-panels" aria-label="管理设置子分类">${panels.map(([key, label]) =>
        `<button type="button" data-action="settings-panel" data-value="${key}"${panel === key ? ' aria-current="page"' : ''}>${label}</button>`
      ).join('')}</nav>` : ''}
      <div class="settings-content" data-settings-section="${section}"${panel ? ` data-settings-panel="${panel}"` : ''}>${content}</div>
    </div>`;
  }

  function applicationPreview(state) {
    const app = currentApp;
    return `<section class="card"><div class="card-head"><h2>应用开关</h2><span class="pill gray">${(state.applications || []).length || 4} 个应用</span></div>
      ${(state.applications || []).map(item => `<div class="admin-item"><div class="admin-item-main">
        <div class="admin-item-title"><strong>${app.escape(item.name)}</strong>
        <span class="pill ${item.enabled === false ? 'gray' : 'green'}">${item.enabled === false ? '已关闭' : '已开启'}</span></div></div></div>`).join('')
    || empty('连接共享服务后可配置应用开关。')}</section>`;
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
    const activePanel = view === 'settings' ? settingsPanel(section, params) : undefined;
    // 保存后回到当前一级分区与二级面板，避免新增活动类型后跳回科室面板。
    const returnToSettings = () => app.go('settings', { section, ...(activePanel ? { panel: activePanel } : {}) });

    async function save(control, operation, message, next = returnToSettings, onError) {
      if (writing) return;
      writing = true;
      if (control) control.disabled = true;
      try {
        const result = await operation();
        if (!app.isCurrent()) return;
        app.toast(typeof message === 'function' ? message(result) : message);
        next(result);
      } catch (error) {
        if (app.isCurrent() && !app.handleError(error)) (onError || app.toast)(error.message);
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
        'resume-draft': () => {
          const d = (app.state().drafts||[]).find(d=>d.id===value && d.userId===app.actor().id);
          if(d && !draftIsCancelled(d,app.state())) app.go('report',{type:d.type,deptId:d.deptId,date:d.date,taskId:d.taskId,draftId:d.id,unscheduled:d.unscheduled?'1':''});
        },
        'delete-draft': async () => {
          const d=(app.state().drafts||[]).find(d=>d.id===value && d.userId===app.actor().id);
          if(!d || !window.confirm('删除这份草稿和其中的材料？')) return;
          try {
            await app.store.deleteDraft(d);
            if(!app.remote) await RoundMedia.discard(d.attachments);
            app.go(view,params);
          } catch(e){app.toast(e.message);}
        },
        'day-report': () => app.go('report', { type: view, date: value, ...returnContext }),
        'task-report': () => {
          const item = task();
          if (!item) return;
          const selected = params.day === '1' && dateValue(params.date, null);
          const withinPeriod = selected && selected >= item.startDate && selected <= item.endDate && selected <= app.today();
          app.go('report', {
            type: item.type,
            taskId: item.id,
            date: RoundStore.isCountTask(item) ? (withinPeriod ? selected : app.today()) : item.date,
            ...returnContext
          });
        },
        'open-task': () => { const item=task(); if(item) app.go('task',{id:item.id}); },

        'settings-tab': () => app.go('settings', { section: value }),
        'settings-panel': () => app.go('settings', { section, panel: value }),
        'view-people': () => app.go('settings',{section:'basics',panel:'people',deptId:value}),

        'back-to-schedule': () => app.go('settings',{section:'schedule',date:params.date,
          deptId:params.deptId,taskType:params.taskType,status:params.status})
      };
      actions[el.dataset.action]?.();
    };
    host.onchange = (event) => {
      const key = event.target.dataset.filter;
      if (key) {
        const next = { ...params, [key]: event.target.value, ...(key === 'deptId' ? { teacherId: '' } : {}) };
        app.go(view, next);
      }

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
      if (kind === 'activity') {
        save(control, () => app.store.saveActivityType(String(data.get('name')).trim()), '活动类型已添加');
      }
    };

  }

  let currentApp;
  function render(view, host, params = {}, app) {
    currentApp = app;
    const state = app.state();
    const content = {
      home: () => home(state),
      task: () => {
        const item = state.tasks.find(task => task.id === params.id && (app.actor()?.role === 'admin' || allowedDepartment(app.actor(), task.deptId)));
        return calendarHead('任务详情', params.fromSchedule === '1' && app.actor()?.role === 'admin'
          ? headBack('back-to-schedule', '', '返回排班') : headBack('navigate', 'home', '返回工作台')) + (item
          ? '<section class="card">' + taskRow(item, state, true) + '</section>' : empty('任务不存在或当前账号无权查看。'));
      },
      teaching: () => scheduled(view, params),
      bedside: () => scheduled(view, params),
      'non-teaching': () => history(view, params, state),
      other: () => history(view, params, state),
      settings: () => settings(state, params)
    };
    host.innerHTML = content[view]();
    attach(view, host, params, app);
    if (host.querySelector('[data-local-sync]')) RoundPlanning.directoryButton(host.querySelector('[data-local-sync]'),app);
    if (host.querySelector('[data-plan]')) RoundPlanning.manage(host.querySelector('[data-plan]'),app,params);
    if (host.querySelector('[data-catalog]')) RoundPlanning.catalog(host.querySelector('[data-catalog]'),app,{...params,panel:settingsPanel(settingsSection(params),params)});
    const releases = [];
    const adminHost = host.querySelector('[data-admin-extension]');
    if (adminHost && window.RoundAdmin) {
      // 把解析后的二级面板一起交给扩展，未显式带 panel 的链接也能落到正确区块。
      const adminGroup = settingsSection(params);
      releases.push(RoundAdmin.render(adminHost, adminGroup,
        { ...params, panel: settingsPanel(adminGroup, params) }, app));
    }
    const reminderHost = host.querySelector('[data-reminder-extension]');
    if (reminderHost && window.RoundReminders) releases.push(RoundReminders.render(reminderHost, params, app));
    const backupHost = host.querySelector('[data-backup-extension]');
    if (backupHost && window.RoundBackup) releases.push(RoundBackup.render(backupHost, params, app));
    const historyHost = host.querySelector('[data-history-list]');
    if (historyHost) {
      const today = app.today();
      const selected = selectedDate(params, today);
      const query = { type: view, ...historyRange(params, selected, defaultsToToday(view, params, selected, today)),
        deptId: state.departments.find(item => item.id === params.deptId)?.id,
        activityTypeId: view === 'other' ? state.activityTypes.find(item => item.id === params.activityTypeId)?.id : undefined };
      const records = calendarRecords(state, view, query.deptId, undefined, query.activityTypeId)
        .filter(item => item.date >= query.from && item.date <= query.to)
        .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
      releases.push(RoundLists.render(historyHost, { app, query, records, row: record => recordCard(record, state),
        onRecord: id => app.go('record', { id, ...calendarContext(view, params, app.today()) }) }));
    }
    return () => releases.forEach(release => release?.());
  }

  window.RoundPages = { render };
}());
