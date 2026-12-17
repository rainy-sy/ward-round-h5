(function (global) {
  'use strict';

  const types = ['teaching', 'non-teaching', 'bedside', 'other'];
  const scheduled = new Set(['teaching', 'bedside']);
  function screen(app, title, description, section) {
    return '<header class="page-head flow-heading">'
      + '<button type="button" class="btn secondary" data-back aria-label="返回' + (section ? app.escape(section) : '工作台') + '">‹</button>'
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
    return '<span class="pill ' + app.escape(RoundStore.displayStatus(status) || 'gray') + '">'
      + app.escape(app.statusLabel(status)) + '</span>';
  }

  function optionList(app, items) {
    return items.map(item => '<option value="' + app.escape(item.id) + '">'
      + app.escape(item.name) + '</option>').join('');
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

  function chooseDuplicate(dialog, record, app) {
    dialog.innerHTML = '<form method="dialog" class="stack">'
      + '<h2>发现疑似同场记录</h2>'
      + '<p class="muted">同科室、同日期、同带教教师和主题已有一条记录：'
      + app.escape(record.topic) + '。如为另一场活动，请说明区别。</p>'
      + '<label class="field"><span>另一场活动的区别说明</span><textarea name="reason" maxlength="200" rows="2" placeholder="例如：同日第二场，参与人员不同"></textarea></label>'
      + '<div class="form-actions">'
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

  function renderReport(host, params, app) {
    const state = app.state();
    const actor = app.actor();
    if (actor.canSubmit===false) return block(host,app,'当前账号仅可查看','请联系科室有上报权限的老师。');
    let draft = params.draftId && state.drafts?.find(d=>d.id===params.draftId && d.userId===actor.id);
    if(params.draftId && (!draft || draft.type!==params.type || (draft.taskId||'')!==(params.taskId||''))) return block(host,app,'草稿已变更','请返回我的草稿重新打开。');
    if(draft?.taskCancelled) return block(host,app,'排班已取消','请返回我的草稿查看或复制已保留的内容，不能继续上报。',draft.type);
    const task = state.tasks.find(item => item.id === params.taskId);
    const type = task?.type || params.type;
    const activityTask = task?.type === 'other';
    const directReportTask = task && !RoundStore.isCountTask(task);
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
    if (scheduled.has(type) && !task) {
      return block(host,app,'请选择排班任务','请从本科室待办或日历进入。',type);
    }
    const assigned=RoundStore.assignedTeacher(state,task,actor);
    const status = task && app.store.status(task, state);
    if (task && !['due', 'grace','overdue'].includes(status)) {
      const recorded = state.records.find(record => !record.voidedAt && record.taskId === task.id);
      if (recorded) {
        app.go('record', { id: recorded.id, ...calendarContext(params, task.date) });
        return;
      }
      const message=status==='waiting' ? '请在排班日开始后上报。' : '请核对任务日期和上报时段。';
      return block(host, app, app.statusLabel(status), message, type);
    }
    const departments = state.departments;
    const activeDepartments = departments.filter(item => item.active !== false);
    // 科室人员固定本科室；教务管理员代为上报时可以选科室（任务上报则跟随任务科室）。
    const deptLocked = Boolean(task || draft) || !isAdmin;
    const initialDept = deptLocked
      ? (task?.deptId || draft?.deptId || actor.deptId)
      : (activeDepartments.some(item => item.id === params.deptId) ? params.deptId
        : activeDepartments.find(item => item.id === actor.deptId)?.id || activeDepartments[0]?.id || '');
    const teachersOf = id => state.teachers.filter(teacher => teacher.deptId === id && teacher.active !== false);
    const deptValue = () => {
      const field = host.querySelector('[name="deptId"]');
      return field && field.tagName === 'SELECT' ? field.value : initialDept;
    };
    const teachers = teachersOf(initialDept);
    const clockOffset = (app.now?.() ?? Date.now()) - Date.now();
    const reportDay = () => RoundStore.today(Date.now() + clockOffset);
    const policy=RoundStore.materialPolicy(state,type);
    const date = task?.date || params.date || reportDay();
    const requestId = global.crypto?.randomUUID?.() || Date.now() + '-' + Math.random().toString(36).slice(2);
    const back = () => backToCalendar(app, type, params, date, task ? { date } : {});
    const section = app.escape(app.label(type));
    const automatic = ' <small class="report-auto">自动</small>';
    host.innerHTML = '<header class="report-heading card">'
      + '<button type="button" class="btn quiet" data-back aria-label="返回' + section + '">‹</button>'
      + '<h1>新建' + section + '记录</h1></header>'
      + (directReportTask ? '<div class="grant-notice report-task-summary"><strong>'
        + app.escape(task.title || app.label(type)) + RoundStore.sessionSuffix(state,task) + ' · ' + app.escape(task.date) + '</strong>'
        + (task.note ? '<p>' + app.escape(task.note) + '</p>' : '')
        + (status==='overdue' ? '<p class="flow-error">已过提交期限。本次上报记为逾期完成，仅留档，不计入完成率。</p>' : status==='grace' ? '<p>在今天结束前提交，计为正常完成。</p>' : '') + '</div>' : '')
      + (draft ? '<p class="grant-notice">继续填写草稿 · 上次暂存的材料已保留</p>' : '')
      + '<form id="ward-report-form" class="stack">'
      + '<div class="report-fields field-grid">'
      + (deptLocked
        ? '<label class="card field"><span>科室' + automatic + '</span><input readonly value="' + app.escape(name(departments, initialDept)) + '"></label>'
        : '<label class="card field"><span>科室 <b class="report-required" aria-hidden="true">*</b></span><select name="deptId" required>'
          + activeDepartments.map(item => '<option value="' + app.escape(item.id) + '"'
            + (item.id === initialDept ? ' selected' : '') + '>' + app.escape(item.name) + '</option>').join('')
          + '</select></label>')
      + (assigned ? '<label class="card field"><span>带教教师'+automatic+'</span><input readonly value="'+app.escape(assigned.name)+'"><input type="hidden" name="teacherId" value="'+app.escape(assigned.id)+'"></label>'
        : '<label class="card field"><span>带教教师 <b class="report-required" aria-hidden="true">*</b></span><select name="teacherId" required><option value="">请选择</option>'
        + optionList(app, teachers) + '</select></label>')
      + '<label class="card field"><span>上报日期' + automatic + '</span><input readonly data-report-date value="' + reportDay() + '"></label>'
      + '<label class="card field"><span>上报人' + automatic + '</span><input readonly value="' + app.escape(actor.name) + '"></label></div>'
      + (type === 'other' ? '<div class="report-fields">'
        + (activityTask ? '<label class="card field"><span>活动类型' + automatic + '</span><input readonly value="'
          + app.escape(name(state.activityTypes, task.activityTypeId)) + '"></label>'
          + '<input type="hidden" name="activityTypeId" value="' + app.escape(task.activityTypeId) + '">'
          : '<label class="card field"><span>活动类型 <b class="report-required" aria-hidden="true">*</b></span><select name="activityTypeId" required><option value="">请选择</option>'
          + optionList(app, state.activityTypes.filter(item => item.active !== false)) + '</select></label>')
        + '</div>' : '')
      + '<label class="card field"><span>主题 <b class="report-required" aria-hidden="true">*</b></span>'
      + '<input name="topic" maxlength="100" required placeholder="输入本次查房或教学主题"'
      + (activityTask ? ' value="' + app.escape(task.title) + '"' : '') + '></label>'
      + '<section class="card" data-restored hidden></section><div id="ward-media"></div>'
      + '<p class="muted">提交后不能修改或撤销，请先核对材料。</p>'
      + '<small class="muted" data-saved aria-live="polite"></small>'
      + '<section class="flow-submit"><p id="ward-report-error" class="flow-error" role="alert" hidden></p>'
      + '<button class="btn secondary" type="button" data-save-draft>暂存</button><button class="btn primary" type="submit">提交记录</button></section></form>'
      + '<dialog class="report-task-dialog report-duplicate-dialog"></dialog>';

    host.querySelector('[data-back]').onclick = back;
    const form = host.querySelector('form');
    // 管理员改科室后，带教教师候选跟着换，避免出现跨科室的教师。
    form.elements.deptId?.addEventListener('change', () => {
      form.elements.teacherId.innerHTML = '<option value="">请选择</option>' + optionList(app, teachersOf(form.elements.deptId.value));
    });
    if (teachers.some(teacher => teacher.id === params.teacherId)) form.elements.teacherId.value = params.teacherId;
    if (type === 'other' && !activityTask && state.activityTypes.some(item => item.id === params.activityTypeId && item.active !== false)) {
      form.elements.activityTypeId.value = params.activityTypeId;
    }
    const primary = form.elements.teacherId;
    if(assigned) primary.value=assigned.id;
    if(draft) for(const key of ['teacherId','topic','notes','activityTypeId']){
      const field=form.elements[key];
      if(field && !field.readOnly && field.type!=='hidden' && draft[key]) field.value=draft[key];
    }
    const restored = [...(draft?.attachments || [])];
    const oldFiles = form.querySelector('[data-restored]');
    let releaseOld;
    function drawFiles() {
      releaseOld?.();
      oldFiles.hidden = !restored.length;
      oldFiles.innerHTML = '<h2>已暂存的材料</h2><div data-old-files></div>'+restored.map((f,i)=>
        `<div class="draft-material"><span>${app.escape(f.name)}</span><button type="button" class="btn quiet" data-remove="${i}">移除</button></div>`).join('');
      if(restored.length) releaseOld=RoundMedia.render(oldFiles.querySelector('[data-old-files]'),restored,{remote:app.remote});
    }
    function savedDraftRecordingMemo() {
      const memo=draft?.recordingMemo;
      return memo && restored.some(a=>a.id===memo.attachmentId && a.type.startsWith('audio/')) ? memo : null;
    }
    function memoForDraft(uploaded) {
      const newAudio=uploaded.find(a=>a.type.startsWith('audio/'));
      if (!newAudio) return savedDraftRecordingMemo();
      const memo=media.recordingMemo?.();
      return memo ? {...memo,attachmentId:newAudio.id} : null;
    }
    oldFiles.onclick=e=>{ if(e.target.dataset.remove!=null){
      restored.splice(Number(e.target.dataset.remove),1);drawFiles();media.refreshDraftMemo?.();autoSave();
    } };
    drawFiles();
    const draftButton=form.querySelector('[data-save-draft]');
    const draftRef=draft && app.remote ? {draftId:draft.id,draftVersion:draft.version} : {};
    const button = form.querySelector('[type="submit"]');
    const error = form.querySelector('#ward-report-error');
    const submitBar = error.parentElement;
    const duplicateDialog = host.querySelector('.report-duplicate-dialog');
    let busy = false;
    let recording = false;
    let pendingMedia = false;
    let submittedAt;
    let pendingSubmission;
    let taskLookup;
    const mediaOptions = { remote: app.remote };
    const updateButton = () => { button.disabled = busy || recording || pendingMedia; draftButton.disabled = button.disabled || Boolean(pendingSubmission); };
    const media = RoundMedia.create(form.querySelector('#ward-media'), {
      ...mediaOptions,
      type, policy, transcriptionConfigured: state.transcriptionConfigured,
      allowAlbum:state.allowAlbum!==false, existing:()=>restored,
      deptId: () => deptValue(),
      teacherId: () => form.elements.teacherId.value,
      savedRecordingMemo: savedDraftRecordingMemo,
      previewRecording: app.remote && state.transcriptionConfigured && typeof app.store.previewRecording === 'function'
        ? (blob, signal) => app.store.previewRecording(blob, type, signal) : undefined,
      onChange(next) {
        recording = next.recording;
        pendingMedia = next.busy;
        updateButton();
      },
      watermark: () => submittedAt ? RoundStore.formatWatermark(state.watermarkFields || RoundStore.defaultWatermark, {
        teacher:assigned?.name || name(teachersOf(deptValue()), form.elements.teacherId.value),
        date:RoundStore.today(new Date(submittedAt)), reporter:actor.name,
        department:name(departments, deptValue()), topic:form.elements.topic.value.trim()
      }) : ''
    });

    if (draft?.notes) form.elements.notes.value=draft.notes;
    function collect() {
      const reportingDate = reportDay();
      form.querySelector('[data-report-date]').value = reportingDate;
      const data=new FormData(form);
      if(draft && draft.deptId!==deptValue()){draft=null;delete draftRef.draftId;delete draftRef.draftVersion;}
      const fields=Object.fromEntries(data);
      fields.date = task && !task.weeklyTarget ? task.date : reportingDate;
      // 任务和续填草稿的科室为只读，FormData 不包含科室选择框。
      if (isAdmin) fields.deptId = deptValue();
      return fields;
    }
    let saveTimer, savingDraft;
    const savedHint=form.querySelector('[data-saved]');
    const autoSave=()=>{
      clearTimeout(saveTimer);
      saveTimer=setTimeout(async()=>{
        if(busy || pendingSubmission || !app.isCurrent() || !deptValue())return;
        if(savingDraft){autoSave();return;}
        const deptId=deptValue(), fields=collect();
        if(!fields.topic.trim() && !fields.notes.trim())return;
        if(draft && draft.deptId!==deptId)return;
        savedHint.textContent='正在保存草稿…';
        savingDraft=Promise.resolve().then(()=>app.store.saveDraft({...fields,id:draft?.id,version:draft?.version,
          userId:actor.id,deptId,type,taskId:task?.id,attachments:restored,recordingMemo:savedDraftRecordingMemo()})).then(saved=>{
          draft=saved;
          if(app.remote) Object.assign(draftRef,{draftId:draft.id,draftVersion:draft.version});
          savedHint.textContent='文字已自动保存，暂存可同时保存新附件。';
        }).catch(e=>{savedHint.textContent='自动保存失败，'+e.message;}).finally(()=>{savingDraft=null;});
      },1300);
    };
    form.addEventListener('input',autoSave);
    draftButton.onclick=async()=>{
      if(busy || recording || pendingMedia) return;
      busy=true;form.inert=true;updateButton();error.hidden=true;
      let uploaded=[];
      try {
        clearTimeout(saveTimer);
        await savingDraft;
        const fields=collect();
        if(!deptValue()) throw new Error('请先选择科室。');
        draftButton.textContent='暂存中…';
        uploaded=await media.save();
        await app.store.saveDraft({...fields,id:draft?.id,version:draft?.version, userId:actor.id,deptId:deptValue(),
          type,taskId:task?.id,attachments:[...restored,...uploaded],recordingMemo:memoForDraft(uploaded)});
        uploaded=[];
        if(app.isCurrent()){app.toast('已保存到我的草稿');app.go(type,{date});}
      } catch(e){
        if(uploaded.length) await RoundMedia.discard(uploaded,mediaOptions).catch(()=>{});
        error.textContent=e.message;error.hidden=false;
      } finally {busy=false;form.inert=false;draftButton.textContent='暂存';updateButton();}
    };

    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (busy || recording || pendingMedia) return;
      const fields = collect();
      if (!fields.topic.trim()) {
        error.textContent = '请填写活动主题。';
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
        clearTimeout(saveTimer);
        await savingDraft;
        if (!submission) {
          RoundStore.checkMaterials(policy,[...restored,...media.pendingFiles()],fields.notes);
          const selectedTask = task;
          const activityDate = fields.date;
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
            duplicateChoice = await chooseDuplicate(duplicateDialog, existing, app);
            if (!duplicateChoice || !app.isCurrent()) return;
            if (duplicateChoice.action === 'view') {
              app.go('record', { id: existing.id, ...calendarContext(params, existing.date) });
              return;
            }
          }
          button.textContent = '正在保存…';
          submittedAt = new Date().toISOString();
          const uploaded = await media.save();
          attachments = [...restored, ...uploaded];
          if (!app.isCurrent()) return;
          const recordingMemo = attachments.filter(a=>a.type.startsWith('audio/')).length===1 ? memoForDraft(uploaded) : null;
          submission = {
            ...fields, type, taskId: selectedTask?.id,
            ...(activityTask ? {activityTypeId:task.activityTypeId} : {}),
            ...(isAdmin ? { deptId: fields.deptId || initialDept, userId: actor.id }
              : (!app.remote ? { deptId: actor.deptId, userId: actor.id } : {})),
            attachments, requestId, ...draftRef,
            ...(recordingMemo ? { memo: { transcript:recordingMemo.transcript,text:recordingMemo.text,status:'draft' } } : {}),
            ...(duplicateChoice?.action === 'distinct' ? { confirmDistinct: true,
              distinctReason: duplicateChoice.reason } : {})
          };
        } else {
          button.textContent = '正在确认保存结果…';
          attachments = submission.attachments;
        }
        const record = await app.store.submit(submission);
        if(draft && !app.remote) await app.store.deleteDraft(draft);
        pendingSubmission = undefined;
        committed = true;
        if (app.remote) {
          const savedIds = new Set(record.attachments.map(item => item.id));
          attachments = attachments.filter(item => !savedIds.has(item.id));
        }
        if (app.isCurrent() && form.isConnected) {
          const hasRecording = record.attachments.some(attachment => attachment.type?.startsWith('audio/'));
          const savedMessage = record.transcription?.status === 'queued' ? '上报已保存，后台会转写录音并生成总结'
            : hasRecording ? '记录和录音已保存' : '记录已保存';
          app.toast(record.completion==='expired' ? '逾期完成，已留档，不计入完成率' : savedMessage);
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
          try { await RoundMedia.discard(attachments.filter(a=>!restored.some(r=>r.id===a.id)), mediaOptions); } catch (cleanupError) { console.warn(cleanupError); }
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
      clearTimeout(saveTimer);
      releaseOld?.();
      taskLookup?.abort();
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
          ['文字总结', old.notes || '—'],
          ['附件', (old.attachments || []).map(item => item.name).join('、') || '无']]
          .map(([label, value]) => '<div><dt>' + app.escape(label) + '</dt><dd>' + app.escape(value) + '</dd></div>').join('')
        + '</dl>' + (app.remote && old.attachments?.length ? '<ul class="flow-list">' + old.attachments.map(item =>
          '<li><a class="btn secondary" href="/api/attachments/' + app.escape(encodeURIComponent(item.id))
          + '" download="' + app.escape(item.name) + '">下载旧附件：' + app.escape(item.name) + '</a></li>').join('') + '</ul>' : '')
        + '</details>';
    }).join('') + '</div></section>';
  }

  function summaryPreview(type, text, app) {
    const sections = RoundStore.summarySections(type, text);
    return sections ? '<dl class="record-summary-sections">' + sections.map(({ heading, content }) =>
      '<div><dt>' + app.escape(heading) + '</dt><dd>' + app.escape(content) + '</dd></div>').join('') + '</dl>' : '';
  }

  function renderRecord(host, params, app) {
    const state = app.state();
    const actor = app.actor();
    const record = state.records.find(item => item.id === params.id);
    if (!record || (actor.role !== 'admin' && actor.deptId !== record.deptId)) {
      return block(host, app, '无法查看记录', '请从当前身份可以查看的活动列表打开。');
    }
    const recordQuery = { id: record.id, ...calendarContext(params, record.date) };
    const canEdit=actor.canSubmit!==false && (actor.role==='admin'||record.userId===actor.id);
    const task = state.tasks.find(item => item.id === record.taskId);
    const completion = RoundStore.recordCompletion(record,task);
    const teachingGoal = record.type === 'teaching' && !record.voidedAt && app.teachingGoal(state, record.deptId, record.date);
    const memo = record.memo || {};
    const audioAttachments = (record.attachments || []).filter(item => /^audio\//.test(item.type || ''));
    const canTranscribe = app.remote && state.transcriptionConfigured;
    const memoStatus = { draft: '待核对', confirmed: '已确认' };
    const preview = summaryPreview(record.type, memo.text, app);
    const facts = [
      ...(completion==='expired' ? [['考核结果','超过提交期限，仅留档，不计入完成率']] : []),
      ['科室', name(state.departments, record.deptId)],
      ...(task?.weeklyTarget ? [['考核周期',task.startDate+' 至 '+task.endDate]]:record.plannedDate ? [['计划日期',record.plannedDate]]:[]),
      ...(!record.plannedDate ? [['日期',record.date]] : []),
      ['带教教师', RoundStore.recordTeacherName(state, record) || '—'],
      ['上报人', RoundStore.recordReporterName(state, record) || name(state.users, record.userId)],
      ['提交时间', when(record.submittedAt)],
      ...(record.distinctReason ? [['另建说明', record.distinctReason]] : []),
      ...(task && RoundStore.directReportTypes.includes(task.type)
        ? [['任务来源', (RoundStore.isCountTask(task) ? '按次数达标' : '按日期安排') + ' · ' + (task.title || app.label(task.type)) + RoundStore.sessionSuffix(state,task)]] : []),
      ...(record.type === 'other' ? [
        ['活动类型', name(state.activityTypes, record.activityTypeId)]
      ] : [])
    ];
    host.innerHTML = screen(app, app.label(record.type) + '记录', '', app.label(record.type))
      + '<div class="stack"><section class="card">'
      + '<div class="card-head"><h2>' + app.escape(record.topic) + '</h2>'
      + (record.voidedAt ? '<span class="pill red">已撤销</span>' : record.taskId && RoundStore.scheduledTypes.includes(record.type) ? pill(app, completion)
        : '<span class="pill ' + (record.type === 'non-teaching' ? 'blue' : 'amber') + '">'
          + (record.type === 'non-teaching' ? '非教学日完成' : record.unscheduled ? (teachingGoal ? '次数目标上报' : '非查房日完成') : '已上报') + '</span>') + '</div>'
      + (teachingGoal ? '<p class="grant-notice">计入教学查房次数目标 · ' + app.escape(teachingGoal.from) + ' 至 ' + app.escape(teachingGoal.to)
        + ' · <span data-goal-progress>目标 ' + teachingGoal.target + ' 次</span></p>' : '')
      + (record.voidedAt ? '<div class="void-notice">于 ' + app.escape(when(record.voidedAt)) + ' 由 '
        + app.escape(name(state.users, record.voidedBy)) + ' 撤销。原因 ' + app.escape(record.voidReason) + '。本条记录保留供核对。</div>' : '')
      + '<dl class="record-facts">' + facts.map(([label, value]) => '<div><dt>' + app.escape(label)
        + '</dt><dd>' + app.escape(value) + '</dd></div>').join('') + '</dl>'
      + (record.notes ? '<h2>文字总结</h2><p class="record-notes">' + app.escape(record.notes) + '</p>' : '') + '</section>'
      + '<section class="card"><h2>现场材料</h2><div data-processing aria-live="polite"></div><div id="record-media"></div></section>'
      + '<section class="card"'+(record.periodLinked && !audioAttachments.length && !record.memo?' hidden':'')+'><div class="card-head"><h2>'+RoundStore.summaryFramework(record.type).title+'</h2><span data-memo-status class="pill '
      + (memo.status === 'confirmed' ? 'green' : 'gray') + '">' + (memoStatus[memo.status] || '待生成') + '</span></div>'
      + '<p class="muted" data-transcribe-status role="status" hidden></p><div data-summary-preview>' + preview + '</div>'
      + '<details class="record-summary-editor"' + (preview ? '' : ' open') + '><summary>查看转写原文与总结</summary>'
      + '<form id="memo-form" class="stack">'
      + '<label class="field"><span>录音转写原文</span><textarea name="transcript" rows="4" maxlength="' + RoundStore.memoLimits.transcript + '" placeholder="转写结果会显示在这里，也可以手动补充原文">'
      + app.escape(memo.transcript) + '</textarea></label>'
      + '<div class="form-actions">' + (canTranscribe ? audioAttachments.map((attachment, index) =>
        '<button type="button" class="btn secondary" data-transcribe="' + app.escape(attachment.id) + '">转写录音'
        + (audioAttachments.length > 1 ? ' ' + (index + 1) : '') + '</button>').join('') : '')
      + '<button type="button" class="btn secondary" data-draft>按框架生成总结</button></div>'
      + '<label class="field"><span>总结正文</span><textarea name="text" rows="6" maxlength="' + RoundStore.memoLimits.text + '" placeholder="根据原文生成，也可以手动填写">'
      + app.escape(memo.text) + '</textarea></label>'
      + (memo.status === 'confirmed' ? '<p class="muted">确认人 ' + app.escape(name(state.users, memo.updatedBy))
        + ' · ' + app.escape(when(memo.updatedAt)) + '</p>' : '')
      + '<p class="flow-error" data-memo-error role="alert" hidden></p>'
      + '<div class="form-actions"><button class="btn secondary" type="submit" value="draft">保存修改</button>'
      + '<button class="btn primary" type="submit" value="confirmed">确认总结</button></div></form></details></section>'
      + (record.memoRevisions?.length ? '<section class="card"><h2>纪要版本历史</h2>' + [...record.memoRevisions].reverse().map(revision =>
        '<details><summary>' + app.escape(when(revision.at)) + ' · ' + app.escape(name(state.users, revision.actorId)) + '</summary>'
        + '<p>更正原因 ' + app.escape(revision.reason) + '</p><p>原确认人 ' + app.escape(name(state.users, revision.previous.updatedBy))
        + ' · ' + app.escape(when(revision.previous.updatedAt)) + '</p><h3>更正前原文</h3><p class="record-notes">'
        + app.escape(revision.previous.transcript) + '</p><h3>更正前纪要</h3><p class="record-notes">'
        + app.escape(revision.previous.text) + '</p></details>').join('') + '</section>' : '')
      + revisionHistory(record, state, app)
      + '<div class="form-actions"><button type="button" class="btn secondary" data-stats>查看数据统计</button>'
      + '</div></div>';
    host.querySelector('[data-back]').onclick = () => backToCalendar(app, record.type, params, record.date, { date: record.date });
    if (teachingGoal) app.showTeachingGoalProgress(host.querySelector('[data-goal-progress]'), teachingGoal);
    host.querySelector('[data-stats]').onclick = () => app.go('statistics', { type: record.type });
    const statusBox=host.querySelector('[data-processing]');
    let releaseMedia, photoTimer;
    function paintAttachments(current) {
      releaseMedia?.();
      const waiting=current.attachments.filter(a=>a.watermarkStatus);
      statusBox.replaceChildren();
      releaseMedia=RoundMedia.render(host.querySelector('#record-media'),current.attachments.filter(a=>!a.watermarkStatus),{remote:app.remote});
      for(const a of waiting){
        const line=document.createElement('p');
        line.className='plan-preview';
        line.textContent=a.name+' · '+(a.watermarkStatus==='failed' ? (a.watermarkError || '水印失败') : '已提交，水印处理中…');
        if(a.watermarkStatus==='failed' && !record.voidedAt && (actor.role==='admin'||actor.id===record.userId)){
          const retry=document.createElement('button');
          retry.type='button';retry.textContent='重试水印';retry.className='btn secondary';
          retry.onclick=async()=>{
            retry.disabled=true;
            try {await app.store.retryWatermark(a.id);await refreshPhotos();}
            catch(e){app.toast(e.message);retry.disabled=false;}
          };
          line.append(retry);
        }
        statusBox.append(line);
      }
      clearTimeout(photoTimer);
      if(waiting.some(a=>a.watermarkStatus==='pending')) photoTimer=setTimeout(refreshPhotos,2200);
    }
    async function refreshPhotos(){
      try {
        const latest=await app.store.record(record.id);
        if(app.isCurrent())paintAttachments(latest);
      } catch(e) {if(app.isCurrent()&&!app.handleError(e))statusBox.textContent='暂时无法刷新水印状态，请稍后重新打开记录。';}
    }
    paintAttachments(record);
    const form = host.querySelector('#memo-form');
    const message = form.querySelector('[data-memo-error]');
    const saveButtons = Array.from(form.querySelectorAll('button[type="submit"]'));
    const transcribeButtons = form.querySelectorAll('[data-transcribe]');
    const transcribeStatus = host.querySelector('[data-transcribe-status]');
    if (record.voidedAt || !canEdit || memo.status==='confirmed') {
      for (const field of form.querySelectorAll('textarea')) field.readOnly = true;
      for (const actions of form.querySelectorAll('.form-actions')) actions.hidden = true;
    }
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
      const summaryMessage = {
        completed: '已按录音框架生成总结，请核对。',
        failed: '转写原文已保存。总结生成失败，可重试。',
        unavailable: '转写原文已保存。当前服务暂未提供结构化总结。'
      }[job?.summaryStatus];
      const statusText = {
        queued: pending ? '录音正在后台转写，随后会按录音框架生成总结。' : '暂时无法转写，可手动填写原文。',
        completed: hasManualText ? '后台转写已完成。已保留你正在填写的原文。' : summaryMessage || '录音转写已完成，请核对原文。',
        skipped: '已保留手工填写的内容。',
        partial: '部分录音转写失败。已保存成功的部分，可重试录音 ' + (job?.failedIds || []).map(id => audioAttachments.findIndex(a => a.id === id) + 1).join('、') + '。',
        failed: job?.error === 'too-long' ? '转写内容超过单条纪要上限，可分段核对录音并整理。'
          : '自动转写失败。录音已保存，可重试或手工填写原文。'
      }[job?.status];
      const fallback = !job && audioAttachments.length && !canTranscribe ? '录音已保存。转写服务接入后可生成原文和总结。' : '';
      transcribeStatus.textContent = statusText || fallback;
      transcribeStatus.hidden = !transcribeStatus.textContent;
      for (const button of transcribeButtons) button.disabled = pending || !!current.voidedAt;
      if (['completed', 'partial'].includes(job?.status) && savedMemo && savedMemo.updatedBy === 'system') {
        memoVersion = savedMemo.version || 0;
        for (const key of ['transcript', 'text']) {
          if (!touched.has(key) && !form.elements[key].value.trim() && savedMemo[key]) {
            form.elements[key].value = savedMemo[key];
            form.elements[key].defaultValue = savedMemo[key];
          }
        }
        const preview = host.querySelector('[data-summary-preview]');
        if (!touched.has('text')) preview.innerHTML = summaryPreview(record.type, savedMemo.text, app);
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
    if (!record.voidedAt && showAutoTranscription(record)) {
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
          if (!originalText.trim() && !form.elements.text.value.trim() && !original.trim() && RoundStore.summarySections(record.type, summary)) {
            form.elements.text.value = summary;
            touched.add('text');
          }
          transcribeStatus.textContent = '转写完成，可核对原文并按框架生成总结。';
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
      if (!transcript) return showError('请先转写录音，或填写原文。');
      if (form.elements.text.value.trim()) return showError('总结正文已有内容。清空正文后可重新生成。');
      const trigger = event.currentTarget;
      trigger.disabled = true;
      message.hidden = true;
      try {
        const { text, source } = await app.summarize(record.topic, transcript,record.type);
        if (!app.isCurrent() || form.elements.transcript.value.trim() !== transcript || form.elements.text.value.trim()) return;
        if (source === 'ai' && !RoundStore.summarySections(record.type, text)) return showError('总结未按录音框架生成，请重试。');
        form.elements.text.value = text;
        touched.add('text');
        app.toast(source === 'ai' ? '总结已生成，请核对后确认。' : '已按提纲整理原文，请核对并补充。');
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
    return () => {
      clearTimeout(photoTimer);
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
    if (key === 'rank') return row.rank || '—';
    if (key === 'met') return row.periods ? row.met+'/'+row.periods : '—';
    if (key === 'fullRate') return rate(row.done, row.total);
    if (key === 'share') return row.share < 0 ? '—' : Math.round(row.share * 100) + '%';
    return row[key];
  }

  function queryDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false;
    const parsed = new Date(value + 'T00:00:00Z');
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }

  function statisticMetrics(metrics) {
    return '<div class="flow-metrics">' + metrics.map(([label, value, color]) => '<div class="flow-metric'
      + (color ? ' ' + color : '') + '"><strong>' + value + '</strong><span>' + label + '</span></div>').join('') + '</div>';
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
    const showTaskMetrics = !teacher && scheduled.has(type);
    const asOf = state.asOf || new Date().toISOString();
    const ranks = showTaskMetrics ? (state.ranking || RoundStore.assessment(state,type,from,to,asOf)) : [];
    const scoped = selected.map(department=>{
      const records=state.records.filter(r=>!r.voidedAt && r.type===type && r.deptId===department.id && inPeriod(r.date,from,to)
        && (!teacher || RoundStore.teacherIds(r).includes(teacher.id)) && (!activity || r.activityTypeId===activity.id));
      const tasks=showTaskMetrics?state.tasks.filter(t=>t.type===type && t.deptId===department.id && !t.cancelledAt && t.active!==false &&
          !t.weeklyTarget && inPeriod(t.date,from,to) && t.date<=app.today()).map(t=>({...t,status:app.store.status(t,state)})):[];
      const score=ranks.find(r=>r.department.id===department.id);
      return {department,records,tasks,count:records.length,teachers:RoundStore.recordTeacherCount(records),...score};
    });
    const recordTotal=scoped.reduce((n,r)=>n+r.count,0);
    for (const row of scoped) row.share=recordTotal ? row.count/recordTotal : -1;
    // The ranking is a separate, aggregate-only projection. No other department's records are sent to staff.
    const tableRows=showTaskMetrics && !active ? [...ranks] : scoped;
    const allColumns=(showTaskMetrics ?
      [['department','科室'],['total',type==='teaching'?'应查':'应完成'],['done',app.statusLabel('done')],
      ['missed',app.statusLabel('overdue')],['wait',app.statusLabel('pending')],['fullRate','完成率'],['rank','排名'],
      ['expired',app.statusLabel('expired')],['met','达标期数'],['unplanned','漏排期数']]
      : [['department','科室'],['count',type==='other'?'活动数':type==='non-teaching'?'提交数':'记录数'],
      ['teachers','参与教师'],['share','占比']]).map(([key,title])=>({key,title}));
    const wantedSort = params.sort === 'rate' ? 'fullRate' : params.sort;
    const sort = allColumns.some(column => column.key === wantedSort) ? wantedSort : (showTaskMetrics ? 'fullRate' : 'count');
    const direction = params.dir === 'asc' ? 'asc' : 'desc';
    tableRows.sort((first, second) => {
      if (sort==='rank' && Boolean(first.rank)!==Boolean(second.rank)) return first.rank ? -1 : 1;
      const difference = sort === 'department'
        ? first.department.name.localeCompare(second.department.name, 'zh')
        : first[sort] - second[sort];
      return direction === 'asc' ? difference : -difference;
    });
    function sumRows(rows){
      return Object.fromEntries(['total','done','missed','expired','wait','periods','met','unplanned','count']
        .map(key=>[key,rows.reduce((n,r)=>n+(r[key]||0),0)]));
    }
    const totals=sumRows(scoped), tableTotals=sumRows(tableRows);
    const records = scoped.flatMap(row=>row.records);
    tableTotals.teachers=RoundStore.recordTeacherCount(records);
    tableTotals.share=recordTotal?1:-1;
    const lead=showTaskMetrics ? ['总体完成率',rate(totals.done,totals.total)]
      : [type==='other'?'活动总数':type==='non-teaching'?'提交总数':'上报记录',records.length];
    const metrics=showTaskMetrics ? [
      ['总任务',totals.total],
      [app.statusLabel('done'),totals.done,'green'],[app.statusLabel('overdue'),totals.missed,'red']
    ] : [['参与科室',scoped.filter(row=>row.count).length],['参与教师',tableTotals.teachers,'green']];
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
      const value = statisticValue(row, key) ?? '—';
      if (key!=='fullRate' || !row.total) return '<td>' + value + '</td>';
      const fraction=row.done/row.total;
      const level = fraction >= 0.9 ? 'good' : fraction >= 0.6 ? 'moderate' : 'low';
      return '<td class="stats-rate-' + level + '">' + value + '</td>';
    };
    function departmentTable() {
      const columns = allColumns;
      const headers = columns.map(column => '<th scope="col" aria-sort="'
        + (column.key === sort ? (direction === 'asc' ? 'ascending' : 'descending') : 'none')
        + '"><button type="button" class="table-sort" data-sort="' + column.key + '">' + column.title
        + (column.key === sort ? '<span class="stats-sort-arrow" aria-hidden="true">'+(direction==='asc'?'▲':'▼')+'</span>' : '') + '</button></th>').join('');
      const rows = tableRows.map(row => {
        const ownDepartment=actor.role!=='admin' && row.department.id===actor.deptId;
        const title=app.escape(row.department.name);
        const department=actor.role==='admin' || ownDepartment
          ? '<button type="button" class="flow-inline" data-dept="'+app.escape(row.department.id)+'">'+title+'</button>'
          : title;
        return '<tr><th scope="row">'+department+(ownDepartment?'<span class="pill blue stats-own-department">我的科室</span>':'')+'</th>'
          + columns.slice(1).map(column => cell(row, column.key)).join('') + '</tr>';
      }).join('');
      const content=rows || '<tr><td colspan="'+columns.length+'" class="stats-empty">该筛选条件下暂无数据</td></tr>';
      const total=rows ? '<tfoot><tr><th scope="row">合计</th>'
        + columns.slice(1).map(column => cell(tableTotals, column.key)).join('') + '</tr></tfoot>' : '';
      return '<div class="flow-table-scroll" tabindex="0" role="region" aria-label="科室统计表"><table class="flow-table"><thead><tr>'
        + headers + '</tr></thead><tbody>' + content + '</tbody>' + total + '</table></div>';
    }
    const trendTasks = showTaskMetrics && !scoped.some(row=>row.tasks.some(t=>t.weeklyTarget))
      ? scoped.flatMap(row => row.tasks.filter(t=>t.source!=='temporary')) : undefined;
    const hasTrend = (trendTasks || records).length > 0;
    const drill = active ? scoped[0] : null;
    const teacherCounts = new Map();
    for (const record of drill?.records || []) {
      for (const id of RoundStore.teacherIds(record)) {
        const entry = teacherCounts.get(id) || { name: (id === record.teacherId ? record.teacherName : record.coTeachers.find(t => t.id === id)?.name)
          || state.teachers.find(t => t.id === id)?.name || id, count: 0 };
        entry.count++;
        teacherCounts.set(id, entry);
      }
    }
    const departmentTitle = showTaskMetrics && !active ? '全院科室完成率排名' : teacher ? '科室记录' : ({
      teaching: '科室查房数据', bedside: '科室带教数据', 'non-teaching': '科室提交数据', other: '科室活动数据'
    })[type];
    const teacherOptions = options => '<option value="">全部教师</option>' + optionList(app, options);
    const canSend=app.remote && state.canSendExcel;
    const exportUrl=app.remote ? RoundInsights.exportLink(nextParams) : '';
    const exportLabels={detail:'导出明细',summary:'导出汇总表'};
    function exportButton(kind) {
      const style='btn '+(kind==='summary'?'primary':'secondary');
      if (canSend) return '<button type="button" class="'+style+'" data-export="'+kind+'">'+exportLabels[kind]+'</button>';
      return '<a class="'+style+'" href="'+app.escape(exportUrl+'&kind='+kind)+'">'+exportLabels[kind]+'</a>';
    }
    const scopeTip=actor.role==='admin'?'按当前筛选导出'
      : showTaskMetrics && !active?'可查看全院科室排名，明细和导出限本科室':'仅显示和导出本科室数据';
    host.innerHTML = '<div class="stack stats-dashboard"><div class="card stats-controls">'
      + '<header class="stats-heading"><button type="button" data-back aria-label="返回工作台"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="m14 6-6 6 6 6"/></svg></button>'
      + '<h1>数据统计</h1><button type="button" data-close-statistics aria-label="关闭当前页面"><svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="m5 5 14 14M19 5 5 19"/></svg></button></header>'
      + '<div class="flow-tabs" role="group" aria-label="业务类型">' + controls + '</div>'
      + '<form id="statistics-filters" class="stats-filters"><div class="stats-selector-row">'
      + '<select name="deptId" aria-label="筛选科室"><option value="">' + (actor.role==='admin'?'全部科室':'本科室') + '</option>'
      + optionList(app, departments) + '</select>'
      + '<select name="teacherId" aria-label="筛选教师">' + teacherOptions(teachers) + '</select>'
      + (type==='other' ? '<select name="activityTypeId" aria-label="筛选活动类型"><option value="">全部活动类型</option>'
        + optionList(app,state.activityTypes) + '</select>' : '')
      + '</div><div class="stats-period-bar"><div class="stats-periods" role="group" aria-label="统计周期">' + periodButtons + '</div>'
      + '<div class="stats-date-range"><input type="date" name="from" value="' + from + '" aria-label="开始日期" required>'
      + '<span>至</span><input type="date" name="to" value="' + to + '" aria-label="结束日期" required></div>'
      + '<p class="flow-error" role="alert" hidden></p></div></form>'
      + (app.remote ? '<div class="stats-export-controls"><p class="stats-role-tip">'+scopeTip+'</p><div class="stats-export-bar">'
        + exportButton('detail') + exportButton('summary') + '</div></div>' : '')
      + (canSend ? '<dialog class="report-task-dialog stats-excel-dialog" data-excel><div class="stack"><h2 data-export-title>导出 Excel</h2>'
        + '<div class="form-actions"><a class="btn secondary" data-download>下载 Excel</a>'
        + '<button type="button" class="btn primary" data-send>发到我的钉钉</button></div>'
        + '<p class="muted" data-result role="status" hidden></p><button type="button" class="btn quiet" data-close>关闭</button></div></dialog>' : '')
      + '</div>'
      + '<section class="card stats-overview"><div class="stats-lead"><strong>' + lead[1] + '</strong><h2>' + lead[0] + '</h2></div>'
      + statisticMetrics(metrics)
      + (showTaskMetrics ? '<p class="stats-scope-hint">'+(actor.role!=='admin'?'本科室':active?app.escape(active.name):'全院')+' · 完成率按已到排班日的场次计算</p>':'') + '</section>'
      + '<section class="card stats-departments"><div class="card-head"><h2>' + departmentTitle + '</h2>'
      + '<span class="stats-table-hint">点击表头排序</span></div>'
      + departmentTable() + '</section>'
      + (drill && teacherCounts.size ? '<section class="card"><h2>' + app.escape(active.name) + ' · 带教教师</h2>'
        + '<div class="flow-list">' + [...teacherCounts].map(([id, entry]) => '<button type="button" class="btn quiet" data-drill-teacher="'
          + app.escape(id) + '">' + app.escape(entry.name || '教师') + ' · ' + entry.count + ' 次</button>').join('')
        + (teacher ? '<button type="button" class="btn quiet" data-drill-teacher="">查看全部教师</button>' : '')
        + '</div></section>' : '')
      + (hasTrend ? '<details class="card stats-trend"><summary>查看趋势</summary><div data-trend></div></details>' : '')
      + '</div>';
    const excel=host.querySelector('[data-excel]');
    if (excel) {
      const send=excel.querySelector('[data-send]');
      const result=excel.querySelector('[data-result]');
      let exportKind, inFlight=false;
      for (const button of host.querySelectorAll('[data-export]')) button.onclick=()=>{
        exportKind=button.dataset.export;
        excel.querySelector('[data-export-title]').textContent=exportLabels[exportKind];
        excel.querySelector('[data-download]').href=exportUrl+'&kind='+exportKind;
        result.hidden=true;
        send.disabled=inFlight;
        excel.showModal();
      };
      excel.querySelector('[data-close]').onclick=()=>excel.close();
      send.onclick=async()=>{
        if (inFlight || !exportKind) return;
        const kind=exportKind;
        inFlight=true;
        send.disabled=true;
        result.hidden=false;
        result.textContent='正在提交文件…';
        try {
          await app.store.sendExcel(exportUrl.split('?')[1]+'&kind='+kind);
          if (exportKind===kind) result.textContent='钉钉已接收发送请求，请在工作通知中查看。';
        } catch(err) {
          if (exportKind===kind) result.textContent=err.message;
          send.disabled=false;
        } finally {
          inFlight=false;
          if (exportKind!==kind) send.disabled=false;
        }
      };
    }
    if (hasTrend) RoundInsights.renderTrend(host.querySelector('[data-trend]'), { state, ...nextParams, app, tasks: trendTasks });
    host.querySelector('[data-back]').onclick = () => app.go('home');
    host.querySelector('[data-close-statistics]').onclick=()=>app.go('home');
    for (const button of host.querySelectorAll('[data-type]')) button.onclick = () => {
      if (button.dataset.type === type) return;
      app.go('statistics', { ...nextParams, type: button.dataset.type, activityTypeId: undefined, sort: undefined, dir: undefined });
    };
    for (const button of host.querySelectorAll('[data-dept]')) button.onclick = () => app.go('statistics', { ...nextParams, deptId: button.dataset.dept });
    for (const button of host.querySelectorAll('[data-drill-teacher]')) button.onclick = () =>
      app.go('statistics', { ...nextParams, teacherId: button.dataset.drillTeacher || undefined });
    for (const button of host.querySelectorAll('[data-record]')) button.onclick = () => app.go('record', { id: button.dataset.record });
    for (const button of host.querySelectorAll('[data-sort]')) button.onclick = () => app.go('statistics', {
      ...nextParams, sort: button.dataset.sort,
      dir: button.dataset.sort===sort ? (direction==='desc'?'asc':'desc') : ['rank','department'].includes(button.dataset.sort)?'asc':'desc'
    });
    const filters = host.querySelector('#statistics-filters');
    filters.elements.deptId.value = active?.id || '';
    filters.elements.teacherId.value = teacher?.id || '';
    if (type === 'other') filters.elements.activityTypeId.value = activity?.id || '';
    const query = (range = {}) => {
      const next = { ...Object.fromEntries(new FormData(filters)), ...range };
      const error = filters.querySelector('[role="alert"]');
      const exports=host.querySelector('.stats-export-bar');
      const tooLong = app.remote && Date.parse(next.to) - Date.parse(next.from) >= 366 * 86_400_000;
      if (!queryDate(next.from) || !queryDate(next.to) || next.from > next.to || tooLong) {
        error.textContent = tooLong ? '一次最多查询 366 天。' : '请选择有效的起止日期，结束日期不能早于开始日期。';
        error.hidden = false;
        if (exports) exports.inert=true;
        error.scrollIntoView({ block: 'nearest' });
        return;
      }
      error.hidden = true;
      if (exports) exports.inert=false;
      if (Object.entries(next).every(([key,value])=>value===(nextParams[key]||''))) return;
      app.go('statistics', { ...next, type, sort, dir: direction });
    };
    filters.addEventListener('change',event=>{
      if (event.target===filters.elements.deptId) {
        const previous=filters.elements.teacherId.value;
        const options=RoundStore.recordTeacherOptions(state,filters.elements.deptId.value);
        filters.elements.teacherId.innerHTML=teacherOptions(options);
        if (options.some(item=>item.id===previous)) filters.elements.teacherId.value=previous;
      }
      query();
    });
    for (const button of host.querySelectorAll('[data-stat-period]')) {
      button.onclick = () => {
        const preset = periods.find(period => period.id === button.dataset.statPeriod);
        query({from:preset.from,to:preset.to});
      };
    }
    filters.addEventListener('submit', event => {
      event.preventDefault();
      query();
    });
    return undefined;
  }
  global.RoundWorkflow = {
    render(view, host, params, app) {
      if (view === 'report') return renderReport(host, params, app);
      if (view === 'record') return renderRecord(host, params, app);
      return renderStatistics(host, params, app);
    }
  };
})(globalThis);
