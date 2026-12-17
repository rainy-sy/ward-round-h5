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

  function render(host, settingsSection, params, app) {
    let disposed = false;
    let writing = false;
    const root = element('div', 'admin-extension stack');
    host.replaceChildren(root);

    if (app.actor()?.role !== 'admin') {
      root.append(element('p', 'empty', '管理配置需要教务管理员权限。'));
      return () => { disposed = true; };
    }
    if (!app.remote) return () => { disposed = true; };

    const state = app.state();
    const departments = state.departments || [];
    const activityTypes = state.activityTypes || [];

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
      const sectionByKey = { departments: 'basics', activityTypes: 'system',
        applications: 'system', integrations: 'system' };
      const panelByKey = { departments: 'departments', activityTypes: 'activity',
        applications: 'apps', integrations: 'apps' };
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
      if (key === 'departments') {
        RoundPlanning.directoryButton(toolbar,app,()=>app.go('settings',{section:'basics',panel:'departments'}));
      }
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

      const members = key === 'departments' ? RoundPlanning.roster(state) : [];
      for (const item of items) {
        const row = element('div', 'admin-item');
        const main = element('div', 'admin-item-main');
        const label = element('div', 'admin-item-title');
        label.append(element('strong', '', controls.title(item)));
        label.append(element('span', 'pill ' + (item.active === false ? 'gray' : 'green'), item.active === false ? '已停用' : '已启用'));
        main.append(label);
        if (key === 'departments') {
          const drill = button(members.filter(person=>person.deptId===item.id).length+' 人 · 查看名册 ›','quiet');
          drill.classList.add('department-roster');
          drill.onclick=()=>app.go('settings',{section:'basics',panel:'people',deptId:item.id});
          main.append(drill);
        }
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
    applicationSection.body.append(element('p', 'muted', '教务管理员可使用全部应用。科室人员还需获得账号授权。'));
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
          ? '关闭后，科室人员将无法进入该应用。' : '';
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
    card.append(summary);
    const body = element('div', 'admin-section-body stack');
    card.append(body);
    root.append(card);

    let status;
    try { status = await app.store.integrationStatus(); }
    catch (error) { body.append(element('p', 'flow-error', '读取接入状态失败：' + error.message)); return; }
    if (!alive()) return;

    const list = element('div', 'integration-grid');
    for (const [key, label] of Object.entries(integrationLabels)) {
      const item = status[key] || {};
      const row = element('div', 'integration-item');
      const badge = element('span', 'pill ' + (item.configured ? 'green' : 'gray'), item.configured ? '已配置' : '未配置');
      row.append(element('strong', '', label), badge);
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
