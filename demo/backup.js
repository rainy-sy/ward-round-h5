(function (global) {
  'use strict';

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

  function when(value) {
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return '时间未知';
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short'
    }).format(date);
  }

  function sizeText(value) {
    const bytes = Number(value);
    if (!Number.isFinite(bytes) || bytes < 0) return '大小未知';
    return bytes < 1024 * 1024 ? (bytes / 1024).toFixed(1) + ' KB' : (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function render(host, params, app) {
    let disposed = false;
    let busy = false;
    const root = element('section', 'card stack record-section');
    host.replaceChildren(root);
    root.append(element('h2', '', '数据备份与恢复'));

    if (app.actor()?.role !== 'admin') {
      root.append(element('p', 'muted', '备份恢复需要教务管理员权限。'));
      return () => { disposed = true; };
    }
    if (!app.remote) {
      root.append(element('p', 'muted', '连接服务端后可备份及恢复账号、教学资料和附件。'));
      return () => { disposed = true; };
    }

    root.append(element('p', 'muted', '备份包含账号、业务资料及现场附件，请妥善保存下载文件。'));
    const create = button('创建备份', 'primary');
    const retry = button('刷新列表', 'quiet');
    const actions = element('div', 'form-actions');
    actions.append(create, retry);
    const error = element('p', 'flow-error');
    error.hidden = true;
    error.setAttribute('role', 'alert');
    const status = element('p', 'muted', '正在读取备份列表…');
    status.setAttribute('role', 'status');
    const list = element('div', 'stack');
    root.append(actions, error, status, list);

    function alive() {
      return !disposed && app.isCurrent();
    }

    async function run(work, success) {
      if (busy || !alive()) return;
      busy = true;
      error.hidden = true;
      const controls = Array.from(root.querySelectorAll('button,input'));
      controls.forEach(control => { control.disabled = true; });
      root.setAttribute('aria-busy', 'true');
      try {
        const result = await work();
        if (alive()) success(result);
      } catch (cause) {
        if (!alive() || app.handleError(cause)) return;
        status.textContent = '操作未完成。';
        error.textContent = cause.message || '备份操作失败，请重试。';
        error.hidden = false;
      } finally {
        busy = false;
        root.removeAttribute('aria-busy');
        controls.forEach(control => { control.disabled = false; });
      }
    }

    function renderList(result) {
      const backups = Array.isArray(result) ? result : result?.backups;
      if (!Array.isArray(backups) || backups.some(item => !item || typeof item.id !== 'string')) {
        throw new Error('备份列表无法读取，请重试。');
      }
      status.textContent = backups.length ? '共 ' + backups.length + ' 份备份' : '暂无备份。';
      list.replaceChildren();
      for (const backup of backups) {
        const item = element('article', 'stack media-attachment');
        item.append(element('strong', '', when(backup.createdAt)));
        item.append(element('p', 'muted', sizeText(backup.size)));
        const rowActions = element('div', 'form-actions');
        const download = element('a', 'btn secondary', '下载备份');
        download.href = '/api/backups/' + encodeURIComponent(backup.id) + '/download';
        download.download = backup.name || '教学查房备份.json.gz';
        const open = button('恢复这份备份', 'danger');
        rowActions.append(download, open);
        const form = element('form', 'stack');
        form.hidden = true;
        form.append(element('p', 'muted', '恢复前会自动备份当前资料。恢复后所有账号需要重新登录，并使用所选备份中的密码。'));
        const label = element('label', 'field');
        const confirmation = element('input');
        confirmation.name = 'confirmation';
        confirmation.type = 'text';
        confirmation.required = true;
        confirmation.pattern = '恢复备份';
        confirmation.maxLength = 4;
        confirmation.autocomplete = 'off';
        label.append(element('span', '', '输入“恢复备份”确认'), confirmation);
        const restore = button('确认恢复', 'danger');
        restore.type = 'submit';
        const cancel = button('取消', 'quiet');
        const confirmActions = element('div', 'form-actions');
        confirmActions.append(restore, cancel);
        form.append(label, confirmActions);
        open.onclick = () => {
          if (busy) return;
          form.hidden = false;
          confirmation.value = '';
          confirmation.focus();
        };
        cancel.onclick = () => { form.hidden = true; };
        form.onsubmit = event => {
          event.preventDefault();
          if (!form.reportValidity() || confirmation.value !== '恢复备份') return;
          status.textContent = '正在恢复备份…';
          run(() => app.store.restoreBackup(backup.id, confirmation.value), () => {
            app.toast('备份已恢复，请重新登录');
            app.go('home');
            global.location.reload();
          });
        };
        item.append(rowActions, form);
        list.append(item);
      }
    }

    function refresh() {
      status.textContent = '正在读取备份列表…';
      run(() => app.store.backups(), renderList);
    }

    create.onclick = () => {
      status.textContent = '正在创建备份…';
      run(() => app.store.createBackup(), () => {
        app.toast('备份已创建');
        app.go('settings');
      });
    };
    retry.onclick = refresh;
    refresh();
    return () => { disposed = true; };
  }

  global.RoundBackup = { render };
})(globalThis);
