(function (global) {
  'use strict';
  function render(host, { app, query, records = [], row, pageSize = 20, onRecord = id => app.go('record', { id }) }) {
    let disposed = false, busy = false, page = 1, shown = [], total = 0, generation = 0;
    const body = document.createElement('div');
    const controls = document.createElement('div');
    const notice = document.createElement('p');
    body.className = 'paged-records'; controls.className = 'form-actions'; notice.className = 'muted';
    notice.setAttribute('role', 'status');
    host.replaceChildren(body, notice, controls);
    function button(label, operation, disabled) {
      const node = document.createElement('button');
      node.type = 'button'; node.className = 'btn secondary'; node.textContent = label;
      node.disabled = disabled || busy; node.onclick = operation; return node;
    }
    function paint() {
      body.innerHTML = shown.length ? shown.map(record => row(record)).join('') : '<p class="empty">暂无符合条件的有效记录。</p>';
      notice.textContent = total ? `共 ${total} 条，当前显示 ${shown.length} 条，第 ${page} 页` : '';
      controls.hidden = total === 0;
      controls.replaceChildren(
        button('上一页', () => load(page - 1), page <= 1),
        button('下一页', () => load(page + 1), page * pageSize >= total),
        button('加载更多', () => load(page + 1, true), page * pageSize >= total)
      );
    }
    async function load(nextPage, append = false) {
      if (disposed || busy || nextPage < 1) return;
      busy = true; const version = ++generation;
      for (const control of controls.children) control.disabled = true;
      notice.textContent = '正在加载记录…';
      try {
        const result = app.remote
          ? await app.store.records({ ...query, page: nextPage, pageSize })
          : { records: records.slice((nextPage - 1) * pageSize, nextPage * pageSize), total: records.length };
        if (disposed || !app.isCurrent() || version !== generation) return;
        shown = append ? [...shown, ...result.records] : result.records;
        total = result.total; page = nextPage;
        busy = false; paint();
      } catch (error) {
        if (disposed || !app.isCurrent()) return;
        busy = false;
        if (app.handleError(error)) return;
        notice.textContent = error.message || '记录加载失败，请重试。';
        controls.replaceChildren(button('重试', () => load(nextPage, append), false));
      }
    }
    body.onclick = event => {
      const target = event.target.closest('[data-record], [data-action="record"]');
      if (!target) return;
      event.stopPropagation();
      onRecord(target.dataset.record || target.dataset.value);
    };
    load(1);
    return () => { disposed = true; generation++; body.onclick = null; };
  }
  global.RoundLists = { render };
})(globalThis);
