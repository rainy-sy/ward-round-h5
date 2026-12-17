(function () {
  'use strict';

  const { addDays, weekStart, ruleDates, calendarPlan } = RoundStore;
  const weekday = date => new Date(date + 'T12:00:00Z').getUTCDay();
  const names = '日一二三四五六';
  const first = date => date.slice(0,7) + '-01';
  const next = date => first(addDays(first(date),32));
  const last = date => addDays(next(date),-1);
  const title = date => Number(date.slice(5,7)) + '月' + Number(date.slice(8)) + '日';
  const choice = (app, items, value) => items.filter(i => i.active !== false).map(i =>
    `<option value="${app.escape(i.id)}"${value === i.id ? ' selected' : ''}>${app.escape(i.name)}</option>`).join('');

  function teacherOptions(app, deptId, ids = []) {
    const list = app.state().teachers.filter(t => t.deptId === deptId && t.active !== false);
    return '<label class="plan-chip"><input type="radio" name="teacherIds" value="" '+(!ids.length?'checked':'')+'><span>全科</span></label>'
      +list.map(t=>`<label class="plan-chip"><input type="radio" name="teacherIds" value="${app.escape(t.id)}" ${ids[0]===t.id?'checked':''}><span>${app.escape(t.name)}</span></label>`).join('');
  }

  function manage(host, app, params) {
    const today = app.today(), esc = app.escape;
    const date = /^\d{4}-\d{2}-\d{2}$/.test(params.date) && Number.isFinite(Date.parse(params.date)) && addDays(params.date, 0) === params.date ? params.date : today;
    const month = first(date), end = last(date);
    if (!app.remote) app.store.ensureTasks(month, end);
    const state = app.state();
    const actions = state.tasks.filter(t => !t.cancelledAt && t.active !== false && RoundStore.scheduledTypes.includes(t.type) && !t.weeklyTarget
      && RoundStore.belongsToRange(t, month, end));
    const editing = actions.find(t => t.id === params.change);
    if (params.create === '1' || editing) return calendar(host, app, { ...params, date }, editing);
    const kinds = RoundStore.scheduledTypes.map(id => ({id, name:app.label(id)}));
    const status = t => app.store.status(t, state);
    const taskCard = t => {
      const st = status(t), rule = state.rules.find(r => r.id === t.ruleId);
      const canChange = t.source === 'temporary' || rule?.active;
      const unreported = canChange && ['waiting','due','grace'].includes(st);
      const future = unreported && t.date >= today;
      const department = state.departments.find(d => d.id === t.deptId)?.name || '原科室';
      const activity = state.activityTypes.find(a => a.id === t.activityTypeId)?.name || app.label(t.type);
      const teachers = RoundStore.staffNames(state, t) || '全科 · 上报人带教';
      const repeat = rule && RoundStore.ruleFrequency(rule)!=='once' ? RoundStore.recurrenceLabel([rule]) : '';
      return `<article class="schedule-item">
        <div class="plan-head"><strong><i class="schedule-dot ${esc(t.type)}"></i>${esc(department)} · ${esc(activity)}${RoundStore.sessionSuffix(state,t)}</strong>
          <span class="pill ${esc(RoundStore.displayStatus(st))}">${esc(app.statusLabel(st))}</span></div>
        <p>${[t.title !== activity && t.title, teachers, repeat].filter(Boolean).map(esc).join(' · ')}</p>
        <div class="schedule-actions"><button data-check="${esc(t.id)}">查看详情</button>${future ?
          `<button data-change="${esc(t.id)}">修改</button>` : ''}${unreported ? `<button data-stop="${esc(t.id)}">取消排班</button>` : ''}</div>
      </article>`;
    };
    host.innerHTML = `<div class="stack schedule-board">
      <section class="card">
        <div class="schedule-filters">
          <select data-dept aria-label="筛选科室"><option value="">全部科室</option>${choice(app,state.departments,params.deptId)}</select>
          <select data-kind aria-label="筛选活动"><option value="">全部活动</option>${choice(app,kinds,params.taskType)}</select>
          <select data-state aria-label="筛选状态"><option value="">全部状态</option>${RoundStore.taskStatuses.map(s=>`<option value="${s}"${s===RoundStore.displayStatus(params.status)?' selected':''}>${esc(app.statusLabel(s))}</option>`).join('')}</select>
        </div>
        <div class="schedule-month"><button data-prev aria-label="上月">‹</button>
          <strong>${month.slice(0,4)} 年 ${Number(month.slice(5,7))} 月</strong><button data-next aria-label="下月">›</button>
          <button data-today>今天</button></div>
        <div class="plan-grid schedule-grid" data-grid></div>
        <div class="schedule-key">${kinds.map(k=>`<span><i class="schedule-dot ${k.id}"></i>${esc(k.name)}</span>`).join('')}</div>
      </section>
      <div class="stack" data-list aria-live="polite"></div>
      <dialog class="report-task-dialog"><form method="dialog" class="stack"><h2 data-heading></h2>
        <button class="btn primary" value="one">仅本次</button><button class="btn secondary" value="following">本次及以后</button>
        <button class="btn quiet" value="">返回</button></form></dialog></div>`;
    if(app.remote){
      const goals=state.goals||RoundStore.defaultGoals;
      host.querySelector('.schedule-board').insertAdjacentHTML('beforeend',`<details class="card"><summary>达标规则</summary>
        <form class="stack" data-goals>
          <label class="field">教学查房 · 每两周至少（次）<input name="teaching" type="number" value="${goals.teaching}" min="1" max="100" required></label>
          <label class="field">双周起始日（周一）<input name="anchor" type="date" value="${esc(goals.anchor)}" required></label>
          <label class="field">床头带教 · 每周至少（次）<input name="bedside" type="number" value="${goals.bedside}" min="1" max="100" required></label>
          <p class="muted">按新规则重新核算所选期间的达标情况，排班和上报记录保持不变。</p>
          <button class="btn primary">保存达标规则</button>
        </form></details>`);
      host.querySelector('[data-goals]').onsubmit=async e=>{
        e.preventDefault();
        const data=Object.fromEntries(new FormData(e.currentTarget));
        try{await app.store.saveGoals({...data,teaching:Number(data.teaching),bedside:Number(data.bedside)});app.toast('已保存达标规则');nav({});}
        catch(err){app.toast(err.message);}
      };
    }
    const $ = s => host.querySelector(s), dept = $('[data-dept]'), type = $('[data-kind]'), progress = $('[data-state]');
    let day = date;
    const context = () => ({date:day,deptId:dept.value,taskType:type.value,status:progress.value});
    const nav = values => app.go('settings',{section:'schedule',...context(),...values});
    $('[data-prev]').onclick = () => nav({date:first(addDays(month,-1))});
    $('[data-next]').onclick = () => nav({date:next(month)});
    function draw() {
      const days = new Map();
      for (const task of actions) {
        if ((dept.value && task.deptId!==dept.value) || (type.value && task.type!==type.value)
          || (progress.value && RoundStore.displayStatus(status(task))!==progress.value)) continue;
        if (!days.has(task.date)) days.set(task.date, []);
        days.get(task.date).push(task);
      }
      let html = [...'一二三四五六日'].map(w=>'<span>'+w+'</span>').join('')+'<i></i>'.repeat((weekday(month)+6)%7);
      for (let d=month; d<=end; d=addDays(d,1)) {
        const list = days.get(d) || [];
        const counts = kinds.map(k=>({...k,n:list.filter(t=>t.type===k.id).length})).filter(k=>k.n);
        const label = counts.map(k=>k.name+' '+k.n+' 场').join('，') || '无当日排班';
        html += `<button type="button" data-date="${d}" aria-label="${d}，${esc(label)}" aria-pressed="${day===d}"${d===today?' aria-current="date"':''}>
          ${Number(d.slice(8))}<span class="schedule-marks">${counts.map(k=>`<b class="${k.id}">${k.n>9?'9+':k.n}</b>`).join('')}</span></button>`;
      }
      $('[data-grid]').innerHTML = html;
      const entries = days.get(day) || [];
      const sorted = [...days.keys()].sort();
      const near = sorted.find(d=>d>day) || sorted.at(-1);
      const filtered = dept.value || type.value || progress.value;
      const empty = `<div class="schedule-empty">${filtered?'当天没有符合筛选条件的排班':'当天暂无排班'}
        ${near?`<button data-date="${near}">查看 ${title(near)} 排班 ›</button>`:filtered?'<button data-reset>清除筛选</button>':''}</div>`;
      $('[data-list]').innerHTML = `<section class="card schedule-panel">
        <div class="plan-head"><h2>${title(day)} 周${names[weekday(day)]} · 排班</h2>
          ${day>=today?'<button class="btn primary" data-new>＋ 新增排班</button>':'<button class="btn secondary" data-today>回到今天</button>'}</div>
        ${entries.map(taskCard).join('') || empty}</section>`;
    }
    type.onchange = dept.onchange = progress.onchange = draw;
    draw();
    host.addEventListener('click',async e=>{
      const btn=e.target.closest('button'); if(!btn)return;
      const d=btn.dataset;
      if(d.date){ day=d.date; draw(); $('[data-grid] [aria-pressed=true]').focus({preventScroll:true}); return; }
      if('reset' in d){ dept.value=type.value=progress.value='';draw();return; }
      if('today' in d) return nav({date:today});
      if('new' in d) return nav({create:1});
      if(d.check) return app.go('task',{id:d.check,fromSchedule:'1',...context()});
      const t=actions.find(t=>t.id===(d.change||d.stop)); if(!t)return;
      const rule=state.rules.find(r=>r.id===t.ruleId);
      let scope='one';
      if(d.change && rule && RoundStore.ruleFrequency(rule)!=='once'){
        const dialog=$('dialog');
        $('[data-heading]').textContent='修改哪些任务？';
        dialog.returnValue='';
        dialog.showModal();
        scope=await new Promise(resolve=>dialog.addEventListener('close',()=>resolve(dialog.returnValue),{once:true}));
        if(!scope)return;
      }
      if(d.change)return nav({change:t.id,scope});
      const ruleIds=new Set([t.ruleId]);
      if (rule?.groupId) {
        for (const member of state.rules) if (member.groupId===rule.groupId) ruleIds.add(member.id);
      }
      const recurring=ruleIds.size>1 || (rule && RoundStore.ruleFrequency(rule)!=='once');
      const inView=actions.filter(item=>ruleIds.has(item.ruleId) && ['waiting','due','grace'].includes(status(item)));
      const dates=[...new Set(inView.map(item=>item.date))].sort().slice(0,5);
      const name=state.departments.find(d=>d.id===t.deptId)?.name || '该科室';
      const target=recurring?'整组限期内未交的场次':'本次排班';
      const preview=dates.length ? '\n本月涉及 '+inView.length+' 场，日期 '+dates.join('、')+(inView.length>5?'等':'') : '';
      if(!confirm(name+' · '+app.label(t.type)+'\n确定取消'+target+'？'+preview+'\n已提交和已过期的历史会保留。'))return;
      btn.disabled=true;
      try{await app.store.calendarRules({taskId:t.id,scope,cancel:true});app.toast('排班已更新');nav({});}
      catch(err){btn.disabled=false;app.toast(err.message);}
    });
  }

  function calendar(host, app, params, task) {
    const state = app.state(), today = app.today(), selected = new Set();
    const rule=task && state.rules.find(r=>r.id===task.ruleId);
    const count=RoundStore.isCountTask(task);
    const earliest = task && params.scope === 'following' && !count ? task.date : today;
    const start=count ? (task.startDate<=today ? addDays(task.endDate,1) : task.startDate) : task?.date || params.date || today;
    let month = first(start);
    if(task && !count)selected.add(task.date);
    if(!task && params.date>=today)selected.add(params.date);
    const activities = RoundStore.scheduledTypes.map(id => ({id, name:app.label(id)}));
    host.innerHTML = `<form class="card stack plan-form">
      <div class="plan-head"><h2>${task?'修改排班':'新增排班'}</h2><button type="button" class="btn quiet" data-return>返回</button></div>
      <div class="field-grid">
        <label class="field"><span>活动</span><select name="type">${choice(app,activities,task?.type||params.taskType)}</select></label>
        <label class="field"><span>负责科室</span><select name="deptId" required><option value="">请选择科室</option>${choice(app,state.departments,task?.deptId||params.deptId)}</select></label>
        <label class="field" data-specific hidden><span>活动类型</span><select name="activityTypeId">${choice(app,state.activityTypes,task?.activityTypeId)}</select></label>
      </div>
      <div><div class="plan-head"><strong>带教教师（选填）</strong><span class="muted">默认全科，或指定一位</span></div><div class="plan-pills" data-people></div></div>
      <label class="field"><span>任务名称（选填）</span><input name="title" maxlength="100" value="${app.escape(task?.title||'')}" placeholder="例如，上午查房"></label>
      <section class="plan-month">
        <div class="plan-head"><button type="button" class="btn quiet" data-prev aria-label="上个月">‹</button><strong data-month></strong><button type="button" class="btn quiet" data-next aria-label="下个月">›</button></div>
        <div class="plan-grid" data-grid></div>
        <div class="plan-key"><span>已选</span><span>重复日期</span><span>已有排班</span></div>
        <div class="plan-head"><span data-picked></span><button type="button" class="btn quiet" data-clear>清空</button></div>
        <div class="plan-existing" data-existing></div>
      </section>

      <div class="plan-switch" role="group" aria-label="重复">
        <label><input type="radio" name="repeat" value="once" checked><span>不重复</span></label>
        <label><input type="radio" name="repeat" value="weeks"><span>按周重复</span></label>
        <label><input type="radio" name="repeat" value="months"><span>按月重复</span></label>
      </div>
      <div data-repeat class="stack plan-repeat">
        <div data-weekly>
          <div class="plan-interval">每 <input type="number" min="1" max="52" value="1" name="intervalWeeks" aria-label="相隔周数"> 周重复一次</div>
          <div class="plan-pills" data-weekdays role="group" aria-label="执行星期"></div>
        </div>
        <div class="plan-monthly-summary" data-monthly hidden>
          <div class="plan-head"><strong>固定日期</strong><span data-month-date></span></div>
          <p class="muted" data-skip hidden>当月没有对应日期时，只跳过该场。</p>
        </div>
        <label class="field"><span>重复截止日期（必填）</span><input type="date" name="endDate"></label>
        <p class="muted" data-previous-monthly hidden>原排班使用旧版按周次规则。保存后，后续场次按所选日号重复。</p>
      </div>
      <section class="plan-preview" aria-live="polite"></section>
      <p class="flow-error" role="alert" hidden></p>
      <div class="form-actions"><button type="submit" class="btn primary">保存排班</button></div>
    </form>`;
    const form = host.querySelector('form'), el = form.elements, $ = selector => form.querySelector(selector);
    $('[data-return]').onclick=()=>app.go('settings',{section:'schedule',date:params.date || today,
      deptId:params.deptId,taskType:params.taskType,status:params.status});
    if(task){
      if(params.scope==='following' && rule){
        const frequency = RoundStore.ruleFrequency(rule);
        // 旧版 monthDays 对应每周执行，保留它的原有节奏。
        const monthly = frequency==='monthDate' || frequency==='monthly';
        el.repeat.value=monthly?'months':frequency==='once'?'once':'weeks';
        el.intervalWeeks.value=frequency==='biweekly'?2:rule?.intervalWeeks||1;
        el.endDate.value=rule?.endDate||'';
      }
    }
    const error=$('[role="alert"]');
    const body = () => ({
      deptId:el.deptId.value, type:el.type.value, taskId:task?.id, scope:task?params.scope:undefined,
      mode:'date', title:el.title.value,
      teacherIds: new FormData(form).getAll('teacherIds').filter(Boolean),
      ...(el.type.value === 'other' ? {activityTypeId: el.activityTypeId.value} : {}),
      dates:[...selected].sort(), repeat:el.repeat.value==='months'?'monthDate':el.repeat.value,
      intervalWeeks:el.repeat.value === 'weeks' ? Number(el.intervalWeeks.value) : 1,
      endDate: el.repeat.value === 'once' ? '' : el.endDate.value
    });
    function paint() {
      error.hidden = true;
      const input = body(), {deptId, type, dates, repeat} = input;
      $('[aria-label="重复"]').hidden=params.scope==='one';
      const monthly = el.repeat.value === 'months';
      $('[data-repeat]').hidden = repeat === 'once';
      $('[data-weekly]').hidden = el.intervalWeeks.disabled = repeat !== 'weeks';
      $('[data-monthly]').hidden = !monthly;
      $('[data-previous-monthly]').hidden = !monthly || params.scope!=='following' || !rule
        || RoundStore.ruleFrequency(rule)!=='monthly';
      if (monthly) {
        $('[data-month-date]').textContent = dates.length ? RoundStore.monthlyLabel('monthDate',dates) : '按所选日号';
        $('[data-skip]').hidden = !dates.some(d => Number(d.slice(-2)) >= 29);
      }
      el.endDate.disabled = repeat === 'once';
      el.endDate.required = repeat !== 'once';
      el.endDate.min = dates.at(-1) || earliest;
      $('[data-prev]').disabled = month <= first(earliest);
      $('[data-month]').textContent = month.slice(0,4)+' 年 '+Number(month.slice(5,7))+' 月';
      const rules = state.rules.filter(r => r.active && (!deptId || r.deptId === deptId) && r.type === type && (type !== 'other' || r.activityTypeId === input.activityTypeId));
      const occupied = new Map();
      for (const rule of rules) {
        if (RoundStore.isCountTask(rule) || rule.id === task?.ruleId) continue;
        const list = ruleDates(rule,month,last(month));
        for (const date of list) occupied.set(date,[...(occupied.get(date)||[]),rule]);
      }
      const weekDays = [...new Set(dates.map(weekday))].sort((a,b)=>(a||7)-(b||7));
      $('[data-weekdays]').innerHTML = [1,2,3,4,5,6,0].map(n=>`<button type="button" data-weekday="${n}" aria-pressed="${weekDays.includes(n)}">周${names[n]}</button>`).join('');
      const preview = $('.plan-preview');
      let generated = [];
      const end = last(month);
      $('[data-clear]').disabled = !dates.length;
      if (!dates.length) preview.textContent = '';
      else {
        try {
          const plans = calendarPlan({...input,deptId:deptId || 'preview'});
          const through = addDays(dates[0], monthly ? 3*366 : 7*input.intervalWeeks*8);
          const upcoming = repeat==='once' ? dates : plans.flatMap(r=>ruleDates(r,dates[0],through)).sort();
          const recent = upcoming.slice(0,6);
          generated = plans.flatMap(rule=>ruleDates(rule,month,end));
          const summary = repeat==='once' ? '仅排所选日期' : RoundStore.recurrenceLabel(plans);
          const info = [state.departments.find(d=>d.id===deptId)?.name,
            type==='other' ? state.activityTypes.find(a=>a.id===input.activityTypeId)?.name : app.label(type),
            RoundStore.staffNames(state,input)].filter(Boolean).join(' · ');
          preview.innerHTML = `<div class="plan-head"><strong>排班预览</strong><small>${upcoming.length>recent.length?'前 '+recent.length+' 场':'共 '+recent.length+' 场'}</small></div>
            <p>${app.escape(info)}</p><div class="plan-pattern">${app.escape(summary)}${input.endDate ? '，至 '+app.escape(input.endDate) : ''}</div>
            <div class="plan-dates">${recent.map(d=>`<time datetime="${d}">${d}<span>周${names[weekday(d)]}</span></time>`).join('')}</div>`;
        } catch (e) { preview.textContent = e.message; }
      }
      let html = [...'一二三四五六日'].map(n=>`<span>${n}</span>`).join('')+'<i></i>'.repeat((weekday(month)+6)%7);
      for (let d=month;d<=end;d=addDays(d,1)) {
        const count = occupied.get(d)?.length;
        html += `<button type="button" data-day="${d}" aria-pressed="${selected.has(d)}" aria-label="${d}${count ? ' 已排'+count+'项':''}"
          class="${generated.includes(d)?'repeat ':''}${d === today?'today':''}"${d < earliest ? ' disabled':''}>${Number(d.slice(8))}${count ? '<i></i>':''}</button>`;
      }
      $('[data-grid]').innerHTML = html;
      $('[data-picked]').textContent = dates.length ? '已选 '+dates.length+' 天 · '+dates.slice(0,3).map(title).join('、')+(dates.length>3?'…':'')
        : params.scope==='one'?'请选择本次执行日期':'点选日期，可跨月多选';
      const matches = dates.flatMap(d=>(occupied.get(d)||[]).map(r=>[d,r]));
      $('[data-existing]').innerHTML = matches.map(([date,r])=>`<button type="button" class="btn quiet" data-rule="${date}">${title(date)} · ${app.escape(state.departments.find(d=>d.id===r.deptId)?.name)} · ${app.escape(RoundStore.staffNames(state,r)||'已有安排')}　查看 ›</button>`).join('');
    }
    function people() {
      $('[data-people]').innerHTML = el.deptId.value ? teacherOptions(app,el.deptId.value,task?.teacherIds) : '<span class="muted">请先选择科室</span>';
    }
    people(); paint();
    form.onchange = event => {
      if (event.target === el.deptId) people();
      paint();
    };
    el.intervalWeeks.oninput = paint;
    el.endDate.oninvalid = () => {
      error.textContent = el.endDate.validity.valueMissing
        ? '请选择重复截止日期。'
        : '截止日期不能早于最后一个所选日期。';
      error.hidden = false;
    };
    $('[data-prev]').onclick = () => { month=first(addDays(month,-1));paint(); };
    $('[data-next]').onclick = () => { month=next(month);paint(); };
    $('[data-clear]').onclick = () => { selected.clear();paint(); };
    form.addEventListener('click', e => {
      const target = e.target.closest('button');
      if (!target) return;
      const {day,weekday:wd,rule} = target.dataset;
      if (rule) return app.go('settings',{section:'schedule',date:rule,deptId:el.deptId.value,taskType:el.type.value});
      if (day) {
        if (params.scope==='one') selected.clear();
        selected.has(day) ? selected.delete(day) : selected.add(day);
      }
      else if (wd !== undefined) {
        const existing = [...selected].filter(d=>weekday(d)===Number(wd));
        if (existing.length) existing.forEach(d=>selected.delete(d));
        else {
          const base = [...selected].sort()[0] || (earliest > month ? earliest : month);
          let date = addDays(weekStart(base),(Number(wd)||7)-1);
          if (date < earliest) date = addDays(date,7*(el.intervalWeeks.validity.valid ? Number(el.intervalWeeks.value)||1 : 1));
          selected.add(date);
        }
      } else return;
      paint();
    });
    form.onsubmit = async e => {
      e.preventDefault();
      if (form.inert) return;
      const input = body();
      try {
        if(input.mode==='date') calendarPlan(input);
        form.inert = true;
        try { await app.store.calendarRules(input); }
        catch(err) {
          if(err.code!=='RULE_CONFLICT')throw err;
          if(!confirm(err.message))return;
          await app.store.calendarRules({...input,confirmDistinct:true});
        }
        if (app.isCurrent()) {
          app.toast('排班已保存');
          app.go('settings',{section:'schedule', date:input.dates[0],
            deptId:params.deptId ? input.deptId : '', taskType:params.taskType ? input.type : ''});
        }
      } catch (err) {
        error.textContent = err.message;
        error.hidden = false;
      } finally { form.inert = false; }
    };
  }

  // 带教资格会让账号同时进入教师名录。只按已关联的身份去重，同名人员保留。
  function roster(state) {
    const accounts = new Set(state.users.map(u=>u.id));
    const localAliases = { 'teacher-surgery':'teacher2', 'teacher-pediatrics':'teacher3' };
    const independent = state.teachers.filter(t=>!accounts.has(t.id) && !state.users.some(u=>
      u.id===localAliases[t.id] && u.name===t.name && u.deptId===t.deptId));
    return [...state.users, ...independent.map(t=>({...t,role:'teacher'}))];
  }

  function directoryButton(container, app, refresh) {
    const button = document.createElement('button');
    button.className = 'org-sync';
    button.type = 'button';
    button.dataset.sync = '';
    button.textContent = '⟳ 立即同步';
    container.prepend(button);
    button.onclick = async () => {
      if (button.disabled) return;
      const dialog = document.createElement('dialog');
      dialog.className = 'report-task-dialog org-preview';
      dialog.setAttribute('aria-label','同步钉钉通讯录');
      dialog.innerHTML = `<div class="stack"><h2>同步钉钉通讯录</h2>
        <div role="status">正在核对科室和教师…</div><div class="form-actions">
        <button type="button" class="btn secondary" data-close>关闭</button>
        <button type="button" class="btn primary" data-confirm hidden>确认同步</button></div></div>`;
      container.closest('.settings-view').append(dialog);
      const body = dialog.querySelector('[role=status]'), ok = dialog.querySelector('[data-confirm]');
      const cancel = dialog.querySelector('[data-close]');
      cancel.onclick = () => dialog.close();
      dialog.oncancel = e => { if (ok.disabled) e.preventDefault(); };
      dialog.onclose = () => {button.disabled=false;button.textContent='⟳ 立即同步';dialog.remove();};
      button.disabled=true;
      button.textContent='同步中…';
      dialog.showModal();
      const failure = error => {
        if (!app.isCurrent() || !dialog.open || app.handleError(error)) return;
        button.textContent='⟳ 立即同步';
        body.textContent = error.status===503 && error.message.includes('尚未配置')
          ? '尚未接通钉钉通讯录，科室和人员没有变化。请联系管理员配置。'
          : error.message || '暂时无法读取通讯录，请稍后重试。';
        ok.hidden = true;
        cancel.textContent = '关闭';
      };
      try {
        if (!app.remote) throw Error('请登录共享服务后同步钉钉通讯录。');
        const {changes,digest,mock} = await app.store.directory({});
        if (!app.isCurrent() || !dialog.open) return;
        button.textContent='⟳ 立即同步';
        const pending = changes.filter(c=>!c.skipped && !c.action.startsWith('同名教师'));
        const detail = changes.map(c=>`<li><span>${c.kind==='departments'?'科室 · ':c.kind==='teachers'?'教师 · ':''}${app.escape(c.name)}</span>
          <b>${app.escape(c.action)}</b></li>`).join('');
        body.innerHTML = `${mock?'<p class="test-source">模拟钉钉通讯录 · 仅供测试</p>':''}<strong>${pending.length?'待同步 '+pending.length+' 项':'没有需要更新的资料'}</strong>
          ${detail?'<ul>'+detail+'</ul>':''}<p>同步已纳入系统的科室和教师。</p>`;
        if (!pending.length || !digest) return;
        ok.hidden=false;
        cancel.textContent='取消';
        ok.onclick = async () => {
          ok.disabled=cancel.disabled=true;
          ok.textContent='同步中…';
          try {
            await app.store.directory({digest});
            if (app.isCurrent()) {
              dialog.close();
              app.toast('已同步 '+pending.length+' 项组织资料');
              refresh();
            }
          } catch (err) { failure(err); }
          finally { ok.disabled=cancel.disabled=false; }
        };
      } catch (err) { failure(err); }
    };
  }

  function teacherPicker(container, app, refresh) {
    const dialog=document.createElement('dialog');
    dialog.className='teacher-picker';
    dialog.setAttribute('aria-labelledby','teacher-picker-title');
    dialog.innerHTML=`<header><h2 id="teacher-picker-title">添加教师</h2>
      <p data-source>正在读取钉钉通讯录…</p></header>
      <input type="search" placeholder="搜索教师姓名或科室" aria-label="搜索教师姓名或科室" disabled>
      <div class="picker-rows"></div><div class="flow-error" role="alert" hidden></div>
      <footer><span aria-live="polite">已选 0 位</span>
        <button type="button" data-cancel class="btn secondary">取消</button>
        <button type="button" data-insert class="btn primary" disabled>添加</button></footer>`;
    container.append(dialog);
    const $=s=>dialog.querySelector(s), rows=$('.picker-rows'), search=$('input'),
      ok=$('[data-insert]'),cancel=$('[data-cancel]'),error=$('[role=alert]'),source=$('[data-source]');
    const selected=new Set(),esc=app.escape;
    let busy=false;
    cancel.onclick=()=>dialog.close();
    dialog.oncancel=e=>{if(busy)e.preventDefault();};
    dialog.onclose=()=>dialog.remove();
    dialog.showModal();
    function showError(e){
      if(!app.isCurrent() || !dialog.open || app.handleError(e))return;
      error.hidden=false;error.textContent=e.message;
    }
    function update(){
      $('footer span').textContent='已选 '+selected.size+' 位';
      ok.disabled=!selected.size || busy;
    }
    app.store.directoryTeachers().then(({rows:people,digest,mock})=>{
      if(!dialog.open || !app.isCurrent())return;
      source.textContent=mock?'模拟钉钉通讯录 · 仅供测试 · 支持多选':'来源于钉钉组织架构 · 可多选 · 同时纳入所选人员的科室';
      if(mock)source.classList.add('test-source');
      search.disabled=false;
      const draw=()=>{
        const query=search.value.trim().toLowerCase(),groups=new Map();
        people.forEach((p,i)=>{
          if(![p.name,p.department].some(v=>v.toLowerCase().includes(query)))return;
          if(!groups.has(p.department))groups.set(p.department,[]);
          groups.get(p.department).push(i);
        });
        rows.innerHTML=[...groups].map(([dept,group])=>`<section>
          <h3>${esc(dept)}<small>${group.length} 人</small></h3>
          ${group.map(i=>{
            const p=people[i];
            return `<label><input type="checkbox" value="${i}" ${p.status?'disabled':''} ${selected.has(p.id)?'checked':''}>
              <span>${esc(p.name)}</span><small>${esc(p.status||p.title)}</small></label>`;
          }).join('')}</section>`).join('') || '<p class="empty">没有符合条件的教师</p>';
      };
      search.oninput=draw;
      rows.onchange=e=>{
        const box=e.target,p=people[Number(box.value)];
        if(!p||p.status)return;
        if(box.checked && selected.size>=100){box.checked=false;return showError(Error('一次最多添加 100 位教师。'));}
        error.hidden=true;
        if(box.checked)selected.add(p.id);else selected.delete(p.id);
        update();
      };
      draw();
      ok.onclick=async()=>{
        if(busy||!selected.size)return;
        rows.inert=search.disabled=cancel.disabled=busy=true;
        ok.textContent='添加中…';update();
        try{
          const result=await app.store.directoryTeachers({ids:[...selected],digest});
          if(app.isCurrent()){dialog.close();app.toast('已添加 '+result.count+' 位教师');refresh();}
        }catch(e){showError(e);}
        finally{rows.inert=search.disabled=cancel.disabled=busy=false;ok.textContent='添加';update();}
      };
    }).catch(e=>{source.textContent='钉钉通讯录暂不可用';showError(e);});
  }

  function people(host, app, params) {
    const state=app.state(), esc=app.escape, members=roster(state);
    const editing = members.find(m=>m.id===(params.userEdit || params.teacher));
    const depts = state.departments;
    const openList = (deptId='')=>app.go('settings',{section:'basics',panel:'people',deptId});
    const deptName = id => depts.find(d=>d.id===id)?.name || '未分科室';
    const $ = s=>host.querySelector(s);
    const position=m=>state.memberTitles?.[m.id] ?? state.teachers.find(t=>t.id===m.id)?.title ?? '';
    if (app.remote && editing) {
      host.innerHTML=`<form class="card stack"><h2>${esc(editing.name)}</h2><p class="muted">${esc(deptName(editing.deptId))}</p>
        <label class="field">职称<input name="title" maxlength="50" value="${esc(position(editing))}" placeholder="填写职称"></label>
        <div class="form-actions"><button type="button" class="btn secondary" data-cancel>取消</button>
        <button class="btn primary">保存职称</button></div></form>`;
      $('[data-cancel]').onclick=()=>openList(params.deptId);
      $('form').onsubmit=async e=>{
        e.preventDefault();
        try{await app.store.changeMember({id:editing.id,title:e.currentTarget.elements.title.value});openList(params.deptId);}
        catch(err){app.toast(err.message);}
      };
      return;
    }
    host.innerHTML=`<section class="card directory-list">
      <div class="plan-head"><strong data-tally></strong><div class="directory-tools">${app.remote?'<button class="btn primary" data-teacher-add>＋ 添加教师</button>':''}</div></div>
      <div class="directory-filters"><select aria-label="按科室查找" data-member-dept><option value="">全部科室</option>
        ${depts.map(d=>`<option value="${esc(d.id)}"${params.deptId===d.id?' selected':''}>${esc(d.name)}</option>`).join('')}</select>
        <input type="search" placeholder="搜索姓名或账号" aria-label="搜索姓名或账号"></div>
      <div class="account-list"></div>
      </section>`;
    const search=$('input'), dept=$('select'), list=$('.account-list');
    directoryButton($('.directory-tools'),app,()=>openList(dept.value));
    if ($('[data-teacher-add]')) $('[data-teacher-add]').onclick=()=>teacherPicker(host,app,()=>openList());
    const draw=()=>{
      const visible=members.filter(m=>(!dept.value || m.deptId===dept.value)
        && [m.name,m.role==='teacher'?'':m.id].some(v=>v.toLowerCase().includes(search.value.trim().toLowerCase())));
      $('[data-tally]').textContent='共 '+visible.length+' 人';
      list.innerHTML=visible.map(m=>{
        const tag=m.role==='admin'?'教务管理员':m.role==='teacher'?'仅带教':'科室人员';
        const rights=m.role==='staff'?[m.canTeach!==false?'可带教':'',m.canSubmit!==false?'可上报':'不可上报'].filter(Boolean).join(' · '):'';
        return `<div class="admin-item">
          <div class="rule-main"><div class="admin-item-title"><strong>${esc(m.name)}</strong>
            <span class="pill ${m.role==='admin'?'blue':m.role==='teacher'?'violet':'green'}">${tag}</span>
            ${m.active===false?'<span class="pill gray">已停用</span>':''}</div>
            <small>${esc(deptName(m.deptId))}${position(m)?' · '+esc(position(m)):''}${m.role==='teacher'?' · 无登录账号':' · '+esc(m.id)}${rights?' · '+rights:''}</small>
          </div>${app.remote?`<button class="btn quiet" data-person="${esc(m.id)}">编辑</button>`:''}</div>`;
      }).join('') || '<p class="empty">暂无符合条件的人员</p>';
    };
    search.oninput=dept.onchange=draw;
    list.onclick=e=>{
      const id=e.target.closest('[data-person]')?.dataset.person;
      if(id)app.go('settings',{section:'basics',panel:'people',deptId:dept.value,userEdit:id});
    };
    draw();
  }

  function catalog(host, app, params) {
    if (params.panel==='people') return people(host,app,params);
    const state=app.state(), {escape:esc}=app;
    if (!app.remote) { host.innerHTML='<p class="card">请登录共享服务管理上报要求。</p>'; return; }
    const perform=async (fn,msg,after)=>{
      if(host.inert) return;
      host.inert=true;
      try {
        const result=await fn();
        if(app.isCurrent()){if(msg)app.toast(msg);after(result);}
      } catch(e){if(!app.handleError(e))app.toast(e.message);}
      finally {host.inert=false;}
    };
    if(params.panel==='admins'){
      const active=state.users.filter(u=>u.active!==false);
      const staff=active.filter(u=>u.role==='staff');
      const name=u=>esc(u.name)+' · '+esc(state.departments.find(d=>d.id===u.deptId)?.name||'未分科');
      host.innerHTML=`<section class="card stack"><h2>应用管理员</h2>
        ${active.filter(u=>u.role==='admin').map(u=>`<div class="plan-head"><strong>${name(u)}</strong>${u.id===app.actor().id?'本人':`<button class="btn quiet" data-remove="${esc(u.id)}">移除权限</button>`}</div>`).join('')}
        <label class="field">新增管理员<select><option value="">选择已开通的人员</option>
        ${staff.map(u=>`<option value="${esc(u.id)}">${name(u)}</option>`).join('')}</select></label>
        <button class="btn primary" data-add>＋ 新增管理员</button>
        <p class="muted">管理员可以查看全院数据、安排任务和管理人员。</p></section>`;
      host.onclick=e=>{
        const target=e.target.closest('button');if(!target || host.inert)return;
        const id=target.dataset.remove || host.querySelector('select').value, member=active.find(u=>u.id===id);
        if(!member)return app.toast('请先选择人员');
        const role=target.dataset.remove?'staff':'admin';
        if(!confirm((role==='admin'?'确认授予':'确认移除')+member.name+'的全院管理权限？'))return;
        perform(()=>app.store.changeMember({id,role}),'已更新管理员权限',()=>app.go('settings',{section:'basics',panel:'admins'}));
      };
      return;
    }
    if (params.panel==='upload') {
      const fields=state.watermarkFields || RoundStore.defaultWatermark;
      host.innerHTML=`<div class="stack upload-settings">
        <form class="card stack" data-album-settings>
          <h2>相册权限</h2>
          <label class="check-field"><input type="checkbox" data-album ${state.allowAlbum!==false?'checked':''}>允许从相册选择照片和视频</label>
          <p class="muted">关闭后仅提供现场拍照和录视频。</p>
          <button type="submit" class="btn primary">保存相册权限</button>
          <p class="setting-feedback" role="status" hidden></p>
        </form>
        <form class="card stack" data-watermark-settings>
        <h2>附件与水印</h2>
        <p class="muted">照片或视频至少一项，合计最多 9 个。视频最长 15 秒。</p>
        <div class="plan-pills">${Object.entries(RoundStore.watermarkOptions).map(([key,label])=>
        `<label class="plan-chip"><input type="checkbox" name="watermark" value="${key}" ${fields.includes(key)?'checked':''}><span>${label}</span></label>`).join('')}</div>
        <figure class="watermark-preview">
          <figcaption>水印预览 <small>示例</small></figcaption>
          <div class="watermark-preview-image"><span data-preview-text></span></div>
        </figure>
        <p class="muted">提交日期按实际提交时的北京时间生成。仅对新提交的记录生效。</p>
        <button type="submit" class="btn primary">保存水印设置</button>
        <p class="setting-feedback" role="status" hidden></p>
        </form></div>`;
      const albumForm=host.querySelector('[data-album-settings]');
      const watermarkForm=host.querySelector('[data-watermark-settings]');
      const watermarkFields=()=>[...watermarkForm.querySelectorAll('[name=watermark]:checked')].map(input=>input.value);
      const example={department:'内科',teacher:'王主任',date:app.today(),reporter:'张老师',topic:'床旁查体与带教'};
      const preview=watermarkForm.querySelector('[data-preview-text]');
      function paintWatermark() {
        const selected=watermarkFields();
        preview.textContent=selected.length
          ? RoundStore.formatWatermark(selected,example)
          : '勾选字段后查看水印';
        preview.classList.toggle('is-empty',!selected.length);
      }
      function bindSave(form, getSettings, savedMessage) {
        const feedback=form.querySelector('[role=status]');
        form.addEventListener('change',()=>{feedback.hidden=true;});
        form.addEventListener('submit',async event=>{
          event.preventDefault();
          if (form.inert) return;
          feedback.hidden=true;
          form.inert=true;
          try {
            await app.store.saveUploadSettings(getSettings());
            feedback.classList.remove('flow-error');
            feedback.textContent=savedMessage;
          } catch(error) {
            if (app.handleError(error)) return;
            feedback.classList.add('flow-error');
            feedback.textContent=error.message;
          } finally {
            form.inert=false;
          }
          feedback.hidden=false;
        });
      }
      bindSave(albumForm,()=>({allowAlbum:albumForm.querySelector('[data-album]').checked}),'相册权限已保存');
      bindSave(watermarkForm,()=>{
        const selected=watermarkFields();
        if (!selected.length) throw new Error('请至少选择一项水印内容。');
        return {watermarkFields:selected};
      },'水印设置已保存');
      watermarkForm.addEventListener('change',paintWatermark);
      paintWatermark();
      return;
    }
  }
  window.RoundPlanning={ manage, calendar, catalog, teacherOptions, roster, directoryButton };
})();
