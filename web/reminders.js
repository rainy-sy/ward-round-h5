(function (global) {
  'use strict';

  const typeNames = global.RoundStore.labels;

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = String(text);
    return node;
  }

  function button(text, style = 'secondary') {
    const node = element('button', 'btn ' + style, text);
    node.type = 'button';
    return node;
  }

  function field(label, control) {
    const node = element('label', 'field');
    node.append(element('span', '', label), control);
    return node;
  }

  function selection(name, values) {
    const node = element('select');
    node.name = name;
    for (const [id, text] of values) node.add(new Option(text, id));
    return node;
  }

  function reminderDay(type, offsetDays) {
    if (offsetDays === 'window-end') return '排班当天';
    const activity = type === 'teaching' ? '查房' : '活动';
    if (offsetDays === 0) return activity + '当天';
    if (offsetDays === 1) return activity + '次日';
    return activity + '前 ' + Math.abs(offsetDays) + ' 天';
  }

  function timeText(value) {
    const time = new Date(value);
    return Number.isFinite(time.getTime())
      ? new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short' }).format(time)
      : '—';
  }

  function render(host, params, app) {
    let disposed = false;
    let busy = false;
    let editing;
    const root = element('section', 'card stack');
    host.replaceChildren(root);
    root.append(element('h2', '', '任务提醒配置'));
    if (!app.remote || app.actor()?.role !== 'admin') {
      root.append(element('p', 'muted', '请使用服务端的教务管理员账号管理提醒。'));
      return () => { disposed = true; };
    }
    const state = app.state();
    const rules = state.reminderRules || [];
    const jobs = [...(state.notificationJobs || [])]
      .sort((first, second) => second.createdAt.localeCompare(first.createdAt)).slice(0, 100);
    const nameOf = (items, id, fallback) => items?.find((item) => item.id === id)?.name || fallback;
    const scheduler = state.reminderScheduler;
    const channel = element('div', 'card-head');
    const status = element('span', 'muted', '正在查询…');
    channel.append(element('strong', '', '钉钉工作通知'), status);
    root.append(channel);
    app.store.integrationStatus().then(result => {
      if (disposed) return;
      const enabled = result.notifyUser?.configured;
      status.textContent = enabled ? '已配置' : '未配置，暂不推送';
      status.className = 'pill ' + (enabled ? 'green' : 'amber');
    }).catch(() => { if (!disposed) status.textContent = '暂时无法查看'; });
    root.append(element('p', 'muted', '优先提醒指定教师。未指定或教师不能上报时，提醒本科室可上报人员。'));
    if (scheduler?.lastError || !scheduler?.enabled) {
      root.append(element('p', 'media-hint-warn', scheduler?.lastError ? '自动检查失败，请手动检查提醒。'
        : scheduler ? '自动检查已停用。' : '暂时无法获取自动检查状态。'));
    }
    const form = element('form', 'stack');
    const formTitle = element('h3', '', '新增提醒规则');
    const grid = element('div', 'field-grid');
    const type = selection('type', Object.entries(typeNames).filter(([k])=>global.RoundStore.scheduledTypes.includes(k)));
    const department = selection('deptId', [
      ['', '全部启用科室'],
      ...(state.departments || []).map((item) => [item.id, item.name + (item.active === false ? '（已停用）' : '')])
    ]);
    const at = element('input');
    at.type = 'time';
    at.name = 'at';
    at.required = true;
    at.value = '09:00';
    const offset = selection('offsetDays', []);
    const enabled = selection('enabled', [['true', '已启用'], ['false', '已停用']]);
    const submit = button('保存提醒规则', 'primary');
    submit.type = 'submit';
    const reset = button('取消编辑', 'quiet');
    reset.hidden = true;
    const error = element('p', 'flow-error');
    error.setAttribute('role', 'alert');
    error.hidden = true;
    grid.append(field('业务类型', type), field('提醒科室', department), field('北京时间', at),
      field('提醒日期', offset), field('规则状态', enabled));
    const actions = element('div', 'form-actions');
    actions.append(submit, reset);
    form.append(formTitle, grid, error, actions);
    root.append(form);

    function alive() {
      return !disposed && (typeof app.isCurrent !== 'function' || app.isCurrent());
    }

    function setOffsets(value = 0) {
      offset.replaceChildren();
      const days = [-7, -6, -5, -4, -3, -2, -1, 0, 1];
      const values = days;
      for (const day of values) offset.add(new Option(reminderDay(type.value, day), day));
      offset.value = values.map(String).includes(String(value)) ? String(value) : '0';
    }

    function edit(rule) {
      editing = rule;
      offset.disabled=type.disabled=department.disabled=Boolean(rule?.builtin);
      type.value = rule?.type || 'teaching';
      department.value = rule?.deptId || '';
      at.value = rule?.at || '09:00';
      enabled.value = rule?.enabled === false ? 'false' : 'true';
      setOffsets(rule?.atWindowEnd ? 0 : rule?.offsetDays ?? 0);
      if(rule?.builtin)offset.replaceChildren(new Option(rule.offsetDays?'排班次日':'排班当天',rule.offsetDays));
      formTitle.textContent = rule ? '编辑提醒规则' : '新增提醒规则';
      reset.hidden = !rule;
      error.hidden = true;
    }

    async function perform(operation, message) {
      if (busy || !alive()) return;
      busy = true;
      error.hidden = true;
      const controls = Array.from(root.querySelectorAll('button,input,select'));
      const previous = controls.map((control) => control.disabled);
      controls.forEach((control) => { control.disabled = true; });
      try {
        const result = await operation();
        if (!alive()) return;
        app.toast(typeof message === 'function' ? message(result) : message);
        app.go('settings', { section: 'system', panel: 'reminders' });
      } catch (failure) {
        if (!alive() || app.handleError?.(failure)) return;
        error.textContent = failure.message || '提醒配置保存失败，请重试。';
        error.hidden = false;
      } finally {
        busy = false;
        if (alive()) controls.forEach((control, index) => { control.disabled = previous[index]; });
      }
    }

    type.onchange = () => setOffsets(offset.value);
    reset.onclick = () => edit(null);
    form.onsubmit = (event) => {
      event.preventDefault();
      const body = {
        ...(editing ? { id: editing.id } : {}),
        type: type.value, deptId: department.value, at: at.value,
        offsetDays: offset.value === 'window-end' ? 0 : Number(offset.value),
        atWindowEnd: offset.value === 'window-end', enabled: enabled.value === 'true'
      };
      perform(() => app.store.saveReminder(body), '提醒规则已保存。');
    };
    edit(null);

    const list = element('div', 'stack');
    list.append(element('h3', '', '现有提醒规则'));
    if (!rules.length) list.append(element('p', 'muted', '尚未设置提醒规则。'));
    for (const rule of rules) {
      const row = element('div', 'rule-row');
      const details = element('div', 'rule-main');
      details.append(element('strong', '', (typeNames[rule.type] || '教学任务') + ' · '
        + (rule.deptId ? nameOf(state.departments, rule.deptId, '原科室') : '全部启用科室')));
      details.append(element('p', 'muted', (rule.builtin?(rule.offsetDays?'排班次日':'排班当天'):reminderDay(rule.type, rule.atWindowEnd ? 'window-end' : rule.offsetDays))
        + ' ' + rule.at + ' · ' + (rule.enabled ? '已启用' : '已停用')));
      const buttons = element('div', 'rule-actions');
      const editButton = button('编辑', 'quiet');
      editButton.onclick = () => { edit(rule); form.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); };
      const toggle = button(rule.enabled ? '停用' : '启用', rule.enabled ? 'danger' : 'secondary');
      toggle.onclick = () => perform(() => app.store.saveReminder({ id: rule.id, enabled: !rule.enabled }),
        rule.enabled ? '提醒规则已停用。' : '提醒规则已启用。');
      buttons.append(editButton, toggle);
      row.append(details, buttons);
      list.append(row);
    }
    root.append(list);

    const queue = element('details', 'stack');
    queue.append(element('summary', '', '最近提醒（' + jobs.length + '）'));
    const states = {
      sent:['已发送','green'], cancelled:['已取消','gray'], unconfirmed:['待确认','amber'],
      submitted:['待回执','blue'], sending:['发送中','blue'], failed:['发送失败','red']
    };
    for (const job of jobs) {
      const row = element('div', 'rule-row');
      const details = element('div', 'rule-main');
      details.append(element('strong', '', nameOf(state.users, job.userId, '原科室人员') + ' · '
        + nameOf(state.departments, job.deptId, '原科室') + ' · ' + (typeNames[job.type] || '教学任务')));
      details.append(element('p', 'muted', (job.message || '')+' '+timeText(job.scheduledAt || job.createdAt)));
      const [label, color] = states[job.status] || [
        job.channelStatus === 'retry' ? '等待重试' : job.channelStatus === 'unbound' ? '账号未绑定' : '未发送', 'amber'
      ];
      row.append(details, element('span', 'pill ' + color, label));
      queue.append(row);
    }
    if (state.notificationQueueInfo?.skippedToday) {
      root.append(element('p', 'media-hint-warn', '今日已达到提醒上限，另有 ' + state.notificationQueueInfo.skippedToday + ' 条未生成。'));
    }
    if (jobs.length) root.append(queue);
    return () => { disposed = true; };
  }

  global.RoundReminders = { render };
})(globalThis);
