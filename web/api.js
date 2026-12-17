(function (global) {
  'use strict';

  async function request(path, options = {}) {
    const { body, archive, audio, timeoutMs, ...rest } = options;
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (archive !== undefined) headers['Content-Type'] = 'application/gzip';
    if (audio !== undefined) headers['Content-Type'] = audio.type;

    const controller = timeoutMs ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : undefined;
    try {
      let response;
      try {
        response = await fetch('/api' + path, {
          ...rest, credentials: 'same-origin', headers,
          signal: controller && rest.signal ? AbortSignal.any([controller.signal, rest.signal]) : controller?.signal ?? rest.signal,
          body: audio ?? archive ?? (body === undefined ? undefined : JSON.stringify(body))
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
        throw Object.assign(new Error(audio ? '录音转写或总结超时，请重试或先提交录音。' : '等待记录保存结果超时，请在当前表单重试。'), { code: 'SUBMIT_RESPONSE_TIMEOUT' });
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
      changeMember:body=>request('/member-settings',{method:'POST',body}),
      sendExcel:query=>request('/exports/dingtalk?'+query,{method:'POST',body:{}}),
      mobileLogin:code=>request('/integrations/dingtalk/mobile',{method:'POST',body:{code}}),
      saveGoals: body=>request('/goals',{method:'POST',body}),
      calendarRules: body => request('/calendar-rules', {method:'POST', body}),
      saveUploadSettings: body => request('/upload-settings', {method:'POST', body}),
      directory: body => request('/directory/sync', {method:'POST', body}),
      directoryTeachers: selection => request('/directory/teachers', selection ? {method:'POST',body:selection} : {}),
      saveDraft: body => request('/drafts', {method:'POST',body}),
      deleteDraft: draft => request('/drafts/'+encodeURIComponent(draft.id)+'?version='+draft.version,{method:'DELETE'}),
      retryWatermark: id => request('/watermarks/'+encodeURIComponent(id),{method:'POST',body:{}}),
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
      summarize: (topic, transcript,type) => request('/integrations/summarize', { method: 'POST', body: { topic, transcript,type } }),
      previewRecording: (audio, type, signal) => request('/integrations/recording-preview?type=' + encodeURIComponent(type),
        { method: 'POST', audio, signal, timeoutMs: 240_000 }),
      transcribe: attachmentId => request('/integrations/transcribe', { method: 'POST', body: { attachmentId }, timeoutMs: 90_000 }),
      notifyTest: message => request('/integrations/notify-test', { method: 'POST', body: { message } })
    };
  }

  global.RoundAPI = { create };
})(globalThis);
