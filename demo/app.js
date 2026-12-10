(function () {
  'use strict';

  let store;
  const host = document.getElementById('app');
  const roleSelect = document.getElementById('role-select');
  const roleControl = document.getElementById('role-control');
  const localBadge = document.getElementById('local-badge');
  const sessionActor = document.getElementById('session-actor');
  const logoutButton = document.getElementById('logout-button');
  const toast = document.getElementById('toast');
  const remote = document.querySelector('meta[name="ward-round-backend"]') !== null;
  const userKey = 'ward-round-demo-actor-v1';
  const labels = {
    teaching: '教学查房',
    'non-teaching': '非教学日查房',
    bedside: '床头带教',
    other: '其他教学活动'
  };
  const statusLabels = {
    waiting: '等待开始', due: '待上报', grace: '待补报',
    done: '已完成', late: '补报完成', overdue: '逾期未完成', cancelled: '已撤销'
  };
  const routes = new Set(['home', ...Object.keys(labels), 'settings', 'report', 'record', 'statistics', 'task']);
  let releaseView;
  let renderVersion = 0;
  let routeRequest;
  let sessionUser;
  let sessionReady = false;
  let sessionError = '';
  let authPending = false;
  let signInMessage = '';
  let toastTimer;
  let integrationState = null;

  const app = {
    remote,
    get store() { return store; },
    state: () => store.read(),
    actor: () => remote ? store.read()?.users.find(user => user.id === sessionUser?.id) || sessionUser
      : store.read().users.find(user => user.id === roleSelect.value),
    now: () => remote && store.read()?.asOf ? Date.parse(store.read().asOf) : Date.now(),
    today: () => RoundStore.today(remote && store?.read()?.asOf ? new Date(store.read().asOf) : new Date()),
    label: type => store?.read()?.applications?.find(item => item.id === type)?.name || labels[type] || '教学活动',
    statusLabel: status => statusLabels[status] || status,
    teachingGoal(state, deptId, date) {
      return (state.activityPlans || []).find(plan => plan.type === 'teaching' && plan.deptId === deptId
        && RoundStore.countsInPlanStatistics(plan) && plan.target > 0 && plan.from <= date && date <= plan.to);
    },
    async showTeachingGoalProgress(element, goal) {
      if (!element || !goal) return;
      try {
        const progress = remote
          ? Math.min(goal.target, (await store.records({ type: 'teaching', deptId: goal.deptId, from: goal.from,
            to: goal.to, pageSize: 1 })).total)
          : RoundStore.activityPlanProgress([goal], store.read().records.filter(record => !record.voidedAt)).completed;
        if (element.isConnected) element.textContent = '已完成 ' + progress + '/' + goal.target + ' 次';
      } catch (error) {
        if (element.isConnected && !app.handleError(error)) element.textContent = '目标 ' + goal.target + ' 次，进度暂未加载';
      }
    },
    aiSummaryReady: () => integrationState?.summarize?.mode === 'ai',
    fmtDate(iso) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(iso || '')) return '—';
      return Number(iso.slice(5, 7)) + '月' + Number(iso.slice(8)) + '日';
    },
    escape(value) {
      return String(value ?? '').replace(/[&<>"']/g, char => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
      })[char]);
    },
    toast(message) {
      window.clearTimeout(toastTimer);
      toast.textContent = message;
      toast.hidden = false;
      toastTimer = window.setTimeout(() => { toast.hidden = true; }, 3500);
    },
    handleError(error) {
      if (!remote || error?.status !== 401) return false;
      expireSession();
      return true;
    },
    async summarize(topic, transcript) {
      if (remote) return store.summarize(topic, transcript);
      const subject = (topic || '').trim();
      const points = (transcript || '').trim().split(/[。！？；\r\n]+/).map(p => p.trim()).filter(Boolean);
      return {
        text: '教学主题\n' + subject + '\n\n讨论记录\n' + points.map(p => '• ' + p).join('\n'),
        source: 'rule'
      };
    },
    async transcribe(attachmentId) {
      if (!remote) throw new Error('本地演示模式没有转写服务，请手工填写原文。');
      return store.transcribe(attachmentId);
    },
    go(view, params = {}) {
      const query = new URLSearchParams();
      for (const [key, value] of Object.entries(params)) {
        if (value != null && value !== '') query.set(key, value);
      }
      const hash = '#' + view + (query.size ? '?' + query : '');
      if (window.location.hash === hash) render();
      else window.location.hash = hash;
    }
  };

  function clearView() {
    routeRequest?.abort();
    routeRequest = null;
    if (releaseView) releaseView();
    releaseView = null;
    host.onclick = null;
    host.onchange = null;
    host.onsubmit = null;
    host.replaceChildren();
  }

  function parseDate(date) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return null;
    const parsed = new Date(date + 'T12:00:00Z');
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date ? date : null;
  }

  function monthRange(date) {
    const year = Number(date.slice(0, 4));
    const month = Number(date.slice(5, 7));
    return [date.slice(0, 7) + '-01', new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10)];
  }

  function routeRange(view, params) {
    const today = app.today();
    if (Object.hasOwn(labels, view)) {
      const selected = parseDate(params.date) || parseDate(params.from) || today;
      if (view === 'bedside' && params.calendar === 'week') {
        const start = RoundStore.weekStart(selected);
        return [start, RoundStore.addDays(start, 6)];
      }
      return monthRange(selected);
    }
    if (view === 'statistics') {
      const [monthStart, monthEnd] = monthRange(today);
      const from = parseDate(params.from) || monthStart;
      const to = parseDate(params.to);
      return [from, to && to >= from ? to : (monthEnd >= from ? monthEnd : from)];
    }
    const reportDate = view === 'report' && parseDate(params.date);
    if (reportDate && reportDate <= today) return [reportDate, reportDate];
    const yesterday = RoundStore.addDays(today, -1);
    const week = RoundStore.weekStart(today);
    return view === 'home' ? [yesterday < week ? yesterday : week, RoundStore.addDays(today, 7)] : [today, today];
  }

  function updateSessionHeader() {
    if (!remote) return;
    sessionActor.hidden = !sessionUser;
    logoutButton.hidden = !sessionUser;
    if (sessionUser) sessionActor.textContent = sessionUser.name;
  }

  function loading(message) {
    host.innerHTML = '<div class="card empty session-loading" role="status">' + app.escape(message) + '</div>';
  }

  function errorScreen(title, message, retry) {
    host.innerHTML = '<section class="card stack session-error"><h1>' + app.escape(title)
      + '</h1><p role="alert">' + app.escape(message)
      + '</p><div class="form-actions"><button class="btn primary" type="button">重试</button></div></section>';
    host.querySelector('button').onclick = retry;
    if (sessionUser || !remote) {
      const home = document.createElement('button');
      home.className = 'btn secondary';
      home.type = 'button';
      home.textContent = '返回工作台';
      home.onclick = () => app.go('home');
      host.querySelector('.form-actions').append(home);
    }
  }

  function renderSignIn() {
    document.body.dataset.view = 'signin';
    document.title = '登录 · 教学查房上报系统';
    const dingtalkReady = Boolean(integrationState?.dingtalk?.configured);
    host.innerHTML = '<section class="card signin-card">'
      + '<div class="signin-heading"><h1>登录教学查房工作台</h1><p>使用医院教学查房系统账号登录。</p></div>'
      + '<form class="stack"><label class="field"><span>用户名</span><input name="username" type="text" autocomplete="username" autocapitalize="none" spellcheck="false" required></label>'
      + '<label class="field"><span>密码</span><input name="password" type="password" autocomplete="current-password" required></label>'
      + '<p class="flow-error" role="alert" hidden></p>'
      + '<button class="btn primary" type="submit">登录</button></form>'
      + (dingtalkReady ? '<div class="signin-divider"><span>或使用钉钉</span></div>'
        + '<button class="btn secondary signin-dingtalk" type="button">钉钉扫码登录</button>' : '')
      + '</section>';
    const form = host.querySelector('form');
    const button = form.querySelector('button');
    const message = form.querySelector('[role="alert"]');
    const showError = text => {
      message.textContent = text;
      message.hidden = false;
    };
    button.disabled = authPending;
    button.textContent = authPending ? '正在登录…' : '登录';
    if (signInMessage) showError(signInMessage);
    form.onsubmit = async event => {
      event.preventDefault();
      if (authPending) return;
      const { username, password } = Object.fromEntries(new FormData(form));
      authPending = true;
      signInMessage = '';
      button.disabled = true;
      button.textContent = '正在登录…';
      message.hidden = true;
      try {
        const { user } = await store.signIn(username.trim(), password);
        sessionUser = user;
      } catch (error) {
        signInMessage = error.message;
      } finally {
        authPending = false;
        button.disabled = false;
        button.textContent = '登录';
      }
      if (sessionUser || !form.isConnected) render();
      else showError(signInMessage);
    };
    const dingtalkButton = host.querySelector('.signin-dingtalk');
    if (dingtalkButton) {
      dingtalkButton.onclick = async () => {
        message.hidden = true;
        dingtalkButton.disabled = true;
        try {
          const { url, state } = await store.dingtalkAuthUrl(window.location.hash.slice(1) || 'home');
          try { window.sessionStorage.setItem('ward-round-dingtalk-state', state); } catch { /* 无痕模式下没有会话存储也能继续。 */ }
          window.location.assign(url);
        } catch (error) {
          showError(error.message);
          dingtalkButton.disabled = false;
        }
      };
    }
  }

  async function loadIntegrationState() {
    if (!remote || !store || integrationState) return;
    try { integrationState = await store.integrationStatus(); }
    catch { integrationState = {}; }
    if (!sessionUser && sessionReady && host.querySelector('.signin-card')) renderSignIn();
  }

  async function handleDingtalkCallback() {
    const query = new URLSearchParams(window.location.search);
    const hashQuery = new URLSearchParams(window.location.hash.split('?')[1] || '');
    const code = query.get('code') || hashQuery.get('code');
    if (!code || !remote) return;
    let storedState = '';
    try {
      storedState = window.sessionStorage.getItem('ward-round-dingtalk-state') || '';
      window.sessionStorage.removeItem('ward-round-dingtalk-state');
    } catch { /* 无痕模式下按网址里的 state 校验。 */ }
    const state = query.get('state') || hashQuery.get('state') || storedState;
    sessionReady = false;
    render();
    let returnRoute = 'home';
    try {
      const result = await store.dingtalkLogin(code, state);
      const { user } = result;
      returnRoute = result.returnRoute || 'home';
      sessionUser = user;
      signInMessage = '';
    } catch (error) {
      signInMessage = error.message;
    }
    window.history.replaceState(null, '', window.location.pathname + '#' + returnRoute);
    sessionReady = true;
    render();
  }

  function expireSession() {
    sessionUser = null;
    store.replaceState(undefined);
    signInMessage = '登录已过期，请重新登录。';
    render();
  }

  async function render() {
    const version = ++renderVersion;
    clearView();
    updateSessionHeader();
    if (remote && !sessionReady) {
      if (sessionError) errorScreen('无法连接教学查房服务', sessionError, checkSession);
      else loading('正在连接服务器…');
      return;
    }
    if (remote && !sessionUser) {
      renderSignIn();
      return;
    }
    const hash = window.location.hash;
    const [requested, query] = hash.slice(1).split('?');
    const view = routes.has(requested) ? requested : 'home';
    document.body.dataset.view = view;
    const params = Object.fromEntries(new URLSearchParams(query));
    window.scrollTo(0, 0);
    document.title = (labels[view] || ({
      settings: '管理设置', report: '新建上报', record: '记录详情', statistics: '数据统计', task: '任务详情'
    })[view] || '工作台') + ' · 教学查房上报系统';
    const viewApp = Object.create(app);
    viewApp.isCurrent = () => renderVersion === version && window.location.hash === hash;
    try {
      if (remote) {
        loading('正在加载…');
        const [from, to] = routeRange(view, params);
        routeRequest = new AbortController();
        const data = await store.load(from, to, routeRequest.signal, {
          recordId: view === 'record' ? params.id : undefined,
          taskId: view === 'report' ? params.taskId : view === 'task' ? params.id : undefined,
          manageTemporary: view === 'settings' && (['schedule', 'temporary', 'goals'].includes(params.section)
            || !params.section || params.editTask || params.adminSection === 'temporaryTasks') ? '1' : undefined,
          workbench: view === 'home' ? '1' : undefined
        });
        if (!viewApp.isCurrent()) return;
        store.replaceState(data);
        const currentUser = data.users.find(user => user.id === sessionUser.id);
        if (currentUser) sessionUser = currentUser;
        updateSessionHeader();
        const businessType = labels[view] ? view : view === 'report' ? params.type : view === 'record' ? data.records.find(item => item.id === params.id)?.type : undefined;
        const application = data.applications?.find(item => item.id === businessType);
        if (businessType && sessionUser.role !== 'admin' && application && (application.enabled === false || !application.allowedRoles.includes(sessionUser.role)
          || (data.userApplications && Object.hasOwn(data.userApplications, sessionUser.id) && !data.userApplications[sessionUser.id].includes(businessType)))) {
          const error = new Error('当前账号没有此应用的使用权限。'); error.status = 403; throw error;
        }
      }
      if (['report', 'record', 'statistics'].includes(view)) {
        releaseView = RoundWorkflow.render(view, host, params, viewApp);
      } else {
        releaseView = RoundPages.render(view, host, params, viewApp);
      }
    } catch (error) {
      if (!viewApp.isCurrent() || error.name === 'AbortError' || app.handleError(error)) return;
      errorScreen('暂时无法打开页面', error.message || '请重新打开页面。', render);
    }
  }

  function startLocal() {
    store = RoundStore.create(window.localStorage);
    const today = app.today();
    store.ensureTasks(RoundStore.addDays(today, -35), RoundStore.addDays(today, 56));
    const { users, departments } = store.read();
    for (const user of users) {
      const department = departments.find(dept => dept.id === user.deptId)?.name;
      const caption = user.role === 'admin' ? user.name : user.name + ' · ' + (department || '科室人员');
      roleSelect.add(new Option(caption, user.id));
    }
    const saved = window.localStorage.getItem(userKey);
    roleSelect.value = users.some(user => user.id === saved) ? saved
      : (users.find(user => user.role === 'admin') || users[0]).id;
    roleSelect.addEventListener('change', () => {
      window.localStorage.setItem(userKey, roleSelect.value);
      app.toast('已切换为' + app.actor().name);
      app.go('home');
    });
    window.addEventListener('storage', event => {
      if (event.key !== userKey && !['report', 'record'].includes(window.location.hash.slice(1).split('?')[0])) {
        render();
      }
    });
    render();
  }

  async function checkSession() {
    sessionReady = false;
    sessionError = '';
    render();
    try {
      const { user } = await store.session();
      sessionUser = user;
      sessionReady = true;
      render();
    } catch (error) {
      if (error.status === 401) {
        sessionReady = true;
        expireSession();
        return;
      }
      sessionError = error.message;
      render();
    }
  }

  function startRemote() {
    store = RoundAPI.create();
    roleControl.hidden = true;
    localBadge.hidden = true;
    logoutButton.onclick = async () => {
      logoutButton.disabled = true;
      try {
        await store.signOut();
        sessionUser = null;
        signInMessage = '';
        store.replaceState(undefined);
        window.history.replaceState(null, '', '#home');
        render();
      } catch (error) {
        if (!app.handleError(error)) app.toast(error.message);
      } finally {
        logoutButton.disabled = false;
      }
    };
    window.addEventListener('round:session-expired', () => {
      if (sessionUser) expireSession();
    });
    if (new URLSearchParams(window.location.search).get('code')) {
      handleDingtalkCallback().then(loadIntegrationState);
    } else {
      checkSession().then(loadIntegrationState);
    }
  }

  window.addEventListener('hashchange', render);

  function installInsecureNotice() {
    if (!remote || window.isSecureContext !== false) return;
    const bar = document.createElement('div');
    bar.className = 'protocol-notice';
    const text = document.createElement('span');
    text.textContent = '当前是 HTTP 地址，录音功能被浏览器禁用。';
    const link = document.createElement('a');
    link.href = 'https://' + window.location.hostname + ':8443/';
    link.textContent = '改用 HTTPS 打开';
    bar.append(text, link);
    const header = document.querySelector('.topbar');
    if (header) header.insertAdjacentElement('afterend', bar);
  }

  installInsecureNotice();

  try {
    if (remote) startRemote();
    else startLocal();
  } catch (error) {
    host.innerHTML = '<section class="card"><h1>本地数据无法开启</h1><p>'
      + app.escape(error.message)
      + '</p><p>请使用允许站点存储的 Chrome 或 Edge 打开本版本。</p></section>';
  }
})();
