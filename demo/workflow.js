(function (global) {
  'use strict';

  const types = ['teaching', 'non-teaching', 'bedside', 'other'];
  const scheduled = new Set(['teaching', 'bedside']);
  const statuses = {
    waiting: 'gray', due: 'blue', grace: 'amber',
    done: 'green', late: 'amber', overdue: 'red'
  };

  function screen(app, title, description, section) {
    return '<header class="page-head flow-heading">'
      + '<button type="button" class="btn secondary" data-back>‹ ' + (section ? app.escape(section) : '工作台') + '</button>'
      + '<h1>' + app.escape(title) + '</h1>'
      + (description ? '<p>' + app.escape(description) + '</p>' : '') + '</header>';
  }

  function block(host, app, title, message, view = 'home') {
    host.innerHTML = screen(app, title, '')
      + '<div class="card empty">' + app.escape(message) + '</div>';
    host.querySelector('[data-back]').onclick = () => app.go(view);
  }

  function name(items, id) {
    return items.find(item => item.id === id)?.name || '—';
  }

  function when(timestamp) {
    if (!timestamp) return '—';
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    }).format(new Date(timestamp));
  }

  function pill(app, status) {
    return '<span class="pill ' + (statuses[status] || 'gray') + '">'
      + app.escape(app.statusLabel(status)) + '</span>';
  }

  function optionList(app, items) {
    return items.map(item => '<option value="' + app.escape(item.id) + '">'
      + app.escape(item.name) + '</option>').join('');
  }

  function lateGrant(task, state) {
    const now = Date.parse(state.asOf || new Date().toISOString());
    return task && (state.lateGrants || []).find(grant => grant.taskId === task.id && !grant.usedAt && Date.parse(grant.expiresAt) > now);
  }

  function renderReport(host, params, app) {
    const state = app.state();
    const actor = app.actor();
    const task = state.tasks.find(item => item.id === params.taskId);
    const type = task?.type || params.type;
    if (!types.includes(type) || (params.taskId && !task)) {
      return block(host, app, '找不到上报任务', '请从对应的业务入口重新打开。');
    }
    if (actor.role !== 'staff') {
      return block(host, app, '请使用科室人员身份', app.remote
        ? '请用任务所在科室的账号登录后上报。'
        : '用顶部身份选择器切换为任务所在科室的人员，然后从工作台进入上报。', type);
    }
    if (task && task.deptId !== actor.deptId) {
      return block(host, app, '该任务由对应科室上报', app.remote
        ? '请用对应科室的账号登录后重新打开任务。'
        : '切换为对应科室的演示人员后重新打开任务。', type);
    }
    const unscheduled = type === 'teaching' && !task && params.unscheduled === '1';
    if (type === 'teaching' && !task && !unscheduled) {
      return block(host, app, '请选择排班任务', '从教学查房日历选择一条本科室任务；当天没有排班时可使用“无排班新建”。', type);
    }
    const grant = lateGrant(task, state);
    if (task && !['due', 'grace'].includes(app.store.status(task, state)) && !grant) {
      const recorded = state.records.find(record => !record.voidedAt && record.taskId === task.id);
      if (recorded) {
        app.go('record', { id: recorded.id });
        return;
      }
      return block(host, app, '当前时段无法上报', app.statusLabel(app.store.status(task, state)) + '。请核对任务日期和上报时段。', type);
    }
    const teachers = state.teachers.filter(teacher => teacher.deptId === actor.deptId && teacher.active !== false);
    const departments = state.departments;
    const date = task ? task.date : (params.date || app.today());
    const requestId = global.crypto?.randomUUID?.() || Date.now() + '-' + Math.random().toString(36).slice(2);
    const back = () => app.go(type, task || unscheduled ? { date } : {});
    host.innerHTML = screen(app, '新建' + app.label(type) + '记录',
      task ? '提交后更新对应的排班任务' : (unscheduled ? '无排班新建，标记为非查房日完成，不计入应查' : '作为一条独立的活动记录保存'), app.label(type))
      + (unscheduled ? '<p class="grant-notice">当天没有本科室教学查房排班。这条记录会标记为「非查房日完成」，只计入记录数，不计入总共应查和完成率。</p>' : '')
      + (grant ? '<p class="grant-notice">教务已授权补报，有效至 ' + app.escape(when(grant.expiresAt))
        + '。授权原因 ' + app.escape(grant.reason) + '</p>' : '')
      + '<form id="ward-report-form" class="stack">'
      + '<section class="card"><h2>活动信息</h2>'
      + '<div class="field-grid">'
      + '<label class="field"><span>科室</span><input readonly value="' + app.escape(name(departments, actor.deptId)) + '"></label>'
      + '<label class="field"><span>上报人</span><input readonly value="' + app.escape(actor.name) + '"></label>'
      + '<label class="field"><span>活动日期 *</span><input type="date" name="date" required value="' + app.escape(date) + '" max="' + app.today() + '"'
      + (type === 'teaching' ? ' readonly' : '') + '></label>'
      + '<label class="field"><span>带教教师 *</span><select name="teacherId" required><option value="">请选择</option>'
      + optionList(app, teachers) + '</select></label></div>'
      + (type === 'other' ? '<div class="field-grid">'
        + '<label class="field"><span>活动类型 *</span><select name="activityTypeId" required><option value="">请选择</option>'
        + optionList(app, state.activityTypes.filter(item => item.active !== false)) + '</select></label>'
        + '<label class="field"><span>参与人员 *</span><input name="participants" maxlength="240" required placeholder="填写参与人员"></label></div>' : '')
      + '<label class="field"><span>主题 *</span><input name="topic" maxlength="100" required placeholder="输入本次查房或教学主题"></label>'
      + '<label class="field"><span>活动说明</span><textarea name="notes" rows="3" maxlength="2000" placeholder="可填写讨论要点或补充说明"></textarea></label></section>'
      + '<section class="card"><h2>现场材料</h2><p class="muted">添加照片、视频、音频或直接录音。</p><div id="ward-media"></div></section>'
      + '<section class="flow-submit card"><p id="ward-report-error" class="flow-error" role="alert" hidden></p>'
      + '<button class="btn primary" type="submit">提交记录</button></section></form>';

    host.querySelector('[data-back]').onclick = back;
    const form = host.querySelector('form');
    const button = form.querySelector('[type="submit"]');
    const error = form.querySelector('#ward-report-error');
    let busy = false;
    let recording = false;
    let pendingMedia = false;
    let submittedAt;
    const mediaOptions = { remote: app.remote };
    const updateButton = () => { button.disabled = busy || recording || pendingMedia; };
    const media = RoundMedia.create(form.querySelector('#ward-media'), {
      ...mediaOptions,
      teacherId: () => form.elements.teacherId.value,
      onChange(next) {
        recording = next.recording;
        pendingMedia = next.busy;
        updateButton();
      },
      watermark: () => [
        name(teachers, form.elements.teacherId.value), when(submittedAt), actor.name
      ].join(' · ')
    });

    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (busy || recording || pendingMedia) return;
      const fields = Object.fromEntries(new FormData(form));
      if (!fields.topic.trim() || (type === 'other' && !fields.participants.trim())) {
        error.textContent = '请填写有效的主题和必填字段。';
        error.hidden = false;
        return;
      }
      busy = true;
      updateButton();
      error.hidden = true;
      button.textContent = '正在保存…';
      submittedAt = new Date().toISOString();
      let attachments = [];
      let committed = false;
      try {
        attachments = await media.save();
        if (!app.isCurrent()) return;
        const record = await app.store.submit({
          ...fields, type, taskId: task?.id,
          ...(unscheduled ? { unscheduled: true } : {}),
          ...(!app.remote ? { deptId: actor.deptId, userId: actor.id } : {}),
          attachments, requestId
        });
        committed = true;
        if (app.remote && attachments.length) {
          const savedIds = new Set(record.attachments.map(item => item.id));
          attachments = attachments.filter(item => !savedIds.has(item.id));
        }
        if (app.isCurrent() && form.isConnected) {
          app.toast('记录已保存');
          app.go('record', { id: record.id });
        }
      } catch (cause) {
        if (!app.isCurrent() || app.handleError(cause)) return;
        error.textContent = committed ? '记录已保存，请从活动列表打开。' : (cause.message || '保存失败，请重试。');
        error.hidden = false;
      } finally {
        if ((!committed || app.remote) && attachments.length) {
          try { await RoundMedia.discard(attachments, mediaOptions); } catch (cleanupError) { console.warn(cleanupError); }
        }
        busy = false;
        updateButton();
        button.textContent = '提交记录';
      }
    });
    return () => media.destroy();
  }

  function draftText(record, transcript) {
    const points = transcript
      .split(/[。！？；\r\n]+/)
      .map(point => point.trim())
      .filter(Boolean);
    return '教学主题\n' + record.topic + '\n\n讨论记录\n'
      + points.map(point => '• ' + point).join('\n');
  }

  function revisionHistory(record, state, app) {
    const changes = record.revisions || [];
    if (!changes.length) return '';
    return '<section class="card"><h2>更正历史</h2><div class="revision-list">' + [...changes].reverse().map(revision => {
      const old = revision.previous;
      return '<details><summary>' + app.escape(when(revision.at)) + ' · '
        + app.escape(name(state.users, revision.actorId)) + '</summary><p>原因 ' + app.escape(revision.reason)
        + '</p><dl class="record-facts">'
          + [['更正前主题', old.topic], ['带教教师', RoundStore.recordTeacherName(state, old) || '—'], ['活动日期', old.date],
          ['活动说明', old.notes || '—'], ['参与人员', old.participants || '—'],
          ['附件', (old.attachments || []).map(item => item.name).join('、') || '无']]
          .map(([label, value]) => '<div><dt>' + app.escape(label) + '</dt><dd>' + app.escape(value) + '</dd></div>').join('')
        + '</dl>' + (app.remote && old.attachments?.length ? '<ul class="flow-list">' + old.attachments.map(item =>
          '<li><a class="btn secondary" href="/api/attachments/' + app.escape(encodeURIComponent(item.id))
          + '" download="' + app.escape(item.name) + '">下载旧附件：' + app.escape(item.name) + '</a></li>').join('') + '</ul>' : '')
        + '</details>';
    }).join('') + '</div></section>';
  }

  function renderRecordEdit(host, record, state, app) {
    const teachers = state.teachers.filter(teacher => teacher.deptId === record.deptId && teacher.active !== false && teacher.id !== record.teacherId);
    if (record.teacherId) teachers.unshift({ id: record.teacherId, name: RoundStore.recordTeacherName(state, record) || '原带教教师' });
    const planned = record.type === 'teaching' && record.taskId;
    const actor = app.actor();
    host.innerHTML = screen(app, '更正上报记录', '填写更正原因。保存后可在详情查看更正历史。', '记录详情')
      + '<form id="record-edit-form" class="stack"><section class="card stack">'
      + '<div class="field-grid"><label class="field"><span>科室</span><input readonly value="' + app.escape(name(state.departments, record.deptId)) + '"></label>'
      + '<label class="field"><span>活动日期</span><input name="date" type="date" required max="' + app.today()
      + '" value="' + app.escape(record.date) + '"' + (planned ? ' readonly' : '') + '></label>'
      + '<label class="field"><span>带教教师</span><select name="teacherId" required>' + optionList(app, teachers) + '</select></label></div>'
      + '<label class="field"><span>主题</span><input name="topic" value="' + app.escape(record.topic) + '" maxlength="100" required></label>'
      + '<label class="field"><span>活动说明</span><textarea name="notes" maxlength="2000" rows="3">' + app.escape(record.notes) + '</textarea></label>'
      + (record.type === 'other' ? '<div class="field-grid"><label class="field"><span>活动类型</span><select name="activityTypeId" required>' + optionList(app, state.activityTypes) + '</select></label>'
        + '<label class="field"><span>参与人员</span><input name="participants" value="' + app.escape(record.participants)
        + '" maxlength="240" required></label></div>' : '')
      + '<label class="field"><span>更正原因</span><textarea name="reason" maxlength="1000" rows="2" required placeholder="说明本次修改的内容与原因"></textarea></label></section>'
      + '<section class="card stack"><h2>现场材料</h2><p class="muted">当前共 ' + record.attachments.length + ' 个附件。</p>'
      + '<label class="check-field"><input type="checkbox" name="replaceAttachments"> 替换全部现场材料</label>'
      + '<div data-replacement hidden><p class="muted">保存后以本次所选材料替换当前附件，留空将清空附件。</p><div id="edit-media"></div></div></section>'
      + '<section class="card stack"><p class="flow-error" role="alert" hidden></p><button type="submit" class="btn primary">保存更正</button></section></form>';
    host.querySelector('[data-back]').onclick = () => app.go('record', { id: record.id });
    const form = host.querySelector('form');
    form.elements.teacherId.value = record.teacherId;
    if (record.type === 'other') form.elements.activityTypeId.value = record.activityTypeId;
    form.elements.replaceAttachments.onchange = () => { form.querySelector('[data-replacement]').hidden = !form.elements.replaceAttachments.checked; };
    const submit = form.querySelector('[type="submit"]');
    const message = form.querySelector('[role="alert"]');
    let saving = false;
    let mediaBusy = false;
    const updateButton = () => { submit.disabled = saving || mediaBusy; };
    const mediaOptions = { remote: app.remote, deptId: record.deptId, recordId: record.id };
    const editor = RoundMedia.create(form.querySelector('#edit-media'), {
      ...mediaOptions,
      teacherId: () => form.elements.teacherId.value,
      onChange(next) { mediaBusy = next.recording || next.busy; updateButton(); },
      watermark: () => [name(teachers, form.elements.teacherId.value), when(new Date().toISOString()), actor.name].join(' · ')
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (saving || mediaBusy) return;
      const fields = Object.fromEntries(new FormData(form));
      const replace = form.elements.replaceAttachments.checked;
      delete fields.replaceAttachments;
      if (!fields.topic.trim() || !fields.reason.trim()) {
        message.textContent = '请填写主题和更正原因。';
        message.hidden = false;
        return;
      }
      saving = true;
      updateButton();
      message.hidden = true;
      let uploaded = [];
      let saved = false;
      try {
        if (replace) uploaded = await editor.save();
        if (!app.isCurrent()) return;
        const result = await app.store.updateRecord(record.id, { ...fields, ...(replace ? { attachments: uploaded } : {}) });
        saved = true;
        const retained = new Set(result.attachments.map(item => item.id));
        uploaded = uploaded.filter(item => !retained.has(item.id));
        if (app.isCurrent()) {
          app.toast('记录已更正');
          app.go('record', { id: record.id });
        }
      } catch (error) {
        if (app.isCurrent() && !app.handleError(error)) {
          message.textContent = error.message || '保存失败，请重试。';
          message.hidden = false;
        }
      } finally {
        if ((!saved || app.remote) && uploaded.length) {
          try { await RoundMedia.discard(uploaded, mediaOptions); } catch (error) { console.warn(error); }
        }
        saving = false;
        updateButton();
      }
    });
    return () => editor.destroy();
  }

  function renderRecord(host, params, app) {
    const state = app.state();
    const actor = app.actor();
    const record = state.records.find(item => item.id === params.id);
    if (!record || (actor.role !== 'admin' && actor.deptId !== record.deptId)) {
      return block(host, app, '无法查看记录', '请从当前身份可以查看的活动列表打开。');
    }
    if (params.edit === '1' && app.remote && !record.voidedAt) return renderRecordEdit(host, record, state, app);
    const task = state.tasks.find(item => item.id === record.taskId);
    const memo = record.memo || {};
    const memoStatus = { draft: '草稿', confirmed: '已确认' };
    const facts = [
      ['科室', name(state.departments, record.deptId)],
      ['活动日期', record.date],
      ['带教教师', RoundStore.recordTeacherName(state, record) || '—'],
      ['上报人', name(state.users, record.userId)],
      ['提交时间', when(record.submittedAt)],
      ...(record.type === 'other' ? [
        ['活动类型', name(state.activityTypes, record.activityTypeId)], ['参与人员', record.participants]
      ] : [])
    ];
    host.innerHTML = screen(app, app.label(record.type) + '记录', '记录已保存，可从活动清单和统计查看。', app.label(record.type))
      + '<div class="stack"><section class="card">'
      + '<div class="card-head"><h2>' + app.escape(record.topic) + '</h2>'
      + (record.voidedAt ? '<span class="pill red">已撤销</span>' : task ? pill(app, record.completion)
        : '<span class="pill ' + (record.type === 'non-teaching' ? 'blue' : 'amber') + '">'
          + (record.type === 'non-teaching' ? '非教学日完成' : record.unscheduled ? '非查房日完成' : '已上报') + '</span>') + '</div>'
      + (record.voidedAt ? '<div class="void-notice">于 ' + app.escape(when(record.voidedAt)) + ' 由 '
        + app.escape(name(state.users, record.voidedBy)) + ' 撤销。原因 ' + app.escape(record.voidReason) + '。本条记录保留供核对。</div>' : '')
      + '<dl class="record-facts">' + facts.map(([label, value]) => '<div><dt>' + app.escape(label)
        + '</dt><dd>' + app.escape(value) + '</dd></div>').join('') + '</dl>'
      + (record.notes ? '<p class="record-notes">' + app.escape(record.notes) + '</p>' : '') + '</section>'
      + '<section class="card"><h2>现场材料</h2><div id="record-media"></div></section>'
      + '<section class="card"><div class="card-head"><h2>纪要</h2><span class="pill '
      + (memo.status === 'confirmed' ? 'green' : 'gray') + '">' + (memoStatus[memo.status] || '未填写') + '</span></div>'
      + '<p class="muted">支持手工录入原文、按标点整理及确认。自动转写和 AI 总结需接入院方服务。</p>'
      + '<form id="memo-form" class="stack">'
      + '<label class="field"><span>会议原文或口述整理</span><textarea name="transcript" rows="4" maxlength="8000" placeholder="粘贴文字或填写讨论要点">'
      + app.escape(memo.transcript) + '</textarea></label>'
      + '<div><button type="button" class="btn secondary" data-draft>整理成纪要草稿</button></div>'
      + '<label class="field"><span>纪要正文</span><textarea name="text" rows="6" maxlength="10000" placeholder="可直接编写，也可根据原文生成草稿">'
      + app.escape(memo.text) + '</textarea></label>'
      + (memo.status === 'confirmed' ? '<p class="muted">确认人 ' + app.escape(name(state.users, memo.updatedBy))
        + ' · ' + app.escape(when(memo.updatedAt)) + '</p>' : '')
      + '<p class="flow-error" data-memo-error role="alert" hidden></p>'
      + '<div class="form-actions"><button class="btn secondary" type="submit" value="draft">保存草稿</button>'
      + '<button class="btn primary" type="submit" value="confirmed">确认纪要</button></div></form></section>'
      + revisionHistory(record, state, app)
      + '<div class="form-actions"><button type="button" class="btn secondary" data-stats>查看数据统计</button>'
      + (app.remote ? '<a class="btn secondary" href="/api/records/' + encodeURIComponent(record.id) + '/archive">下载完整归档 ZIP</a><a class="btn secondary" href="' + app.escape(RoundInsights.recordExportLink(record.id)) + '">导出记录 / 打印</a>' : '')
      + (app.remote && !record.voidedAt ? '<button type="button" class="btn secondary" data-edit>更正记录</button>' : '') + '</div>'
      + (app.remote && actor.role === 'admin' && !record.voidedAt ? '<section class="card"><h2>撤销记录</h2><form id="void-record-form" class="stack">'
        + '<p class="muted">撤销后从有效记录数和任务完成状态中移除，并保留详情和操作日志。</p>'
        + '<label class="field"><span>撤销原因</span><input name="reason" maxlength="1000" required></label>'
        + '<p class="flow-error" role="alert" hidden></p><button type="submit" class="btn danger">撤销记录</button></form></section>' : '') + '</div>';
    host.querySelector('[data-back]').onclick = () => app.go(record.type, { date: record.date });
    host.querySelector('[data-stats]').onclick = () => app.go('statistics', { type: record.type });
    const editButton = host.querySelector('[data-edit]');
    if (editButton) editButton.onclick = () => app.go('record', { id: record.id, edit: '1' });
    const releaseMedia = RoundMedia.render(host.querySelector('#record-media'), record.attachments, { remote: app.remote });
    const form = host.querySelector('#memo-form');
    const message = form.querySelector('[data-memo-error]');
    const saveButtons = Array.from(form.querySelectorAll('button[type="submit"]'));
    if (record.voidedAt) for (const field of form.querySelectorAll('textarea,button')) field.disabled = true;
    let saving = false;
    function showError(text) {
      message.textContent = text;
      message.hidden = false;
    }
    form.querySelector('[data-draft]').onclick = () => {
      const transcript = form.elements.transcript.value.trim();
      if (!transcript) return showError('先填写会议原文或讨论要点。');
      if (form.elements.text.value.trim()) return showError('纪要正文已有内容。清空正文后可重新整理。');
      form.elements.text.value = draftText(record, transcript);
      message.hidden = true;
    };
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (saving || record.voidedAt) return;
      const transcript = form.elements.transcript.value.trim();
      const text = form.elements.text.value.trim();
      const status = event.submitter?.value === 'confirmed' ? 'confirmed' : 'draft';
      if (status === 'confirmed' && !text) return showError('请填写纪要正文再确认。');
      if (!text && !transcript) return showError('请填写原文或纪要正文。');
      saving = true;
      message.hidden = true;
      for (const button of saveButtons) button.disabled = true;
      try {
        await app.store.updateMemo(record.id, {
          transcript, text, status,
          ...(!app.remote ? { updatedBy: actor.id, updatedAt: new Date().toISOString() } : {})
        });
        if (!app.isCurrent()) return;
        app.toast(status === 'confirmed' ? '纪要已确认' : '纪要草稿已保存');
        app.go('record', { id: record.id });
      } catch (error) {
        if (app.isCurrent() && !app.handleError(error)) showError(error.message);
      } finally {
        saving = false;
        for (const button of saveButtons) button.disabled = false;
      }
    });
    const voidForm = host.querySelector('#void-record-form');
    if (voidForm) voidForm.addEventListener('submit', async event => {
      event.preventDefault();
      const button = voidForm.querySelector('button');
      const message = voidForm.querySelector('[role="alert"]');
      const reason = voidForm.elements.reason.value.trim();
      if (!reason || button.disabled || !window.confirm('确认撤销这条记录？')) return;
      button.disabled = true;
      message.hidden = true;
      try {
        await app.store.voidRecord(record.id, { reason });
        if (app.isCurrent()) {
          app.toast('记录已撤销');
          app.go('record', { id: record.id });
        }
      } catch (error) {
        if (app.isCurrent() && !app.handleError(error)) {
          message.textContent = error.message;
          message.hidden = false;
        }
      } finally { button.disabled = false; }
    });
    return typeof releaseMedia === 'function' ? releaseMedia : undefined;
  }

  function inPeriod(date, from, to) {
    return date >= from && date <= to;
  }

  function rate(done, all) {
    return all ? Math.round(done / all * 100) + '%' : '—';
  }

  function reportRow(app, record, state) {
    return '<li><button class="flow-row-link" type="button" data-record="' + app.escape(record.id)
      + '"><span><strong>' + app.escape(record.topic) + '</strong><small>'
      + app.escape(record.date + ' · ' + (RoundStore.recordTeacherName(state, record) || '—')) + '</small>'
      + (record.memo?.text || record.memo?.transcript ? '<small>' + app.escape((record.memo.text || record.memo.transcript).slice(0, 100)) + '</small>' : '') + '</span><span>›</span></button></li>';
  }

  function renderStatistics(host, params, app) {
    const type = types.includes(params.type) ? params.type : 'teaching';
    const today = app.today();
    const year = Number(today.slice(0, 4));
    const month = Number(today.slice(5, 7));
    const monthEnd = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
    const validDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value || '') && Number.isFinite(Date.parse(value));
    const from = validDate(params.from) ? params.from : today.slice(0, 7) + '-01';
    const to = validDate(params.to) && params.to >= from ? params.to : (monthEnd >= from ? monthEnd : from);
    let state = app.state();
    if (scheduled.has(type)) {
      app.store.ensureTasks(from, to);
      state = app.state();
    }
    const actor = app.actor();
    const departments = state.departments.filter(item => actor.role === 'admin' || item.id === actor.deptId);
    const active = departments.find(item => item.id === params.deptId);
    const selected = active ? [active] : departments;
    const teachers = RoundStore.recordTeacherOptions(state, active?.id);
    const teacher = teachers.find(item => item.id === params.teacherId);
    const activity = state.activityTypes.find(item => item.id === params.activityTypeId);
    const taskMetrics = scheduled.has(type) && !teacher;
    const asOf = state.asOf || new Date().toISOString();
    const asOfTime = Date.parse(asOf);
    const expired = task => {
      const cutoff = task.type === 'bedside'
        ? RoundStore.addDays(task.week, 7)
        : RoundStore.addDays(task.date, 2);
      return Date.parse(cutoff + 'T00:00:00+08:00') <= asOfTime;
    };
    const scoped = selected.map(department => {
      const records = state.records.filter(record => !record.voidedAt && record.type === type &&
        record.deptId === department.id && inPeriod(record.date, from, to) &&
        (!teacher || record.teacherId === teacher.id) &&
        (type !== 'other' || !activity || record.activityTypeId === activity.id));
      const tasks = state.tasks.filter(task => task.type === type && task.deptId === department.id &&
        inPeriod(type === 'bedside' ? task.week : task.date, from, to))
        .map(task => ({ ...task, status: app.store.status(task, state) }));
      const done = task => ['done', 'late'].includes(task.status);
      const ended = tasks.filter(expired);
      const plans = type === 'other' && !teacher ? (state.activityPlans || []).filter(plan => plan.active !== false && plan.deptId === department.id
        && plan.from >= from && plan.to <= to && (!activity || plan.activityTypeId === activity.id)) : [];
      const { target: planTarget, completed: planDone } = RoundStore.activityPlanProgress(plans, records);
      return {
        department, records, tasks, total: tasks.length,
        done: tasks.filter(done).length,
        late: tasks.filter(task => task.status === 'late').length,
        missed: tasks.filter(task => task.status === 'overdue').length,
        wait: tasks.filter(task => ['waiting', 'due', 'grace'].includes(task.status)).length,
        ended: ended.length, endedDone: ended.filter(done).length,
        fullRate: tasks.length ? tasks.filter(done).length / tasks.length : -1,
        expiredRate: ended.length ? ended.filter(done).length / ended.length : -1,
        count: records.length, planTarget, planDone, planRate: planTarget ? planDone / planTarget : -1
      };
    });
    const allColumns = taskMetrics
      ? [
        { key: 'department', title: '科室' }, { key: 'total', title: '应做' },
        { key: 'done', title: '完成' }, { key: 'wait', title: '等待' },
        { key: 'missed', title: '逾期' }, { key: 'fullRate', title: '周期进度' },
        { key: 'expiredRate', title: '到期完成率' }, { key: 'count', title: '记录数' }
      ]
      : [{ key: 'department', title: '科室' }, { key: 'count', title: '记录数' }, ...(type === 'other' && !teacher ? [
        { key: 'planTarget', title: '计划次数' }, { key: 'planDone', title: '计划内完成' }, { key: 'planRate', title: '计划达成率' }
      ] : [])];
    const wantedSort = params.sort === 'rate' ? 'fullRate' : params.sort;
    const sort = allColumns.some(column => column.key === wantedSort) ? wantedSort : (taskMetrics ? 'fullRate' : 'count');
    const direction = params.dir === 'asc' ? 'asc' : 'desc';
    scoped.sort((first, second) => {
      const difference = sort === 'department'
        ? first.department.name.localeCompare(second.department.name, 'zh')
        : first[sort] - second[sort];
      return direction === 'asc' ? difference : -difference;
    });
    const sum = key => scoped.reduce((total, row) => total + row[key], 0);
    const totals = { total: sum('total'), done: sum('done'), late: sum('late'), missed: sum('missed'),
      wait: sum('wait'), ended: sum('ended'), endedDone: sum('endedDone'), records: sum('count') };
    const metrics = [['有效记录数', totals.records], ['参与科室', scoped.filter(row => row.count).length]];
    if (type === 'other' && !teacher) metrics.push(['计划次数', sum('planTarget')], ['计划内完成', sum('planDone')], ['计划达成率', rate(sum('planDone'), sum('planTarget'))]);
    if (taskMetrics) metrics.unshift(
      [type === 'bedside' ? '应做科室周' : '整周期应查', totals.total],
      [type === 'bedside' ? '达标科室周' : '已完成含补报', totals.done],
      ['整周期完成进度', rate(totals.done, totals.total)],
      ['已到期任务完成率', rate(totals.endedDone, totals.ended)],
      ['已到期应做', totals.ended], ['逾期未完成', totals.missed]
    );
    const nextParams = { ...params, type, from, to, deptId: active?.id, teacherId: teacher?.id,
      activityTypeId: type === 'other' ? activity?.id : undefined, sort, dir: direction };
    const controls = types.map(item => '<button type="button" class="btn ' + (item === type ? 'primary' : 'secondary')
      + '" data-type="' + item + '">' + app.escape(app.label(item)) + '</button>').join('');
    const columns = allColumns.map(column => '<th scope="col" aria-sort="'
      + (column.key === sort ? (direction === 'asc' ? 'ascending' : 'descending') : 'none')
      + '"><button type="button" class="table-sort" data-sort="' + column.key + '">' + column.title
      + (column.key === sort ? (direction === 'asc' ? ' ↑' : ' ↓') : '') + '</button></th>').join('');
    const rows = scoped.map(row => '<tr>' + allColumns.map(column => {
      if (column.key === 'department') return '<th scope="row"><button type="button" class="flow-inline" data-dept="'
        + app.escape(row.department.id) + '">' + app.escape(row.department.name) + '</button></th>';
      const value = column.key === 'fullRate' ? rate(row.done, row.total)
        : column.key === 'expiredRate' ? rate(row.endedDone, row.ended) : column.key === 'planRate' ? rate(row.planDone, row.planTarget) : row[column.key];
      return '<td>' + value + '</td>';
    }).join('') + '</tr>').join('');
    const records = scoped.flatMap(row => row.records).sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
    const drill = active ? scoped[0] : null;
    host.innerHTML = screen(app, '数据统计', '按活动日期筛选有效记录，按计划所属周期查询任务。')
      + '<div class="stack"><div class="flow-tabs" aria-label="业务类型">' + controls + '</div>'
      + '<form class="card flow-filters"><div class="field-grid">'
      + '<label class="field"><span>开始日期</span><input type="date" name="from" value="' + from + '" required></label>'
      + '<label class="field"><span>结束日期</span><input type="date" name="to" value="' + to + '" required></label>'
      + '<label class="field"><span>科室</span><select name="deptId"><option value="">全部可查看科室</option>' + optionList(app, departments) + '</select></label>'
      + '<label class="field"><span>记录教师</span><select name="teacherId"><option value="">全部教师</option>'
      + optionList(app, teachers) + '</select></label>'
      + (type === 'other' ? '<label class="field"><span>活动类型</span><select name="activityTypeId"><option value="">全部类型</option>'
        + optionList(app, state.activityTypes) + '</select></label>' : '')
      + '</div><button class="btn secondary" type="submit">查询</button><p class="flow-error" role="alert" hidden></p></form>'
      + '<p class="muted">统计截至 ' + app.escape(when(asOf)) + (app.remote ? '（服务器时间）' : '（浏览器时间）') + '</p>'
      + (app.remote ? '<div class="form-actions"><a class="btn secondary" href="' + app.escape(RoundInsights.exportLink(nextParams)) + '">导出 Excel</a></div>' : '')
      + (teacher ? '<p class="filter-note">教师条件筛选实际记录。排班未分配到教师，当前视图仅统计记录数。</p>' : '')
      + (type === 'other' ? '<p class="muted">计划指标计算查询范围完整覆盖且目标大于 0 的启用计划。计划内完成按该科室、类型及计划起止日期计数。</p>' : '')
      + '<div class="flow-metrics">' + metrics.map(([label, value]) => '<div class="card flow-metric"><strong>'
        + value + '</strong><span>' + label + '</span></div>').join('') + '</div>'
      + (taskMetrics ? '<section class="card"><h2>统计口径</h2><p class="muted">整周期进度为已完成（含补报）÷所选周期全部应做任务。已到期完成率仅计算截至统计时点已结束提交窗口的任务，含常规补报期。'
        + (type === 'bedside' ? '床头带教按周开始日期筛选，一科室一周计一项任务。' : '') + '</p></section>' : '')
      + '<section class="card"><div class="card-head"><h2>科室明细</h2><span class="pill gray">点击表头排序</span></div>'
      + '<div class="flow-table-scroll"><table class="flow-table"><thead><tr>' + columns
      + '</tr></thead><tbody>' + rows + '</tbody></table></div></section>'
      + '<section class="card" data-trend></section>'
      + (drill && taskMetrics ? '<section class="card"><h2>' + app.escape(active.name) + '任务</h2>'
        + (drill.tasks.length ? '<ul class="flow-list">' + drill.tasks.map(task => '<li class="flow-task-line"><span>'
          + app.escape(task.date) + '</span>' + pill(app, task.status) + '</li>').join('') + '</ul>' : '<p class="empty">所选范围暂无任务。</p>') + '</section>' : '')
      + '<section class="card"><div class="card-head"><h2>有效记录明细</h2><span class="pill blue">' + records.length + ' 条</span></div>'
      + '<div data-record-list></div></section></div>';
    RoundInsights.renderTrend(host.querySelector('[data-trend]'), { state, ...nextParams, app });
    const releaseList = RoundLists.render(host.querySelector('[data-record-list]'), { app, query: nextParams, records, row: record => '<ul class="flow-list">' + reportRow(app, record, state) + '</ul>' });
    host.querySelector('[data-back]').onclick = () => app.go('home');
    for (const button of host.querySelectorAll('[data-type]')) button.onclick = () => app.go('statistics', { ...nextParams, type: button.dataset.type });
    for (const button of host.querySelectorAll('[data-dept]')) button.onclick = () => app.go('statistics', { ...nextParams, deptId: button.dataset.dept });
    for (const button of host.querySelectorAll('[data-record]')) button.onclick = () => app.go('record', { id: button.dataset.record });
    for (const button of host.querySelectorAll('[data-sort]')) button.onclick = () => app.go('statistics', {
      ...nextParams, sort: button.dataset.sort, dir: button.dataset.sort === sort && direction === 'desc' ? 'asc' : 'desc'
    });
    const filters = host.querySelector('form');
    filters.elements.deptId.value = active?.id || '';
    filters.elements.teacherId.value = teacher?.id || '';
    if (type === 'other') filters.elements.activityTypeId.value = activity?.id || '';
    filters.elements.deptId.onchange = () => { filters.elements.teacherId.value = ''; };
    filters.addEventListener('submit', event => {
      event.preventDefault();
      const next = Object.fromEntries(new FormData(filters));
      const tooLong = app.remote && Date.parse(next.to) - Date.parse(next.from) >= 366 * 86_400_000;
      if (next.from > next.to || tooLong) {
        const error = filters.querySelector('[role="alert"]');
        error.textContent = tooLong ? '一次最多查询 366 天。' : '结束日期应晚于或等于开始日期。';
        error.hidden = false;
        return;
      }
      app.go('statistics', { ...next, type, sort, dir: direction });
    });
    return releaseList;
  }
  global.RoundWorkflow = {
    render(view, host, params, app) {
      if (view === 'report') return renderReport(host, params, app);
      if (view === 'record') return renderRecord(host, params, app);
      return renderStatistics(host, params, app);
    }
  };
})(globalThis);
