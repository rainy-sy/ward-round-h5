(function (global) {
  'use strict';

  const types = ['teaching', 'non-teaching', 'bedside', 'other'];
  const scheduled = new Set(['teaching', 'bedside']);
  const statuses = {
    waiting: 'gray', due: 'blue', grace: 'amber',
    done: 'green', late: 'amber', overdue: 'red', cancelled: 'gray'
  };

  function screen(app, title, description, section) {
    return '<header class="page-head flow-heading">'
      + '<button type="button" class="btn secondary" data-back>‹ ' + (section ? app.escape(section) : '工作台') + '</button>'
      + '<h1>' + app.escape(title) + '</h1>'
      + '<span class="head-more" aria-hidden="true">⋯</span>'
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

  function calendarContext(params, date) {
    const { returnView, returnDate, day, from, to, deptId, teacherId, activityTypeId, status, calendar } = params;
    if (!types.includes(returnView) && day !== '1') return {};
    return { returnView, returnDate: returnDate || date, day, from, to, deptId, teacherId, activityTypeId, status, calendar };
  }

  function backToCalendar(app, type, params, date, fallback = {}) {
    const { returnView, returnDate, ...filters } = calendarContext(params, date);
    app.go(types.includes(returnView) ? returnView : type, returnDate ? { date: returnDate, ...filters } : fallback);
  }

  function chooseReportTask(dialog, candidates, app) {
    dialog.innerHTML = '<form method="dialog" class="stack">'
      + '<h2 id="report-task-title">关联已有待办</h2>'
      + '<p class="muted">找到与科室和活动日期匹配的待办。关联后，本次上报计入该任务的进度。</p>'
      + '<ul class="flow-list">'
      + candidates.map(item => '<li><label class="report-task-option"><input type="radio" name="taskId" required value="'
        + app.escape(item.id) + '"' + (candidates.length === 1 ? ' checked' : '') + '>'
        + '<span><strong>' + app.escape(item.title || app.label(item.type)) + '</strong><small>'
        + (item.weeklyTarget ? '每周次数' : item.source === 'temporary' ? '单次派发' : '周期任务') + ' · '
        + app.escape(item.weeklyTarget ? item.startDate + ' 至 ' + item.endDate : item.date) + '</small>'
        + (item.note ? '<small>' + app.escape(item.note) + '</small>' : '') + '</span></label></li>').join('')
      + '</ul><div class="form-actions">'
      + '<button class="btn primary" value="link">关联并提交</button>'
      + '<button class="btn secondary" value="standalone" formnovalidate>独立提交</button>'
      + '<button class="btn quiet" value="" formnovalidate autofocus>返回修改</button></div></form>';
    dialog.returnValue = '';
    return new Promise(resolve => {
      dialog.addEventListener('close', () => {
        if (dialog.returnValue === 'standalone') return resolve(null);
        const selected = dialog.returnValue === 'link' ? dialog.querySelector('input[name="taskId"]:checked') : null;
        resolve(candidates.find(item => item.id === selected?.value));
      }, { once: true });
      dialog.showModal();
    });
  }

  function chooseDuplicate(dialog, record, canMerge, app) {
    dialog.innerHTML = '<form method="dialog" class="stack">'
      + '<h2>发现疑似同场记录</h2>'
      + '<p class="muted">同科室、同日期、同带教教师和主题已有一条记录：'
      + app.escape(record.topic) + '。请确认这是补充原记录，还是另一场活动。</p>'
      + (!canMerge ? '<p class="flow-error">这条记录关联了不同任务，不能直接合并；请查看原记录或说明区别后另建。</p>' : '')
      + '<label class="field"><span>另一场活动的区别说明</span><textarea name="reason" maxlength="200" rows="2" placeholder="例如：同日第二场，参与人员不同"></textarea></label>'
      + '<div class="form-actions">'
      + (canMerge ? '<button class="btn primary" value="merge" formnovalidate>补充到原记录</button>' : '')
      + '<button class="btn secondary" value="distinct" formnovalidate>确认为另一场</button>'
      + '<button class="btn quiet" value="view" formnovalidate>查看已有记录</button>'
      + '<button class="btn quiet" value="" formnovalidate>返回修改</button></div></form>';
    dialog.returnValue = '';
    return new Promise(resolve => {
      dialog.addEventListener('close', () => {
        const action = dialog.returnValue;
        const reason = dialog.querySelector('[name="reason"]')?.value.trim() || '';
        if (action === 'distinct' && !reason) {
          app.toast('请说明两场活动的区别，再确认另建。');
          return resolve();
        }
        resolve(action ? { action, reason } : undefined);
      }, { once: true });
      dialog.showModal();
    });
  }

  function combinedNotes(previous, addition) {
    const oldText = (previous || '').trim();
    const newText = (addition || '').trim();
    if (!newText || oldText === newText || oldText.includes(newText)) return oldText;
    const combined = [oldText, newText].filter(Boolean).join('\n\n');
    if (combined.length > 2000) throw new Error('合并后活动说明超过 2000 字，请缩短内容后重试。');
    return combined;
  }

  function combinedParticipants(previous, addition) {
    const names = [...new Set([previous, addition].flatMap(value => (value || '').split(/[、，,]/))
      .map(value => value.trim()).filter(Boolean))];
    const combined = names.join('、');
    if (combined.length > 240) throw new Error('合并后参与人员超过 240 字，请缩短内容后重试。');
    return combined;
  }

  function renderReport(host, params, app) {
    const state = app.state();
    const actor = app.actor();
    const task = state.tasks.find(item => item.id === params.taskId);
    const type = task?.type || params.type;
    const activityTask = task?.type === 'other';
    const directReportTask = task && !task.weeklyTarget && RoundStore.directReportTypes.includes(task.type);
    if (!types.includes(type) || (params.taskId && !task)) {
      return block(host, app, '找不到上报任务', '请从对应的业务入口重新打开。');
    }
    if (actor.role !== 'staff' && actor.role !== 'admin') {
      return block(host, app, '请使用科室人员身份', app.remote
        ? '请用任务所在科室的账号登录后上报。'
        : '用顶部身份选择器切换为任务所在科室的人员，然后从工作台进入上报。', type);
    }
    const isAdmin = actor.role === 'admin';
    if (task && task.deptId !== actor.deptId && !isAdmin) {
      return block(host, app, '该任务由对应科室上报', app.remote
        ? '请用对应科室的账号登录后重新打开任务。'
        : '切换为对应科室的演示人员后重新打开任务。', type);
    }
    const unscheduled = type === 'teaching' && !task && params.unscheduled === '1';
    if (type === 'teaching' && !task && !unscheduled) {
      return block(host, app, '请选择排班任务', '从教学查房日历选择一条本科室任务；当天没有排班时可使用“无排班新建”。', type);
    }
    const grant = lateGrant(task, state);
    const status = task && app.store.status(task, state);
    const weeklyOpen = task?.weeklyTarget && status === 'done' && app.today() <= task.endDate;
    if (task && !['due', 'grace'].includes(status) && !(directReportTask && status === 'overdue') && !weeklyOpen && !grant) {
      const recorded = state.records.find(record => !record.voidedAt && record.taskId === task.id);
      if (recorded) {
        app.go('record', { id: recorded.id, ...calendarContext(params, task.date) });
        return;
      }
      return block(host, app, '当前时段无法上报', app.statusLabel(status) + '。请核对任务日期和上报时段。', type);
    }
    const departments = state.departments;
    const activeDepartments = departments.filter(item => item.active !== false);
    // 科室人员固定本科室；教务管理员代为上报时可以选科室（任务上报则跟随任务科室）。
    const deptLocked = Boolean(task) || !isAdmin;
    const initialDept = deptLocked
      ? (task?.deptId || actor.deptId)
      : (activeDepartments.some(item => item.id === params.deptId) ? params.deptId
        : activeDepartments.find(item => item.id === actor.deptId)?.id || activeDepartments[0]?.id || '');
    const teachersOf = id => state.teachers.filter(teacher => teacher.deptId === id && teacher.active !== false);
    const deptValue = () => {
      const field = host.querySelector('[name="deptId"]');
      return field && field.tagName === 'SELECT' ? field.value : initialDept;
    };
    const teachers = teachersOf(initialDept);
    const today = app.today();
    const bedsideGoal = type === 'bedside' && !task && params.date <= today
      && RoundStore.canReportBedsideGoal(state, initialDept, params.date)
      && !state.tasks.some(item => item.type === 'bedside' && item.deptId === initialDept && item.week === RoundStore.weekStart(params.date));
    const dateStart = task?.weeklyTarget ? task.startDate
      : type === 'bedside' && !bedsideGoal ? task?.week || RoundStore.weekStart(today) : '';
    const dateEnd = task?.weeklyTarget ? task.endDate : dateStart ? RoundStore.addDays(dateStart, 6) : '';
    const latestDate = dateEnd && dateEnd < today ? dateEnd : today;
    const date = dateStart
      ? params.date >= dateStart && params.date <= latestDate ? params.date : latestDate
      : task?.date || params.date || today;
    const requestId = global.crypto?.randomUUID?.() || Date.now() + '-' + Math.random().toString(36).slice(2);
    const canLinkTask = !task && RoundStore.directReportTypes.includes(type);
    const back = () => backToCalendar(app, type, params, date, task || unscheduled ? { date } : {});
    const section = app.escape(app.label(type));
    const fixedDate = !task?.weeklyTarget && (type === 'teaching' || directReportTask || bedsideGoal);
    const plannedRound = task?.type === 'teaching' && !task.weeklyTarget;
    const automatic = ' <small class="report-auto">自动</small>';
    host.innerHTML = '<header class="report-heading card">'
      + '<button type="button" class="btn quiet" data-back aria-label="返回' + section + '">‹</button>'
      + '<h1>新建' + section + '记录</h1></header>'
      + (task?.weeklyTarget ? '<p class="grant-notice">每周任务 · ' + app.escape(task.startDate + ' 至 ' + task.endDate)
        + ' · 目标 ' + task.weeklyTarget + ' 次' + (status === 'grace' ? ' · 当前提交记为补报' : '') + '</p>' : '')
      + (directReportTask ? '<div class="grant-notice report-task-summary"><strong>'
        + (task.source === 'recurring' ? '周期任务' : '单次派发') + ' · ' + app.escape(task.title || app.label(type)) + '</strong>'
        + (task.note ? '<p>' + app.escape(task.note) + '</p>' : '')
        + (status === 'overdue' ? '<p>已过计划日期，本次提交将记为补报。</p>' : '') + '</div>' : '')
      + (unscheduled ? '<p class="grant-notice" data-unscheduled-note></p>' : '')
      + (grant ? '<p class="grant-notice">教务已授权补报，有效至 ' + app.escape(when(grant.expiresAt))
        + '。授权原因 ' + app.escape(grant.reason) + '</p>' : '')
      + '<form id="ward-report-form" class="stack">'
      + '<div class="report-fields field-grid">'
      + (deptLocked
        ? '<label class="card field"><span>科室' + automatic + '</span><input readonly value="' + app.escape(name(departments, initialDept)) + '"></label>'
        : '<label class="card field"><span>科室 <b class="report-required" aria-hidden="true">*</b></span><select name="deptId" required>'
          + activeDepartments.map(item => '<option value="' + app.escape(item.id) + '"'
            + (item.id === initialDept ? ' selected' : '') + '>' + app.escape(item.name) + '</option>').join('')
          + '</select></label>')
      + '<label class="card field"><span>带教教师 <b class="report-required" aria-hidden="true">*</b></span><select name="teacherId" required><option value="">请选择</option>'
      + optionList(app, teachers) + '</select></label>'
      + '<label class="card field"><span>' + (plannedRound ? '计划查房日' : '日期') + (fixedDate ? automatic : ' <b class="report-required" aria-hidden="true">*</b>')
      + '</span><input type="date" name="date" required value="' + app.escape(date) + '" max="' + latestDate + '"'
      + (dateStart ? ' min="' + dateStart + '"' : '')
      + (fixedDate ? ' readonly' : '') + '></label>'
      + (plannedRound ? '<label class="card field"><span>实际查房日</span><input type="date" name="performedDate" required min="' + app.escape(task.date)
        + '" max="' + today + '" value="' + (today === task.date ? today : '') + '"></label>' : '')
      + '<label class="card field"><span>上报人' + automatic + '</span><input readonly value="' + app.escape(actor.name) + '"></label></div>'
      + (type === 'other' ? '<div class="report-fields field-grid">'
        + (activityTask ? '<label class="card field"><span>活动类型' + automatic + '</span><input readonly value="'
          + app.escape(name(state.activityTypes, task.activityTypeId)) + '"></label>'
          + '<input type="hidden" name="activityTypeId" value="' + app.escape(task.activityTypeId) + '">'
          : '<label class="card field"><span>活动类型 <b class="report-required" aria-hidden="true">*</b></span><select name="activityTypeId" required><option value="">请选择</option>'
          + optionList(app, state.activityTypes.filter(item => item.active !== false)) + '</select></label>')
        + '<label class="card field"><span>参与人员 <b class="report-required" aria-hidden="true">*</b></span><input name="participants" maxlength="240" required placeholder="填写参与人员"></label></div>' : '')
      + '<label class="card field"><span>主题 <b class="report-required" aria-hidden="true">*</b></span>'
      + '<input name="topic" maxlength="100" required placeholder="输入本次查房或教学主题"'
      + (activityTask ? ' value="' + app.escape(task.title) + '"' : '') + '></label>'
      + '<div id="ward-media"></div>'
      + '<details class="card report-notes"><summary>活动说明（选填）</summary>'
      + '<label class="field"><textarea aria-label="活动说明" name="notes" rows="3" maxlength="2000" placeholder="填写讨论要点或补充说明"></textarea></label></details>'
      + '<section class="flow-submit"><p id="ward-report-error" class="flow-error" role="alert" hidden></p>'
      + '<button class="btn primary" type="submit">提交记录</button></section></form>'
      + (canLinkTask ? '<dialog class="report-task-dialog" aria-labelledby="report-task-title"></dialog>' : '')
      + '<dialog class="report-task-dialog report-duplicate-dialog"></dialog>';

    host.querySelector('[data-back]').onclick = back;
    const form = host.querySelector('form');
    const updateUnscheduledNote = () => {
      if (!unscheduled) return;
      const goal = app.teachingGoal(state, deptValue(), form.elements.date.value);
      host.querySelector('[data-unscheduled-note]').textContent = goal
        ? '本次上报计入科室教学查房次数目标（' + goal.from + ' 至 ' + goal.to + '，目标 ' + goal.target + ' 次）。'
        : '当天没有科室教学查房排班，本次上报标记为「非查房日完成」。';
    };
    updateUnscheduledNote();
    // 管理员改科室后，带教教师候选跟着换，避免出现跨科室的教师。
    form.elements.deptId?.addEventListener('change', () => {
      form.elements.teacherId.innerHTML = '<option value="">请选择</option>' + optionList(app, teachersOf(form.elements.deptId.value));
      updateUnscheduledNote();
    });
    if (teachers.some(teacher => teacher.id === params.teacherId)) form.elements.teacherId.value = params.teacherId;
    if (type === 'other' && !activityTask && state.activityTypes.some(item => item.id === params.activityTypeId && item.active !== false)) {
      form.elements.activityTypeId.value = params.activityTypeId;
    }
    const button = form.querySelector('[type="submit"]');
    const error = form.querySelector('#ward-report-error');
    const submitBar = error.parentElement;
    const taskDialog = host.querySelector('.report-task-dialog');
    const duplicateDialog = host.querySelector('.report-duplicate-dialog');
    let busy = false;
    let recording = false;
    let pendingMedia = false;
    let submittedAt;
    let pendingSubmission;
    let taskLookup;
    const mediaOptions = { remote: app.remote };
    const updateButton = () => { button.disabled = busy || recording || pendingMedia; };
    const media = RoundMedia.create(form.querySelector('#ward-media'), {
      ...mediaOptions,
      reportLayout: true,
      deptId: () => deptValue(),
      teacherId: () => form.elements.teacherId.value,
      onChange(next) {
        recording = next.recording;
        pendingMedia = next.busy;
        updateButton();
      },
      watermark: () => [
        name(teachersOf(deptValue()), form.elements.teacherId.value), '上传时间 ' + when(submittedAt),
        actor.name, name(departments, deptValue())
      ].join('\n')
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
      if (isAdmin && !task && !fields.deptId) {
        error.textContent = '请选择上报科室。';
        error.hidden = false;
        return;
      }
      busy = true;
      updateButton();
      form.inert = true;
      error.hidden = true;
      let attachments = [];
      let committed = false;
      let submission = pendingSubmission;
      try {
        if (!submission) {
          let selectedTask = task;
          if (canLinkTask) {
            button.textContent = '正在核对待办…';
            if (!app.remote) app.store.ensureTasks(fields.date, fields.date);
            taskLookup = new AbortController();
            const snapshot = app.remote ? await app.store.load(fields.date, fields.date, taskLookup.signal) : app.state();
            taskLookup = undefined;
            if (!app.isCurrent()) return;
            const candidates = snapshot.tasks.filter(item => {
              if (item.type !== type || item.deptId !== (fields.deptId || initialDept) || item.active === false || item.cancelledAt
                || (type === 'other' && item.activityTypeId !== fields.activityTypeId)) return false;
              const status = app.store.status(item, snapshot);
              return item.weeklyTarget ? ['due', 'grace'].includes(status) && item.startDate <= fields.date && fields.date <= item.endDate
                : item.date === fields.date && ['due', 'grace', 'overdue'].includes(status);
            });
            if (candidates.length) {
              selectedTask = await chooseReportTask(taskDialog, candidates, app);
              if (selectedTask === undefined || !app.isCurrent()) return;
            }
          }
          const activityDate = fields.performedDate || fields.date;
          button.textContent = '正在核对已有记录…';
          taskLookup = new AbortController();
          const current = app.remote ? await app.store.load(activityDate, activityDate, taskLookup.signal) : app.state();
          taskLookup = undefined;
          if (!app.isCurrent()) return;
          const existing = RoundStore.possibleDuplicate(current, { ...fields, type,
            deptId: fields.deptId || initialDept,
            ...(activityTask ? { activityTypeId: task.activityTypeId } : {}) }, activityDate);
          let duplicateChoice;
          if (existing) {
            duplicateChoice = await chooseDuplicate(duplicateDialog, existing,
              (existing.taskId || null) === (selectedTask?.id || null), app);
            if (!duplicateChoice || !app.isCurrent()) return;
            if (duplicateChoice.action === 'view') {
              app.go('record', { id: existing.id, ...calendarContext(params, existing.date) });
              return;
            }
          }
          if (duplicateChoice?.action === 'merge') {
            const notes = combinedNotes(existing.notes, fields.notes);
            const participants = type === 'other' ? combinedParticipants(existing.participants, fields.participants) : undefined;
            button.textContent = '正在补充原记录…';
            attachments = await media.save();
            if (!app.isCurrent()) return;
            const patch = { reason: '同场活动合并补充', expectedRevision: (existing.revisions || []).length,
              ...(!app.remote ? { updatedBy: actor.id } : {}),
              ...(notes !== (existing.notes || '') ? { notes } : {}),
              ...(participants !== undefined && participants !== existing.participants ? { participants } : {}),
              ...(attachments.length ? { appendAttachments: attachments } : {}) };
            const record = Object.keys(patch).some(key => !['reason', 'updatedBy', 'expectedRevision'].includes(key))
              ? await app.store.updateRecord(existing.id, patch) : existing;
            committed = true;
            attachments = [];
            if (app.isCurrent()) {
              app.toast('已补充到原记录，本次活动仍计一次');
              app.go('record', { id: record.id, ...calendarContext(params, record.date) });
            }
            return;
          }
          button.textContent = '正在保存…';
          submittedAt = new Date().toISOString();
          attachments = await media.save();
          if (!app.isCurrent()) return;
          submission = {
            ...fields, type, taskId: selectedTask?.id,
            ...(activityTask ? { activityTypeId: task.activityTypeId, ...(!task.weeklyTarget ? { date: task.date } : {}) } : {}),
            ...(unscheduled ? { unscheduled: true } : {}),
            ...(isAdmin ? { deptId: fields.deptId || initialDept, userId: actor.id }
              : (!app.remote ? { deptId: actor.deptId, userId: actor.id } : {})),
            attachments, requestId,
            ...(duplicateChoice?.action === 'distinct' ? { confirmDistinct: true,
              distinctReason: duplicateChoice.reason } : {})
          };
        } else {
          button.textContent = '正在确认保存结果…';
          attachments = submission.attachments;
        }
        const record = await app.store.submit(submission);
        pendingSubmission = undefined;
        committed = true;
        if (app.remote) {
          const savedIds = new Set(record.attachments.map(item => item.id));
          attachments = attachments.filter(item => !savedIds.has(item.id));
        }
        if (app.isCurrent() && form.isConnected) {
          const hasRecording = record.attachments.some(attachment => attachment.type?.startsWith('audio/'));
          const savedMessage = record.transcription?.status === 'queued' ? '记录和录音已保存，录音将在后台转写'
            : hasRecording ? '记录和录音已保存，纪要可以稍后补录' : '记录已保存';
          app.toast(record.type === 'teaching' && app.teachingGoal(state, record.deptId, record.date)
            ? savedMessage + '，已计入科室查房次数目标' : savedMessage);
          app.go('record', { id: record.id, ...calendarContext(params, record.date) });
        }
      } catch (cause) {
        const unconfirmed = app.remote && submission && !committed && !cause.status;
        pendingSubmission = unconfirmed ? submission : undefined;
        if (unconfirmed) {
          // Reuse the same task selection and files if the first request reached the server.
          attachments = [];
        }
        if (!app.isCurrent() || app.handleError(cause)) return;
        media.clearFeedback();
        error.textContent = committed ? '记录已保存，请从活动列表打开。'
          : unconfirmed && cause.code !== 'SUBMIT_RESPONSE_TIMEOUT' ? '暂时无法确认保存结果，请在本页重试保存。'
            : (cause.message || '保存失败，请重试。');
        error.hidden = false;
        error.scrollIntoView({ block: 'nearest' });
      } finally {
        if ((!committed || app.remote) && attachments.length) {
          try { await RoundMedia.discard(attachments, mediaOptions); } catch (cleanupError) { console.warn(cleanupError); }
        }
        for (const section of form.children) {
          if (section !== submitBar) section.inert = Boolean(pendingSubmission);
        }
        form.inert = false;
        busy = false;
        updateButton();
        button.textContent = pendingSubmission ? '重试保存' : '提交记录';
        if (app.isCurrent() && !committed) button.focus({ preventScroll: true });
      }
    });
    return () => {
      taskLookup?.abort();
      if (taskDialog?.open) taskDialog.close();
      if (duplicateDialog?.open) duplicateDialog.close();
      media.destroy();
    };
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

  function renderRecordEdit(host, record, state, app, recordQuery) {
    const teachers = state.teachers.filter(teacher => teacher.deptId === record.deptId && teacher.active !== false && teacher.id !== record.teacherId);
    if (record.teacherId) teachers.unshift({ id: record.teacherId, name: RoundStore.recordTeacherName(state, record) || '原带教教师' });
    const temporary = record.type === 'other' && Boolean(record.taskId);
    const parent = state.tasks.find(item => item.id === record.taskId);
    const planned = Boolean(record.taskId) && record.type !== 'bedside' && !parent?.weeklyTarget;
    const actor = app.actor();
    host.innerHTML = screen(app, '更正上报记录', '填写更正原因。保存后可在详情查看更正历史。', '记录详情')
      + '<form id="record-edit-form" class="stack"><section class="card stack">'
      + '<div class="field-grid"><label class="field"><span>科室</span><input readonly value="' + app.escape(name(state.departments, record.deptId)) + '"></label>'
      + '<label class="field"><span>' + (record.plannedDate ? '实际查房日' : '活动日期') + '</span><input name="date" type="date" required max="' + (record.plannedDate ? RoundStore.today(Date.parse(record.submittedAt)) : app.today())
      + '" value="' + app.escape(record.date) + '"' + (record.plannedDate ? ' min="' + app.escape(record.plannedDate) + '"' : planned ? ' readonly' : '') + '></label>'
      + '<label class="field"><span>带教教师</span><select name="teacherId" required>' + optionList(app, teachers) + '</select></label></div>'
      + '<label class="field"><span>主题</span><input name="topic" value="' + app.escape(record.topic) + '" maxlength="100" required></label>'
      + '<label class="field"><span>活动说明</span><textarea name="notes" maxlength="2000" rows="3">' + app.escape(record.notes) + '</textarea></label>'
      + (record.type === 'other' ? '<div class="field-grid">'
        + (temporary ? '<label class="field"><span>活动类型</span><input readonly value="' + app.escape(name(state.activityTypes, record.activityTypeId)) + '"></label>'
          : '<label class="field"><span>活动类型</span><select name="activityTypeId" required>' + optionList(app, state.activityTypes) + '</select></label>')
        + '<label class="field"><span>参与人员</span><input name="participants" value="' + app.escape(record.participants)
        + '" maxlength="240" required></label></div>' : '')
      + '<label class="field"><span>更正原因</span><textarea name="reason" maxlength="1000" rows="2" required placeholder="说明本次修改的内容与原因"></textarea></label></section>'
      + '<section class="card stack"><h2>现场材料</h2><p class="muted">当前共 ' + record.attachments.length + ' 个附件。</p>'
      + '<p class="muted">选取新文件即可追加到现有材料。</p>'
      + '<label class="check-field"><input type="checkbox" name="replaceAttachments"> 替换全部现场材料</label>'
      + '<p data-replacement hidden class="muted">保存后以本次所选材料替换当前附件，留空将清空附件。</p><div id="edit-media"></div></section>'
      + '<section class="card stack"><p class="flow-error" role="alert" hidden></p><button type="submit" class="btn primary">保存更正</button></section></form>';
    host.querySelector('[data-back]').onclick = () => app.go('record', recordQuery);
    const form = host.querySelector('form');
    form.elements.teacherId.value = record.teacherId;
    if (record.type === 'other' && !temporary) form.elements.activityTypeId.value = record.activityTypeId;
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
      watermark: () => [
        name(teachers, form.elements.teacherId.value), '上传时间 ' + when(new Date().toISOString()),
        actor.name, name(state.departments, record.deptId)
      ].join('\n')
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
        uploaded = await editor.save();
        if (!app.isCurrent()) return;
        const result = await app.store.updateRecord(record.id, { ...fields,
          expectedRevision: (record.revisions || []).length,
          ...(!app.remote ? { updatedBy: actor.id } : {}), ...(replace ? { attachments: uploaded }
          : uploaded.length ? { appendAttachments: uploaded } : {}) });
        saved = true;
        const retained = new Set(result.attachments.map(item => item.id));
        uploaded = uploaded.filter(item => !retained.has(item.id));
        if (app.isCurrent()) {
          app.toast('记录已更正');
          app.go('record', recordQuery);
        }
      } catch (error) {
        if (app.isCurrent() && !app.handleError(error)) {
          editor.clearFeedback();
          message.textContent = error.message || '保存失败，请重试。';
          message.hidden = false;
          message.scrollIntoView({ block: 'nearest' });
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
    const recordQuery = { id: record.id, ...calendarContext(params, record.date) };
    if (params.edit === '1' && app.remote && !record.voidedAt) return renderRecordEdit(host, record, state, app, recordQuery);
    const task = state.tasks.find(item => item.id === record.taskId);
    const teachingGoal = record.type === 'teaching' && !record.voidedAt && app.teachingGoal(state, record.deptId, record.date);
    const memo = record.memo || {};
    const audioAttachments = (record.attachments || []).filter(item => /^audio\//.test(item.type || ''));
    const canTranscribe = app.remote && state.transcriptionConfigured;
    const memoStatus = { draft: '草稿', confirmed: '已确认' };
    const facts = [
      ['科室', name(state.departments, record.deptId)],
      ...(record.plannedDate ? [['计划查房日', record.plannedDate], ['实际查房日', record.date]] : [['活动日期', record.date]]),
      ['带教教师', RoundStore.recordTeacherName(state, record) || '—'],
      ['上报人', RoundStore.recordReporterName(state, record) || name(state.users, record.userId)],
      ['提交时间', when(record.submittedAt)],
      ...(record.distinctReason ? [['另建说明', record.distinctReason]] : []),
      ...(task && RoundStore.directReportTypes.includes(task.type)
        ? [['任务来源', (task.source === 'recurring' ? '周期任务' : '单次派发') + ' · ' + (task.title || app.label(task.type))]] : []),
      ...(record.type === 'other' ? [
        ['活动类型', name(state.activityTypes, record.activityTypeId)], ['参与人员', record.participants]
      ] : [])
    ];
    host.innerHTML = screen(app, app.label(record.type) + '记录', '记录已保存，可从活动清单和统计查看。', app.label(record.type))
      + '<div class="stack"><section class="card">'
      + '<div class="card-head"><h2>' + app.escape(record.topic) + '</h2>'
      + (record.voidedAt ? '<span class="pill red">已撤销</span>' : task ? pill(app, record.completion)
        : '<span class="pill ' + (record.type === 'non-teaching' ? 'blue' : 'amber') + '">'
          + (record.type === 'non-teaching' ? '非教学日完成' : record.unscheduled ? (teachingGoal ? '次数目标上报' : '非查房日完成') : '已上报') + '</span>') + '</div>'
      + (teachingGoal ? '<p class="grant-notice">计入教学查房次数目标 · ' + app.escape(teachingGoal.from) + ' 至 ' + app.escape(teachingGoal.to)
        + ' · <span data-goal-progress>目标 ' + teachingGoal.target + ' 次</span></p>' : '')
      + (record.voidedAt ? '<div class="void-notice">于 ' + app.escape(when(record.voidedAt)) + ' 由 '
        + app.escape(name(state.users, record.voidedBy)) + ' 撤销。原因 ' + app.escape(record.voidReason) + '。本条记录保留供核对。</div>' : '')
      + '<dl class="record-facts">' + facts.map(([label, value]) => '<div><dt>' + app.escape(label)
        + '</dt><dd>' + app.escape(value) + '</dd></div>').join('') + '</dl>'
      + (record.notes ? '<p class="record-notes">' + app.escape(record.notes) + '</p>' : '') + '</section>'
      + '<section class="card"><h2>现场材料</h2><div id="record-media"></div></section>'
      + '<section class="card"><div class="card-head"><h2>纪要</h2><span data-memo-status class="pill '
      + (memo.status === 'confirmed' ? 'green' : 'gray') + '">' + (memoStatus[memo.status] || '待补录') + '</span></div>'
      + '<p class="muted">' + (canTranscribe ? '转写后可编辑原文，再整理成纪要草稿。'
        : app.remote ? '听搭转写待接入。已保存的录音可在现场材料里回听，也可以手工填写原文。'
          : '可手工填写原文，再整理成纪要草稿。') + '</p>'
      + '<form id="memo-form" class="stack">'
      + '<label class="field"><span>会议原文或口述整理</span><textarea name="transcript" rows="4" maxlength="' + RoundStore.memoLimits.transcript + '" placeholder="粘贴文字或填写讨论要点">'
      + app.escape(memo.transcript) + '</textarea></label>'
      + '<div class="form-actions">' + (canTranscribe ? audioAttachments.map((attachment, index) =>
        '<button type="button" class="btn secondary" data-transcribe="' + app.escape(attachment.id) + '">转写录音'
        + (audioAttachments.length > 1 ? ' ' + (index + 1) : '') + '</button>').join('') : '')
      + '<button type="button" class="btn secondary" data-draft>整理成纪要草稿</button></div>'
      + ((canTranscribe && audioAttachments.length) || record.transcription
        ? '<p class="muted" data-transcribe-status role="status" hidden></p>' : '')
      + '<label class="field"><span>纪要正文</span><textarea name="text" rows="6" maxlength="' + RoundStore.memoLimits.text + '" placeholder="可直接编写，也可根据原文生成草稿">'
      + app.escape(memo.text) + '</textarea></label>'
      + (memo.status === 'confirmed' ? '<p class="muted">确认人 ' + app.escape(name(state.users, memo.updatedBy))
        + ' · ' + app.escape(when(memo.updatedAt)) + '</p><label class="field"><span>修改已确认纪要的原因</span><input name="reason" maxlength="1000"></label>' : '')
      + '<p class="flow-error" data-memo-error role="alert" hidden></p>'
      + '<div class="form-actions"><button class="btn secondary" type="submit" value="draft">保存草稿</button>'
      + '<button class="btn primary" type="submit" value="confirmed">确认纪要</button></div></form></section>'
      + (record.memoRevisions?.length ? '<section class="card"><h2>纪要版本历史</h2>' + [...record.memoRevisions].reverse().map(revision =>
        '<details><summary>' + app.escape(when(revision.at)) + ' · ' + app.escape(name(state.users, revision.actorId)) + '</summary>'
        + '<p>更正原因 ' + app.escape(revision.reason) + '</p><p>原确认人 ' + app.escape(name(state.users, revision.previous.updatedBy))
        + ' · ' + app.escape(when(revision.previous.updatedAt)) + '</p><h3>更正前原文</h3><p class="record-notes">'
        + app.escape(revision.previous.transcript) + '</p><h3>更正前纪要</h3><p class="record-notes">'
        + app.escape(revision.previous.text) + '</p></details>').join('') + '</section>' : '')
      + revisionHistory(record, state, app)
      + '<div class="form-actions"><button type="button" class="btn secondary" data-stats>查看数据统计</button>'
      + (app.remote ? '<a class="btn primary" href="' + app.escape(RoundInsights.recordExportLink(record.id) + '.pdf') + '">下载 PDF</a>'
        + '<a class="btn secondary" href="/api/records/' + encodeURIComponent(record.id) + '/archive">下载完整归档 ZIP</a>'
        + '<a class="btn secondary" href="' + app.escape(RoundInsights.recordExportLink(record.id)) + '">导出记录 / 打印</a>' : '')
      + (app.remote && !record.voidedAt ? '<button type="button" class="btn secondary" data-edit>更正记录</button>' : '') + '</div>'
      + (app.remote && actor.role === 'admin' && !record.voidedAt ? '<section class="card"><h2>撤销记录</h2><form id="void-record-form" class="stack">'
        + '<p class="muted">撤销后从有效记录数和任务完成状态中移除，并保留详情和操作日志。</p>'
        + '<label class="field"><span>撤销原因</span><input name="reason" maxlength="1000" required></label>'
        + '<p class="flow-error" role="alert" hidden></p><button type="submit" class="btn danger">撤销记录</button></form></section>' : '') + '</div>';
    host.querySelector('[data-back]').onclick = () => backToCalendar(app, record.type, params, record.date, { date: record.date });
    if (teachingGoal) app.showTeachingGoalProgress(host.querySelector('[data-goal-progress]'), teachingGoal);
    host.querySelector('[data-stats]').onclick = () => app.go('statistics', { type: record.type });
    const editButton = host.querySelector('[data-edit]');
    if (editButton) editButton.onclick = () => app.go('record', { ...recordQuery, edit: '1' });
    const releaseMedia = RoundMedia.render(host.querySelector('#record-media'), record.attachments, { remote: app.remote });
    const form = host.querySelector('#memo-form');
    const message = form.querySelector('[data-memo-error]');
    const saveButtons = Array.from(form.querySelectorAll('button[type="submit"]'));
    const transcribeButtons = form.querySelectorAll('[data-transcribe]');
    const transcribeStatus = form.querySelector('[data-transcribe-status]');
    if (record.voidedAt) for (const field of form.querySelectorAll('textarea,button')) field.disabled = true;
    let saving = false;
    let pollTimer;
    let pollController;
    let memoVersion = memo.version || 0;
    const touched = new Set();
    form.addEventListener('input', event => { touched.add(event.target.name); });
    function showAutoTranscription(current) {
      const job = current.transcription;
      const pending = job?.status === 'queued' && canTranscribe;
      const transcript = form.elements.transcript;
      const savedMemo = current.memo;
      const hasManualText = transcript.value.trim() && transcript.value !== savedMemo?.transcript;
      const statusText = {
        queued: pending ? '录音正在后台转写。可以先离开页面，稍后回来查看。' : '听搭转写服务暂不可用，可先手工填写原文。',
        completed: hasManualText ? '后台转写已完成。已保留你正在填写的原文。' : '后台转写已完成，请核对原文。',
        skipped: '已保留手工填写的内容。',
        partial: '部分录音转写失败。已保存成功的部分，可重试录音 ' + (job?.failedIds || []).map(id => audioAttachments.findIndex(a => a.id === id) + 1).join('、') + '。',
        failed: job?.error === 'too-long' ? '转写内容超过单条纪要上限，可分段核对录音并整理。'
          : '自动转写失败。录音已保存，可重试或手工填写原文。'
      }[job?.status];
      transcribeStatus.textContent = statusText || '';
      transcribeStatus.hidden = !statusText;
      for (const button of transcribeButtons) button.disabled = pending || !!current.voidedAt;
      if (['completed', 'partial'].includes(job?.status) && savedMemo && savedMemo.updatedBy === 'system') {
        memoVersion = savedMemo.version || 0;
        for (const key of ['transcript', 'text']) {
          if (!touched.has(key) && !form.elements[key].value.trim() && savedMemo[key]) {
            form.elements[key].value = savedMemo[key];
            form.elements[key].defaultValue = savedMemo[key];
          }
        }
        const label = host.querySelector('[data-memo-status]');
        label.textContent = memoStatus[savedMemo.status];
        label.classList.toggle('green', savedMemo.status === 'confirmed');
        label.classList.toggle('gray', savedMemo.status !== 'confirmed');
      }
      return pending;
    }
    function pollTranscription() {
      pollTimer = setTimeout(async () => {
        try {
          const current = await app.store.record(record.id, pollController.signal);
          if (!app.isCurrent() || pollController.signal.aborted) return;
          if (!current.voidedAt && showAutoTranscription(current)) pollTranscription();
          else if (current.voidedAt) app.go('record', recordQuery);
        } catch (error) {
          if (!app.isCurrent() || pollController.signal.aborted || app.handleError(error) || error.status === 404) return;
          pollTranscription();
        }
      }, 2000);
    }
    if (!record.voidedAt && record.transcription && showAutoTranscription(record)) {
      pollController = new AbortController();
      pollTranscription();
    }
    function showError(text) {
      message.textContent = text;
      message.hidden = false;
    }
    for (const button of transcribeButtons) {
      button.onclick = async () => {
        const target = form.elements.transcript;
        const original = target.value;
        const originalText = form.elements.text.value;
        if (original.trim() && !window.confirm('原文已有内容，将本段转写追加到原文末尾？')) return;
        for (const action of transcribeButtons) action.disabled = true;
        transcribeStatus.textContent = '正在转写。记录和录音已保存，可以先手工填写原文。';
        transcribeStatus.hidden = false;
        message.hidden = true;
        try {
          const { transcript, summary } = await app.transcribe(button.dataset.transcribe);
          if (!app.isCurrent() || !form.isConnected) return;
          if (target.value !== original) {
            transcribeStatus.textContent = '已保留你填写的原文。';
            return;
          }
          const next = [original.trim(), transcript].filter(Boolean).join('\n\n');
          if (next.length > RoundStore.memoLimits.transcript || (!originalText && summary?.length > RoundStore.memoLimits.text)) {
            return showError('内容超过单条纪要上限，请分段核对或精简后再保存。');
          }
          target.value = next;
          touched.add('transcript');
          if (!originalText.trim() && !form.elements.text.value.trim() && summary) {
            form.elements.text.value = summary;
            touched.add('text');
          }
          transcribeStatus.textContent = '转写完成，请核对后保存。';
        } catch (error) {
          if (app.isCurrent() && form.isConnected && !app.handleError(error)) {
            transcribeStatus.hidden = true;
            showError((error.message || '转写失败。') + ' 录音已保存，可以重试或手工填写原文。');
          }
        } finally {
          for (const action of transcribeButtons) action.disabled = false;
        }
      };
    }
    form.querySelector('[data-draft]').onclick = async event => {
      const transcript = form.elements.transcript.value.trim();
      if (!transcript) return showError('先填写会议原文或讨论要点。');
      if (form.elements.text.value.trim()) return showError('纪要正文已有内容。清空正文后可重新整理。');
      const trigger = event.currentTarget;
      trigger.disabled = true;
      message.hidden = true;
      try {
        const { text, source } = await app.summarize(record.topic, transcript);
        if (!form.elements.text.value.trim()) { form.elements.text.value = text; touched.add('text'); }
        if (source === 'ai' && typeof app.toast === 'function') app.toast('已由 AI 生成纪要草稿，请核对后确认。');
      } catch (error) {
        showError(error.message);
      } finally {
        trigger.disabled = false;
      }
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
          ...(transcript || form.elements.transcript.defaultValue || record.transcription?.status !== 'queued' ? { transcript } : {}),
          text, status, expectedVersion: memoVersion, reason: form.elements.reason?.value || '',
          ...(!app.remote ? { updatedBy: actor.id, updatedAt: new Date().toISOString() } : {})
        });
        if (!app.isCurrent()) return;
        app.toast(status === 'confirmed' ? '纪要已确认' : '纪要草稿已保存');
        app.go('record', recordQuery);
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
          app.go('record', recordQuery);
        }
      } catch (error) {
        if (app.isCurrent() && !app.handleError(error)) {
          message.textContent = error.message;
          message.hidden = false;
        }
      } finally { button.disabled = false; }
    });
    return () => {
      clearTimeout(pollTimer);
      pollController?.abort();
      releaseMedia?.();
    };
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

  function statisticPeriods(today) {
    const year = Number(today.slice(0, 4));
    const month = Number(today.slice(5, 7));
    const weekStart = RoundStore.weekStart(today);
    const quarterStart = Math.floor((month - 1) / 3) * 3 + 1;
    const endOfMonth = value => new Date(Date.UTC(year, value, 0)).toISOString().slice(0, 10);
    return [
      { id: 'week', label: '本周', from: weekStart, to: RoundStore.addDays(weekStart, 6) },
      { id: 'month', label: '本月', from: today.slice(0, 7) + '-01', to: endOfMonth(month) },
      { id: 'quarter', label: '本季度', from: year + '-' + String(quarterStart).padStart(2, '0') + '-01', to: endOfMonth(quarterStart + 2) },
      { id: 'year', label: '本年', from: year + '-01-01', to: year + '-12-31' }
    ];
  }

  function statisticValue(row, key) {
    if (key === 'fullRate') return rate(row.done, row.total);
    if (key === 'planRate') return rate(row.planDone, row.planTarget);
    if (key === 'share') return row.share < 0 ? '—' : Math.round(row.share * 100) + '%';
    return row[key];
  }

  function queryDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false;
    const parsed = new Date(value + 'T00:00:00Z');
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }

  function statisticMetrics(metrics) {
    return '<div class="flow-metrics">' + metrics.map(([label, value, color, detail]) => '<div class="flow-metric'
      + (color ? ' ' + color : '') + '"><strong>' + value + '</strong><span>' + label + '</span>'
      + (detail ? '<small class="stats-completion-breakdown">' + detail + '</small>' : '') + '</div>').join('') + '</div>';
  }

  function completionBreakdown(row) {
    return '正常 ' + (row.done - row.late) + ' · 补报 ' + row.late;
  }

  function renderStatistics(host, params, app) {
    const type = types.includes(params.type) ? params.type : 'teaching';
    const periods = statisticPeriods(app.today());
    const month = periods.find(period => period.id === 'month');
    const from = queryDate(params.from) ? params.from : month.from;
    const to = queryDate(params.to) && params.to >= from ? params.to : (month.to >= from ? month.to : from);
    app.store.ensureTasks(from, to);
    const state = app.state();
    const actor = app.actor();
    const departments = state.departments.filter(item => actor.role === 'admin' || item.id === actor.deptId);
    const active = departments.find(item => item.id === params.deptId);
    const selected = active ? [active] : departments;
    const teachers = RoundStore.recordTeacherOptions(state, active?.id);
    const teacher = teachers.find(item => item.id === params.teacherId);
    const activity = type === 'other' ? state.activityTypes.find(item => item.id === params.activityTypeId) : undefined;
    const taskMetrics = scheduled.has(type) && !teacher;
    const temporaryMetrics = type === 'other' && !teacher;
    const goalMetrics = !teacher;
    const participationMetrics = !scheduled.has(type);
    const selectedDeptIds = new Set(selected.map(department => department.id));
    const overlappingGoals = goalMetrics ? (state.activityPlans || []).filter(goal => RoundStore.countsInPlanStatistics(goal)
      && (goal.type || 'other') === type
      && Number(goal.target) > 0 && selectedDeptIds.has(goal.deptId) && goal.from <= to && goal.to >= from
      && (!activity || goal.activityTypeId === activity.id)) : [];
    const coveredGoals = overlappingGoals.filter(goal => goal.from >= from && goal.to <= to);
    const partialGoals = overlappingGoals.length - coveredGoals.length;
    const asOf = state.asOf || new Date().toISOString();
    const done = task => ['done', 'late'].includes(task.status);
    const scoped = selected.map(department => {
      const records = state.records.filter(record => !record.voidedAt && record.type === type &&
        record.deptId === department.id && inPeriod(record.date, from, to) &&
        (!teacher || record.teacherId === teacher.id) &&
        (type !== 'other' || !activity || record.activityTypeId === activity.id));
      const tasks = goalMetrics ? state.tasks.filter(task => task.type === type && task.deptId === department.id &&
        task.active !== false && !task.cancelledAt &&
        (!activity || task.activityTypeId === activity.id) &&
        inPeriod(RoundStore.taskStatisticsDate(task), from, to))
        .map(task => ({ ...task, status: app.store.status(task, state) })) : [];
      const periodic = temporaryMetrics ? tasks.filter(task => task.source === 'recurring') : tasks;
      const doneCount = periodic.filter(done).length;
      const plans = coveredGoals.filter(plan => plan.deptId === department.id);
      const { target: planTarget, completed: planDone } = RoundStore.activityPlanProgress(plans, records);
      const weekly = RoundStore.weeklyTaskProgress(tasks, state, Date.parse(asOf));
      return {
        department, records, tasks, total: periodic.length,
        done: doneCount,
        late: periodic.filter(task => task.status === 'late').length,
        missed: periodic.filter(task => task.status === 'overdue').length,
        wait: periodic.filter(task => ['waiting', 'due', 'grace'].includes(task.status)).length,
        fullRate: periodic.length ? doneCount / periodic.length : -1,
        count: records.length, teachers: RoundStore.recordTeacherCount(records),
        planTarget, planDone, planRate: planTarget ? planDone / planTarget : -1, weekly
      };
    });
    const recordTotal = scoped.reduce((count, row) => count + row.count, 0);
    if (participationMetrics) {
      for (const row of scoped) row.share = recordTotal ? row.count / recordTotal : -1;
    }
    const showTaskMetrics = taskMetrics && (!coveredGoals.length || scoped.some(row => row.total > 0));
    const showActivityCycle = participationMetrics && scoped.some(row => row.total > 0);
    const allColumns = showTaskMetrics
      ? [
        { key: 'department', title: '科室' }, { key: 'total', title: '应查' },
        { key: 'done', title: '已完成' }, { key: 'wait', title: '待完成' },
        { key: 'missed', title: '逾期未完成' }, { key: 'fullRate', title: '完成率' }
      ]
      : [{ key: 'department', title: '科室' }, { key: 'count', title: '记录数' }, ...(participationMetrics ? [
        { key: 'teachers', title: '参与教师' }, { key: 'share', title: '占比' }
      ] : [])];
    if (showActivityCycle) allColumns.push({ key: 'fullRate', title: '周期进度' });
    if (temporaryMetrics || coveredGoals.length) {
      allColumns.push({ key: 'planTarget', title: '计划次数' }, { key: 'planDone', title: '计划内完成' });
      if (!showTaskMetrics) allColumns.push({ key: 'planRate', title: '计划达成率' });
    }
    const wantedSort = params.sort === 'rate' ? 'fullRate' : params.sort;
    const sort = allColumns.some(column => column.key === wantedSort) ? wantedSort : (showTaskMetrics ? 'fullRate' : 'count');
    const direction = params.dir === 'asc' ? 'asc' : 'desc';
    scoped.sort((first, second) => {
      const difference = sort === 'department'
        ? first.department.name.localeCompare(second.department.name, 'zh')
        : first[sort] - second[sort];
      return direction === 'asc' ? difference : -difference;
    });
    const sum = key => scoped.reduce((total, row) => total + row[key], 0);
    const totals = Object.fromEntries(['total', 'done', 'late', 'missed', 'wait', 'planTarget', 'planDone']
      .map(key => [key, sum(key)]));
    const records = scoped.flatMap(row => row.records).sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
    totals.count = recordTotal;
    if (participationMetrics) {
      totals.teachers = RoundStore.recordTeacherCount(records);
      totals.share = recordTotal ? 1 : -1;
    }
    totals.fullRate = totals.total ? totals.done / totals.total : -1;
    totals.planRate = totals.planTarget ? totals.planDone / totals.planTarget : -1;
    const lead = showTaskMetrics ? ['本期任务进度', totals.total ? totals.done + ' / ' + totals.total : '—']
      : totals.planTarget ? ['次数目标进度', totals.planDone + ' / ' + totals.planTarget]
        : ['有效记录数', totals.count];
    const scopeHint = teacher ? '教师筛选只统计本人参与的记录。任务和活动目标按科室计算。' : '';
    const participation = ['参与科室', scoped.filter(row => row.count).length];
    const metrics = showTaskMetrics
      ? [
        ['总共应查', totals.total],
        ['已完成', totals.done, 'green', type === 'teaching' && totals.late ? completionBreakdown(totals) : ''],
        ['待完成', totals.wait, 'neutral'],
        ['逾期未完成', totals.missed, 'red']
      ]
      : [participation, ...(participationMetrics ? [['参与教师', totals.teachers, 'green']] : []),
        ...(totals.planTarget ? [['有效记录数', totals.count]] : [])];
    const details = [...(showTaskMetrics ? [
      ['有效记录数', totals.count], participation
    ] : []), ...(showActivityCycle ? [
      ['周期待完成', totals.wait], ['周期逾期未完成', totals.missed], ['周期补报', totals.late]
    ] : []), ...(!showTaskMetrics && (temporaryMetrics || totals.planTarget) ? [
      ['计划次数', totals.planTarget], ['计划内完成', totals.planDone, 'green'],
      ['计划达成率', statisticValue(totals, 'planRate')]
    ] : [])];
    const singleActivities = temporaryMetrics ? scoped.flatMap(row => row.tasks.filter(task => task.source === 'temporary')) : [];
    const singleSummary = '<section class="card stats-temporary" data-temporary-statistics><div class="card-head"><h2>单次任务完成</h2><strong>'
      + (singleActivities.length ? singleActivities.filter(done).length + ' / ' + singleActivities.length : '—') + '</strong></div>'
      + (singleActivities.length ? statisticMetrics([['待完成', singleActivities.filter(task => ['waiting', 'due', 'grace'].includes(task.status)).length],
        ['逾期未完成', singleActivities.filter(task => task.status === 'overdue').length], ['其中补报', singleActivities.filter(task => task.status === 'late').length]])
        : '<p class="muted">所选日期范围内暂无单次任务。</p>') + '</section>';
    const nextParams = { ...params, type, from, to, deptId: active?.id, teacherId: teacher?.id,
      activityTypeId: type === 'other' ? activity?.id : undefined, sort, dir: direction };
    const tabLabels = new Map([['非教学日查房', '非教学日'], ['其他教学活动', '其他活动']]);
    const controls = types.map(item => {
      const label = app.label(item);
      return '<button type="button" data-type="' + item + '" aria-pressed="' + (item === type) + '" title="' + app.escape(label)
        + '">' + app.escape(tabLabels.get(label) || label) + '</button>';
    }).join('');
    const periodButtons = periods.map(period => '<button type="button" data-stat-period="' + period.id
      + '" aria-pressed="' + (from === period.from && to === period.to) + '">' + period.label + '</button>').join('');
    const cell = (row, key) => {
      const value = statisticValue(row, key);
      if (key === 'done' && type === 'teaching' && row.late) {
        return '<td>' + value + '<small class="stats-completion-breakdown">' + completionBreakdown(row) + '</small></td>';
      }
      if (!['fullRate', 'planRate'].includes(key) || row[key] < 0) return '<td>' + value + '</td>';
      const level = row[key] >= 0.9 ? 'good' : row[key] >= 0.6 ? 'moderate' : 'low';
      return '<td class="stats-rate-' + level + '">' + value + '</td>';
    };
    function departmentTable() {
      const headers = allColumns.map(column => '<th scope="col" aria-sort="'
        + (column.key === sort ? (direction === 'asc' ? 'ascending' : 'descending') : 'none')
        + '"><button type="button" class="table-sort" data-sort="' + column.key + '">' + column.title
        + (column.key === sort ? (direction === 'asc' ? ' ↑' : ' ↓') : '') + '</button></th>').join('');
      const rows = scoped.map(row => '<tr><th scope="row"><button type="button" class="flow-inline" data-dept="'
        + app.escape(row.department.id) + '">' + app.escape(row.department.name) + '</button></th>'
        + allColumns.slice(1).map(column => cell(row, column.key)).join('') + '</tr>').join('');
      return '<div class="flow-table-scroll" tabindex="0" aria-label="科室统计表"><table class="flow-table"><thead><tr>' + headers + '</tr></thead><tbody>'
        + rows + '</tbody><tfoot><tr><th scope="row">合计</th>'
        + allColumns.slice(1).map(column => cell(totals, column.key)).join('') + '</tr></tfoot></table></div>';
    }
    const drill = active ? scoped[0] : null;
    const teacherCounts = new Map();
    for (const record of drill?.records || []) {
      const entry = teacherCounts.get(record.teacherId) || { name: RoundStore.recordTeacherName(state, record), count: 0 };
      entry.count++;
      teacherCounts.set(record.teacherId, entry);
    }
    const weeklyTotals = scoped.reduce((total, row) => ({
      target: total.target + row.weekly.target,
      completed: total.completed + row.weekly.completed
    }), {target: 0, completed: 0});
    const filterSummary = [active?.name, teacher?.name, type === 'other' ? activity?.name : undefined].filter(Boolean).join(' · ');
    const departmentTitle = !taskMetrics && !temporaryMetrics && teacher ? '按科室汇总有效记录' : ({
      teaching: '科室查房任务', bedside: '科室带教任务', 'non-teaching': '科室非教学日上报', other: '科室活动目标与记录'
    })[type];
    const teacherOptions = options => '<option value="">全部教师</option>' + optionList(app, options);
    host.innerHTML = '<div class="stack stats-dashboard"><div class="card stats-controls">'
      + '<header class="stats-heading"><button type="button" data-back aria-label="返回工作台">‹</button><h1>数据统计</h1></header>'
      + '<div class="flow-tabs" role="group" aria-label="业务类型">' + controls + '</div>'
      + '<form id="statistics-filters" class="stats-filters"><div class="stats-periods" role="group" aria-label="统计周期">' + periodButtons + '</div>'
      + '<div class="stats-date-row">'
      + '<input type="date" name="from" aria-label="开始日期" value="' + from + '" required>'
      + '<span>至</span><input type="date" name="to" aria-label="结束日期" value="' + to + '" required>'
      + '<button class="btn secondary" type="submit">查询</button></div>'
      + '<p class="flow-error" role="alert" hidden></p>'
      + '<details class="stats-advanced"' + (filterSummary ? ' open' : '') + '><summary>科室、教师与活动筛选</summary>'
      + '<div class="field-grid">'
      + '<label class="field"><span>科室</span><select name="deptId"><option value="">全部可查看科室</option>'
      + optionList(app, departments) + '</select></label>'
      + '<label class="field"><span>记录教师</span><select name="teacherId">' + teacherOptions(teachers) + '</select></label>'
      + (type === 'other' ? '<label class="field"><span>活动类型</span><select name="activityTypeId"><option value="">全部类型</option>'
        + optionList(app, state.activityTypes) + '</select></label>' : '')
      + '</div><div class="form-actions"><button class="btn secondary" type="submit">应用筛选</button></div></details></form></div>'
      + '<section class="card stats-overview' + (showTaskMetrics ? ' stats-task-overview' : '') + '"><div class="stats-leads">'
      + '<div class="stats-lead"><strong>' + lead[1] + '</strong><h2>' + lead[0] + '</h2>'
      + (showTaskMetrics && !totals.total ? '<small>所选日期内暂无应查任务</small>' : '') + '</div>'
      + (showActivityCycle ? '<div class="stats-lead" data-recurring-progress><strong>' + totals.done + ' / ' + totals.total
        + '</strong><h2>周期任务进度</h2></div>' : '')
      + '</div>' + statisticMetrics(metrics)
      + (weeklyTotals.target ? '<p class="muted stats-scope-hint" data-weekly-stat>每周次数累计 '
        + weeklyTotals.completed + ' / ' + weeklyTotals.target + '</p>' : '')
      + (showTaskMetrics && totals.planTarget ? '<p class="muted stats-scope-hint">次数目标 ' + totals.planDone + ' / ' + totals.planTarget + '</p>' : '')
      + (scopeHint ? '<p class="muted stats-scope-hint">' + app.escape(scopeHint) + '</p>' : '')
      + (partialGoals ? '<p class="muted stats-scope-hint">有 ' + partialGoals
        + ' 项活动目标超出所选日期。选择完整目标周期即可查看达成情况。</p>' : '') + '</section>'
      + '<section class="card stats-departments"><div class="card-head"><div><h2>' + departmentTitle + '</h2>'
      + '<p class="muted stats-scope">' + from + ' 至 ' + to + (filterSummary ? ' · ' + app.escape(filterSummary) : '') + '</p></div>'
      + (app.remote ? '<a class="btn secondary stats-export" href="' + app.escape(RoundInsights.exportLink(nextParams)) + '">导出当前结果</a>' : '')
      + '</div>' + departmentTable() + '</section>'
      + (drill && teacherCounts.size ? '<section class="card"><h2>' + app.escape(active.name) + ' · 带教教师</h2>'
        + '<div class="flow-list">' + [...teacherCounts].map(([id, entry]) => '<button type="button" class="btn quiet" data-drill-teacher="'
          + app.escape(id) + '">' + app.escape(entry.name || '教师') + ' · ' + entry.count + ' 次</button>').join('')
        + (teacher ? '<button type="button" class="btn quiet" data-drill-teacher="">查看全部教师</button>' : '')
        + '</div></section>' : '')
      + (temporaryMetrics ? singleSummary : '')
      + '<section class="card" data-trend></section>'
      + (drill && (showTaskMetrics || showActivityCycle || temporaryMetrics) ? '<section class="card"><h2>' + app.escape(active.name) + '任务</h2>'
        + (drill.tasks.length ? '<ul class="flow-list">' + drill.tasks.map(task => '<li class="flow-task-line"><span>'
          + app.escape(task.weeklyTarget ? task.startDate + ' 至 ' + task.endDate + ' · '
            + Math.min(RoundStore.taskProgress(task, state, Date.parse(asOf)).completed, task.weeklyTarget) + '/' + task.weeklyTarget
            : temporaryMetrics ? task.title + ' · ' + task.date : task.date) + '</span>' + pill(app, task.status) + '</li>').join('')
          + '</ul>' : '<p class="empty">所选范围暂无任务。</p>') + '</section>' : '')
      + '<section class="card"><div class="card-head"><div><h2>有效记录明细</h2><p>按实际活动日期，每条有效上报计一次。</p></div><span class="pill blue">'
      + records.length + ' 条</span></div><div data-record-list></div></section>'
      + '<details class="card stats-method"><summary>统计口径</summary><p class="muted">统计截至 ' + app.escape(when(asOf))
      + (app.remote ? '（服务器时间）' : '（浏览器时间）') + '</p>'
      + '<p class="muted">记录按活动日期筛选，任务按计划所属周期查询。'
      + (showTaskMetrics ? '完成率为已完成任务数除以全部应查任务数，补报计入完成。尚在提交期限内的任务计入待完成，过了提交期限仍未上报的任务计入逾期未完成。' : '')
      + (taskMetrics && type === 'bedside' ? '床头带教一科室一周计一项任务。每周次数任务按窗口开始日期归属，达到配置的次数才计为完成。' : '')
      + (teacher ? '教师筛选按实际记录计算，排班按科室统计。' : '')
      + (participationMetrics ? '参与教师按有效记录中的带教教师去重，科室占比按当前筛选范围内的记录总数计算。' : '')
      + (goalMetrics ? '次数目标按完整覆盖的目标日期范围计算。各科室、各教学业务独立累计有效记录。' : '')
      + (goalMetrics && participationMetrics ? '从任务提交的有效记录可同时计入任务完成和次数目标。直接上报计入有效记录和相应次数目标。' : '')
      + '</p>' + (details.length ? statisticMetrics(details) : '') + '</details></div>';
    const trendTasks = showTaskMetrics ? scoped.flatMap(row => row.tasks) : undefined;
    RoundInsights.renderTrend(host.querySelector('[data-trend]'), { state, ...nextParams, app, tasks: trendTasks });
    const releaseList = RoundLists.render(host.querySelector('[data-record-list]'), { app, query: nextParams, records, row: record => '<ul class="flow-list">' + reportRow(app, record, state) + '</ul>' });
    host.querySelector('[data-back]').onclick = () => app.go('home');
    for (const button of host.querySelectorAll('[data-type]')) button.onclick = () => {
      if (button.dataset.type === type) return;
      app.go('statistics', { ...nextParams, type: button.dataset.type, activityTypeId: undefined, sort: undefined, dir: undefined });
    };
    for (const button of host.querySelectorAll('[data-dept]')) button.onclick = () => app.go('statistics', { ...nextParams, deptId: button.dataset.dept });
    for (const button of host.querySelectorAll('[data-drill-teacher]')) button.onclick = () =>
      app.go('statistics', { ...nextParams, teacherId: button.dataset.drillTeacher || undefined });
    for (const button of host.querySelectorAll('[data-record]')) button.onclick = () => app.go('record', { id: button.dataset.record });
    for (const button of host.querySelectorAll('[data-sort]')) button.onclick = () => app.go('statistics', {
      ...nextParams, sort: button.dataset.sort, dir: button.dataset.sort === sort && direction === 'desc' ? 'asc' : 'desc'
    });
    const filters = host.querySelector('#statistics-filters');
    filters.elements.deptId.value = active?.id || '';
    filters.elements.teacherId.value = teacher?.id || '';
    if (type === 'other') filters.elements.activityTypeId.value = activity?.id || '';
    filters.elements.deptId.onchange = () => {
      const previous = filters.elements.teacherId.value;
      const options = RoundStore.recordTeacherOptions(state, filters.elements.deptId.value);
      filters.elements.teacherId.innerHTML = teacherOptions(options);
      if (options.some(item => item.id === previous)) filters.elements.teacherId.value = previous;
    };
    const query = (range = {}) => {
      const next = { ...Object.fromEntries(new FormData(filters)), ...range };
      const error = filters.querySelector('[role="alert"]');
      const tooLong = app.remote && Date.parse(next.to) - Date.parse(next.from) >= 366 * 86_400_000;
      if (!queryDate(next.from) || !queryDate(next.to) || next.from > next.to || tooLong) {
        error.textContent = tooLong ? '一次最多查询 366 天。' : '请选择有效的起止日期，结束日期不能早于开始日期。';
        error.hidden = false;
        error.scrollIntoView({ block: 'nearest' });
        return;
      }
      error.hidden = true;
      app.go('statistics', { ...next, type, sort, dir: direction });
    };
    for (const button of host.querySelectorAll('[data-stat-period]')) {
      button.onclick = () => {
        const preset = periods.find(period => period.id === button.dataset.statPeriod);
        query({ from: preset.from, to: preset.to });
      };
    }
    filters.addEventListener('submit', event => {
      event.preventDefault();
      query();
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
