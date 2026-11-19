(function () {
  'use strict';

  const { addDays, weekStart } = window.RoundStore;
  const weekdays = ['日', '一', '二', '三', '四', '五', '六'];
  const weekLabels = ['一', '二', '三', '四', '五', '六', '日'];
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
      nameOf(state.teachers, record.teacherId, '教师未填'),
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

  function taskRow(task, state, showDate = false, teacherId = '') {
    const app = currentApp;
    const actor = app.actor();
    const status = taskStatus(task, state);
    const records = taskRecords(task, state).filter(record => mayRead(actor, record) && (!teacherId || record.teacherId === teacherId));
    const grant = status === 'overdue' ? lateGrant(task, state) : undefined;
    const canReport = actor?.role === 'staff' && allowedDepartment(actor, task.deptId) &&
      (['due', 'grace'].includes(status) || grant || (task.type === 'bedside' && status === 'done' && task.week === weekStart(app.today())));
    return `<article class="task-list-row">
      <div class="task-row-main"><div class="task-heading"><strong>${nameOf(state.departments, task.deptId)}</strong>
      ${taskPill(status)}</div>
      <span class="muted">${showDate ? `${app.escape(app.label(task.type))} · ` : '计划日期 · '}${app.escape(app.fmtDate(task.date))}</span></div>
      ${canReport ? button(status === 'done' ? '新增带教记录' : '去上报', 'task-report', app.escape(task.id), 'primary') : ''}
      ${grant ? `<p class="task-grant">已授权补报，有效至 ${app.escape(when(grant.expiresAt))}。原因 ${app.escape(grant.reason)}</p>` : ''}
      ${status === 'overdue' && actor?.role === 'admin' && app.remote && !grant ? `<form data-form="late" data-task-id="${app.escape(task.id)}" class="inline-reason-form">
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
        <div class="hero-body"><h1>教学查房工作台</h1>
        <span class="hero-user">${app.escape(actor?.name || '未选择身份')} · ${scope}</span></div>
        <div class="hero-summary"><span>${icon('calendar', 17)}${app.escape(app.fmtDate(today))}</span><strong>${active}</strong><p>${actor?.role === 'admin' ? '全院待上报任务' : '本科室待上报任务'}</p></div>
      </section>
      <section class="card modules-card">
        <div class="card-head"><h2>应用入口</h2></div>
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
        <div class="card-head"><h2>${icon('bell', 20)} ${app.remote ? '任务提醒' : '任务提醒预览'}</h2>${app.remote ? '' : '<span class="pill gray">浏览器本地</span>'}</div>
        ${notices.length ? `<div class="notice-list">${notices.slice(0, 5).map(task => `
          <button type="button" class="record-link" data-action="open-task" data-value="${app.escape(task.id)}">
            <span class="record-link-body"><strong>${nameOf(state.departments, task.deptId)} · ${app.escape(app.label(task.type))}</strong>
            <span class="record-link-detail">${app.escape(app.fmtDate(task.date))}</span></span>
            ${taskPill(taskStatus(task, state))}${icon('right', 16)}
          </button>`).join('')}</div>` : empty('未来一周暂无待处理任务。')}
      </section>
    </div>`;
  }

  function periodNavigation(label, previous, next, type) {
    return `<div class="period-navigation">
      <button type="button" class="icon-btn" aria-label="上一${type}" data-action="period" data-value="${previous}">${icon('left', 18)}</button>
      <h2>${label}</h2>
      <button type="button" class="icon-btn" aria-label="下一${type}" data-action="period" data-value="${next}">${icon('right', 18)}</button>
    </div>`;
  }

  function calendar(earliest, latest, tasks, state, selected, today, weekly = false) {
    const app = currentApp;
    let cells = '';
    for (let date = earliest; date <= latest; date = addDays(date, 1)) {
      const dayTasks = tasks.filter(task => task.date === date);
      const statuses = new Set(dayTasks.map(task => taskStatus(task, state)));
      const dots = statusOrder.filter(status => statuses.has(status))
        .map(status => `<i class="status-dot ${status}"></i>`).join('');
      const label = `${app.fmtDate(date)}，${dayTasks.length} 项任务`;
      const adjacent = weekly || monthStart(date) === monthStart(selected) ? '' : ' adjacent';
      cells += `<button type="button" data-action="date" data-value="${date}" aria-label="${app.escape(label)}"
        aria-pressed="${date === selected}" class="calendar-day${adjacent}${date === today ? ' today' : ''}">
        <span class="day-number">${Number(date.slice(8, 10))}</span>
        <span class="day-dots" aria-hidden="true">${dots}</span>
      </button>`;
    }
    return `<div class="calendar-grid ${weekly ? 'weekly' : ''}">
      ${weekLabels.map(day => `<span class="weekday">周${day}</span>`).join('')}${cells}
    </div>`;
  }

  function kpi(label, value, color) {
    return `<div class="kpi ${color}"><span>${label}</span><strong>${value}</strong></div>`;
  }

  function scheduled(view, params) {
    const app = currentApp;
    const today = app.today();
    const selected = dateValue(params.date, today);
    const weekly = view === 'bedside';
    const start = weekly ? weekStart(selected) : monthStart(selected);
    const end = weekly ? addDays(start, 6) : addDays(shiftMonth(start, 1), -1);
    app.store.ensureTasks(start, end);
    const state = app.state();
    const department = state.departments.find(item => item.id === params.deptId)?.id || '';
    const teacher = state.teachers.find(item => item.id === params.teacherId && (!department || item.deptId === department))?.id || '';
    const teachers = state.teachers.filter(item => !department || item.deptId === department);
    const tasks = state.tasks.filter(task => task.type === view && (!department || task.deptId === department) &&
      (weekly ? task.week === start : task.date >= start && task.date <= end));
    const listDate = weekly ? tasks : tasks.filter(task => task.date === selected);
    const sorted = [...listDate].sort((a, b) => {
      if (weekly && (a.date === selected || b.date === selected) && a.date !== b.date) return a.date === selected ? -1 : 1;
      return a.date.localeCompare(b.date) || nameOf(state.departments, a.deptId).localeCompare(nameOf(state.departments, b.deptId), 'zh');
    });
    const statuses = tasks.map(task => taskStatus(task, state));
    const completed = statuses.filter(status => ['done', 'late'].includes(status)).length;
    const overdue = statuses.filter(status => status === 'overdue').length;
    const late = statuses.filter(status => status === 'late').length;
    const remaining = tasks.length - completed - overdue;
    const label = weekly ? `${shortDate(start)} – ${shortDate(end)}` : monthLabel(start);
    const previous = weekly ? addDays(selected, -7) : shiftMonth(start, -1);
    const next = weekly ? addDays(selected, 7) : shiftMonth(start, 1);
    const openCalendar = weekStart(start);
    const closeCalendar = addDays(weekStart(end), 6);
    const descriptions = weekly
      ? '按周查看带教任务，每个纳入计划的科室每周完成一次即达标。'
      : '查看双周排班产生的月度任务。点选日期即可查看各科室的上报情况。';
    const actor = app.actor();
    const ownScheduled = state.tasks.some(task => task.type === 'teaching' && task.deptId === actor?.deptId
      && task.date === selected && task.active !== false && !task.cancelledAt);
    const canCreateUnscheduled = !weekly && actor?.role === 'staff' && selected <= today && !ownScheduled;
    const extraAction = !weekly && app.actor()?.role === 'staff'
      ? button('新建非排班记录', 'new-report', 'non-teaching', 'primary') : '';
    return `${pageHead(app.escape(app.label(view)), descriptions, extraAction + button('数据统计', 'stats', view))}
      <div class="kpi-grid">
        ${kpi(weekly ? '应做科室' : '总共应查', tasks.length, 'blue')}
        ${kpi(weekly ? '已达标' : '已完成', completed, 'green')}
        ${kpi('待完成', remaining, 'slate')}
        ${kpi('逾期未完成', overdue, 'red')}
        ${weekly ? '' : kpi('其中补报', late, 'amber')}
      </div>
      <div class="schedule-layout">
        <section class="card calendar-card">
          ${periodNavigation(label, previous, next, weekly ? '周' : '月')}
          <div class="calendar-toolbar">
            <label class="inline-field"><span>查房科室</span><select data-filter="deptId" aria-label="筛选科室">${optionList(state.departments, department, '全部科室')}</select></label>
            ${button(weekly ? '本周' : '今天', 'period', today, 'quiet')}
          </div>
          ${!weekly ? `<label class="inline-field teacher-filter"><span>记录教师</span><select data-filter="teacherId" aria-label="筛选记录教师">${optionList(teachers, teacher, '全部教师')}</select></label>` : ''}
          ${calendar(openCalendar, closeCalendar, tasks, state, selected, today, weekly)}
          <div class="calendar-legend">
            ${['waiting', 'due', 'done', 'late', 'overdue'].map(status => `<span><i class="status-dot ${status}"></i>${app.escape(app.statusLabel(status))}</span>`).join('')}
          </div>
        </section>
        <section class="card task-card">
          <div class="card-head task-list-heading"><div><h2>${weekly ? '本周科室任务' : businessDate(selected)}</h2>
          <p>${weekly ? `已选 ${shortDate(selected)} · 每科室每周一次` : '查看计划任务及关联上报记录'}</p></div>
          <span class="pill blue">${listDate.length} 项</span></div>
          ${teacher ? '<p class="muted filter-note">教师条件筛选实际记录，任务数量和状态按所选科室展示。</p>' : ''}
          ${listDate.length ? `<div class="task-list">${sorted.map(task => taskRow(task, state, weekly, teacher)).join('')}</div>`
            : empty(weekly ? '本周暂无符合条件的带教任务。' : '这一天暂无符合条件的查房任务。')}
        </section>
      </div>
      ${canCreateUnscheduled ? `<section class="card"><div class="card-head"><div><h2>当天没有本科室排班</h2>
        <p>可直接补录一次查房，记录标记为「非查房日完成」，只计入记录数，不计入总共应查和完成率。</p></div>
        ${button('无排班新建', 'unscheduled-report', selected, 'primary')}</div></section>` : ''}
      ${!weekly ? teachingRecords(state, department, teacher, start, end) : ''}`;
  }

  function teachingRecords(state, deptId, teacherId, start, end) {
    const app = currentApp;
    const records = state.records.filter(record => !record.voidedAt && record.type === 'teaching' &&
      record.date >= start && record.date <= end && (!deptId || record.deptId === deptId) &&
      (!teacherId || record.teacherId === teacherId) && mayRead(app.actor(), record))
      .sort((a, b) => b.date.localeCompare(a.date));
    return `<section class="card history-card record-section">
      <div class="card-head"><h2>本月查房记录</h2><span class="pill blue">${records.length} 条</span></div>
      ${records.length ? records.map(record => recordRow(record, state)).join('') : empty('暂无符合条件的有效记录。')}
    </section>`;
  }

  function history(view, params, state) {
    const app = currentApp;
    const actor = app.actor();
    const isOther = view === 'other';
    const start = dateValue(params.from, monthStart(app.today()));
    const requestedEnd = dateValue(params.to, addDays(shiftMonth(monthStart(app.today()), 1), -1));
    const end = requestedEnd >= start ? requestedEnd : start;
    const action = actor?.role === 'staff' && (actor.deptId || actor.deptIds?.length)
      ? button(icon('plus', 16) + (isOther ? '新建教学活动' : '新建查房记录'), 'new-report', view, 'primary') : '';
    const records = state.records.filter(record => !record.voidedAt && record.type === view &&
      record.date >= start && record.date <= end && mayRead(actor, record));
    const selectedDepartment = state.departments.find(item => item.id === params.deptId)?.id || '';
    const selectedType = state.activityTypes.find(item => item.id === params.activityTypeId)?.id || '';
    const listed = records.filter(record => (!selectedDepartment || record.deptId === selectedDepartment) &&
      (!isOther || !selectedType || record.activityTypeId === selectedType));
    const ordered = [...listed].sort((a, b) => (b.submittedAt || b.date).localeCompare(a.submittedAt || a.date));
    const description = isOther ? '按次上报讲座、病例讨论、示范查房和临床技能培训。' : '按实际发生情况直接填报，单独统计查房次数。';
    return `${pageHead(app.escape(app.label(view)), description, action)}
      <section class="card history-card">
        <div class="card-head"><div><h2>上报记录</h2><p>${listed.length} 条记录</p></div>${button('数据统计', 'stats', view)}</div>
        <div class="filters">
          <label class="field"><span>开始日期</span><input type="date" data-filter="from" value="${start}" aria-label="记录开始日期"></label>
          <label class="field"><span>结束日期</span><input type="date" data-filter="to" value="${end}" min="${start}" aria-label="记录结束日期"></label>
          ${actor?.role === 'admin' ? `<label class="inline-field"><span>科室</span><select data-filter="deptId" aria-label="筛选科室">${optionList(state.departments, selectedDepartment, '全部科室')}</select></label>` : ''}
          ${isOther ? `<label class="inline-field"><span>活动类型</span><select data-filter="activityTypeId" aria-label="筛选活动类型">${optionList(state.activityTypes, selectedType, '全部活动类型')}</select></label>` : ''}
        </div>
        <p class="muted history-range">${app.escape(start)} 至 ${app.escape(end)}</p>
        <div data-history-list></div>
      </section>`;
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

  function settings(state, params) {
    const app = currentApp;
    const heading = pageHead('管理设置', '维护教学查房与床头带教排班，以及其他教学活动的类型。');
    if (app.actor()?.role !== 'admin') {
      const message = app.remote ? '管理设置需要教务管理员权限。' : '管理设置需要教务管理员权限。可从顶部切换演示身份。';
      return `${heading}<section class="card">${empty(message)}</section>`;
    }
    const editing = state.rules.find(rule => rule.id === params.edit && rule.active);
    const type = editing?.type || (params.ruleType === 'bedside' ? 'bedside' : 'teaching');
    const weekdayOptions = weekdays.map((day, dayIndex) => ({ id: String(dayIndex), name: '周' + day }));
    const departments = state.departments.map(item => ({ id: item.id, name: item.name }));
    const rules = state.rules.map(rule => `<div class="rule-row">
      <div class="rule-main"><div class="task-heading"><strong>${nameOf(state.departments, rule.deptId)}</strong>
      <span class="pill ${rule.active ? 'green' : 'gray'}">${rule.active ? '已启用' : '已停用'}</span></div>
      <p>${app.escape(app.label(rule.type))} · ${rule.type === 'teaching' ? '每两周' : '每周'}周${weekdays[rule.weekday]} · ${app.escape(app.fmtDate(rule.startDate))} 起</p></div>
      ${rule.active ? `<div class="rule-actions">${button('编辑', 'edit', app.escape(rule.id), 'quiet')}${button('停用', 'disable', app.escape(rule.id), 'danger')}</div>` : ''}
    </div>`).join('');
    return `${heading}
      <div class="settings-layout">
        <section class="card">
          <div class="card-head"><div><h2>${editing ? '编辑排班' : '新增排班'}</h2><p>根据生效日期和固定执行日生成任务。</p></div>${editing ? button('取消编辑', 'edit', '', 'quiet') : ''}</div>
          <form data-form="rule" class="stack" data-rule-id="${app.escape(editing?.id || '')}">
            <div class="field-grid">
              <label class="field"><span>业务类型</span><select name="type" required>${optionList(modules.filter(module => ['teaching', 'bedside'].includes(module.id)).map(module => ({ id: module.id, name: module.title })), type)}</select></label>
              <label class="field"><span>科室</span><select name="deptId" required>${optionList(departments, editing?.deptId || '', '请选择科室')}</select></label>
              <label class="field"><span>固定执行日</span><select name="weekday" required>${optionList(weekdayOptions, String(editing?.weekday ?? 3))}</select></label>
              <label class="field"><span>生效日期</span><input name="startDate" type="date" value="${app.escape(editing?.startDate || app.today())}" required></label>
            </div>
            <p class="muted form-note">教学查房每两周排一次，床头带教每周排一次。</p>
            <div class="schedule-preview" data-schedule-preview aria-live="polite"></div>
            <div class="form-actions"><button class="btn primary" type="submit">${editing ? '保存变更' : '保存排班'}</button></div>
          </form>
        </section>
        <section class="card rule-card">
          <div class="card-head"><h2>排班规则</h2><span class="pill blue">${state.rules.filter(rule => rule.active).length} 条启用</span></div>
          ${rules || empty('当前暂无排班规则。')}
        </section>
      </div>
      ${!app.remote ? `<section class="card activity-config">
        <div class="card-head"><div><h2>活动类型</h2><p>用于其他教学活动的上报表单。</p></div></div>
        <div class="activity-types">${state.activityTypes.map(item => `<span class="pill violet">${app.escape(item.name)}</span>`).join('')}</div>
        <form data-form="activity" class="type-form">
          <label class="field"><span>新活动类型</span><input name="name" placeholder="输入类型名称" maxlength="36" required></label>
          <button class="btn primary" type="submit">添加类型</button>
        </form>
      </section>` : '<div data-admin-extension></div><div data-reminder-extension></div><div data-backup-extension></div>'}
      ${app.remote && !editing ? `<section class="card record-section"><h2>批量排班</h2><p class="muted">同时选择科室和执行日，已有相同周期规则会跳过。</p>
        <form data-form="batch-rule" class="stack"><label class="field"><span>业务类型</span><select name="type"><option value="teaching">教学查房（每两周）</option><option value="bedside">床头带教（每周）</option></select></label>
        <fieldset><legend>科室</legend>${state.departments.filter(item => item.active !== false).map(item => `<label class="check-field"><input type="checkbox" name="deptIds" value="${app.escape(item.id)}">${app.escape(item.name)}</label>`).join('')}</fieldset>
        <fieldset><legend>执行日</legend>${weekdays.map((day, index) => `<label class="check-field"><input type="checkbox" name="weekdays" value="${index}">周${day}</label>`).join('')}</fieldset>
        <label class="field"><span>生效日期</span><input type="date" name="startDate" value="${app.today()}" required></label><button class="btn primary" type="submit">保存批量排班</button></form></section>` : ''}
      ${userSettings(state, params)}
      ${auditSection(state)}`;
  }

  function attach(view, host, params, app) {
    let writing = false;
    async function save(control, operation, message, next = () => app.go('settings')) {
      if (writing) return;
      writing = true;
      if (control) control.disabled = true;
      try {
        const result = await operation();
        if (!app.isCurrent()) return;
        app.toast(message);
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
        date: () => app.go(view, { ...params, date: value }),
        period: () => app.go(view, { ...params, date: value }),
        record: () => app.go('record', { id: value }),
        'new-report': () => app.go('report', { type: value, date: app.today() }),
        'unscheduled-report': () => app.go('report', { type: 'teaching', date: value, unscheduled: '1' }),
        'task-report': () => {
          const item = task();
          if (!item) return;
          const followUp = item.type === 'bedside' && taskStatus(item, app.state()) === 'done';
          app.go('report', {
            type: item.type,
            taskId: followUp ? undefined : item.id,
            date: item.type === 'bedside' && !lateGrant(item, app.state()) ? app.today() : item.date
          });
        },
        'open-task': () => { const item = task(); if (item) app.go(item.type, { date: item.date, deptId: item.deptId }); },
        edit: () => app.go('settings', value ? { edit: value } : {}),
        'user-edit': () => app.go('settings', value ? { userEdit: value } : {}),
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
        if (['from', 'to'].includes(key)) {
          const start = dateValue(next.from, monthStart(app.today()));
          const end = dateValue(next.to, addDays(shiftMonth(monthStart(app.today()), 1), -1));
          if (end < start) next.to = start;
          if (app.remote && Date.parse(next.to || end) - Date.parse(start) >= 366 * 86_400_000) {
            event.target.value = params[key] || (key === 'from' ? monthStart(app.today()) : addDays(shiftMonth(monthStart(app.today()), 1), -1));
            app.toast('一次最多查询366天。');
            return;
          }
        }
        app.go(view, next);
      }
      const ruleForm = event.target.closest('form[data-form="rule"]');
      if (ruleForm) updateSchedulePreview(ruleForm, app);
    };
    host.onsubmit = (event) => {
      const kind = event.target.dataset.form;
      if (!kind) return;
      event.preventDefault();
      if (writing || app.actor()?.role !== 'admin') return;
      const data = new FormData(event.target);
      const control = event.submitter || event.target.querySelector('[type="submit"]');
      if (kind === 'batch-rule') {
        save(control, () => app.store.saveRules({ type: data.get('type'), deptIds: data.getAll('deptIds'),
          weekdays: data.getAll('weekdays').map(Number), startDate: data.get('startDate') }), '批量排班已保存');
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
        }), '用户已保存', user => app.go('settings', { userEdit: user.id }));
      } else if (kind === 'late') {
        save(control, () => app.store.authorizeLate(event.target.dataset.taskId, { reason: String(data.get('reason')).trim() }),
          '已授权48小时补报', () => app.go(view, params));
      }
    };
    const ruleForm = host.querySelector('form[data-form="rule"]');
    if (ruleForm) updateSchedulePreview(ruleForm, app);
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
    if (adminHost && window.RoundAdmin) releases.push(RoundAdmin.render(adminHost, params, app));
    const reminderHost = host.querySelector('[data-reminder-extension]');
    if (reminderHost && window.RoundReminders) releases.push(RoundReminders.render(reminderHost, params, app));
    const backupHost = host.querySelector('[data-backup-extension]');
    if (backupHost && window.RoundBackup) releases.push(RoundBackup.render(backupHost, params, app));
    const historyHost = host.querySelector('[data-history-list]');
    if (historyHost) {
      const from = dateValue(params.from, monthStart(app.today()));
      const to = dateValue(params.to, addDays(shiftMonth(monthStart(app.today()), 1), -1));
      const query = { type: view, from, to: to >= from ? to : from, deptId: params.deptId,
        activityTypeId: view === 'other' ? params.activityTypeId : undefined };
      const records = state.records.filter(item => !item.voidedAt && item.type === view && item.date >= query.from && item.date <= query.to
        && (!query.deptId || item.deptId === query.deptId) && (!query.activityTypeId || item.activityTypeId === query.activityTypeId))
        .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
      releases.push(RoundLists.render(historyHost, { app, query, records, row: record => recordRow(record, state) }));
    }
    return () => releases.forEach(release => release?.());
  }

  window.RoundPages = { render };
}());
