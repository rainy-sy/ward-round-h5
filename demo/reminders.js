(function (global) {
  'use strict';

  const typeNames = global.RoundStore.labels;
  const weekdays = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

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
    if (offsetDays === 'window-end') return '任务窗口最后一天';
    if (type === 'bedside') return weekdays[offsetDays];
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
    root.append(element('p', 'muted', '有日期的周期任务和单次任务可以设置提醒，发给本科室所有有上报权限的在用账号。有人完成上报后，系统取消该任务待发送的提醒。'));
    root.append(element('p', 'muted', '当前尚未配置钉钉工作通知。规则检查只生成待接入提醒，队列中的条目尚未发送。'));
    const scheduler = state.reminderScheduler;
    const automatic = element('div', 'stack');
    automatic.append(element('h3', '', '自动检查'));
    if (scheduler) {
      automatic.append(element('span', 'pill ' + (scheduler.enabled ? 'green' : 'gray'),
        scheduler.enabled ? '自动检查已启用' : '自动检查已停用'));
      if (scheduler.enabled) {
        const interval = Number(scheduler.intervalMs);
        const frequency = Number.isFinite(interval) && interval > 0
          ? interval % 60000 === 0 ? '每 ' + (interval / 60000) + ' 分钟' : '每 ' + (interval / 1000) + ' 秒'
          : '定期';
        automatic.append(element('p', 'muted', '服务启动时检查一次，之后' + frequency + '检查规则并生成待接入提醒。'));
      } else {
        automatic.append(element('p', 'muted', '可使用下方按钮手动检查并生成待接入提醒。'));
      }
      if (scheduler.startedAt) automatic.append(element('p', 'muted', '本次服务启动于 ' + timeText(scheduler.startedAt)));
      automatic.append(element('p', 'muted', scheduler.lastCheckedAt
        ? '上次检查 ' + timeText(scheduler.lastCheckedAt) : '本次服务尚未完成自动检查。'));
      if (scheduler.lastResult && Number.isFinite(scheduler.lastResult.created) && Number.isFinite(scheduler.lastResult.cancelled)) {
        automatic.append(element('p', 'muted', '上次生成 ' + scheduler.lastResult.created + ' 条，取消 '
          + scheduler.lastResult.cancelled + ' 条；通知通道仍待接入。'));
      }
      if (scheduler.lastError) {
        const failure = element('p', 'flow-error', '最近自动检查失败，'
          + (typeof scheduler.lastError === 'string' ? scheduler.lastError : scheduler.lastError.message || '请稍后重试。'));
        failure.setAttribute('role', 'alert');
        automatic.append(failure);
      }
    } else {
      automatic.append(element('p', 'muted', '暂未获取自动检查状态，请刷新页面后查看。'));
    }
    root.append(automatic);
    const form = element('form', 'stack');
    const formTitle = element('h3', '', '新增提醒规则');
    const grid = element('div', 'field-grid');
    const type = selection('type', Object.entries(typeNames));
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
      const days = type.value === 'bedside' ? [0, 1, 2, 3, 4, 5, 6] : [-7, -6, -5, -4, -3, -2, -1, 0, 1];
      const values = [...days, 'window-end'];
      for (const day of values) offset.add(new Option(reminderDay(type.value, day), day));
      offset.value = values.map(String).includes(String(value)) ? String(value) : '0';
    }

    function edit(rule) {
      editing = rule;
      type.value = rule?.type || 'teaching';
      department.value = rule?.deptId || '';
      at.value = rule?.at || '09:00';
      enabled.value = rule?.enabled === false ? 'false' : 'true';
      setOffsets(rule?.atWindowEnd ? 'window-end' : rule?.offsetDays ?? 0);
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
      perform(() => app.store.saveReminder(body), '提醒规则已保存，钉钉工作通知尚未接入。');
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
      details.append(element('p', 'muted', reminderDay(rule.type, rule.atWindowEnd ? 'window-end' : rule.offsetDays)
        + ' ' + rule.at + ' · ' + (rule.enabled ? '已启用' : '已停用')));
      const buttons = element('div', 'rule-actions');
      const editButton = button('编辑', 'quiet');
      editButton.onclick = () => { edit(rule); form.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); };
      const toggle = button(rule.enabled ? '停用' : '启用', rule.enabled ? 'danger' : 'secondary');
      toggle.onclick = () => perform(() => app.store.saveReminder({ id: rule.id, enabled: !rule.enabled }),
        rule.enabled ? '提醒规则已停用。' : '提醒规则已启用，钉钉工作通知尚未接入。');
      buttons.append(editButton, toggle);
      row.append(details, buttons);
      list.append(row);
    }
    root.append(list);
    const check = button('检查并生成待接入提醒');
    check.onclick = () => perform(() => app.store.runReminders(), (result) =>
      '本次生成 ' + result.created + ' 条待接入提醒，取消 ' + result.cancelled + ' 条；尚未发送钉钉工作通知。');
    root.append(check);
    const queue = element('div', 'stack');
    queue.append(element('h3', '', '提醒队列'));
    queue.append(element('p', 'muted', '显示最近 100 条。待接入钉钉表示已生成提醒条目，尚未向人员发送。'));
    if (!jobs.length) queue.append(element('p', 'muted', '暂无提醒条目。'));
    for (const job of jobs) {
      const row = element('div', 'rule-row');
      const details = element('div', 'rule-main');
      details.append(element('strong', '', nameOf(state.users, job.userId, '原科室人员') + ' · '
        + nameOf(state.departments, job.deptId, '原科室') + ' · ' + (typeNames[job.type] || '教学任务')));
      details.append(element('p', 'muted', timeText(job.scheduledAt || job.createdAt)));
      details.append(element('p', 'muted', job.reason || '尚未配置钉钉工作通知'));
      row.append(details, element('span', 'pill ' + (job.status === 'cancelled' ? 'gray' : 'amber'),
        job.status === 'cancelled' ? '已取消' : '待接入钉钉'));
      queue.append(row);
    }
    const info = state.notificationQueueInfo;
    if (info) {
      queue.append(element('p', 'muted', info.policy
        + (info.droppedTotal ? ' 已累计截断 ' + info.droppedTotal + ' 条往日队列记录。' : '')
        + (info.skippedToday ? ' 今日因上限暂未生成 ' + info.skippedToday + ' 条。' : '')));
    }
    root.append(queue);
    return () => { disposed = true; };
  }

  global.RoundReminders = { render };
})(globalThis);
