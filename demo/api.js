(function (global) {
  'use strict';

  async function request(path, options = {}) {
    const { body, archive, timeoutMs, ...rest } = options;
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (archive !== undefined) headers['Content-Type'] = 'application/gzip';

    const controller = timeoutMs ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : undefined;
    try {
      let response;
      try {
        response = await fetch('/api' + path, {
          ...rest, credentials: 'same-origin', headers,
          signal: controller?.signal ?? rest.signal,
          body: archive ?? (body === undefined ? undefined : JSON.stringify(body))
        });
      } catch (cause) {
        if (cause.name === 'AbortError') throw cause;
        throw new Error('无法连接服务器，请检查网络后重试。', { cause });
      }
      if (response.status === 204) return undefined;
      const data = await response.json().catch(error => {
        if (error.name === 'AbortError') throw error;
        return undefined;
      });
      if (!response.ok) {
        const detail = typeof data?.error === 'string' ? data.error : data?.message || data?.error?.message;
        const error = new Error(detail || '服务器请求失败，请重试。');
        error.status = response.status;
        error.code = data?.code;
        throw error;
      }
      if (data === undefined) throw new Error('服务器返回了无法读取的数据，请重试。');
      return data;
    } catch (cause) {
      if (controller?.signal.aborted) {
        throw Object.assign(new Error('等待记录保存结果超时，请在当前表单重试。'), { code: 'SUBMIT_RESPONSE_TIMEOUT' });
      }
      throw cause;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  function create() {
    let snapshot;
    const statusStore = RoundStore.create({});
    return {
      session: () => request('/session'),
      signIn: (username, password) => request('/session', { method: 'POST', body: { username, password } }),
      signOut: () => request('/session', { method: 'DELETE' }),
      load(from, to, signal, context = {}) {
        const query = new URLSearchParams({ from, to, scoped: '1' });
        for (const [key, value] of Object.entries(context)) {
          if (value) query.set(key, value);
        }
        return request('/state?' + query, { signal });
      },
      replaceState(state) { snapshot = state; },
      read: () => snapshot,
      ensureTasks: () => snapshot.tasks,
      status: (task, state, date) => statusStore.status(task, state, date || state.asOf),
      saveRule: body => request('/rules', { method: 'POST', body }),
      saveRules: body => request('/rules/batch', { method: 'POST', body }),
      disableRule: id => request('/rules/' + encodeURIComponent(id), { method: 'DELETE' }),
      saveActivityType: value => request('/activity-types', { method: 'POST', body: typeof value === 'string' ? { name: value } : value }),
      saveDepartment: body => request('/departments', { method: 'POST', body }),
      saveTeacher: body => request('/teachers', { method: 'POST', body }),
      saveActivityPlan: body => request('/activity-plans', { method: 'POST', body }),
      saveTemporaryTask: body => request('/temporary-tasks', { method: 'POST', body }),
      saveApplication: body => request('/applications', { method: 'POST', body }),
      saveReminder: body => request('/reminders', { method: 'POST', body }),
      runReminders: () => request('/reminders/run', { method: 'POST', body: {} }),
      records: query => request('/records?' + new URLSearchParams(Object.entries(query).filter(([, value]) => value !== undefined && value !== ''))),
      record: (id, signal) => request('/records/' + encodeURIComponent(id), { signal }),
      backups: () => request('/backups'),
      createBackup: () => request('/backups', { method: 'POST', body: {} }),
      importBackup: archive => request('/backups/import', { method: 'POST', archive }),
      restoreBackup: (id, confirmation) => request('/backups/' + encodeURIComponent(id) + '/restore', { method: 'POST', body: { confirmation } }),
      saveUser: body => request('/users', { method: 'POST', body }),
      submit: body => request('/records', { method: 'POST', body, timeoutMs: 35_000 }),
      updateRecord: (id, body) => request('/records/' + encodeURIComponent(id), { method: 'PATCH', body }),
      voidRecord: (id, body) => request('/records/' + encodeURIComponent(id) + '/void', { method: 'POST', body }),
      authorizeLate: (id, body) => request('/tasks/' + encodeURIComponent(id) + '/late-authorization', { method: 'POST', body }),
      updateMemo: (id, body) => request('/records/' + encodeURIComponent(id) + '/memo', { method: 'PATCH', body }),
      integrationStatus: () => request('/integrations/status'),
      dingtalkAuthUrl: route => request('/integrations/dingtalk/auth-url'
        + (route ? '?route=' + encodeURIComponent(route) : '')),
      dingtalkLogin: (code, state) => request('/integrations/dingtalk/login', { method: 'POST', body: { code, state } }),
      dingtalkBindings: () => request('/integrations/dingtalk/bindings'),
      saveDingtalkBinding: body => request('/integrations/dingtalk/bindings', { method: 'POST', body }),
      removeDingtalkBinding: openId => request('/integrations/dingtalk/bindings/' + encodeURIComponent(openId), { method: 'DELETE' }),
      summarize: (topic, transcript) => request('/integrations/summarize', { method: 'POST', body: { topic, transcript } }),
      transcribe: attachmentId => request('/integrations/transcribe', { method: 'POST', body: { attachmentId }, timeoutMs: 90_000 }),
      notifyTest: message => request('/integrations/notify-test', { method: 'POST', body: { message } })
    };
  }

  global.RoundAPI = { create };
})(globalThis);
