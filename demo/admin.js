(function (global) {
  'use strict';

  const applicationNames = {
    teaching: '教学查房',
    'non-teaching': '非教学日查房',
    bedside: '床头带教',
    other: '其他教学活动'
  };
  const roles = [
    { id: 'admin', name: '教务管理员' },
    { id: 'staff', name: '科室人员' }
  ];

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = String(text);
    return node;
  }

  function button(text, style = 'secondary') {
    const control = element('button', 'btn ' + style, text);
    control.type = 'button';
    return control;
  }

  function field(label, control) {
    const wrapper = element('label', 'field');
    wrapper.append(element('span', '', label), control);
    return wrapper;
  }

  function input(name, type = 'text', required = true) {
    const control = element('input');
    control.name = name;
    control.type = type;
    control.required = required;
    if (type === 'text') control.maxLength = 80;
    return control;
  }

  function select(name, options, value = '', placeholder) {
    const control = element('select');
    control.name = name;
    if (placeholder) control.add(new Option(placeholder, ''));
    for (const option of options) control.add(new Option(option.name, option.id));
    control.value = value;
    control.required = true;
    return control;
  }

  function enabledSelect() {
    return select('active', [
      { id: 'true', name: '已启用' },
      { id: 'false', name: '已停用' }
    ], 'true');
  }

  function availableOptions(items, selectedId) {
    return items.filter(item => item.active !== false || item.id === selectedId).map(item => ({
      id: item.id,
      name: item.name + (item.active === false ? '（已停用）' : '')
    }));
  }

  function setOptions(control, items, selectedId, placeholder) {
    control.replaceChildren(new Option(placeholder, ''));
    for (const item of availableOptions(items, selectedId)) control.add(new Option(item.name, item.id));
    control.value = selectedId || '';
  }

  function displayName(items, id) {
    return items.find(item => item.id === id)?.name || '未找到对应资料';
  }

  function dateRange(state) {
    const now = state.asOf ? new Date(state.asOf) : new Date();
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(now).map(part => [part.type, part.value]));
    const end = new Date(Date.UTC(Number(parts.year), Number(parts.month), 0)).getUTCDate();
    return { from: parts.year + '-' + parts.month + '-01', to: parts.year + '-' + parts.month + '-' + end };
  }

  function render(host, settingsSection, params, app) {
    let disposed = false;
    let writing = false;
    const root = element('div', 'admin-extension stack');
    host.replaceChildren(root);

    if (app.actor()?.role !== 'admin') {
      root.append(element('p', 'empty', '管理配置需要教务管理员权限。'));
      return () => { disposed = true; };
    }
    const temporary = settingsSection === 'temporary';
    const goals = settingsSection === 'goals';
    if (!app.remote && (!temporary || !app.store.saveTemporaryTask) && (!goals || !app.store.saveActivityPlan)) {
      const title = temporary ? '临时任务' : goals ? '活动目标' : '业务资料与应用配置';
      const note = element('section', 'card stack');
      note.append(element('h2', '', title), element('p', 'muted', '启动共享服务后可管理' + title + '。'));
      root.append(note);
      return () => { disposed = true; };
    }

    const state = app.state();
    const departments = state.departments || [];
    const teachers = state.teachers || [];
    const activityTypes = state.activityTypes || [];
    const plans = state.activityPlans || [];

    function alive() {
      return !disposed && app.isCurrent();
    }

    async function save(operation, message, error, adminSection) {
      if (writing || !alive()) return;
      writing = true;
      error.hidden = true;
      const controls = Array.from(root.querySelectorAll('button,input,select,textarea'));
      const disabled = controls.map(control => control.disabled);
      controls.forEach(control => { control.disabled = true; });
      root.setAttribute('aria-busy', 'true');
      try {
        await operation();
        if (!alive()) return;
        app.toast(message);
        app.go('settings', { section: settingsSection, panel: params?.panel, adminSection });
      } catch (cause) {
        if (!alive() || app.handleError(cause)) return;
        error.textContent = cause.message || '保存失败，请重试。';
        error.hidden = false;
      } finally {
        writing = false;
        controls.forEach((control, index) => { control.disabled = disabled[index]; });
        root.removeAttribute('aria-busy');
      }
    }

    function section(title, count, key) {
      const details = element('details', 'card admin-section');
      // 每个区块归属到「一级分区 + 二级面板」，切页时只显示属于当前页的区块。
      const sectionByKey = { departments: 'departments', teachers: 'teachers',
        activityTypes: 'activity', activityPlans: 'goals', temporaryTasks: 'temporary',
        applications: 'system', integrations: 'system' };
      const panelByKey = { applications: 'apps', integrations: 'apps' };
      const owned = sectionByKey[key] === settingsSection
        && (!panelByKey[key] || panelByKey[key] === params?.panel);
      details.dataset.adminSection = key;
      details.hidden = !owned;
      details.open = owned && (params?.adminSection === key || key !== 'applications');
      const summary = element('summary', 'admin-summary');
      summary.append(element('span', 'admin-summary-title', title));
      summary.append(element('span', 'pill gray', count));
      const body = element('div', 'admin-section-body stack');
      details.append(summary, body);
      root.append(details);
      return { details, body };
    }

    function errorMessage() {
      const error = element('p', 'flow-error');
      error.hidden = true;
      error.setAttribute('role', 'alert');
      return error;
    }

    function emptyList(list, text) {
      if (!list.childElementCount) list.append(element('p', 'empty', text));
    }

    // 当前面板只有一两个区块时没有折叠必要，直接展开并去掉箭头。
    function settleSections() {
      const visible = Array.from(root.querySelectorAll('.admin-section')).filter(node => !node.hidden);
      if (!visible.length || visible.length > 2) return;
      for (const node of visible) {
        node.classList.add('admin-section-solo');
        node.open = true;
      }
    }

    function editorSection(title, items, key, setup, method) {
      const part = section(title, items.length + ' 项', key);
      const toolbar = element('div', 'admin-toolbar');
      const add = button('＋ 新增', 'secondary');
      add.dataset.adminAdd = '';
      toolbar.append(add);
      const form = element('form', 'stack admin-form');
      const heading = element('h3');
      const fields = element('div', 'field-grid');
      const error = errorMessage();
      const submit = button('保存', 'primary');
      submit.type = 'submit';
      const cancel = button('取消编辑', 'quiet');
      const actions = element('div', 'form-actions');
      actions.append(submit, cancel);
      const controls = setup(fields);
      const active = enabledSelect();
      fields.append(field('状态', active));
      form.append(heading, fields, error, actions);
      const list = element('div', 'admin-list');
      part.body.append(toolbar, form, list);
      let editing;

      function reset() {
        editing = undefined;
        form.hidden = true;
        add.hidden = false;
        error.hidden = true;
        active.value = 'true';
        controls.fill();
      }

      function edit(item) {
        editing = item;
        heading.textContent = (editing ? '编辑' : '新增') + title.replace('管理', '');
        form.hidden = false;
        add.hidden = true;
        error.hidden = true;
        active.value = item?.active === false ? 'false' : 'true';
        controls.fill(item);
        part.details.open = true;
        form.querySelector('input,select')?.focus({ preventScroll: true });
        form.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }

      cancel.onclick = reset;
      add.onclick = () => edit();
      form.onsubmit = event => {
        event.preventDefault();
        if (!form.reportValidity()) return;
        const data = controls.value();
        save(() => method({ ...data, ...(editing ? { id: editing.id } : {}), active: active.value === 'true' }),
          title.replace('管理', '') + '已保存', error, key);
      };

      for (const item of items) {
        const row = element('div', 'admin-item');
        const main = element('div', 'admin-item-main');
        const label = element('div', 'admin-item-title');
        label.append(element('strong', '', controls.title(item)));
        label.append(element('span', 'pill ' + (item.active === false ? 'gray' : 'green'), item.active === false ? '已停用' : '已启用'));
        main.append(label);
        const description = controls.description?.(item);
        if (description) main.append(element('p', 'muted', description));
        const rowActions = element('div', 'admin-item-actions');
        const editButton = button('编辑', 'quiet');
        editButton.onclick = () => edit(item);
        rowActions.append(editButton);
        const rowError = errorMessage();
        if (item.active !== false) {
          const disable = button('停用', 'danger');
          disable.onclick = () => {
            if (writing || !global.confirm('停用“' + controls.title(item) + '”？历史资料会保留。')) return;
            save(() => method({ ...controls.existing(item), id: item.id, active: false }), '已停用', rowError, key);
          };
          rowActions.append(disable);
        }
        row.append(main, rowActions, rowError);
        list.append(row);
      }
      emptyList(list, '暂无' + title.replace('管理', '') + '。');
      reset();
    }

    if (temporary) {
      const tasks = state.tasks.filter(task => task.source === 'temporary').sort((a, b) => b.date.localeCompare(a.date));
      const part = section('临时任务', tasks.length + ' 项', 'temporaryTasks');

      const form = element('form', 'stack admin-form');
      const heading = element('h3');
      const fields = element('div', 'field-grid');
      const department = select('deptId', [], '', '请选择科室');
      const type = select('activityTypeId', [], '', '请选择活动类型');
      const date = input('date', 'date');
      const title = input('title');
      title.maxLength = 80;
      const note = element('textarea');
      note.name = 'note';
      note.maxLength = 500;
      const titleField = field('任务主题', title);
      titleField.classList.add('temporary-task-wide');
      const noteField = field('任务说明（选填）', note);
      noteField.classList.add('temporary-task-wide');
      fields.append(field('负责科室', department), field('活动类型', type), field('执行日期', date), titleField, noteField);

      const error = errorMessage();
      const actions = element('div', 'form-actions');
      const submit = button('发布任务', 'primary');
      submit.type = 'submit';
      const cancel = button('取消编辑', 'quiet');
      actions.append(submit, cancel);
      form.append(heading, fields, error, actions);
      form.hidden = true;
      const list = element('div', 'admin-list');
      part.body.append(element('p', 'muted', '发布后，负责科室有权限的人员可从工作台查看任务并上报。新建入口在页面顶部，这里只做查看与撤销。'),
        form, list);

      let editing;
      function openTask(item) {
        editing = item;
        heading.textContent = item ? '编辑临时任务' : '新建临时任务';
        submit.textContent = item ? '保存修改' : '发布任务';
        setOptions(department, departments, item?.deptId, '请选择科室');
        setOptions(type, activityTypes, item?.activityTypeId, '请选择活动类型');
        const today = app.today();
        date.min = item && item.date < today ? item.date : today;
        date.value = item?.date || today;
        title.value = item?.title || '';
        note.value = item?.note || '';
        error.hidden = true;
        form.hidden = false;
        department.focus({ preventScroll: true });
        form.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
      cancel.onclick = () => {
        form.hidden = true;
      };
      form.onsubmit = event => {
        event.preventDefault();
        if (!form.reportValidity()) return;
        if (date.value < app.today() && date.value !== editing?.date) {
          error.textContent = '调整后的执行日期须为今天或以后。';
          error.hidden = false;
          date.focus();
          return;
        }
        const data = {
          ...(editing ? { id: editing.id } : {}),
          deptId: department.value, activityTypeId: type.value, date: date.value,
          title: title.value.trim(), note: note.value.trim()
        };
        save(() => app.store.saveTemporaryTask(data), editing ? '临时任务已更新' : '临时任务已发布', error, 'temporaryTasks');
      };

      for (const task of tasks) {
        const status = app.store.status(task, state);
        const row = element('div', 'admin-item');
        const main = element('div', 'admin-item-main');
        const label = element('div', 'admin-item-title');
        label.append(element('strong', '', task.title), element('span', 'pill ' + (status === 'cancelled' ? 'gray' : status),
          app.statusLabel(status)));
        main.append(label, element('p', 'muted', [displayName(departments, task.deptId),
          displayName(activityTypes, task.activityTypeId), task.date].join(' · ')));
        if (task.note) main.append(element('p', 'muted temporary-task-note', task.note));
        row.append(main);
        const rowError = errorMessage();
        if (['waiting', 'due', 'overdue'].includes(status)) {
          const rowActions = element('div', 'admin-item-actions');
          const edit = button('编辑', 'quiet');
          edit.onclick = () => openTask(task);
          const revoke = button('撤销', 'danger');
          revoke.onclick = () => {
            if (writing || !global.confirm('撤销“' + task.title + '”？科室人员将不再看到这条待办。')) return;
            save(() => app.store.saveTemporaryTask({ id: task.id, cancel: true }), '临时任务已撤销', rowError, 'temporaryTasks');
          };
          rowActions.append(edit, revoke);
          row.append(rowActions);
        } else if (status === 'done' || status === 'late') {
          const record = state.records.find(item => item.taskId === task.id && !item.voidedAt);
          if (record) {
            const link = button('看记录', 'quiet');
            link.onclick = () => app.go('record', { id: record.id });
            row.append(link);
          }
        }
        row.append(rowError);
        list.append(row);
      }
      emptyList(list, '还没有临时任务。');
      settleSections();
      return () => { disposed = true; };
    }

    if (goals) {
      root.append(element('p', 'muted admin-goal-intro',
        '按科室、活动类型和日期统计有效记录。自主上报和临时任务完成记录都可计入目标。'));
      editorSection('活动目标', plans, 'activityPlans', fields => {
        const department = select('deptId', availableOptions(departments), '', '请选择科室');
        const type = select('activityTypeId', availableOptions(activityTypes), '', '请选择活动类型');
        const from = input('from', 'date');
        const to = input('to', 'date');
        const target = input('target', 'number');
        target.min = '0';
        target.max = '100000';
        target.step = '1';
        fields.append(field('科室', department), field('活动类型', type), field('开始日期', from),
          field('结束日期', to), field('目标次数', target));
        const hint = element('p', 'muted admin-plan-hint', '目标填 0 表示本期无次数要求。统计包含起止日期当天。');
        fields.append(hint);
        from.onchange = () => { to.min = from.value; };
        return {
          fill(item) {
            const range = dateRange(state);
            setOptions(department, departments, item?.deptId, '请选择科室');
            setOptions(type, activityTypes, item?.activityTypeId, '请选择活动类型');
            from.value = item?.from || range.from;
            to.value = item?.to || range.to;
            to.min = from.value;
            target.value = item?.target ?? '';
          },
          value: () => ({ deptId: department.value, activityTypeId: type.value, from: from.value, to: to.value, target: Number(target.value) }),
          existing: item => ({ deptId: item.deptId, activityTypeId: item.activityTypeId, from: item.from, to: item.to, target: item.target }),
          title: item => displayName(departments, item.deptId) + ' · ' + displayName(activityTypes, item.activityTypeId),
          description: item => item.from + ' 至 ' + item.to + ' · ' + (Number(item.target) === 0 ? '本期无要求' : '目标 ' + item.target + ' 次')
        };
      }, value => app.store.saveActivityPlan(value));
      settleSections();
      return () => { disposed = true; };
    }

    editorSection('科室', departments, 'departments', fields => {
      const name = input('name');
      fields.append(field('科室名称', name));
      return {
        fill: item => { name.value = item?.name || ''; },
        value: () => ({ name: name.value.trim() }),
        existing: item => ({ name: item.name }),
        title: item => item.name
      };
    }, value => app.store.saveDepartment(value));

    // 教师名录已改为账号的派生视图：新增/改名/调科/停用统一在「系统 › 账号」完成，
    // 这里只展示结果，避免两个入口各自写入导致名单再次分叉。
    const teacherPanel = section('教师名录', teachers.length + ' 人', 'teachers');
    teacherPanel.body.append(element('p', 'muted',
      '教师名单由「系统 › 账号」里的科室人员账号自动生成，新增、调科、停用都在账号里完成。'));
    const account = button('去账号管理');
    account.onclick = () => app.go('settings', { section: 'system', panel: 'accounts' });
    teacherPanel.body.append(account);
    if (!teachers.length) {
      teacherPanel.body.append(element('p', 'empty', '暂无带教教师，请先在账号管理里新增科室人员账号。'));
    }
    for (const teacher of teachers) {
      const row = element('div', 'admin-item');
      const main = element('div', 'admin-item-main');
      const title = element('div', 'admin-item-title');
      title.append(element('strong', '', teacher.name));
      title.append(element('span', 'pill ' + (teacher.active === false ? 'gray' : 'green'), teacher.active === false ? '已停用' : '已启用'));
      main.append(title, element('p', 'muted', displayName(departments, teacher.deptId)));
      row.append(main);
      teacherPanel.body.append(row);
    }

    editorSection('活动类型', activityTypes, 'activityTypes', fields => {
      const name = input('name');
      fields.append(field('活动类型名称', name));
      return {
        fill: item => { name.value = item?.name || ''; },
        value: () => ({ name: name.value.trim() }),
        existing: item => ({ name: item.name }),
        title: item => item.name
      };
    }, value => app.store.saveActivityType(value));

    const applicationSection = section('应用开关', '4 个应用', 'applications');
    for (const [id, defaultName] of Object.entries(applicationNames)) {
      const application = (state.applications || []).find(item => item.id === id)
        || { id, name: defaultName, enabled: true, allowedRoles: ['admin', 'staff'] };
      const form = element('form', 'stack admin-application');
      const name = input('name');
      name.value = application.name || defaultName;
      const enabled = select('enabled', [
        { id: 'true', name: '已开启' }, { id: 'false', name: '已关闭' }
      ], application.enabled === false ? 'false' : 'true');
      const fields = element('div', 'field-grid');
      fields.append(field('显示名称', name), field('应用状态', enabled));
      const roleGroup = element('fieldset', 'admin-roles');
      roleGroup.append(element('legend', '', '允许使用的角色'));
      const allowed = Array.isArray(application.allowedRoles) ? application.allowedRoles : ['admin', 'staff'];
      const roleControls = roles.map(role => {
        const control = input('allowedRoles', 'checkbox', false);
        control.value = role.id;
        // 教务管理员在后端直接放行，这里是锁定项而不是可取消的开关，避免给出无效控制。
        const fixed = role.id === 'admin';
        control.checked = fixed || allowed.includes(role.id);
        control.disabled = fixed;
        const wrapper = element('label', 'check-field' + (fixed ? ' is-fixed' : ''));
        if (fixed) wrapper.title = '教务管理员始终可用，不能关闭';
        wrapper.append(control, document.createTextNode(role.name));
        roleGroup.append(wrapper);
        return control;
      });
      const hint = element('p', 'muted');
      function updateHint() {
        hint.textContent = enabled.value === 'false'
          ? '保存后科室人员不能进入此应用；教务保留全院管理权限。'
          : '科室人员按角色及个人应用权限使用；教务保留全院管理权限。';
        hint.hidden = !hint.textContent;
      }
      enabled.onchange = updateHint;
      roleControls.forEach(control => { control.onchange = updateHint; });
      updateHint();
      const error = errorMessage();
      const submit = button('保存配置', 'primary');
      submit.type = 'submit';
      form.append(element('h3', '', defaultName), fields, roleGroup, hint, error, submit);
      form.onsubmit = event => {
        event.preventDefault();
        if (!form.reportValidity()) return;
        save(() => app.store.saveApplication({
          id, name: name.value.trim(), enabled: enabled.value === 'true',
          allowedRoles: roleControls.filter(control => control.checked || control.value === 'admin').map(control => control.value)
        }), '应用配置已保存', error, 'applications');
      };
      applicationSection.body.append(form);
    }

    // 外部服务属于「系统 › 应用与接入」，只在该面板渲染，避免串到科室/教师等页面。
    if (app.remote && settingsSection === 'system' && params?.panel === 'apps') renderIntegrations(root, app, alive);

    settleSections();

    return () => { disposed = true; };
  }

  const integrationLabels = {
    dingtalk: '钉钉扫码登录', transcribe: 'AI 语音转写',
    summarize: 'AI 纪要总结', notify: '钉钉群机器人', notifyUser: '钉钉工作通知（个人）'
  };

  async function renderIntegrations(root, app, alive) {
    const card = element('details', 'card admin-section');
    const summary = element('summary', 'admin-summary');
    summary.append(element('span', 'admin-summary-title', '外部服务接入'));
    summary.append(element('span', 'pill gray', '占位就绪'));
    card.append(summary);
    const body = element('div', 'admin-section-body stack');
    card.append(body);
    body.append(element('p', 'muted', '五个对接通道的代码与入口均已就绪。标注"待接入"的通道无需开发，配置对应环境变量或账号后即可启用。'));
    root.append(card);

    let status;
    try { status = await app.store.integrationStatus(); }
    catch (error) { body.append(element('p', 'flow-error', '读取接入状态失败：' + error.message)); return; }
    if (!alive()) return;

    const list = element('div', 'integration-grid');
    for (const [key, label] of Object.entries(integrationLabels)) {
      const item = status[key] || {};
      const row = element('div', 'integration-item');
      const badge = element('span', 'pill ' + (item.configured ? 'green' : 'gray'), item.configured ? '已接入' : '待接入');
      row.append(badge, element('strong', '', label), element('p', 'muted', item.detail || ''));
      if (!item.configured) {
        const req = element('code', 'integration-req', (item.required || []).join('、'));
        row.append(req);
      }
      list.append(row);
    }
    body.append(list);
    if (typeof app.toast === 'function' && status.notify?.configured) {
      const test = button('发送一条测试通知');
      test.onclick = async () => {
        test.disabled = true;
        try {
          const result = await app.store.notifyTest('这是一条来自教学查房系统的测试提醒。');
          app.toast(result.sent ? '测试通知已发送到钉钉。' : '当前通道未启用，未发送通知。');
        } catch (error) { app.toast('发送失败：' + error.message); }
        finally { test.disabled = false; }
      };
      body.append(test);
    }
  }

  global.RoundAdmin = { render };
})(globalThis);
