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

  function shortDate(date) {
    return `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日`;
  }

  function weekNumber(date) {
    const target = new Date(date + 'T12:00:00Z');
    const day = target.getUTCDay() || 7;
    target.setUTCDate(target.getUTCDate() + 4 - day);
    const yearStart = new Date(Date.UTC(target.getUTCFullYear(), 0, 1));
    return Math.ceil((((target - yearStart) / 86400000) + 1) / 7);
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
      ? (record.taskId ? taskPill(record.completion) : '<span class="pill blue">非教学日完成</span>')
      : record.unscheduled ? '<span class="pill amber">非查房日完成</span>'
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

  function recordCard(record, state, showDate = true) {
    const app = currentApp;
    const actor = app.actor();
    const ownDept = actor && (actor.deptId === record.deptId || actor.deptIds?.includes(record.deptId));
    const type = state.activityTypes.find(item => item.id === record.activityTypeId);
    const tags = [
      ownDept ? '<span class="pill blue own-dept">我的科室</span>' : '',
      record.type === 'non-teaching' ? '<span class="pill blue">非教学日</span>' : '',
      record.unscheduled ? '<span class="pill amber">非查房日</span>' : '',
      type ? `<span class="pill violet">${app.escape(type.name)}</span>` : ''
    ].filter(Boolean).join('');
    const excerpts = RoundLists.recordExcerpts(record);
    return `<button type="button" class="record-card" data-action="record" data-value="${app.escape(record.id)}">
      <span class="rc-head"><span class="rc-dept">${nameOf(state.departments, record.deptId)}${tags}</span></span>
      <span class="rc-info">
        <span class="ri-label">带教教师</span><span class="ri-value">${app.escape(RoundStore.recordTeacherName(state, record) || '未填写')}</span>
        ${showDate ? `<span class="ri-label">查房日期</span><span class="ri-value">${app.escape(record.date)}</span>` : ''}
        <span class="ri-label">上报人</span><span class="ri-value">${record.reporterName ? app.escape(record.reporterName) : nameOf(state.users, record.userId, '未知')}</span>
      </span>
      <span class="rc-topic">主题：${app.escape(record.topic || '未填写')}</span>
      ${excerpts.map(([label, text]) => `<span class="rc-ai"><span class="ai-label">${app.escape(label)}</span><span class="ai-text">${app.escape(text.slice(0, 160))}</span></span>`).join('')}
    </button>`;
  }

  function taskRecords(task, records) {
    return records.filter(record => !record.voidedAt && (record.taskId === task.id ||
      (task.type === 'bedside' && record.type === task.type && record.deptId === task.deptId &&
        record.date >= task.week && record.date <= addDays(task.week, 6))));
  }

  function canReportTask(task, state) {
    const app = currentApp;
    const status = taskStatus(task, state);
    const actor = app.actor();
    return (actor?.role === 'admin' || (actor?.role === 'staff' && allowedDepartment(actor, task.deptId))) && (
      ['due', 'grace'].includes(status)
      || (status === 'overdue' && (RoundStore.directReportTypes.includes(task.type) || (task.type === 'teaching' && lateGrant(task, state))))
      || (task.type === 'bedside' && status === 'done' && task.week === weekStart(app.today()))
    );
  }

  function taskRow(task, state, showDate = false, records = taskRecords(task, state.records)) {
    const app = currentApp;
    const actor = app.actor();
    const status = taskStatus(task, state);
    const grant = task.type === 'teaching' && status === 'overdue' ? lateGrant(task, state) : undefined;
    const visibleRecords = records.filter(record => mayRead(actor, record));
    const otherDays = task.type === 'bedside' ? visibleRecords.filter(record => record.date !== task.date) : [];
    const sameDay = otherDays.length ? visibleRecords.filter(record => record.date === task.date) : visibleRecords;
    const activity = task.type === 'other' ? nameOf(state.activityTypes, task.activityTypeId, '其他教学活动') : '';
    const department = nameOf(state.departments, task.deptId);
    const subtitle = [task.title ? department : '', activity || (showDate ? app.escape(app.label(task.type)) : '计划日期'),
      app.escape(app.fmtDate(task.date))].filter(Boolean).join(' · ');
    return `<article class="task-list-row">
      <div class="task-row-main"><div class="task-heading"><strong>${task.title ? app.escape(task.title) : department}</strong>
      ${taskPill(status)}</div>
      <span class="muted">${subtitle}</span></div>
      ${canReportTask(task, state) ? button(status === 'done' ? '新增带教记录' : (status === 'overdue' ? '补报' : '去上报'), 'task-report', app.escape(task.id), 'primary') : ''}
      ${task.note ? `<p class="task-note muted">${app.escape(task.note)}</p>` : ''}
      ${grant ? `<p class="task-grant">已授权补报，有效至 ${app.escape(when(grant.expiresAt))}。原因 ${app.escape(grant.reason)}</p>` : ''}
      ${task.type === 'teaching' && status === 'overdue' && actor?.role === 'admin' && app.remote && !grant ? `<form data-form="late" data-task-id="${app.escape(task.id)}" class="inline-reason-form">
        <label class="field"><span>补报授权原因</span><input name="reason" maxlength="500" required placeholder="填写原因，授权后48小时内可补报"></label>
        <button type="submit" class="btn secondary">授权补报</button></form>` : ''}
      ${visibleRecords.length ? `<div class="task-record-links">${sameDay.map(record => recordRow(record, state, showDate)).join('')}
        ${otherDays.length ? `<p class="muted">本周其他日期的完成记录</p>${otherDays.map(record => recordRow(record, state)).join('')}` : ''}</div>` : ''}
    </article>`;
  }

  function home(state) {
    const app = currentApp;
    const today = app.today();
    const yesterday = addDays(today, -1);
    app.store.ensureTasks(yesterday < weekStart(today) ? yesterday : weekStart(today), addDays(today, 7));
    state = app.state();
    const actor = app.actor();
    const scoped = state.tasks.filter(task => task.active !== false && !task.cancelledAt &&
      (actor?.role === 'admin' || allowedDepartment(actor, task.deptId)) &&
      (task.source === 'temporary' || (task.date >= addDays(today, -1) && task.date <= addDays(today, 7)) ||
        (task.type === 'bedside' && task.week === weekStart(today)) || lateGrant(task, state)));
    const pending = scoped.filter(task => ['due', 'grace'].includes(taskStatus(task, state)) ||
      (taskStatus(task, state) === 'overdue' && (RoundStore.directReportTypes.includes(task.type) || lateGrant(task, state))));
    const upcoming = scoped.filter(task => taskStatus(task, state) === 'waiting');
    const byDate = (first, second) => first.date.localeCompare(second.date);
    const notices = [...pending.sort(byDate), ...upcoming.sort(byDate)];
    const noticeRow = task => `<button type="button" class="record-link" data-action="open-task" data-value="${app.escape(task.id)}">
      <span class="record-link-body"><strong>${task.title ? app.escape(task.title) : `${nameOf(state.departments, task.deptId)} · ${app.escape(app.label(task.type))}`}</strong>
      <span class="record-link-detail">${task.title ? `${nameOf(state.departments, task.deptId)} · ${task.source === 'recurring' ? '周期任务' : '单次派发'} · ` : ''}${app.escape(app.fmtDate(task.date))}</span></span>
      ${taskPill(taskStatus(task, state))}${icon('right', 16)}
    </button>`;
    const scope = actor?.role === 'admin' ? '全院数据与排班管理' : `${nameOf(state.departments, actor?.deptId)}上报与记录`;
    return `<div class="home-layout">
      <section class="workbench-hero">
        <h1>XX医院</h1>
        <p>教学查房管理分组 · ${scope}</p>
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
        <div class="card-head"><h2>${icon('bell', 20)} ${app.remote ? '任务提醒' : '任务提醒预览'}</h2><span class="pill blue">待处理 ${notices.length} 项</span></div>
        ${notices.length ? `<div class="notice-list">${notices.slice(0, 5).map(noticeRow).join('')}</div>` : empty('暂无待处理任务。')}
        ${notices.length > 5 ? `<details class="calendar-range"><summary>查看剩余 ${notices.length - 5} 项任务</summary>
          <div class="notice-list">${notices.slice(5).map(noticeRow).join('')}</div></details>` : ''}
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
      <span class="filter-label">查询月份</span>
      <span class="month-steps">
        <button type="button" class="icon-btn" aria-label="上一月" data-action="period" data-value="${shiftMonth(start, -1)}">${icon('left', 18)}</button>
        <button type="button" class="month-picker-trigger" data-action="month-open" aria-haspopup="dialog">${start.slice(0, 4)}-${start.slice(5, 7)}</button>
        <button type="button" class="icon-btn" aria-label="下一月" data-action="period" data-value="${shiftMonth(start, 1)}">${icon('right', 18)}</button>
      </span>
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
      <span class="filter-label">查询周</span>
      <span class="month-steps">
        <button type="button" class="icon-btn" aria-label="上一周" data-action="period" data-value="${addDays(selected, -7)}">${icon('left', 18)}</button>
        <strong class="month-picker-trigger">${shortDate(start)} – ${shortDate(end)}</strong>
        <button type="button" class="icon-btn" aria-label="下一周" data-action="period" data-value="${addDays(selected, 7)}">${icon('right', 18)}</button>
      </span>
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

  function headBack(action, value, label) {
    return `<button type="button" class="head-back" data-action="${action}" data-value="${value}" aria-label="${label}">${icon('left', 20)}</button>`;
  }

  function calendarFilters(state, deptId, choices = {}) {
    const labels = choices.labels || {};
    const department = `<label><span>${labels.dept || '科室'}</span><select data-filter="deptId" aria-label="筛选科室">${optionList(state.departments, deptId, '全部科室')}</select></label>`;
    const typeFilter = `<label><span>活动类型</span><select data-filter="activityTypeId" aria-label="筛选活动类型">${optionList(state.activityTypes, choices.activityType, '全部类型')}</select></label>`;
    return `<section class="card calendar-filters">
      ${choices.showTypes ? typeFilter : ''}${department}
      ${choices.teachers ? `<label><span>${labels.teacher || '记录教师'}</span><select data-filter="teacherId" aria-label="筛选记录教师">${optionList(choices.teachers, choices.teacher, '全部教师')}</select></label>` : ''}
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
      <h2>${title}</h2><span class="record-hint">仅已完成 · 时间倒序</span></div>
      <div class="record-cards">${ordered.length ? ordered.map(record => recordCard(record, state, showDate)).join('')
        : empty('暂无符合条件的有效记录。')}</div>`;
  }

  function kpi(label, value, color) {
    return `<div class="kpi ${color}"><strong>${value}</strong><span>${label}</span></div>`;
  }

  // 图例按项数排版：4 项排成一行，6 项排成 3 列 2 行，避免第二行只落一项留下空洞。
  function legend(statuses) {
    const app = currentApp;
    return `<div class="calendar-legend" data-count="${statuses.length}">${statuses.map(status =>
      `<span><i class="status-dot ${status}"></i>${app.escape(app.statusLabel(status))}</span>`).join('')}</div>`;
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

  function unscheduledAction(state, date, today) {
    const actor = currentApp.actor();
    const ownTask = state.tasks.some(task => task.type === 'teaching' && task.deptId === actor?.deptId
      && task.date === date && task.active !== false && !task.cancelledAt);
    if (!['staff', 'admin'].includes(actor?.role) || date > today || ownTask) return '';
    return `<section class="card calendar-note"><span>当天没有本科室排班。新建记录计入查房记录数。</span>
      ${button('无排班新建', 'unscheduled-report', date, 'primary')}</section>`;
  }

  function isComplete(status) { return status === 'done' || status === 'late'; }
  function isPendingReport(status) { return status === 'due' || status === 'grace'; }

  function scheduledDay(view, params, state, date, tasks, records, unscheduled) {
    const bedside = view === 'bedside';
    const filters = {
      all: ['全部', () => true],
      completed: ['已完成', isComplete],
      ...(bedside ? { pending: ['待上报', isPendingReport] } : {}),
      unfinished: bedside
        ? ['逾期未完成', status => status === 'overdue']
        : ['未完成', status => !isComplete(status)]
    };
    const selectedStatus = Object.hasOwn(filters, params.status) ? params.status : 'all';
    const visibleTasks = tasks.filter(task => filters[selectedStatus][1](taskStatus(task, state)));
    const taskRows = visibleTasks.map(task => ({ task, records: taskRecords(task, records) }));
    const attached = new Set(taskRows.flatMap(row => row.records.map(record => record.id)));
    const sameDay = records.filter(record => record.date === date && !attached.has(record.id));
    const tabs = Object.entries(filters).map(([key, [title]]) =>
      `<button type="button" data-action="day-status" data-value="${key}" aria-pressed="${key === selectedStatus}">${title}</button>`).join('');
    const showRecords = selectedStatus === 'all' || selectedStatus === 'completed';
    const emptyMessage = selectedStatus === 'pending' ? '本周暂无待上报任务。'
      : bedside ? '本周没有逾期未完成的计划任务。' : '当天没有未完成的计划任务。';
    return `<div class="calendar-page">${dayHeading(view, date, view === 'bedside' && params.calendar === 'week')}
      <div class="day-status${bedside ? ' bedside-day-status' : ''}" role="group" aria-label="按任务状态筛选">${tabs}</div>
      ${taskRows.length ? `<section class="card">${view === 'bedside' ? '<div class="card-head"><h2>本周科室任务</h2></div>' : ''}
      <div class="task-list">${taskRows.map(row => taskRow(row.task, state, false, row.records)).join('')}</div></section>` : ''}
      ${showRecords && (sameDay.length || !taskRows.length) ? `<section class="card">${recordsSection('当天记录', state, sameDay, false)}</section>` : ''}
      ${!showRecords && !visibleTasks.length ? empty(emptyMessage) : ''}
      ${selectedStatus !== 'completed' ? unscheduled : ''}</div>`;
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
    const tasks = state.tasks.filter(task => task.type === view && task.active !== false && !task.cancelledAt
      && (!department || task.deptId === department));
    const records = calendarRecords(state, view, department, teacher);
    const goalDept = department || app.actor()?.deptId;
    const goalAllowsReport = date => date <= today && RoundStore.canReportBedsideGoal(state, goalDept, date)
      && !tasks.some(task => task.deptId === goalDept && task.week === weekStart(date));
    const goalReport = date => button('新建带教记录', 'day-report', date, 'primary');
    const unscheduled = weekly
      ? (goalAllowsReport(selected) ? `<div class="calendar-primary">${goalReport(selected)}</div>` : '')
      : unscheduledAction(state, selected, today);
    if (params.day === '1') {
      const selectedWeek = weekly ? weekStart(selected) : null;
      const selectedTasks = tasks.filter(task => weekly ? task.week === selectedWeek : task.date === selected);
      return scheduledDay(view, params, state, selected, selectedTasks, records, unscheduled);
    }
    const scopedTasks = tasks.filter(task => task.date >= start && task.date <= end);
    const scopedRecords = records.filter(record => record.date >= start && record.date <= end);
    const statuses = scopedTasks.map(task => taskStatus(task, state));
    const completed = statuses.filter(isComplete).length;
    const late = statuses.filter(status => status === 'late').length;
    const overdue = statuses.filter(status => status === 'overdue').length;
    const remaining = scopedTasks.length - completed - overdue;
    const pendingReport = statuses.filter(isPendingReport).length;
    const notStarted = statuses.filter(status => status === 'waiting').length;
    const period = showWeek ? '所选周' : '所选月';
    const rate = scopedTasks.length ? `${Math.round(completed / scopedTasks.length * 100)}%` : '—';
    const extraAction = ['staff', 'admin'].includes(app.actor()?.role) ? button('新建非教学日查房', 'new-report', 'non-teaching') : '';
    const metrics = `<div class="kpi-grid">
      ${kpi('总共应查', scopedTasks.length, 'blue')}
      ${kpi('已完成', completed, 'green')}
      ${kpi('逾期未完成', overdue, 'red')}
      ${kpi(weekly ? '完成率' : '待完成', weekly ? rate : remaining, 'slate')}
      ${weekly ? '' : kpi('其中补报', late, 'amber')}
      </div>`;
    return `<div class="calendar-page">${calendarHead(app.escape(app.label(view)), headBack('navigate', 'home', '返回工作台'),
      button('数据统计', 'stats', view, 'quiet'))}
      ${calendarFilters(state, department, { teachers, teacher, date: selected, bedside: weekly, showWeek,
        labels: weekly ? { dept: '查房科室' } : { dept: '查房科室', teacher: '查房教师' } })}
      ${weekly ? `<p class="calendar-period-note" data-bedside-period>${showWeek ? `第 ${weekNumber(start)} 周` : '所选月'}（${shortDate(start)} - ${shortDate(end)}）· 每科室每周完成一次即达标</p>` : ''}
      ${metrics}
      ${weekly && scopedTasks.length ? `<p class="calendar-period-note" data-bedside-pending>待上报 ${pendingReport} 项 · 等待开始 ${notStarted} 项</p>` : ''}
      ${!weekly && teacher ? '<p class="calendar-period-note">教师筛选只影响记录，排班按科室统计</p>' : ''}
      <section class="card calendar-card">${calendar(selected, today, state, scopedRecords, scopedTasks, showWeek)}
        ${legend(['waiting', 'due', ...(!weekly ? ['grace'] : []), 'done', ...(!weekly ? ['late'] : []), 'overdue'])}</section>
      ${weekly ? `<section class="card" data-bedside-tasks><div class="card-head"><h2>${period}科室任务</h2><span class="record-hint">按计划日期展示</span></div><div class="task-list">
        ${scopedTasks.length ? scopedTasks.map(task => taskRow(task, state, true)).join('') : empty(period + '暂无带教任务。')}
        </div></section>` : `<div class="calendar-overview-actions">${button(`查看${shortDate(selected)}任务`, 'date', selected)}${extraAction}</div>`}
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
    const tasks = state.tasks.filter(task => task.type === view && task.active !== false && !task.cancelledAt
      && (!department || task.deptId === department) && (!activityType || task.activityTypeId === activityType));
    const newLabel = isOther ? '新建教学活动记录' : '新建查房记录';
    const canReport = ['staff', 'admin'].includes(actor?.role) && (actor.deptId || actor.deptIds?.length);
    if (params.day === '1') {
      const selectedTasks = tasks.filter(task => task.date === selected);
      const taskIds = new Set(selectedTasks.map(task => task.id));
      const standalone = records.filter(record => record.date === selected && !taskIds.has(record.taskId));
      return `<div class="calendar-page">${dayHeading(view, selected)}
        ${selectedTasks.length ? `<section class="card"><div class="task-list">${selectedTasks.map(task => taskRow(task, state)).join('')}</div></section>` : ''}
        ${canReport && selected <= today ? `<div class="calendar-primary">${button(icon('plus', 16) + newLabel, 'day-report', selected, 'primary')}</div>` : ''}
        ${standalone.length || !selectedTasks.length ? `<section class="card history-card">${recordsSection('当天记录', state, standalone, false)}</section>` : ''}</div>`;
    }
    const todayOnly = defaultsToToday(view, params, selected, today);
    const { from, to } = historyRange(params, selected, todayOnly);
    const start = monthStart(selected), end = monthEnd(selected);
    const monthly = records.filter(record => record.date >= start && record.date <= end);
    const isTodayMonth = monthStart(today) === start;
    const pendingTasks = tasks.filter(task => task.date >= start && task.date <= end && !isComplete(taskStatus(task, state)))
      .sort((first, second) => first.date.localeCompare(second.date));
    return `<div class="calendar-page">${calendarHead(app.escape(app.label(view)), headBack('navigate', 'home', '返回工作台'),
      button('数据统计', 'stats', view, 'quiet'))}
      ${calendarFilters(state, department, { showTypes: isOther, activityType, date: selected,
        labels: { dept: isOther ? '科室' : '查房科室' } })}
      <div class="kpi-grid">
        ${isTodayMonth ? kpi('今日提交', monthly.filter(record => record.date === today).length, 'blue') : ''}
        ${kpi(isOther ? '本月活动' : '本月累计', monthly.length, 'green')}
        ${kpi('参与科室', new Set(monthly.map(record => record.deptId)).size, 'slate')}
      </div>
      ${canReport ? `<div class="calendar-primary">${button(icon('plus', 16) + newLabel, 'new-report', view, 'primary')}</div>` : ''}
      <section class="card calendar-card">${calendar(selected, today, state, monthly, tasks)}
        ${legend(isOther || tasks.length ? ['waiting', 'due', 'done', 'late', 'overdue'] : ['waiting', 'due', 'done', 'overdue'])}</section>
      ${pendingTasks.length ? `<section class="card"><div class="card-head"><h2>${isOther ? '本月活动待办' : '本月查房待办'}</h2><span class="record-hint">按日期顺序</span></div><div class="task-list">
        ${pendingTasks.map(task => taskRow(task, state, true)).join('')}</div></section>` : ''}
      <section class="card history-card">
        <div class="card-head calendar-record-heading"><h2>${todayOnly ? '今日提交记录' : '上报记录'}</h2><span class="record-hint">仅有效记录 · 时间倒序</span></div>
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
    if (!app.remote) return '<section class="card record-section"><h2>账号</h2><p class="muted">连接服务端后可管理实名账号、密码及启用状态。</p></section>';
    const editing = state.users.find(user => user.id === params.userEdit);
    const open = Boolean(editing);
    return `<section class="card record-section">
      <div class="card-head"><h2>账号</h2>
        <button type="button" class="btn secondary" data-action="user-new"${open ? ' hidden' : ''}>＋ 新增账号</button></div>
      <p class="muted">科室人员的账号会自动生成教师名录；停用账号不影响历史记录。</p>
      <form data-form="user" data-user-id="${app.escape(editing?.id || '')}" class="stack"${open ? '' : ' hidden'}>
        <h3>${editing ? '编辑账号' : '新增账号'}</h3>
        <label class="field"><span>登录用户名</span><input ${editing ? 'readonly' : 'name="username" required pattern="[A-Za-z0-9._\\-]{3,64}" placeholder="例如 li.medicine"'} value="${app.escape(editing?.id || '')}" minlength="3" maxlength="64"></label>
        <div class="field-grid">
          <label class="field"><span>姓名</span><input name="name" value="${app.escape(editing?.name || '')}" maxlength="80" required></label>
          <label class="field"><span>科室</span><select name="deptId" required>${optionList(state.departments, editing?.deptId || '', '请选择科室')}</select></label>
          <label class="field"><span>角色</span><select name="role">${optionList([{ id: 'staff', name: '科室人员' }, { id: 'admin', name: '教务管理员' }], editing?.role || 'staff')}</select></label>
          <label class="field"><span>状态</span><select name="active"><option value="true"${editing?.active !== false ? ' selected' : ''}>已启用</option><option value="false"${editing?.active === false ? ' selected' : ''}>已停用</option></select></label>
        </div>
        <fieldset><legend>可使用的应用</legend>${modules.filter(item => ['teaching', 'non-teaching', 'bedside', 'other'].includes(item.id)).map(item => `<label class="check-field"><input type="checkbox" name="applicationIds" value="${item.id}"${!editing || !state.userApplications || !Object.hasOwn(state.userApplications, editing.id) || state.userApplications[editing.id].includes(item.id) ? ' checked' : ''}>${app.escape(item.title)}</label>`).join('')}<p class="muted">科室人员按勾选结果授权；教务管理员保留全院管理权限。</p></fieldset>
        <label class="field"><span>${editing ? '新密码，留空保留原密码' : '登录密码'}</span><input name="password" type="password" autocomplete="new-password" minlength="8" maxlength="1024"${editing ? '' : ' required'}></label>
        <div class="form-actions"><button type="submit" class="btn primary">保存账号</button>
          <button type="button" class="btn quiet" data-action="user-cancel">取消</button></div>
      </form>
      <div class="admin-list-head"><strong>已有账号</strong><span class="muted">${state.users.length} 个</span></div>
      <div class="account-list">${state.users.map(user => `<div class="rule-row">
        <div class="rule-main"><strong>${app.escape(user.name)}</strong> <span class="pill ${user.active === false ? 'gray' : 'green'}">${user.active === false ? '已停用' : '已启用'}</span>
        <p>${nameOf(state.departments, user.deptId)} · ${user.role === 'admin' ? '教务管理员' : '科室人员'}</p>
        <p class="user-login-id">用户名 ${app.escape(user.id)}</p></div>
        <div class="rule-actions">${button('编辑', 'user-edit', app.escape(user.id), 'quiet')}${user.active !== false ? button('停用', 'user-disable', app.escape(user.id), 'danger') : ''}</div>
      </div>`).join('')}</div>
    </section>`;
  }

  const auditLabels = {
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
      case 'rule': return find(state.rules, item => nameOf(state.departments, item.deptId) + ' · 周' + weekdays[item.weekday]);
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

  const previewDates = RoundStore.ruleDates;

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
      rule.type === candidate.type && rule.deptId === candidate.deptId
      && rule.activityTypeId === candidate.activityTypeId);
    const end = addDays(today, 55);
    const added = previewDates(candidate, today, end);
    const preserved = app.state().tasks.filter(task => task.type === candidate.type && task.deptId === candidate.deptId &&
      task.activityTypeId === candidate.activityTypeId && task.date >= today && task.date <= end && task.startDate <= today).map(task => task.date);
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
    const frequency = fields.get('frequency');
    const weekdayDates = days.flatMap(weekday => previewDates({ type, weekday, startDate, frequency }, today, end)).sort();
    const list = deptIds.map(deptId => {
      const hasBedsideRule = type === 'bedside' && state.rules.some(rule => rule.type === type && rule.deptId === deptId && rule.active);
      const dates = hasBedsideRule ? '已有每周排班，可编辑现有规则' : weekdayDates.map(date => app.escape(app.fmtDate(date))).join('、') || '本期无任务';
      return `<p><b>${nameOf(state.departments, deptId)}</b> · ${dates}</p>`;
    });
    display.innerHTML = '<strong>未来 8 周排班预览</strong>' + list.join('');
  }

  // 一级分类按「管什么」划分：基础资料 → 任务 → 系统运转。
  const settingsTabs = [
    ['departments', '科室'], ['teachers', '教师'], ['activity', '活动类型'],
    ['schedule', '任务'], ['system', '系统']
  ];
  const settingsPanels = {
    schedule: [['schedule', '任务安排'], ['goals', '活动目标']],
    system: [['accounts', '账号'], ['apps', '应用与接入'], ['reminders', '提醒'], ['data', '数据安全']]
  };
  const taskSections = settingsPanels.schedule.map(([key]) => key);
  function groupOf(section) {
    return taskSections.includes(section) ? 'schedule' : section;
  }
  function settingsPanel(section, params) {
    if (section !== 'system') return undefined;
    return settingsPanels.system.some(([key]) => key === params.panel) ? params.panel : 'accounts';
  }
  const taskTypes = RoundStore.types;
  const modes = [{ id: 'period', name: '按周期' }, { id: 'goal', name: '按次数' }, { id: 'once', name: '单次派发' }];
  const frequencyOptions = Object.entries(RoundStore.frequencies).map(([id, name]) => ({ id, name }));
  const scheduleDays = [1, 2, 3, 4, 5, 6, 0];
  const catalogSections = new Map([['teachers', 'teachers'], ['activityTypes', 'activity'],
    ['activityPlans', 'goals'], ['applications', 'system']]);

  function settingsSection(params) {
    if (params.edit || params.editTask || params.ruleType || params.create === '1' || params.section === 'temporary' || params.adminSection === 'temporaryTasks') return 'schedule';
    if (params.userEdit) return 'system';
    if (params.adminSection === 'activityPlans') return 'goals';
    if (settingsTabs.some(([key]) => key === params.section) || taskSections.includes(params.section)) return params.section;
    return catalogSections.get(params.adminSection) || 'departments';
  }

  function arrangementFilters(params) {
    const type = taskTypes.find(item => item === params.arrangementType);
    const repeat = [...frequencyOptions.map(item => item.id), 'once', 'goal'].find(item => item === params.arrangementRepeat);
    const legacyOnce = params.section === 'temporary' || params.adminSection === 'temporaryTasks';
    return { arrangementType: type, arrangementRepeat: repeat || (legacyOnce ? 'once' : undefined) };
  }

  function weekdayFields(selected, multi, name, taskType = '') {
    return `<fieldset class="settings-weekdays"${taskType ? ` data-task-weekdays="${taskType}"` : ''}>
      <legend>固定执行日${multi ? '（可多选）' : ''}</legend>
      <div class="settings-weekday-grid">${scheduleDays.map(day => `<label>
        <input type="${multi ? 'checkbox' : 'radio'}" name="${name}" value="${day}"${selected === day ? ' checked' : ''}${multi ? '' : ' required'}>
        <span>周${weekdays[day]}</span></label>`).join('')}</div></fieldset>`;
  }

  function startDateField(value) {
    return `<label class="field"><span>生效日期</span><input name="startDate" type="date" value="${currentApp.escape(value)}" required></label>`;
  }

  function taskCreateSettings(state, params, editing) {
    const app = currentApp;
    const today = app.today();
    const filters = arrangementFilters(params);
    const requested = params.taskType || params.ruleType || filters.arrangementType;
    const mode = editing ? 'once' : params.mode || (params.ruleType ? 'period' : '');
    const initial = taskTypes.includes(requested) ? requested : 'teaching';
    const day = params.weekday !== undefined && scheduleDays.includes(Number(params.weekday))
      ? Number(params.weekday) : new Date(today + 'T12:00:00Z').getUTCDay();
    const departments = state.departments.filter(item => item.active !== false);
    const activities = state.activityTypes.filter(item => item.active !== false);
    const periodName = app.remote ? 'weekdays' : 'weekday';
    const typeOptions = taskTypes.map(id => ({ id, name: app.label(id) }));
    return `<section class="card task-create-card">
      <h2>${editing ? '编辑单次安排' : '新建教学任务'}</h2>
      <form class="task-create-form settings-period-form stack" data-form="teaching-task" data-task-id="${app.escape(editing?.id || '')}">
        <div class="field-grid">
          ${editing ? '<input type="hidden" name="mode" value="once">' :
            `<label class="field"><span>安排方式</span><select name="mode" required>${optionList(modes, mode, '请选择安排方式')}</select></label>`}
          <label class="field" data-task-business><span>教学业务</span><select name="type" required>${optionList(typeOptions, initial)}</select></label>
          <label class="field" data-task-activity><span>活动类型</span><select name="activityTypeId" required>${optionList(activities, editing?.activityTypeId || '', '请选择活动类型')}</select></label>
          <label class="field" data-task-department><span>负责科室</span><select name="deptId" required>${optionList(departments, editing?.deptId || '', '请选择科室')}</select></label>
        </div>
        <p class="muted" data-task-rule-hint></p>
        <fieldset class="task-create-fields" data-task-fields="period">
          <label class="field"><span>重复频率</span><select name="frequency" required>${optionList(frequencyOptions, RoundStore.ruleFrequency({ type: initial }))}</select></label>
          ${app.remote ? `<fieldset class="settings-departments"><legend>负责科室（可多选）</legend><div>${departments.map(item => `<label class="check-field">
            <input type="checkbox" name="deptIds" value="${app.escape(item.id)}">${app.escape(item.name)}</label>`).join('') || empty('无可排班科室。')}</div></fieldset>`
    : ''}
          ${startDateField(today)}
          ${app.remote ? weekdayFields(day, true, periodName, 'teaching') + weekdayFields(day, false, periodName, 'bedside')
            : weekdayFields(day, false, periodName)}
          <div class="schedule-preview" data-schedule-preview aria-live="polite"></div>
        </fieldset>
        <fieldset class="task-create-fields" data-task-fields="goal">
          <div class="field-grid">
            <label class="field"><span>目标开始日期</span><input type="date" name="from" value="${today}" required></label>
            <label class="field"><span>目标结束日期</span><input type="date" name="to" value="${monthEnd(today)}" required></label>
            <label class="field"><span>目标次数</span><input type="number" name="target" min="0" max="100000" step="1" required></label>
          </div>
        </fieldset>
        <fieldset class="task-create-fields" data-task-fields="once">
          <div class="field-grid task-create-once">
            <label class="field"><span>执行日期</span><input type="date" name="date" value="${app.escape(editing?.date || today)}" min="${app.escape(editing?.date < today ? editing.date : today)}" required></label>
            <label class="field task-create-wide"><span>任务主题</span><input name="title" value="${app.escape(editing?.title || '')}" maxlength="80" required></label>
            <label class="field task-create-wide"><span>任务说明（选填）</span><textarea name="note" rows="2" maxlength="500">${app.escape(editing?.note || '')}</textarea></label>
          </div>
        </fieldset>
        <p class="flow-error" role="alert" data-task-create-error hidden></p>
        <div class="form-actions"><button type="submit" class="btn primary">保存任务</button>
          ${button('取消', 'arrangements-back', '', 'quiet')}</div>
      </form>
    </section>`;
  }

  function updateTaskForm(form, app, changed) {
    const { mode, type, frequency, activityTypeId, deptId } = form.elements;
    const once = mode.value === 'once';
    const effectiveType = once ? 'other' : type.value;
    type.disabled = form.querySelector('[data-task-business]').hidden = !mode.value || once;
    activityTypeId.disabled = form.querySelector('[data-task-activity]').hidden = !mode.value || effectiveType !== 'other';
    deptId.disabled = form.querySelector('[data-task-department]').hidden = !mode.value || (app.remote && mode.value === 'period');
    if (changed === type && !form.dataset.customFrequency) frequency.value = RoundStore.ruleFrequency({ type: effectiveType });
    if (changed === frequency) form.dataset.customFrequency = '1';
    const ruleHint = {
      period: frequency.value === 'monthly' ? '按首次执行日在月中的第几个星期几重复。当月没有该星期时跳过。'
        : effectiveType === 'bedside' ? '按所选频率排班。每个有安排的周内，有一条有效带教记录即完成。' : '按所选频率为科室生成待办。',
      goal: '在目标日期范围内累计有效上报，没有固定执行日。',
      once: '在指定日期为负责科室派发一条待办。'
    }[mode.value] || '';
    const coexistHint = {
      period: '同一科室的同一活动也可以设置次数目标。',
      goal: '已有周期安排时，任务完成和次数达成分别统计。'
    }[mode.value] || '';
    form.querySelector('[data-task-rule-hint]').textContent = [ruleHint, coexistHint].filter(Boolean).join(' ');
    for (const fields of form.querySelectorAll('[data-task-fields]')) {
      fields.hidden = fields.disabled = fields.dataset.taskFields !== mode.value;
    }
    for (const fields of form.querySelectorAll('[data-task-weekdays]')) {
      fields.hidden = fields.disabled = fields.dataset.taskWeekdays !== (effectiveType === 'bedside' ? 'bedside' : 'teaching');
    }
    form.querySelector('[data-task-create-error]').hidden = true;
    const submit = form.querySelector('[type="submit"]');
    submit.disabled = !mode.value;
    submit.textContent = form.dataset.taskId ? '保存修改' : { period: '保存排班', goal: '保存目标', once: '发布任务' }[mode.value] || '保存';
    if (mode.value === 'period') {
      if (app.remote) updateBatchSchedulePreview(form, app);
      else updateSchedulePreview(form, app);
    }
  }

  function editScheduleSettings(state, rule) {
    const app = currentApp;
    const departments = state.departments.filter(item => item.active !== false);
    const business = rule.type === 'other' ? nameOf(state.activityTypes, rule.activityTypeId, rule.title || app.label(rule.type)) : app.escape(app.label(rule.type));
    return `<section class="card"><h2>编辑周期安排</h2>
      <form data-form="rule" class="stack settings-period-form" data-rule-id="${app.escape(rule.id)}">
        <div class="field"><span>教学业务</span><strong>${business}</strong><input type="hidden" name="type" value="${rule.type}"></div>
        ${rule.type === 'other' ? `<input type="hidden" name="activityTypeId" value="${app.escape(rule.activityTypeId)}">` : ''}
        <label class="field"><span>重复频率</span><select name="frequency" required>${optionList(frequencyOptions, RoundStore.ruleFrequency(rule))}</select></label>
        <label class="field"><span>科室</span><select name="deptId" required>${optionList(departments, rule.deptId, '请选择科室')}</select></label>
        ${weekdayFields(rule.weekday, false, 'weekday')}
        ${startDateField(rule.startDate)}
        <div class="schedule-preview" data-schedule-preview aria-live="polite"></div>
        <div class="form-actions"><button class="btn primary" type="submit">保存变更</button>${button('取消编辑', 'arrangements-back', '', 'quiet')}</div>
      </form></section>`;
  }

  const editableSingleStates = ['waiting', 'due', 'overdue'];

  function taskArrangements(state, params) {
    const app = currentApp;
    const today = app.today();
    const { arrangementType, arrangementRepeat } = arrangementFilters(params);
    const businessOptions = taskTypes.map(id => ({ id, name: app.label(id) }));
    const repeatOptions = [...frequencyOptions, { id: 'goal', name: '按次数' }, { id: 'once', name: '单次派发' }];
    const matches = (type, repeat) => (!arrangementType || type === arrangementType) && (!arrangementRepeat || repeat === arrangementRepeat);
    const singles = state.tasks.filter(task => task.source === 'temporary' && matches(task.type, 'once')).map(task => {
        const status = app.store.status(task, state);
        const record = state.records.find(item => item.taskId === task.id && !item.voidedAt);
        const editable = editableSingleStates.includes(status);
        const id = app.escape(task.id);
        return { id, frequency: '单次派发', date: task.date, open: editable, title: app.escape(task.title), note: task.note,
          department: nameOf(state.departments, task.deptId), category: nameOf(state.activityTypes, task.activityTypeId, app.label(task.type)),
          status: taskPill(status), timing: '执行日 ' + task.date,
          actions: record ? button('看记录', 'arrangement-record', app.escape(record.id), 'quiet')
            : editable ? button('看待办', 'open-task', id, 'quiet') + button('编辑', 'single-edit', id, 'quiet')
              + button('撤销', 'single-cancel', id, 'danger') : '' };
    });
    const recurring = state.rules.filter(rule => matches(rule.type, RoundStore.ruleFrequency(rule))).map(rule => {
        const repeat = RoundStore.ruleFrequency(rule);
        const start = [today, rule.startDate, rule.generateFrom || today].sort().at(-1);
        const next = rule.active ? previewDates(rule, start, addDays(start, repeat === 'monthly' ? 366 : 13))[0] : undefined;
        const id = app.escape(rule.id);
        const day = (repeat === 'monthly' ? '第 ' + RoundStore.monthlyOrdinal(rule) + ' 个' : '') + '周' + weekdays[rule.weekday];
        return { id, frequency: RoundStore.frequencies[repeat], date: next || rule.startDate, open: Boolean(rule.active),
          title: rule.type === 'other' ? nameOf(state.activityTypes, rule.activityTypeId, rule.title || app.label(rule.type)) : app.escape(app.label(rule.type)),
          department: nameOf(state.departments, rule.deptId), status: `<span class="pill ${rule.active ? 'green' : 'gray'}">${rule.active ? '已启用' : '已停用'}</span>`,
          timing: `${day} · ${next ? '下次执行 ' + next : '生效日 ' + rule.startDate}`,
          actions: rule.active ? (next ? `<button type="button" class="btn quiet" data-action="open-rule-task"
            data-value="${id}" data-date="${app.escape(next)}">看待办</button>` : '')
            + button('编辑', 'edit', id, 'quiet') + button('停用', 'disable', id, 'danger') : '' };
    });
    const goals = (state.activityPlans || []).filter(plan => matches(plan.type || 'other', 'goal')).map(plan => {
      const open = plan.active !== false && plan.to >= today;
      const status = plan.active === false ? '已停用' : plan.to < today ? '已结束' : plan.from > today ? '未开始' : '进行中';
      return {
        id: app.escape(plan.id), frequency: '按次数', date: plan.from, open,
        title: (plan.type || 'other') === 'other' ? nameOf(state.activityTypes, plan.activityTypeId) : app.escape(app.label(plan.type)),
        department: nameOf(state.departments, plan.deptId), status: `<span class="pill ${open ? 'green' : 'gray'}">${status}</span>`,
        timing: plan.from + ' 至 ' + plan.to + ' · 目标 ' + plan.target + ' 次',
        actions: button('编辑目标', 'arrangement-goal', app.escape(plan.id), 'quiet')
      };
    });
    const rows = [...recurring, ...goals, ...singles];
    const dateGroup = row => !row.open ? 2 : row.date < today ? 1 : 0;
    rows.sort((a, b) => dateGroup(a) - dateGroup(b) || (dateGroup(a) === 0 ? a.date.localeCompare(b.date) : b.date.localeCompare(a.date)));
    return `<section class="card stack arrangements">
      <div class="field-grid">
        <label class="field"><span>教学业务</span><select data-arrangement-filter="arrangementType">${optionList(businessOptions, arrangementType, '全部业务')}</select></label>
        <label class="field"><span>安排规则</span><select data-arrangement-filter="arrangementRepeat">${optionList(repeatOptions, arrangementRepeat, '全部规则')}</select></label>
      </div>
      <div class="arrangements-list">${rows.map(row => `<article class="rule-row arrangement-row" data-arrangement-id="${row.id}">
        <div class="rule-main"><div class="task-heading"><strong>${row.title}</strong><span class="pill blue">${row.frequency}</span>${row.status}</div>
          <p>${row.department}${row.category ? ' · ' + row.category : ''} · ${app.escape(row.timing)}</p>
          ${row.note ? `<p class="arrangement-note muted">${app.escape(row.note)}</p>` : ''}</div>
        ${row.actions ? `<div class="rule-actions">${row.actions}</div>` : ''}</article>`).join('') || empty('暂无符合条件的任务安排。')}</div>
    </section>`;
  }

  function settings(state, params) {
    const app = currentApp;
    const section = settingsSection(params);
    const group = groupOf(section);
    const panel = settingsPanel(section, params);
    const panels = settingsPanels[group];
    const creatingTask = section === 'schedule' && (params.create === '1' || Boolean(params.ruleType));
    if (app.actor()?.role !== 'admin') {
      const message = app.remote ? '管理设置需要教务管理员权限。' : '管理设置需要教务管理员权限。可从顶部切换演示身份。';
      return `${pageHead('管理设置', '')}<section class="card">${empty(message)}</section>`;
    }
    const single = section === 'schedule' && params.editTask ? state.tasks.find(task => task.id === params.editTask
      && task.source === 'temporary' && editableSingleStates.includes(app.store.status(task, state))) : undefined;
    const rule = section === 'schedule' && params.edit ? state.rules.find(item => item.id === params.edit && item.active) : undefined;
    let content;
    if (creatingTask) {
      content = taskCreateSettings(state, params);
    } else if (single) {
      content = taskCreateSettings(state, params, single);
    } else if (rule) {
      content = editScheduleSettings(state, rule);
    } else if (section === 'schedule') {
      content = taskArrangements(state, params);
    } else if (section === 'system') {
      if (panel === 'apps') {
        content = app.remote ? '<div data-admin-extension></div>' : applicationPreview(state);
      } else if (panel === 'reminders') {
        content = app.remote ? '<div data-reminder-extension></div>'
          : `<section class="card"><p class="muted">连接共享服务后可配置任务提醒。</p></section>`;
      } else if (panel === 'data') {
        content = `<div class="stack">${app.remote ? '<div data-backup-extension></div>'
          : '<section class="card"><p class="muted">连接共享服务后可创建与恢复备份。</p></section>'}${auditSection(state)}</div>`;
      } else {
        content = `<div class="stack">${userSettings(state, params)}</div>`;
      }
    } else if (app.remote || section === 'goals') {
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
    const addTask = section === 'schedule' && !creatingTask && !single && !rule;
    return `<div class="settings-view">
      <header class="settings-heading">
        <button type="button" class="back-link" data-action="navigate" data-value="home">${icon('left', 16)} 工作台</button>
        <h1>管理设置</h1>
      </header>
      <nav class="settings-tabs" aria-label="管理设置分类">${settingsTabs.map(([key, label]) =>
        `<button type="button" data-action="settings-tab" data-value="${key}"${group === key ? ' aria-current="page"' : ''}>${label}</button>`
      ).join('')}</nav>
      ${panels ? `<nav class="settings-panels" aria-label="管理设置子分类">${panels.map(([key, label]) => {
        const active = group === 'system' ? panel === key : section === key;
        return `<button type="button" data-action="${group === 'system' ? 'settings-panel' : 'settings-tab'}"
          data-value="${key}"${active ? ' aria-current="page"' : ''}>${label}</button>`;
      }).join('')}</nav>` : ''}
      ${addTask ? `<div class="settings-plan-actions">${button('＋ 新建任务', 'create-task', '', 'primary')}</div>` : ''}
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
    const arrangements = () => ({ section: 'schedule', ...arrangementFilters(params) });
    const backToArrangements = () => app.go('settings', arrangements());
    async function save(control, operation, message, next = () => app.go('settings', { section }), onError) {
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
        'settings-panel': () => app.go('settings', { section: 'system', panel: value }),
        'create-task': () => app.go('settings', { ...arrangements(), create: '1', mode: value || undefined }),
        'arrangements-back': backToArrangements,
        'arrangement-record': () => app.go('record', { id: value }),
        'arrangement-goal': () => app.go('settings', { section: 'goals', goalId: value }),
        'open-rule-task': () => {
          const rule = app.state().rules.find(item => item.id === value);
          if (rule) app.go(rule.type, { date: el.dataset.date, deptId: rule.deptId, day: '1', activityTypeId: rule.activityTypeId });
        },
        edit: () => app.go('settings', { ...arrangements(), edit: value }),
        'single-edit': () => app.go('settings', { ...arrangements(), editTask: value }),
        'single-cancel': () => {
          if (writing || app.actor()?.role !== 'admin' || !task() || !window.confirm('撤销这项单次安排？')) return;
          save(el, () => app.store.saveTemporaryTask({ id: value, cancel: true }), '单次安排已撤销', backToArrangements);
        },
        'user-edit': () => app.go('settings', { section: 'system', panel: 'accounts', userEdit: value }),
        'user-new': () => {
          const form = host.querySelector('form[data-form="user"]');
          if (!form) return;
          form.hidden = false;
          el.hidden = true;
          form.querySelector('input[name="name"]')?.focus({ preventScroll: true });
        },
        'user-cancel': () => {
          const form = host.querySelector('form[data-form="user"]');
          if (form?.dataset.userId) { app.go('settings', { section: 'system', panel: 'accounts' }); return; }
          if (form) form.hidden = true;
          const add = host.querySelector('[data-action="user-new"]');
          if (add) add.hidden = false;
        },
        'user-disable': () => {
          if (writing || app.actor()?.role !== 'admin' || !window.confirm('停用该账号？停用后该用户将无法登录。')) return;
          const user = app.state().users.find(item => item.id === value);
          if (user) save(el, () => app.store.saveUser({ ...user, active: false }), '用户已停用');
        },
        disable: () => {
          if (writing || app.actor()?.role !== 'admin' || !window.confirm('停用排班规则？已提交的记录会保留。')) return;
          save(el, () => app.store.disableRule(value), '周期安排已停用', backToArrangements);
        }
      };
      actions[el.dataset.action]?.();
    };
    host.onchange = (event) => {
      const arrangementKey = event.target.dataset.arrangementFilter;
      if (arrangementKey) {
        app.go('settings', { ...arrangements(), [arrangementKey]: event.target.value });
        return;
      }
      const key = event.target.dataset.filter;
      if (key) {
        const next = { ...params, [key]: event.target.value, ...(key === 'deptId' ? { teacherId: '' } : {}) };
        app.go(view, next);
      }
      const ruleForm = event.target.closest('form[data-form="rule"]');
      if (ruleForm) updateSchedulePreview(ruleForm, app);
      const taskForm = event.target.closest('form[data-form="teaching-task"]');
      if (taskForm) updateTaskForm(taskForm, app, event.target);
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
      if (kind === 'teaching-task') {
        const mode = data.get('mode');
        const type = mode === 'once' ? 'other' : data.get('type');
        const activityTypeId = data.get('activityTypeId') || undefined;
        const frequency = data.get('frequency');
        const taskId = event.target.dataset.taskId;
        const errorBox = event.target.querySelector('[data-task-create-error]');
        const fail = message => {
          errorBox.textContent = message;
          errorBox.hidden = false;
        };
        if (mode === 'once') {
          const date = String(data.get('date') || '');
          const title = String(data.get('title') || '').trim();
          if (!date || !title) return fail('请填写执行日期和任务主题。');
          const prior = taskId && app.state().tasks.find(task => task.id === taskId);
          if (date < app.today() && date !== prior?.date) return fail('调整后的执行日期须为今天或以后。');
          errorBox.hidden = true;
          save(control, () => app.store.saveTemporaryTask({ id: taskId || undefined,
            deptId: data.get('deptId'), activityTypeId,
            date, title, note: String(data.get('note') || '').trim()
          }), taskId ? '单次安排已更新' : '单次安排已发布', taskId ? backToArrangements : undefined, fail);
        } else if (mode === 'goal') {
          save(control, () => app.store.saveActivityPlan({ type, activityTypeId, deptId: data.get('deptId'),
            from: data.get('from'), to: data.get('to'), target: Number(data.get('target'))
          }), '次数目标已保存', undefined, fail);
        } else if (mode === 'period' && app.remote) {
          const deptIds = data.getAll('deptIds');
          const weekdays = data.getAll('weekdays').map(Number);
          if (!deptIds.length || !weekdays.length) return fail('请选择至少一个科室和一个执行日。');
          save(control, () => app.store.saveRules({ type, frequency, activityTypeId, deptIds, weekdays, startDate: data.get('startDate') }),
            result => `已新增 ${result.rules.length} 条安排${result.skipped.length ? `，跳过 ${result.skipped.length} 条已有规则` : ''}。`, undefined, fail);
        } else if (mode === 'period') {
          save(control, () => app.store.saveRule({
            type, frequency, activityTypeId, deptId: data.get('deptId'), weekday: Number(data.get('weekday')), startDate: data.get('startDate')
          }), '周期安排已保存', undefined, fail);
        }
      } else if (kind === 'rule') {
        save(control, () => app.store.saveRule({
          id: event.target.dataset.ruleId || undefined, type: data.get('type'),
          frequency: data.get('frequency'), activityTypeId: data.get('activityTypeId') || undefined,
          deptId: data.get('deptId'), weekday: Number(data.get('weekday')), startDate: data.get('startDate')
        }), '周期安排已保存', backToArrangements);
      } else if (kind === 'activity') {
        save(control, () => app.store.saveActivityType(String(data.get('name')).trim()), '活动类型已添加');
      } else if (kind === 'user') {
        save(control, () => app.store.saveUser({
          id: event.target.dataset.userId || undefined,
          username: data.get('username') || undefined,
          name: String(data.get('name')).trim(), deptId: data.get('deptId'), role: data.get('role'),
          active: data.get('active') === 'true', password: data.get('password'), applicationIds: data.getAll('applicationIds')
        }), '用户已保存', user => app.go('settings', { section: 'system', panel: 'accounts', userEdit: user.id }));
      } else if (kind === 'late') {
        save(control, () => app.store.authorizeLate(event.target.dataset.taskId, { reason: String(data.get('reason')).trim() }),
          '已授权48小时补报', () => app.go(view, params));
      }
    };
    host.querySelectorAll('form[data-form="rule"]').forEach(form => updateSchedulePreview(form, app));
    host.querySelectorAll('form[data-form="teaching-task"]').forEach(form => updateTaskForm(form, app));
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
