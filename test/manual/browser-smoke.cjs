'use strict';

// Run explicitly with: node test/manual/browser-smoke.cjs
// The default Node test runner skips this manual browser workflow.
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { startServer } = require('../../server');
const RoundStore = require('../../demo/store');

const output = path.resolve(__dirname, '../../output/ward-round-qa');
const candidates = [
  process.env.WARD_ROUND_TEST_BROWSER,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe'
].filter(Boolean);
const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

function sampleAudio() {
  const samples = Buffer.alloc(1600);
  const header = Buffer.from('524946466406000057415645666d74201000000001000100401f0000803e0000020010006461746140060000', 'hex');
  return Buffer.concat([header, samples]);
}

async function until(work, label, timeout = 15000) {
  const end = Date.now() + timeout;
  let lastError;
  while (Date.now() < end) {
    try {
      const result = await work();
      if (result) return result;
    } catch (error) { lastError = error; }
    await pause(80);
  }
  throw new Error(label + (lastError ? ' (' + lastError.message + ')' : ''));
}

function connect(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const pending = new Map();
    const events = [];
    let sequence = 0;
    socket.addEventListener('error', reject, { once: true });
    socket.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      if (!message.id) { events.push(message); return; }
      const request = pending.get(message.id);
      if (!request) return;
      pending.delete(message.id);
      clearTimeout(request.timer);
      if (message.error) request.reject(new Error(message.error.message));
      else request.resolve(message.result);
    });
    socket.addEventListener('open', () => resolve({
      events,
      send(method, params = {}, sessionId) {
        const id = ++sequence;
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            pending.delete(id);
            reject(new Error('Browser command timed out: ' + method));
          }, 15000);
          pending.set(id, { resolve, reject, timer });
          socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
        });
      },
      close() { socket.close(); }
    }), { once: true });
  });
}

async function run() {
  const executable = candidates.find(candidate => fs.existsSync(candidate));
  if (!executable) throw new Error('No isolated Chrome or Edge executable was found.');
  const temporary = fs.realpathSync(os.tmpdir());
  const directory = fs.mkdtempSync(path.join(temporary, 'ward-browser-qa-'));
  const profile = path.join(directory, 'browser-profile');
  fs.mkdirSync(profile);
  fs.mkdirSync(output, { recursive: true });
  const passwords = {
    admin: randomBytes(20).toString('base64url'),
    'teacher1': randomBytes(20).toString('base64url')
  };
  const checks = [];
  const clock = () => new Date('2026-11-18T12:00:00+08:00');
  const expectedHttpFailures = [];
  let server;
  let browser;
  let connection;
  let sessionId;
  let currentScreenshot = 'failure';
  const consoleErrors = [];
  const command = (method, params) => connection.send(method, params, sessionId);
  const evaluate = async expression => {
    const result = await command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text + ': ' + (result.exceptionDetails.exception?.description || ''));
    return result.result.value;
  };
  const screenshot = async name => {
    const result = await command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false, fromSurface: true });
    fs.writeFileSync(path.join(output, name + '.png'), Buffer.from(result.data, 'base64'));
  };
  const route = async hash => {
    await evaluate('location.hash = ' + JSON.stringify(hash));
    await until(() => evaluate('!document.querySelector(".session-loading") && !!document.querySelector("#app h1")'), 'Route did not load: ' + hash);
  };
  const click = async expression => {
    const clicked = await evaluate('(() => { const node = ' + expression + '; if (!node) return false; node.click(); return true; })()');
    assert.equal(clicked, true, 'Expected browser control was missing: ' + expression);
  };
  const fill = async (selector, values) => {
    await evaluate('(() => { const form = document.querySelector(' + JSON.stringify(selector) + '); if (!form) throw new Error("Form missing");'
      + 'for (const [key,value] of Object.entries(' + JSON.stringify(values) + ')) { const control=form.elements.namedItem(key);'
      + 'if(!control) throw new Error("Field missing: "+key); control.value=String(value); control.dispatchEvent(new Event("change",{bubbles:true})); } })()');
  };
  const submit = selector => evaluate('document.querySelector(' + JSON.stringify(selector) + ').requestSubmit()');
  const loseSavedReportResponse = () => evaluate(`(() => {
    const fetchReal = window.fetch;
    const AbortControllerReal = window.AbortController;
    const controllers = new WeakMap();
    window.AbortController = class extends AbortControllerReal {
      constructor() { super(); controllers.set(this.signal, this); }
    };
    window.fetch = async (url, options) => {
      if (url !== '/api/records' || options?.method !== 'POST') return fetchReal(url, options);
      window.fetch = fetchReal;
      window.AbortController = AbortControllerReal;
      const controller = controllers.get(options.signal);
      const response = await fetchReal(url, options);
      if (response.ok && controller) controller.abort();
      return response;
    };
  })()`);
  const mobile = async label => {
    const dimensions = await evaluate('({ viewport: innerWidth, page: document.documentElement.scrollWidth, body: document.body.scrollWidth })');
    assert.ok(dimensions.page <= dimensions.viewport + 1 && dimensions.body <= dimensions.viewport + 1,
      label + ' has horizontal overflow: ' + JSON.stringify(dimensions));
    checks.push(label + ' mobile width');
  };
  const login = async username => {
    await until(() => evaluate('!!document.querySelector(".signin-card form")'), 'Login form missing');
    await fill('.signin-card form', { username, password: passwords[username] });
    await submit('.signin-card form');
    await until(() => evaluate('!!document.querySelector(".module-grid")'), 'Login failed for fixture account');
  };

  try {
    server = await startServer({ port: 0, dataDirectory: path.join(directory, 'data'), passwords,
      clock, reminderIntervalMs: 1000 });
    const origin = 'http://127.0.0.1:' + server.address().port;
    browser = spawn(executable, [
      '--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile,
      '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
      '--disable-component-update', '--disable-sync', '--metrics-recording-only', '--window-size=390,844', 'about:blank'
    ], { windowsHide: true, stdio: 'ignore' });
    const activePort = path.join(profile, 'DevToolsActivePort');
    // Chrome 158+ 的启动进程 fork 后立即退出（exit 0），但真正的浏览器子进程
    // 仍在运行并继续写 DevToolsActivePort，所以不能把父进程退出当作启动失败。
    const address = await until(() => {
      if (!fs.existsSync(activePort)) return false;
      const lines = fs.readFileSync(activePort, 'utf8').trim().split(/\r?\n/);
      if (!lines[0] || !/^\d+$/.test(lines[0])) return false;
      return 'ws://127.0.0.1:' + lines[0] + (lines[1] || '/devtools/browser');
    }, 'Isolated browser did not expose DevTools', 20000);
    connection = await connect(address);
    const target = await connection.send('Target.createTarget', { url: 'about:blank' });
    sessionId = (await connection.send('Target.attachToTarget', { targetId: target.targetId, flatten: true })).sessionId;
    await Promise.all([
      command('Page.enable'), command('Runtime.enable'), command('Log.enable'), command('Network.enable'),
      command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })
    ]);
    await command('Page.navigate', { url: origin + '/' });
    await login('admin');
    currentScreenshot = 'admin-home';
    await mobile('Admin home');
    assert.equal(await evaluate('document.querySelectorAll(".module-grid > button").length'), 6);
    assert.equal(await evaluate('new Set(Array.from(document.querySelectorAll(".module-grid > button"), item => item.offsetTop)).size'), 1);
    await screenshot(currentScreenshot);
    await route('settings');
    await until(() => evaluate('document.querySelectorAll(".settings-tabs button").length === 3 && !!document.querySelector("[data-settings-section=schedule]")'),
      'Three settings tabs or default task view missing');
    checks.push('Three settings tabs with tasks open by default');
    await click('document.querySelector("[data-action=settings-tab][data-value=basics]")');
    await until(() => evaluate('!!document.querySelector("[data-settings-panel=departments]") && !!document.querySelector("[data-admin-section=departments]:not([hidden])")'),
      'Basics departments panel missing');
    await click('document.querySelector("[data-action=settings-panel][data-value=activity]")');
    await until(() => evaluate('!!document.querySelector("[data-settings-panel=activity]") && !!document.querySelector("[data-admin-section=activityTypes]:not([hidden])")'
      + ' && !document.querySelector("[data-admin-section=departments]:not([hidden])")'), 'Basics activity types panel missing');
    checks.push('Basics groups departments and activity types as sub-panels');
    await mobile('Admin settings');
    await click('document.querySelector("[data-action=settings-tab][data-value=system]")');
    await until(() => evaluate('!!document.querySelector("[data-settings-panel=accounts] form[data-form=user]")'), 'System accounts panel did not open');
    await click('document.querySelector("[data-action=settings-panel][data-value=reminders]")');
    await until(() => evaluate('!!document.querySelector("[data-reminder-extension] form")'), 'System reminder panel did not open');

    const scheduler = await evaluate('fetch("/api/state").then(response=>response.json()).then(state=>state.reminderScheduler)');
    assert.equal(scheduler.enabled, true);
    assert.ok(Number.isFinite(Date.parse(scheduler.lastCheckedAt)), 'Startup automatic check must finish');
    const reminderSelector = '[data-reminder-extension] form';
    assert.deepEqual(await evaluate('Array.from(document.querySelector(' + JSON.stringify(reminderSelector + ' [name=type]')
      + ').options, option => option.value).sort()'), ['bedside', 'non-teaching', 'other', 'teaching']);
    await fill(reminderSelector, { type: 'other' });
    assert.equal(await evaluate('document.querySelector(' + JSON.stringify(reminderSelector + ' [name=offsetDays] option[value="0"]')
      + ').textContent'), '活动当天');
    await fill(reminderSelector, { type: 'teaching', deptId: 'medicine', at: '00:01', offsetDays: 0, enabled: true });
    await submit(reminderSelector);
    await until(() => evaluate('fetch("/api/state").then(response=>response.json()).then(state=>'
      + 'state.notificationJobs.some(job=>job.type==="teaching"&&job.deptId==="medicine"&&job.status==="pending"))'),
    'Automatic check did not generate an unsent reminder');
    await route('settings?section=system&panel=reminders&qa=automatic-reminders');
    await until(() => evaluate('document.querySelector("[data-reminder-extension]")?.textContent.includes("待接入钉钉")'),
      'Reminder queue status missing');
    const reminderText = await evaluate('document.querySelector("[data-reminder-extension]").textContent');
    assert.match(reminderText, /本科室所有有上报权限的在用账号/);
    assert.match(reminderText, /自动检查已启用/);
    assert.match(reminderText, /上次检查/);
    assert.match(reminderText, /2026\/11\/18/);
    assert.equal(await evaluate('Array.from(document.querySelectorAll("[data-reminder-extension] .pill"))'
      + '.filter(node=>node.textContent==="待接入钉钉").length'), 1);
    assert.equal(await evaluate('Array.from(document.querySelectorAll("[data-reminder-extension] .pill"))'
      + '.some(node=>node.textContent==="已发送")'), false);
    checks.push('Automatic reminders enabled and last checked time visible; queue remains pending DingTalk');
    await mobile('Automatic reminder configuration');
    await evaluate('document.querySelector("[data-reminder-extension]").scrollIntoView({block:"start"})');
    await screenshot('admin-reminders');
    await evaluate('Array.from(document.querySelectorAll("[data-reminder-extension] .pill"))'
      + '.find(node=>node.textContent==="待接入钉钉").scrollIntoView({block:"center"})');
    await screenshot('admin-reminder-queue');

    async function saveCatalog(section, scope, values, expected) {
      const selector = '[data-admin-section=' + scope + ']:not([hidden])';
      await route('settings?section=' + section);
      await until(() => evaluate('!!document.querySelector(' + JSON.stringify(selector) + ')'), 'Catalog section did not open: ' + scope);
      await evaluate('document.querySelector(' + JSON.stringify(selector) + ').open=true');
      await click('document.querySelector(' + JSON.stringify(selector + ' [data-admin-add]') + ')');
      await fill(selector + ' .admin-form', values);
      await submit(selector + ' .admin-form');
      await until(() => evaluate('!!document.querySelector(".admin-section") && document.querySelector(".admin-extension").textContent.includes(' + JSON.stringify(expected) + ')'), 'Catalog save failed: ' + expected);
      checks.push('Saved ' + expected);
    }
    await saveCatalog('departments', 'departments', { name: '验收测试科室' }, '验收测试科室');
    let state = await evaluate('fetch("/api/state").then(response=>response.json())');
    const department = state.departments.find(item => item.name === '验收测试科室');
    assert.ok(department);
    // 教师名录已改为由账号派生（commit 2279933），不再有独立教师编辑表单。
    // 通过「账号管理」新增科室人员，断言教师名录自动出现该教师。
    await route('settings?section=system&panel=accounts');
    await until(() => evaluate('!!document.querySelector("form[data-form=user]")'), 'Account settings did not open');
    const teacherPassword = randomBytes(20).toString('base64url');
    await fill('form[data-form="user"]', {
      username: 'qa.teacher', name: '验收测试教师', deptId: department.id,
      role: 'staff', active: 'true', password: teacherPassword
    });
    // 新版账号需显式勾选「可被选为实际带教教师」，才会派生到教师名录。
    await evaluate('(() => { const box = document.querySelector(\'form[data-form="user"] [name=canTeach]\');'
      + ' if (!box) throw new Error("canTeach checkbox missing"); box.checked = true;'
      + ' box.dispatchEvent(new Event("change",{bubbles:true})); })()');
    await submit('form[data-form="user"]');
    await until(() => evaluate('fetch("/api/state").then(r=>r.json()).then(s=>s.teachers.some(t=>t.name==="验收测试教师"))'),
      'Teacher was not derived from account');
    // 新版已取消独立教师名录页，教师由账号派生并在账号列表的「可带教」标记中体现。
    await route('settings?section=system&panel=accounts');
    await until(() => evaluate('Array.from(document.querySelectorAll(".account-list .rule-main"))'
      + '.some(node=>node.textContent.includes("验收测试教师") && node.textContent.includes("可带教"))'),
      'Derived teacher not reflected in account list');
    checks.push('Saved 验收测试教师 (derived from account)');
    await saveCatalog('activity', 'activityTypes', { name: '验收测试活动' }, '验收测试活动');
    state = await evaluate('fetch("/api/state").then(response=>response.json())');
    const activityType = state.activityTypes.find(item => item.name === '验收测试活动');
    const today = RoundStore.today(clock());
    const from = today.slice(0, 7) + '-01';
    const to = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0)).toISOString().slice(0, 10);
    // 次数目标改为在「任务」页统一编辑器创建（旧版 saveCatalog('goals','activityPlans') 路径已移除）。
    await click('document.querySelector("[data-action=settings-tab][data-value=schedule]")');
    await until(() => evaluate('!!document.querySelector("[data-action=create-task]")'), 'Task composer entry missing for goal setup');
    await click('document.querySelector("[data-action=create-task]")');
    await until(() => evaluate('!!document.querySelector("form[data-form=teaching-task]")'), 'Task composer did not open for goal setup');
    await (async () => {
      const form = 'form[data-form=teaching-task]';
      await fill(form, { mode: 'goal', type: 'other', deptId: department.id, from, to, target: 3 });
      await evaluate('(() => { const form = document.querySelector(' + JSON.stringify(form) + ');'
        + ' const select = form.elements.namedItem("activityTypeId"); select.value = ' + JSON.stringify(activityType.id) + ';'
        + ' select.dispatchEvent(new Event("change",{bubbles:true})); })()');
      await submit(form);
    })();
    await until(() => evaluate('fetch("/api/state").then(r=>r.json()).then(s=>'
      + 's.activityPlans.some(p=>p.deptId===' + JSON.stringify(department.id) + '&&p.target===3))'),
      'Goal with target 3 did not save via unified composer');
    await route('settings?section=basics&panel=departments');
    await until(() => evaluate('!!document.querySelector("[data-admin-section=departments]:not([hidden])")'), 'Basics departments panel missing');
    await evaluate('document.querySelectorAll(".admin-section:not([hidden])").forEach(section=>section.open=true)');
    await mobile('Expanded admin settings');
    currentScreenshot = 'admin-settings';
    await screenshot(currentScreenshot);
    await evaluate('document.querySelector(".admin-extension").scrollIntoView({block:"start"})');
    await screenshot('admin-catalog');
    await route('settings?section=departments');
    await until(() => evaluate('!!document.querySelector("[data-settings-panel=departments]") && !!document.querySelector("[data-admin-section=departments]:not([hidden])")'),
      'Legacy department link did not resolve into basics');
    checks.push('Legacy department/activity links still resolve into basics');
    await click('document.querySelector("[data-action=settings-tab][data-value=schedule]")');
    const createTask = '[data-action=create-task]';
    const taskForm = 'form[data-form=teaching-task]';
    const arrangementsList = '.arrangements-list';
    const arrangementRow = id => '.arrangement-row[data-arrangement-id="' + id + '"]';
    const taskFrequency = () => evaluate('document.querySelector(' + JSON.stringify(taskForm + ' [name=frequency]') + ').value');
    const taskFormIncludes = field => evaluate('new FormData(document.querySelector(' + JSON.stringify(taskForm) + ')).has(' + JSON.stringify(field) + ')');
    const openTaskComposer = async () => {
      await until(() => evaluate('document.querySelectorAll(' + JSON.stringify(createTask) + ').length === 1'), 'Plan settings did not show exactly one task creation entry');
      await click('document.querySelector(' + JSON.stringify(createTask) + ')');
      await until(() => evaluate('!!document.querySelector(' + JSON.stringify(taskForm) + ')'),
        'Unified task composer did not open');
    };
    await until(() => evaluate('!!document.querySelector(".arrangements-list")'), 'Task arrangements did not open');
    assert.match(await evaluate('document.querySelector(".arrangements-list").textContent'), /每两周/);
    assert.match(await evaluate('document.querySelector(".arrangements-list").textContent'), /每周/);
    await openTaskComposer();
    assert.equal(await taskFormIncludes('type'), false);
    await fill(taskForm, { mode: 'period' });
    await fill(taskForm, { type: 'bedside' });
    assert.equal(await taskFrequency(), 'weekly');
    assert.equal(await taskFormIncludes('title'), false);
    await fill(taskForm, { type: 'other' });
    assert.equal(await taskFormIncludes('activityTypeId'), true);
    await fill(taskForm, { frequency: 'monthly', mode: 'goal' });
    assert.equal(await taskFormIncludes('startDate'), false);
    assert.equal(await taskFormIncludes('target'), true);
    assert.equal(await taskFormIncludes('weekday'), false);
    await fill(taskForm, { mode: 'once' });
    assert.equal(await taskFormIncludes('title'), true);
    await fill(taskForm, { mode: 'period', type: 'teaching' });
    assert.equal(await taskFrequency(), 'monthly');
    await fill(taskForm, { frequency: 'biweekly' });
    assert.equal(await taskFormIncludes('startDate'), true);
    assert.equal(await taskFormIncludes('title'), false);
    checks.push('Admin can choose recurring, count or single on one form, with independent activity and frequency');
    await click('Array.from(document.querySelectorAll(' + JSON.stringify(taskForm + ' [name=deptIds]') + ')).find(input=>input.value===' + JSON.stringify(department.id) + ')');
    const thursday = 'document.querySelector(' + JSON.stringify(taskForm + ' [name=weekdays][value="4"]') + ')';
    if (!await evaluate(thursday + '.checked')) await click(thursday);
    await fill(taskForm, { startDate: today });
    assert.match(await evaluate('document.querySelector(' + JSON.stringify(taskForm + ' [data-schedule-preview]') + ').textContent'), /11月19日/);
    await mobile('Cycle settings');
    await screenshot('admin-cycle-settings');
    await submit(taskForm);
    const savedRule = await until(() => evaluate('fetch("/api/state").then(r=>r.json()).then(s=>s.rules.find(rule=>rule.type==="teaching"&&rule.deptId===' + JSON.stringify(department.id) + '&&rule.weekday===4))'), 'Live cycle configuration did not save');
    const scheduledEdit = 'document.querySelector(' + JSON.stringify(arrangementRow(savedRule.id) + ' [data-action=edit]') + ')';
    await until(() => evaluate('!!' + scheduledEdit), 'New rule did not appear in task arrangements');
    await click(scheduledEdit);
    const ruleForm = 'form[data-form=rule]';
    await until(() => evaluate('document.querySelector(' + JSON.stringify(ruleForm) + ')?.elements.weekday.value === "4"'), 'Editing a rule did not preserve its weekday');
    await submit(ruleForm);
    const scheduledTask = 'document.querySelector(' + JSON.stringify(arrangementRow(savedRule.id) + ' [data-action=open-rule-task]') + ')';
    await until(() => evaluate('!!' + scheduledTask), 'Saved rule did not return to task arrangements');
    await click(scheduledTask);
    await until(() => evaluate('location.hash.startsWith("#teaching?") && !!document.querySelector(".task-list-row")'),
      'Open pending task did not reach the teaching calendar');
    checks.push('Unified composer previews and saves biweekly teaching, with rule editing and access to its pending task');
    await route('settings?section=system&panel=data');
    await until(() => evaluate('!!document.querySelector("[data-backup-extension] button")'), 'Backup tools did not open');
    await evaluate('document.querySelector("[data-backup-extension]").scrollIntoView({block:"start"})');
    await click('Array.from(document.querySelector("[data-backup-extension]").querySelectorAll("button")).find(button=>button.textContent==="创建备份")');
    await until(() => evaluate('document.querySelector("#toast")?.textContent === "备份已创建" && !!document.querySelector("[data-backup-extension] a[href*=download]")'),
      'Backup creation through admin page failed');
    await evaluate('document.querySelector("[data-backup-extension]").scrollIntoView({block:"start"})');
    await mobile('Backup management');
    await screenshot('admin-backup');
    checks.push('Created real isolated backup from admin page');

    await route('statistics?type=other&from=' + from + '&to=' + to);
    await until(() => evaluate('!!document.querySelector("[data-trend-empty]")'), 'Empty activity trend should show an empty state');
    assert.equal(await evaluate('!!document.querySelector("[data-trend] svg")'), false);
    const statistics = await evaluate('document.querySelector("#app").textContent');
    assert.match(statistics, /计划|目标/);
    assert.equal(await evaluate('Array.from(document.querySelectorAll(".flow-metric")).find(item=>item.querySelector("span").textContent==="计划次数").querySelector("strong").textContent'), '3');
    assert.ok(await evaluate('Array.from(document.querySelectorAll("a")).some(link=>link.href.includes("records.xlsx"))'));
    const workbook = await evaluate('(async()=>{const link=Array.from(document.querySelectorAll("a")).find(item=>item.href.includes("records.xlsx"));'
      + 'const response=await fetch(link.href);return{status:response.status,magic:Array.from(new Uint8Array(await response.arrayBuffer()).slice(0,2))};})()');
    assert.equal(workbook.status, 200);
    assert.deepEqual(workbook.magic, [80, 75]);
    await mobile('Plan statistics');
    currentScreenshot = 'admin-statistics';
    await screenshot(currentScreenshot);
    await evaluate('document.querySelector("[data-trend]").scrollIntoView({block:"start"})');
    await screenshot('admin-trend');
    checks.push('Activity goal metrics, empty trend state and Excel export link');
    await click('document.querySelector("[data-stat-period=quarter]")');
    await until(() => evaluate('document.querySelector("[data-stat-period=quarter]")?.getAttribute("aria-pressed")==="true" && new URLSearchParams(location.hash.split("?")[1]).get("from")==="2026-10-01"'), 'Quarter preset did not apply');
    assert.equal(await evaluate('new URLSearchParams(location.hash.split("?")[1]).get("to")'), '2026-12-31');
    await click('document.querySelector("[data-stat-period=week]")');
    await until(() => evaluate('document.querySelector("[data-stat-period=week]")?.getAttribute("aria-pressed")==="true" && new URLSearchParams(location.hash.split("?")[1]).get("from")==="2026-11-16"'), 'Week preset did not apply');
    assert.equal(await evaluate('new URLSearchParams(location.hash.split("?")[1]).get("to")'), '2026-11-22');
    assert.ok(await evaluate('!!document.querySelector(".stats-overview") && !!document.querySelector(".stats-departments tfoot")'));
    assert.match(await evaluate('document.querySelector(".stats-overview").textContent'), /活动目标超出所选日期/);
    checks.push('Statistics shortcuts use business week and quarter with lead and department totals');

    await route('statistics?type=teaching&from=' + from + '&to=' + to);
    await until(() => evaluate('!!document.querySelector("[data-trend] svg")'), 'Scheduled task trend should render when there are tasks without reports');
    assert.match(await evaluate('document.querySelector("[data-trend]").textContent'), /教学查房任务趋势/);
    assert.match(await evaluate('document.querySelector("[data-trend] thead").textContent'), /计划任务.*已完成/);
    assert.deepEqual(await evaluate('Array.from(document.querySelectorAll(".stats-overview h2"), heading=>heading.textContent)'), ['本期任务进度']);
    assert.equal(await evaluate('document.querySelector(".stats-overview .stats-lead > :first-child").tagName'), 'STRONG');
    assert.deepEqual(await evaluate('Array.from(document.querySelectorAll(".stats-overview .flow-metric span"), label=>label.textContent)'),
      ['总共应查', '已完成', '待完成', '逾期未完成']);
    const scheduledPalette = 'Array.from(document.querySelectorAll(".stats-overview .stats-lead strong, .stats-overview .flow-metric strong"), value=>getComputedStyle(value).color)';
    const prototypeColors = ['rgb(22, 119, 255)', 'rgb(22, 119, 255)', 'rgb(82, 196, 26)', 'rgb(153, 153, 153)', 'rgb(245, 34, 45)'];
    assert.deepEqual(await evaluate(scheduledPalette), prototypeColors);
    assert.deepEqual(await evaluate('Array.from(document.querySelectorAll(".stats-departments thead button"), button=>button.textContent.trim().replace(/[ ↑↓]+$/, ""))'),
      ['科室', '应查', '已完成', '待完成', '逾期未完成', '完成率']);
    assert.doesNotMatch(await evaluate('document.querySelector(".stats-dashboard").textContent'), /已到期完成率|到期完成率/);
    assert.equal(await evaluate('document.querySelectorAll(".stats-departments table").length'), 1);
    assert.match(await evaluate('document.querySelector(".stats-export").textContent'), /导出当前结果/);
    await mobile('Scheduled task statistics');
    await screenshot('teaching-statistics');
    checks.push('Teaching statistics show one completion rate, task status counts and a chart with matching scope');

    await click('document.querySelector("#logout-button")');
    await login('teacher1');
    await route('teaching');
    await until(() => evaluate('!!document.querySelector(".calendar-grid [data-action=date]")'), 'Teaching calendar missing');
    await click('document.querySelector("[data-action=stats]")');
    await until(() => evaluate('document.querySelector(".stats-overview h2")?.textContent === "本期任务进度"'), 'Teacher statistics did not load from the calendar');
    assert.equal(await evaluate('document.querySelector(".stats-overview .stats-lead > :first-child").tagName'), 'STRONG');
    assert.deepEqual(await evaluate(scheduledPalette), prototypeColors);
    assert.deepEqual(await evaluate('Array.from(document.querySelectorAll(".stats-departments tbody [data-dept]"), button=>button.dataset.dept)'), ['medicine']);
    await click('document.querySelector(".stats-controls [data-type=bedside]")');
    await until(() => evaluate('document.querySelector(".stats-controls [data-type=bedside]")?.getAttribute("aria-pressed") === "true"'), 'Teacher bedside statistics did not load');
    assert.equal(await evaluate('document.querySelector(".stats-overview .stats-lead > :first-child").tagName'), 'STRONG');
    assert.deepEqual(await evaluate(scheduledPalette), prototypeColors);
    await mobile('Teacher bedside statistics');
    await screenshot('teacher-bedside-statistics');
    await route('teaching');
    await until(() => evaluate('!!document.querySelector(".calendar-grid [data-action=date]")'), 'Teaching calendar did not reopen');
    await click('document.querySelector("[data-action=month-open]")');
    assert.equal(await evaluate('document.querySelector(".month-picker-dialog").open'), true);
    await click('document.querySelector("[data-action=month-pick][data-value=\\"2026-10-01\\"]")');
    await click('document.querySelector("[data-action=month-cancel]")');
    await click('document.querySelector("[data-action=month-open]")');
    assert.equal(await evaluate('document.querySelector("[data-action=month-pick][aria-pressed=true]").dataset.value'), '2026-11-01');
    await click('document.querySelector(\'[data-action=month-pick][data-value="2026-10-01"]\')');
    await click('document.querySelector("[data-action=month-submit]")');
    await until(() => evaluate('!!document.querySelector(".calendar-grid [data-action=date][data-value=\\"2026-10-19\\"]")'), 'Month selection did not load October');
    await click('document.querySelector("[data-action=date][data-value=\\"2026-10-19\\"]")');
    await until(() => evaluate('!!document.querySelector(".day-status") && location.hash.includes("day=1")'), 'Calendar date did not open the day detail');
    await click('document.querySelector("[data-action=day-status][data-value=unfinished]")');
    await until(() => evaluate('document.querySelector("[data-action=day-status][data-value=unfinished]")?.getAttribute("aria-pressed")==="true"'), 'Day status filter did not apply');
    await click('document.querySelector("[data-action=day-back]")');
    await until(() => evaluate('!!document.querySelector(".calendar-grid") && !location.hash.includes("day=1")'), 'Day view did not return to the calendar');
    await screenshot('staff-teaching-calendar');
    checks.push('Month sheet jumps to October, date detail opens and status filter applies');
    await route('teaching');
    await until(() => evaluate('!!document.querySelector("[data-action=new-report][data-value=non-teaching]")'), 'Independent non-teaching entry missing');
    await click('document.querySelector("[data-action=new-report][data-value=non-teaching]")');
    await until(() => evaluate('!!document.querySelector("#ward-report-form")'), 'Unscheduled report form missing');
    const teacherId = await evaluate('Array.from(document.querySelector("#ward-report-form [name=teacherId]").options).find(option=>option.value).value');
    await fill('#ward-report-form', { teacherId, topic: '手机自动化验收非排班记录', notes: '完全使用临时测试资料' });
    const audio = sampleAudio();
    await evaluate(`(() => {
      const input = document.querySelector('#ward-report-form .media-file');
      const selection = new DataTransfer();
      selection.items.add(new File([Uint8Array.from(atob(${JSON.stringify(audio.toString('base64'))}), char => char.charCodeAt(0))],
        '现场录音.wav', { type: 'audio/wav' }));
      input.files = selection.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await until(() => evaluate('!!document.querySelector(".media-draft") && !document.querySelector("#ward-report-form button[type=submit]").disabled'), 'Audio draft missing');
    await mobile('Report form');
    await screenshot('staff-report-form');
    await evaluate(`(() => {
      const fetchReal = window.fetch;
      window.fetch = (url, options) => {
        if (url === '/api/records' && options?.method === 'POST') {
          window.fetch = fetchReal;
          return Promise.resolve(new Response(JSON.stringify({ error: '验收模拟：记录暂时无法保存' }),
            { status: 409, headers: { 'Content-Type': 'application/json' } }));
        }
        return fetchReal(url, options);
      };
    })()`);
    await submit('#ward-report-form');
    await until(() => evaluate('!document.querySelector("#ward-report-error").hidden && !document.querySelector("#ward-report-form button[type=submit]").disabled'), 'Rejected record did not restore the form');
    assert.match(await evaluate('document.querySelector("#ward-report-error").textContent'), /记录暂时无法保存/);
    assert.equal(await evaluate('document.querySelector("#ward-report-form [name=topic]").value'), '手机自动化验收非排班记录');
    assert.ok(await evaluate('!!document.querySelector("#ward-report-form .media-draft") && !document.querySelector("#ward-report-form").textContent.includes("正在提交记录")'));
    checks.push('Rejected record clears attachment saving status and retains the draft for retry');
    await loseSavedReportResponse();
    await submit('#ward-report-form');
    await until(() => evaluate('document.querySelector("#ward-report-error")?.textContent.includes("保存结果超时") && !document.querySelector("#ward-report-form button[type=submit]").disabled'), 'Record response timeout did not restore the form');
    const committedRecord = await evaluate('fetch("/api/records?type=non-teaching").then(r=>r.json()).then(result=>result.records.find(row=>row.topic==="手机自动化验收非排班记录"))');
    assert.ok(committedRecord?.id && committedRecord.attachments.length === 1, 'The initial request saved its record and kept its attachment');
    assert.equal(committedRecord.memo, null);
    await submit('#ward-report-form');
    await until(() => evaluate('!!document.querySelector("#memo-form")'), 'Saved record detail missing');
    assert.equal(await evaluate('new URLSearchParams(location.hash.split("?")[1]).get("id")'), committedRecord.id);
    const submittedRecords = await evaluate('fetch("/api/records?type=non-teaching").then(r=>r.json()).then(result=>result.records.filter(row=>row.topic==="手机自动化验收非排班记录"))');
    assert.equal(submittedRecords.length, 1);
    assert.deepEqual(submittedRecords[0].attachments, committedRecord.attachments);
    checks.push('Timed-out record response can be retried without losing the committed attachment or duplicating the record');
    assert.match(await evaluate('document.querySelector("#app").textContent'), /听搭转写待接入/);
    assert.equal(await evaluate('!!document.querySelector("[data-transcribe]")'), false);
    assert.match(await evaluate('document.querySelector("#app").textContent'), /待补录/);
    assert.match(await evaluate('document.querySelector("#app").textContent'), /非教学日完成/);
    const recordExport = await evaluate('(async()=>{const link=document.querySelector(\'a[href$="/export"]\');'
      + 'const response=await fetch(link.href);return{status:response.status,text:await response.text()};})()');
    assert.equal(recordExport.status, 200);
    assert.ok(recordExport.text.includes('手机自动化验收非排班记录'));
    const pdfDownload = await evaluate('(async()=>{const link=document.querySelector(\'a[href$="/export.pdf"]\');'
      + 'const response=await fetch(link.href);const bytes=await response.arrayBuffer();'
      + 'return{label:link.textContent,status:response.status,signature:new TextDecoder().decode(bytes.slice(0,5))};})()');
    assert.deepEqual(pdfDownload, { label: '下载 PDF', status: 200, signature: '%PDF-' });
    await mobile('Saved record detail');
    currentScreenshot = 'staff-record';
    await screenshot(currentScreenshot);
    checks.push('Existing non-teaching entry, genuine save, dedicated status and PDF download without a memo');

    await evaluate(`(() => {
      const recordId = ${JSON.stringify(committedRecord.id)};
      const fetchBeforeTranscription = window.fetch;
      window.restoreTranscriptionTest = () => { window.fetch = fetchBeforeTranscription; };
      const showAutoResult = record => window.automaticTranscription ? {
        ...record,
        transcription: { status: window.automaticTranscription, attachmentId: record.attachments.find(item => item.type.startsWith('audio/')).id },
        memo: window.automaticTranscription === 'completed' ? { transcript: '后台转写后保存的原文', text: '', status: 'draft' } : null
      } : record;
      window.fetch = async (url, options) => {
        if (url === '/api/integrations/transcribe' && options?.method === 'POST') {
          return new Promise(resolve => {
            window.completeTestTranscription = (payload, status) => {
              delete window.completeTestTranscription;
              resolve(new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } }));
            };
          });
        }
        const response = await fetchBeforeTranscription(url, options);
        if (url.startsWith('/api/state?') && new URL(url, location.origin).searchParams.get('recordId') === recordId) {
          const state = await response.json();
          return new Response(JSON.stringify({ ...state, transcriptionConfigured: true,
            records: state.records.map(record => record.id === recordId ? showAutoResult(record) : record)
          }), { headers: { 'Content-Type': 'application/json' } });
        }
        if (url === '/api/records/' + encodeURIComponent(recordId) && window.automaticTranscription) {
          return new Response(JSON.stringify(showAutoResult(await response.json())), { headers: { 'Content-Type': 'application/json' } });
        }
        return response;
      };
    })()`);
    const savedRecordRoute = 'record?id=' + encodeURIComponent(committedRecord.id);
    const transcribeButton = 'document.querySelector("[data-transcribe]")';
    const transcriptionStatus = 'document.querySelector("[data-transcribe-status]")';
    await evaluate('window.automaticTranscription = "queued"');
    await route(savedRecordRoute);
    await until(() => evaluate(transcriptionStatus + '?.textContent.includes("后台转写") && ' + transcribeButton + '?.disabled'),
      'Saved record should show background progress without allowing duplicate manual transcription');
    await fill('#memo-form', { transcript: '老师正在录入的原文' });
    await evaluate('window.automaticTranscription = "completed"');
    await until(() => evaluate(transcriptionStatus + '?.textContent.includes("已保留你正在填写的原文")'),
      'Completion detected by polling must not replace manual input');
    assert.equal(await evaluate('document.querySelector("#memo-form [name=transcript]").value'), '老师正在录入的原文');
    await route('home');
    await until(() => evaluate('document.body.dataset.view === "home" && !document.querySelector("#memo-form")'),
      'Home should release the record view');
    await route(savedRecordRoute);
    await until(() => evaluate('document.querySelector("#memo-form [name=transcript]")?.value === "后台转写后保存的原文"'),
      'Reopening the record should show the stored transcript');
    await evaluate('delete window.automaticTranscription');
    await route('home');
    await until(() => evaluate('document.body.dataset.view === "home" && !document.querySelector("#memo-form")'),
      'Home should release the mock record view');
    await route(savedRecordRoute);
    checks.push('Automatic transcription shows background progress, preserves ongoing manual edits and appears when reopening a record');

    await until(() => evaluate('!!' + transcribeButton + ' && document.querySelector("#memo-form [name=transcript]")?.value === ""'),
      'Configured transcribe action did not appear on the saved record with an empty transcript');
    await click(transcribeButton);
    await until(() => evaluate(transcriptionStatus + '?.textContent.includes("录音已保存") && typeof window.completeTestTranscription === "function"'),
      'Slow transcription should report that the recording is already saved');
    assert.equal(await evaluate('document.querySelector("#memo-form button[value=draft]").disabled'), false);
    await evaluate('window.completeTestTranscription({ error: "验收模拟：转写失败" }, 502)');
    await until(() => evaluate('document.querySelector("[data-memo-error]")?.textContent.includes("录音已保存，可以重试") && !' + transcribeButton + '.disabled'),
      'Failed transcription did not leave a retryable recording');

    await click(transcribeButton);
    await until(() => evaluate('typeof window.completeTestTranscription === "function"'), 'Transcription retry did not start');
    await fill('#memo-form', { transcript: '手工补录的原文' });
    await evaluate('window.completeTestTranscription({ transcript: "稍后返回的自动转写" }, 200)');
    await until(() => evaluate(transcriptionStatus + '?.textContent.includes("已保留你填写的原文")'),
      'Late transcription result did not preserve the manual entry');
    assert.equal(await evaluate('document.querySelector("#memo-form [name=transcript]").value'), '手工补录的原文');
    await evaluate('window.restoreTranscriptionTest(); delete window.restoreTranscriptionTest');
    await click('document.querySelector("#memo-form button[value=draft]")');
    await until(() => evaluate('!document.querySelector("[data-transcribe]") && document.querySelector("#memo-form [name=transcript]")?.value === "手工补录的原文"'),
      'Manually entered transcript did not remain available after saving and reopening');
    checks.push('Slow and failed transcription allow recovery and keep the saved recording and manual text');

    const recordId = await evaluate('new URLSearchParams(location.hash.split("?")[1]).get("id")');
    const originalAttachment = await evaluate(`fetch('/api/records/' + ${JSON.stringify(recordId)}).then(response => response.json()).then(record => record.attachments[0])`);
    assert.equal(originalAttachment.name, '现场录音.wav');
    await click('document.querySelector("[data-edit]")');
    await until(() => evaluate('!!document.querySelector("#record-edit-form")'), 'Attachment correction form missing');
    await click('document.querySelector("[name=replaceAttachments]")');
    await fill('#record-edit-form', { reason: '验收：核对历史附件下载' });
    await submit('#record-edit-form');
    await until(() => evaluate('!!document.querySelector(".revision-list details summary")'), 'Revision history missing');
    await click('document.querySelector(".revision-list details summary")');
    const previous = await evaluate(`(async () => {
      const link = document.querySelector('.revision-list details[open] a[download]');
      const response = await fetch(link.href);
      return { name: link.download, url: link.getAttribute('href'), status: response.status,
        bytes: btoa(String.fromCharCode(...new Uint8Array(await response.arrayBuffer()))) };
    })()`);
    assert.deepEqual(previous, { name: originalAttachment.name, url: '/api/attachments/' + originalAttachment.id,
      status: 200, bytes: audio.toString('base64') });
    assert.equal(await evaluate(`fetch('/api/records/' + ${JSON.stringify(recordId)}).then(response => response.json()).then(record => record.attachments.length)`), 0);
    checks.push('Replaced current material and downloaded unmodified attachment from the revision');

    await route('non-teaching?date=' + today);
    const todayCalendarButton = 'document.querySelector(' + JSON.stringify('.calendar-grid [data-action=date][data-value="' + today + '"]') + ')';
    await until(() => evaluate('!!' + todayCalendarButton + '?.querySelector(".status-dot.done")'), 'Non-teaching calendar did not mark the saved record');
    await mobile('Non-teaching calendar');
    await screenshot('staff-activity-calendar');
    await click(todayCalendarButton);
    const dayRecordButton = 'document.querySelector(' + JSON.stringify('[data-action=record][data-value="' + recordId + '"]') + ')';
    await until(() => evaluate('!!' + dayRecordButton), 'Non-teaching day detail did not list the saved record');
    await screenshot('staff-day-detail');
    await click(dayRecordButton);
    await until(() => evaluate('!!document.querySelector("#memo-form")'), 'Non-teaching record did not open from day detail');
    await click('document.querySelector("[data-back]")');
    await until(() => evaluate('!!' + dayRecordButton + ' && location.hash.includes("day=1")'), 'Record detail did not return to the selected day');
    checks.push('Non-teaching calendar and day view show the saved record and keep the selected date on return');

    state = await evaluate('fetch("/api/state?from=' + from + '&to=' + today + '").then(response=>response.json())');
    const ownTeachingDates = new Set(state.tasks.filter(task => task.type === 'teaching' && task.deptId === 'medicine'
      && task.active !== false && !task.cancelledAt).map(task => task.date));
    const unscheduledDate = Array.from({ length: 20 }, (_, index) => RoundStore.addDays(today, -index))
      .find(date => !ownTeachingDates.has(date));
    const scheduledDate = [...ownTeachingDates].filter(date => date <= today).sort().at(-1);
    assert.ok(unscheduledDate && scheduledDate, 'Fixture must contain both planned and unplanned teaching dates');
    await route('teaching?date=' + unscheduledDate);
    await until(() => evaluate('!!document.querySelector("[data-action=unscheduled-report]")'), 'New teaching unscheduled entry missing');
    await click('document.querySelector("[data-action=unscheduled-report]")');
    await until(() => evaluate('!!document.querySelector("#ward-report-form")'), 'Teaching unscheduled form missing');
    const teachingRoute = await evaluate('location.hash');
    assert.match(teachingRoute, /type=teaching/);
    assert.match(teachingRoute, /unscheduled=1/);
    assert.equal(await evaluate('document.querySelector("#ward-report-form [name=date]").value'), unscheduledDate);
    await fill('#ward-report-form', { teacherId, topic: '手机自动化验收无排班教学记录', notes: '独立的教学查房临时验收资料' });
    await mobile('Teaching unscheduled form');
    const teachingEventsFrom = connection.events.length;
    await submit('#ward-report-form');
    await until(() => evaluate('!!document.querySelector("#memo-form")'), 'Teaching unscheduled detail missing');
    const teachingId = await evaluate('new URLSearchParams(location.hash.split("?")[1]).get("id")');
    const teachingRecord = await evaluate('fetch("/api/records/' + teachingId + '").then(response=>response.json())');
    assert.equal(teachingRecord.type, 'teaching');
    assert.equal(teachingRecord.unscheduled, true);
    assert.equal(teachingRecord.taskId, null);
    assert.equal(teachingRecord.date, unscheduledDate);
    assert.match(await evaluate('document.querySelector("#app").textContent'), /非查房日完成/);
    const createRequest = connection.events.slice(teachingEventsFrom).find(event => event.method === 'Network.requestWillBeSent'
      && event.params.request.method === 'POST' && event.params.request.url === origin + '/api/records');
    assert.ok(createRequest, 'Teaching record must be submitted over HTTP');
    const submitted = JSON.parse(createRequest.params.request.postData);
    assert.equal(submitted.type, 'teaching');
    assert.equal(submitted.unscheduled, true);
    assert.equal(submitted.date, unscheduledDate);
    await mobile('Teaching unscheduled detail');
    currentScreenshot = 'staff-teaching-unscheduled';
    await screenshot(currentScreenshot);
    checks.push('New teaching unscheduled entry sends teaching/unscheduled and saves dedicated record status');

    await click('document.querySelector("[data-edit]")');
    await until(() => evaluate('!!document.querySelector("#record-edit-form")'), 'Teaching record edit form missing');
    await fill('#record-edit-form', { date: scheduledDate, reason: '验收：不得改到已有本科室排班日' });
    await submit('#record-edit-form');
    await until(() => evaluate('!!document.querySelector("#record-edit-form [role=alert]:not([hidden])")'),
      'Scheduled-date correction did not show a validation failure');
    assert.match(await evaluate('document.querySelector("#record-edit-form [role=alert]").textContent'), /已有本科室.*排班/);
    const failedPatch = connection.events.find(event => event.method === 'Network.responseReceived'
      && event.params.response.url === origin + '/api/records/' + teachingId && event.params.response.status === 409);
    assert.ok(failedPatch, 'Scheduled-date correction must be rejected by the server with 409');
    expectedHttpFailures.push({ url: origin + '/api/records/' + teachingId, status: 409, reason: 'Scheduled-date correction is intentionally rejected' });
    const unchanged = await evaluate('fetch("/api/records/' + teachingId + '").then(response=>response.json())');
    assert.equal(unchanged.date, teachingRecord.date);
    assert.equal(unchanged.submittedAt, teachingRecord.submittedAt);
    assert.equal(unchanged.taskId, null);
    assert.equal(unchanged.unscheduled, true);
    assert.deepEqual(unchanged.revisions, teachingRecord.revisions);
    await mobile('Rejected teaching correction');
    currentScreenshot = 'staff-teaching-correction-rejected';
    await evaluate('document.querySelector("#record-edit-form [role=alert]").scrollIntoView({block:"center"})');
    await screenshot(currentScreenshot);
    await click('document.querySelector("[data-back]")');
    await until(() => evaluate('!!document.querySelector("#memo-form")'), 'Original detail did not reload after rejected correction');
    assert.match(await evaluate('document.querySelector("#app").textContent'), /非查房日完成/);
    checks.push('Scheduled-date correction is rejected with 409 and original record remains unchanged');

    await evaluate('(async()=>{ const state=await fetch("/api/state").then(r=>r.json());'
      + 'for(let index=0;index<24;index++){const response=await fetch("/api/records",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({'
      + 'type:"non-teaching",date:' + JSON.stringify(today) + ',teacherId:' + JSON.stringify(teacherId)
      + ',topic:"分页验收记录"+index,notes:"自动化临时数据",attachments:[],requestId:"browser-pagination-"+index})});'
      + 'if(!response.ok)throw new Error("Fixture pagination record failed: "+response.status);}})()');
    await route('statistics?type=non-teaching&from=' + from + '&to=' + to);
    await until(() => evaluate('document.querySelector("[data-record-list]").textContent.includes("下一页") || document.querySelector("[data-record-list]").textContent.includes("加载更多")'), 'Pagination control missing');
    const listText = await evaluate('document.querySelector("[data-record-list]").textContent');
    assert.match(listText, /25|26/);
    const participation = await evaluate('(() => { const table = document.querySelector(".stats-departments table");'
      + ' return { labels: [...table.tHead.rows[0].cells].map(cell => cell.textContent),'
      + ' totals: [...table.tFoot.rows[0].cells].map(cell => cell.textContent) }; })()');
    assert.deepEqual(participation.labels.slice(-2), ['参与教师', '占比']);
    assert.deepEqual(participation.totals.slice(-2), ['1', '100%']);
    checks.push('Non-teaching statistics use distinct participants and filtered department share');
    const next = 'Array.from(document.querySelector("[data-record-list]").querySelectorAll("button")).find(button=>/下一页|加载更多/.test(button.textContent)&&!button.disabled)';
    await click(next);
    await until(() => evaluate('document.querySelector("[data-record-list] > [role=status]").textContent.includes("第 2 页")'), 'Second page did not load');
    await mobile('Paginated statistics');
    await evaluate('document.querySelector("[data-record-list]").scrollIntoView({block:"start"})');
    currentScreenshot = 'staff-pagination';
    await screenshot(currentScreenshot);
    checks.push('Server-backed statistics pagination loaded another page');

    const select = selector => 'document.querySelector(' + JSON.stringify(selector) + ')';
    const dateButton = date => select('.calendar-grid [data-action=date][data-value="' + date + '"]');
    const hashParams = () => evaluate('Object.fromEntries(new URLSearchParams(location.hash.split("?")[1]))');
    const backButton = select('[data-back]');
    await route('bedside?date=' + today);
    await until(() => evaluate('!!document.querySelector(".calendar-grid [data-action=date]")'), 'Bedside month calendar missing');
    const bedsideTotal = select('.kpi-grid .kpi.blue strong');
    const bedsidePeriod = select('[data-bedside-period]');
    const bedsidePending = select('[data-bedside-pending]');
    const bedsideOverdue = select('.kpi-grid .kpi.red strong');
    // 11-30 起跨月周任务按周归属计入所在月：默认床旁规则从 11-16 起每周生成，11 月含 16/23/30 三周。
    assert.equal(await evaluate(bedsideTotal + '.textContent'), '3', 'November contains three scheduled bedside weeks');
    assert.equal(await evaluate(select('.kpi-grid .kpi.blue span') + '.textContent'), '总共应做');
    assert.equal(await evaluate(bedsideOverdue + '.textContent'), '0');
    assert.equal(await evaluate('document.querySelectorAll("[data-bedside-tasks] .task-list-row").length'), 3);
    assert.match(await evaluate(bedsidePending + '.textContent'), /待上报 1 项.*等待开始 2 项/);
    assert.equal(await evaluate('!!' + select('.calendar-grid [data-value="' + today + '"] .status-dot.due')), true);
    await click(select('[aria-label="上一月"]'));
    await until(() => evaluate(bedsidePeriod + '?.textContent.includes("10月1日") && ' + bedsideTotal + '?.textContent === "0"'),
      'Bedside monthly summary did not follow the calendar date range');
    await click(select('[aria-label="下一月"]'));
    await until(() => evaluate(bedsidePeriod + '?.textContent.includes("11月1日") && ' + bedsideTotal + '?.textContent === "3"'),
      'Bedside monthly tasks did not return with the selected month');
    await route('bedside?date=' + today);
    await until(() => evaluate(dateButton(today) + '?.getAttribute("aria-pressed") === "true"'), 'Bedside current date did not restore');
    await click(select('[data-action=calendar-view][data-value=week]'));
    await until(() => evaluate('document.querySelectorAll(".calendar-grid.weekly [data-action=date]").length === 7'), 'Bedside week should have seven days');
    assert.equal(await evaluate(bedsideTotal + '.textContent'), '1');
    assert.equal(await evaluate(bedsideOverdue + '.textContent'), '0');
    assert.match(await evaluate(bedsidePending + '.textContent'), /待上报 1 项.*等待开始 0 项/);
    await click(select('[aria-label="下一周"]'));
    await until(() => evaluate('!!' + dateButton(RoundStore.addDays(today, 7))), 'Next week did not load');
    assert.equal(await evaluate(bedsideOverdue + '.textContent'), '0');
    assert.match(await evaluate(bedsidePending + '.textContent'), /待上报 0 项.*等待开始 1 项/);
    await click(select('[aria-label="上一周"]'));
    await until(() => evaluate('!!' + dateButton(today)), 'Previous week did not load');
    const previousDay = RoundStore.addDays(today, -1);
    await click(dateButton(previousDay));
    await until(() => evaluate('document.querySelector("#app").textContent.includes("本周科室任务") && !!'
      + select('[data-action=task-report]')), 'A different date in the same week should open the current bedside task');
    await click(select('[data-action=day-status][data-value=unfinished]'));
    await until(() => evaluate('document.querySelector("#app").textContent.includes("本周没有逾期未完成的计划任务") && !'
      + select('[data-action=task-report]')), 'A report still within the deadline should not be listed as overdue');
    await click(select('[data-action=day-status][data-value=pending]'));
    await until(() => evaluate('!!' + select('[data-action=task-report]')), 'A report still within the deadline must appear under pending');
    await click(select('[data-action=day-back]'));
    await until(() => evaluate('!!' + dateButton(today)), 'Bedside week did not reopen');
    await click(dateButton(today));
    await until(() => evaluate('!!document.querySelector("[data-action=task-report]")'), 'Bedside day report link missing');
    await click(select('[data-action=task-report]'));
    await until(() => evaluate('!!document.querySelector("#ward-report-form")'), 'Bedside form missing');
    await fill('#ward-report-form', { date: previousDay, teacherId, topic: '跨日床头带教验收' });
    await submit('#ward-report-form');
    await until(() => evaluate('!!document.querySelector("#memo-form")'), 'Bedside record was not saved');
    await click(backButton);
    await until(() => evaluate('document.querySelector("#app").textContent.includes("本周其他日期的完成记录")'), 'Bedside plan date should show completion from another date');
    assert.match(await evaluate('document.querySelector("#app").textContent'), /跨日床头带教验收/);
    assert.equal((await hashParams()).calendar, 'week');
    await screenshot('staff-bedside-cross-date');
    checks.push('Bedside calendar periods match counts, separate pending from overdue, and show the task from any day in its week');

    const filteredActivityId = state.activityTypes.find(type => type.active !== false).id;
    await route('other?date=' + today + '&deptId=medicine&activityTypeId=' + encodeURIComponent(filteredActivityId));
    await until(() => evaluate('!!' + dateButton(today)), 'Activity calendar missing');
    await click(dateButton(today));
    await until(() => evaluate('!!document.querySelector("[data-action=day-report]")'), 'Activity day view missing');
    await click(select('[data-action=day-report]'));
    await until(() => evaluate('!!document.querySelector("#ward-report-form")'), 'Activity report form missing');
    assert.equal(await evaluate(select('#ward-report-form [name=activityTypeId]') + '.value'), filteredActivityId);
    await fill('#ward-report-form', { teacherId, topic: '从筛选后的日期新建活动', participants: '验收人员' });
    await submit('#ward-report-form');
    await until(() => evaluate('!!document.querySelector("#memo-form")'), 'Activity record was not saved');
    await click(select('[data-edit]'));
    await until(() => evaluate('!!document.querySelector("#record-edit-form")'), 'Activity edit form missing');
    await click(backButton);
    await until(() => evaluate('!!document.querySelector("#memo-form")'), 'Activity record did not reload from editing');
    await click(backButton);
    await until(() => evaluate('!!document.querySelector("[data-action=day-report]")'), 'Activity did not reopen the same day');
    assert.deepEqual(await hashParams(), { date: today, day: '1', deptId: 'medicine', activityTypeId: filteredActivityId });
    assert.match(await evaluate('document.querySelector("#app").textContent'), /从筛选后的日期新建活动/);
    await click(select('[data-action=day-back]'));
    const rangeSelector = 'form[data-form=history-range]';
    await until(() => evaluate('!!' + select(rangeSelector)), 'Activity custom range form missing');
    await click(select('.calendar-range summary'));
    await fill(rangeSelector, { from: '2025-02-01' });
    assert.equal((await hashParams()).from, undefined);
    await submit(rangeSelector);
    assert.match(await evaluate(select(rangeSelector + ' [role=alert]') + '.textContent'), /366/);
    await fill(rangeSelector, { to: '2025-02-28' });
    await submit(rangeSelector);
    await until(() => evaluate('!!' + dateButton('2025-02-01')), 'Historical range did not apply after setting both dates');
    const range = await hashParams();
    assert.equal(range.from, '2025-02-01');
    assert.equal(range.to, '2025-02-28');
    assert.equal(range.activityTypeId, filteredActivityId);
    checks.push('Activity filter carries into submission and back through editing; custom dates apply together');

    await click(select('#logout-button'));
    await login('admin');
    for (const rule of [
      { type: 'bedside', deptId: 'surgery', weekday: 1, startDate: '2026-11-02' },
      { type: 'teaching', deptId: 'pediatrics', weekday: 2, startDate: previousDay }
    ]) {
      const save = await evaluate('fetch("/api/rules",{method:"POST",headers:{"Content-Type":"application/json"},body:'
        + JSON.stringify(JSON.stringify(rule)) + '}).then(response=>response.status)');
      assert.equal(save, 200);
    }
    await route('bedside?date=2026-11-02&day=1&status=unfinished');
    await until(() => evaluate('document.querySelector(".task-list-row")?.textContent.includes("逾期未完成")'), 'Overdue bedside fixture missing');
    assert.equal(await evaluate('!!' + select('[data-form=late]')), false);
    await route('statistics?type=bedside&deptId=surgery&from=2026-11-02&to=2026-11-08');
    await until(() => evaluate('document.querySelector(".stats-task-overview h2")?.textContent === "本期任务进度"'), 'Bedside task progress did not load');
    assert.deepEqual(await evaluate('Array.from(document.querySelectorAll(".stats-overview .flow-metric strong"), value=>value.textContent)'), ['1', '0', '0', '1']);
    assert.equal(await evaluate('document.querySelector(".stats-overview .stats-lead strong").textContent'), '0 / 1');
    assert.equal(await evaluate('document.querySelectorAll(".stats-departments thead [data-sort$=Rate]").length'), 1);
    await mobile('Bedside task statistics');
    await route('teaching?date=' + today + '&deptId=pediatrics');
    await until(() => evaluate('!!' + select('.calendar-grid .status-dot.grace')), 'Grace-period status dot missing');
    const legend = await evaluate(select('.calendar-legend') + '.textContent');
    assert.match(legend, /待补报/);
    assert.match(legend, /补报完成/);
    assert.equal(await evaluate('document.querySelectorAll(".kpi-grid .kpi").length'), 5);
    assert.notEqual(await evaluate('getComputedStyle(' + select('.calendar-legend .status-dot.grace') + ').backgroundColor'),
      await evaluate('getComputedStyle(' + select('.calendar-legend .status-dot.late') + ').backgroundColor'));
    checks.push('Late grants are teaching-only; teaching calendar distinguishes grace, late, and five KPI cards');

    const latePediatrics = await evaluate(`(async () => {
      const state = await fetch('/api/state').then(response => response.json());
      const task = state.tasks.find(item => item.type === 'teaching' && item.deptId === 'pediatrics' && item.date === ${JSON.stringify(previousDay)});
      const teacher = state.teachers.find(item => item.deptId === task.deptId && item.active !== false);
      const response = await fetch('/api/records', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'teaching', taskId: task.id, date: task.date, teacherId: teacher.id, topic: '补报完成率验收' }) });
      return { status: response.status, payload: await response.json() };
    })()`);
    assert.equal(latePediatrics.status, 200, JSON.stringify(latePediatrics.payload));
    assert.equal(latePediatrics.payload.completion, 'late');
    await route('statistics?type=teaching&deptId=pediatrics&from=' + previousDay + '&to=' + previousDay);
    await until(() => evaluate('document.querySelector(".stats-overview .stats-completion-breakdown")?.textContent === "正常 0 · 补报 1"'),
      'A late report should count as a completed task and show the completion breakdown');
    assert.equal(await evaluate('document.querySelector(".stats-overview .stats-lead strong").textContent'), '1 / 1');
    assert.equal(await evaluate('document.querySelector(".stats-departments tbody .stats-completion-breakdown").textContent'), '正常 0 · 补报 1');
    await mobile('Late submission statistics');
    checks.push('Late submission counts in teaching completion and is visible in the overview and department ranking');

    await route('settings?section=schedule');
    await until(() => evaluate('!!' + select(arrangementsList)), 'Task arrangements did not open');
    await openTaskComposer();
    await fill(taskForm, { mode: 'period', type: 'other', activityTypeId: activityType.id, frequency: 'weekly', startDate: today });
    await click(select(taskForm + ' [name=deptIds][value=medicine]'));
    await submit(taskForm);
    const recurringRule = await until(() => evaluate('fetch("/api/state").then(r=>r.json()).then(s=>s.rules.find(rule=>rule.deptId==="medicine"&&rule.activityTypeId==='
      + JSON.stringify(activityType.id) + '))'), 'Weekly arrangement did not save from the unified composer');
    await until(() => evaluate(select(arrangementRow(recurringRule.id)) + '?.textContent.includes("每周")'), 'Weekly rule did not appear in task arrangements');
    await openTaskComposer();
    await fill(taskForm, { mode: 'goal', type: 'other', deptId: 'medicine', activityTypeId: activityType.id, from, to, target: 2 });
    await submit(taskForm);
    const savedGoal = await until(() => evaluate('fetch("/api/state").then(r=>r.json()).then(s=>s.activityPlans.find(plan=>plan.deptId==="medicine"&&plan.activityTypeId==='
      + JSON.stringify(activityType.id) + '&&plan.target===2))'), 'Count goal did not save from the unified composer');
    await until(() => evaluate(select(arrangementRow(savedGoal.id)) + '?.textContent.includes("按次数")'), 'Count goal did not appear in task arrangements');
    assert.ok(await evaluate('!!' + select(arrangementRow(recurringRule.id))), 'The goal should coexist with the weekly arrangement for the same activity');
    await click(select(arrangementRow(savedGoal.id) + ' [data-action=arrangement-goal]'));
    await until(() => evaluate(select(taskForm + ' [name=target]') + '?.value === "2"'), 'Goal editing did not reopen the exact saved goal');
    await route('settings?section=schedule');
    await openTaskComposer();
    await fill(taskForm, { mode: 'once' });
    const taskTitle = '内科病例讨论 · 临时任务验收';
    await fill(taskForm, { deptId: 'medicine', activityTypeId: activityType.id, date: today,
      title: taskTitle, note: '本科室有权限的人员代报。' });
    await submit(taskForm);
    await until(() => evaluate(select(arrangementsList) + '?.textContent.includes(' + JSON.stringify(taskTitle) + ')'), 'Temporary task did not appear after publishing');
    const temporaryTask = await evaluate('fetch("/api/state").then(r=>r.json()).then(s=>s.tasks.find(t=>t.title===' + JSON.stringify(taskTitle) + '))');
    assert.equal(temporaryTask.source, 'temporary');
    assert.ok(await evaluate('!!' + select(arrangementRow(savedRule.id))));
    const repeatFilter = select('[data-arrangement-filter=arrangementRepeat]');
    assert.deepEqual(await evaluate('Array.from(' + repeatFilter + '.options, option => option.text)'),
      ['全部规则', '按周期', '按次数', '单次派发']);
    await evaluate('(() => { const filter = ' + repeatFilter + '; filter.value = "once"; filter.dispatchEvent(new Event("change",{bubbles:true})); })()');
    const singleRow = select(arrangementRow(temporaryTask.id));
    await until(() => evaluate('!!' + singleRow + ' && !' + select(arrangementRow(savedRule.id))), 'Single-occurrence filter did not isolate the new task');
    await click(select(arrangementRow(temporaryTask.id) + ' [data-action=single-edit]'));
    await until(() => evaluate(select(taskForm + ' [name=title]') + '?.value === ' + JSON.stringify(taskTitle)), 'Editing a single arrangement did not preserve its title');
    const taskNote = '本科室有权限的人员可代报。';
    await fill(taskForm, { note: taskNote });
    await submit(taskForm);
    await until(() => evaluate(singleRow + '?.textContent.includes(' + JSON.stringify(taskNote) + ')'), 'Edited task did not return to the filtered list');
    assert.equal(await evaluate(repeatFilter + '.value'), 'once');
    await route('settings?section=temporary');
    await until(() => evaluate('!!' + singleRow + ' && ' + repeatFilter + '?.value === "once"'), 'Legacy single-occurrence link did not open the unified list');
    await mobile('Task arrangements');
    await click(select('#logout-button'));
    await login('teacher1');
    const notice = '.notice-list [data-value="' + temporaryTask.id + '"]';
    await until(() => evaluate('!!' + select(notice)), 'Department did not see temporary task on its workbench');
    await click(select(notice));
    await until(() => evaluate('!!' + select('[data-action=task-report][data-value="' + temporaryTask.id + '"]')), 'Temporary task did not surface in calendar day');
    await click(select('[data-action=task-report][data-value="' + temporaryTask.id + '"]'));
    await until(() => evaluate('!!' + select('#ward-report-form')), 'Temporary report form missing');
    assert.equal(await evaluate(select('#ward-report-form [name=topic]') + '.value'), taskTitle);
    assert.equal(await evaluate(select('#ward-report-form [name=date]') + '.readOnly'), true);
    const alternateTeacherId = await evaluate('Array.from(document.querySelector("#ward-report-form [name=teacherId]").options).find(option=>option.value&&option.textContent!=="李老师").value');
    const recurringTask = await evaluate('fetch("/api/state").then(r=>r.json()).then(s=>s.tasks.find(task=>task.ruleId==='
      + JSON.stringify(recurringRule.id) + '&&task.date===' + JSON.stringify(today) + '))');
    assert.equal(recurringTask.source, 'recurring');
    await route('report?type=other&date=' + today + '&activityTypeId=' + encodeURIComponent(activityType.id));
    await until(() => evaluate(select('#ward-report-form [name=date]') + '?.readOnly === false'), 'Independent activity report did not open');
    await fill('#ward-report-form', { teacherId: alternateTeacherId, participants: '内科带教小组', topic: '从新建上报完成病例讨论' });
    assert.equal(await evaluate('!!document.querySelector("#ward-report-form [name=transcript]")'), false, 'Report form should not ask for memo');
    await submit('#ward-report-form');
    const taskDialog = '.report-task-dialog[open]';
    await until(() => evaluate('!!' + select(taskDialog)), 'Matching tasks should be offered when submitting the completed form');
    assert.deepEqual(await evaluate('Array.from(document.querySelectorAll(' + JSON.stringify(taskDialog + ' [name=taskId]')
      + '), control => control.value).sort()'), [recurringTask.id, temporaryTask.id].sort());
    await mobile('Pending task selection');
    await click(select(taskDialog + ' [name=taskId][value="' + temporaryTask.id + '"]'));
    await loseSavedReportResponse();
    await click(select(taskDialog + ' [value=link]'));
    await until(() => evaluate('document.querySelector("#ward-report-error")?.textContent.includes("保存结果超时")'
      + ' && document.querySelector("#ward-report-form button[type=submit]").textContent === "重试保存"'), 'Linked submission should offer retry when the response is lost');
    await submit('#ward-report-form');
    await until(() => evaluate('!!' + select('#memo-form')), 'Temporary report did not save');
    const temporaryRecord = await evaluate('fetch("/api/state").then(r=>r.json()).then(s=>s.records.find(r=>r.taskId===' + JSON.stringify(temporaryTask.id) + '))');
    assert.equal(temporaryRecord.userId, 'teacher1');
    assert.equal(temporaryRecord.teacherId, alternateTeacherId);
    assert.equal(temporaryRecord.activityTypeId, activityType.id);
    assert.equal(temporaryRecord.date, today);
    assert.equal(temporaryRecord.topic, '从新建上报完成病例讨论');
    assert.equal(temporaryRecord.memo ?? null, null);
    // 纪要改到记录详情补录：原文 → 整理草稿 → 确认纪要
    await evaluate('(() => { const form = document.querySelector("#memo-form");'
      + 'form.elements.transcript.value = "验收讨论内容";'
      + 'form.querySelector("[data-draft]").click(); })()');
    await until(() => evaluate('document.querySelector("#memo-form [name=text]").value.trim().length > 0'), 'Detail page did not draft memo');
    await evaluate('document.querySelector("#memo-form button[value=confirmed]").click()');
    await until(() => evaluate('fetch("/api/state").then(r=>r.json()).then(s=>s.records.find(r=>r.taskId==='
      + JSON.stringify(temporaryTask.id) + ')?.memo?.status === "confirmed")'), 'Memo was not confirmed from record detail');
    assert.equal(await evaluate('fetch("/api/state").then(r=>r.json()).then(s=>s.records.find(r=>r.taskId==='
      + JSON.stringify(temporaryTask.id) + ').memo.transcript)'), '验收讨论内容');
    await mobile('Temporary task report detail');
    await click(select('#logout-button'));
    await login('admin');
    await route('statistics?type=other&from=' + from + '&to=' + to + '&deptId=medicine&activityTypeId=' + encodeURIComponent(activityType.id));
    await until(() => evaluate('!!' + select('[data-temporary-statistics]')), 'Temporary task statistics missing');
    assert.equal(await evaluate(select('.stats-lead strong') + '.textContent'), '1 / 2');
    const recurringProgress = select('[data-recurring-progress] strong');
    assert.equal(await evaluate(recurringProgress + '.textContent'), '0 / 2', 'A single report can count toward the goal without completing a weekly task');
    assert.equal(await evaluate(select('[data-temporary-statistics] .card-head strong') + '.textContent'), '1 / 1');
    await mobile('Combined weekly, count and single-task statistics');
    checks.push('Admin publishes a department task, another staff member reports, and both task and goal progress advance');

    await click(select('#logout-button'));
    await login('teacher1');
    await until(() => evaluate('!!' + select('.notice-list [data-value="' + recurringTask.id + '"]')), 'Department did not see its weekly activity');
    await click(select('.notice-list [data-value="' + recurringTask.id + '"]'));
    const recurringReport = select('[data-action=task-report][data-value="' + recurringTask.id + '"]');
    await until(() => evaluate('!!' + recurringReport), 'Weekly activity was missing from the day page');
    await click(recurringReport);
    await until(() => evaluate('!!' + select('#ward-report-form')), 'Weekly activity report form missing');
    await fill('#ward-report-form', { teacherId: alternateTeacherId, participants: '内科带教小组' });
    await submit('#ward-report-form');
    await until(() => evaluate('!!' + select('#memo-form')), 'Weekly activity report did not save');
    await click(select('#logout-button'));
    await login('admin');
    await route('statistics?type=other&from=' + from + '&to=' + to + '&deptId=medicine&activityTypeId=' + encodeURIComponent(activityType.id));
    await until(() => evaluate(recurringProgress + '?.textContent === "1 / 2"'), 'Weekly reporting did not update the recurring numerator');
    assert.equal(await evaluate(select('.stats-lead strong') + '.textContent'), '2 / 2');
    assert.equal(await evaluate(select('[data-temporary-statistics] .card-head strong') + '.textContent'), '1 / 1');
    await click(select('.stats-departments [data-sort=fullRate]'));
    await until(() => evaluate(select('.stats-export') + '?.href.includes("sort=fullRate")'), 'Excel export did not follow cycle progress sorting');
    checks.push('One activity can use weekly arrangements and count goals together, with cycle, count and single-task progress displayed independently');

    await route('non-teaching');
    await until(() => evaluate('!!' + select('.calendar-primary .btn')), 'Admin cannot see the non-teaching entry');
    await click(select('.calendar-primary .btn'));
    await until(() => evaluate('!!' + select('#ward-report-form [name=deptId]')), 'Admin report form has no department selector');
    assert.ok(await evaluate('document.querySelector("#ward-report-form [name=deptId]").options.length >= 2'), 'Admin form should list departments');
    assert.equal(await evaluate('document.querySelector("#ward-report-form [name=teacherId]").tagName'), 'SELECT');
    await mobile('Admin delegated report form');
    await click(select('.report-heading [data-back]'));
    checks.push('Admin can open the non-teaching report form and pick a department');

    await route('settings?section=schedule');
    await openTaskComposer();
    await fill(taskForm, { mode: 'period', type: 'non-teaching', startDate: today });
    assert.equal(await taskFormIncludes('activityTypeId'), false);
    await click(select(taskForm + ' [name=deptIds][value="' + department.id + '"]'));
    await submit(taskForm);
    const nonTeachingTask = await until(() => evaluate('fetch("/api/state").then(r=>r.json()).then(s=>s.tasks.find(task=>task.type==="non-teaching"&&task.deptId==='
      + JSON.stringify(department.id) + '&&task.date===' + JSON.stringify(today) + '))'), 'Non-teaching rule did not generate its first task');
    await openTaskComposer();
    await fill(taskForm, { mode: 'goal', type: 'non-teaching', deptId: department.id, from, to, target: 3 });
    await submit(taskForm);
    await until(() => evaluate(select(arrangementsList) + '?.textContent.includes("目标 3 次")'
      + ' && !!document.querySelector("[data-action=create-task]")'), 'Non-teaching goal did not save');
    const nonTeachingTeacher = await evaluate('fetch("/api/state").then(r=>r.json()).then(s=>s.teachers.find(teacher=>teacher.deptId==='
      + JSON.stringify(department.id) + ').id)');
    const nonTeachingDay = 'non-teaching?day=1&date=' + today + '&deptId=' + encodeURIComponent(department.id);
    await route(nonTeachingDay);
    const directReport = select('.calendar-primary [data-action=day-report]');
    const plannedReport = select('[data-action=task-report][data-value="' + nonTeachingTask.id + '"]');
    await until(() => evaluate('!!' + directReport + ' && !!' + plannedReport), 'Non-teaching calendar should offer both direct and planned reporting');
    await click(directReport);
    await until(() => evaluate('!!' + select('#ward-report-form [name=deptId]')), 'Admin direct report form was missing');
    await fill('#ward-report-form', { deptId: department.id, teacherId: nonTeachingTeacher, topic: '直接查房验收' });
    await submit('#ward-report-form');
    await until(() => evaluate('!!' + select(taskDialog)), 'Direct non-teaching report should offer its matching task');
    await click(select(taskDialog + ' [value=""]'));
    await until(() => evaluate('!' + select(taskDialog) + ' && !document.querySelector("#ward-report-form button[type=submit]").disabled'),
      'Returning from task selection should reopen the form');
    assert.equal(await evaluate(select('#ward-report-form [name=topic]') + '.value'), '直接查房验收');
    await submit('#ward-report-form');
    await until(() => evaluate('!!' + select(taskDialog)), 'Task selection did not reopen');
    await click(select(taskDialog + ' [value=standalone]'));
    await until(() => evaluate('!!' + select('#memo-form')), 'Direct report did not save');
    await route(nonTeachingDay);
    await until(() => evaluate('!!' + plannedReport), 'Direct report should leave the periodic task pending');
    await click(plannedReport);
    await until(() => evaluate(select('#ward-report-form [name=date]') + '?.readOnly === true'), 'Planned report should lock the activity date');
    assert.match(await evaluate(select('#ward-media') + '.textContent'), /图片／视频／音频（选传）/);
    await fill('#ward-report-form', { teacherId: nonTeachingTeacher, topic: '周期查房验收' });
    await submit('#ward-report-form');
    await until(() => evaluate('!!' + select('#memo-form')), 'Planned report did not save');
    const savedAttachmentCount = await evaluate('fetch("/api/state").then(r=>r.json()).then(s=>s.records.find(record=>record.taskId==='
      + JSON.stringify(nonTeachingTask.id) + ').attachments.length)');
    assert.equal(savedAttachmentCount, 0);
    await route('statistics?type=non-teaching&from=' + from + '&to=' + to + '&deptId=' + encodeURIComponent(department.id));
    await until(() => evaluate(recurringProgress + '?.textContent === "1 / 2"'), 'Non-teaching recurring progress should include only the task report');
    assert.equal(await evaluate(select('.stats-lead strong') + '.textContent'), '2 / 3');
    await mobile('Non-teaching cycle and counts');
    checks.push('Non-teaching supports direct reporting, weekly tasks and count goals in the same department');

    const duplicateDialog = '.report-duplicate-dialog[open]';
    const originalDirect = await evaluate('fetch("/api/records?type=non-teaching").then(r=>r.json()).then(result=>result.records.find(row=>row.topic==="直接查房验收"))');
    await route(nonTeachingDay);
    await click(directReport);
    await until(() => evaluate('!!' + select('#ward-report-form')), 'Duplicate report form missing');
    await fill('#ward-report-form', { deptId: department.id, teacherId: nonTeachingTeacher,
      topic: '直接查房验收', notes: '补充现场说明' });
    await submit('#ward-report-form');
    await until(() => evaluate('!!document.querySelector(".report-task-dialog[open]")'), 'Duplicate choice missing');
    if (await evaluate('!!document.querySelector(".report-task-dialog[open]:not(.report-duplicate-dialog)")')) {
      await click(select('.report-task-dialog[open]:not(.report-duplicate-dialog) [value=standalone]'));
    }
    await until(() => evaluate('!!' + select(duplicateDialog)), 'Same-event warning missing');
    await mobile('Duplicate report choice');
    await click(select(duplicateDialog + ' [value=merge]'));
    await until(() => evaluate('!!' + select('#memo-form')), 'Merged record detail missing');
    const mergedDirect = await evaluate('fetch("/api/records?type=non-teaching").then(r=>r.json()).then(result=>result.records.filter(row=>row.topic==="直接查房验收"))');
    assert.equal(mergedDirect.length, 1);
    assert.equal(mergedDirect[0].id, originalDirect.id);
    assert.equal(mergedDirect[0].notes, '补充现场说明');
    checks.push('Same-event submission merges into original record without increasing the activity count');

    await route(nonTeachingDay);
    await click(directReport);
    await until(() => evaluate('!!' + select('#ward-report-form')), 'Separate report form missing');
    await fill('#ward-report-form', { deptId: department.id, teacherId: nonTeachingTeacher, topic: '直接查房验收' });
    await submit('#ward-report-form');
    await until(() => evaluate('!!document.querySelector(".report-task-dialog[open]")'), 'Separate activity prompt missing');
    if (await evaluate('!!document.querySelector(".report-task-dialog[open]:not(.report-duplicate-dialog)")')) {
      await click(select('.report-task-dialog[open]:not(.report-duplicate-dialog) [value=standalone]'));
    }
    await until(() => evaluate('!!' + select(duplicateDialog)), 'Separate activity prompt missing');
    await fill('.report-duplicate-dialog form', { reason: '同日另一场，参与人员不同' });
    await click(select(duplicateDialog + ' [value=distinct]'));
    await until(() => evaluate('!!' + select('#memo-form')), 'Separate activity did not save');
    const separateDirect = await evaluate('fetch("/api/records?type=non-teaching").then(r=>r.json()).then(result=>result.records.filter(row=>row.topic==="直接查房验收"))');
    assert.equal(separateDirect.length, 2);
    assert.ok(separateDirect.some(row => row.distinctReason === '同日另一场，参与人员不同'));
    checks.push('A separately confirmed activity saves its reason and counts as a second record');

    for (const event of connection.events) {
      if (event.method === 'Runtime.exceptionThrown') consoleErrors.push(event.params.exceptionDetails.exception?.description || event.params.exceptionDetails.text);
      if (event.method === 'Runtime.consoleAPICalled' && event.params.type === 'error') {
        consoleErrors.push(event.params.args.map(argument => argument.value || argument.description || '').join(' '));
      }
      if (event.method === 'Log.entryAdded' && event.params.entry.level === 'error'
          && !event.params.entry.url?.endsWith('/favicon.ico')) {
        const entry = event.params.entry;
        const expected = entry.source === 'network' && expectedHttpFailures.some(failure => failure.url === entry.url
          && entry.text.includes(String(failure.status)));
        if (!expected) consoleErrors.push(entry.text);
      }
    }
    assert.deepEqual(consoleErrors, [], 'Browser console reported application errors');
    fs.writeFileSync(path.join(output, 'browser-smoke-report.json'), JSON.stringify({ passed: true, checks, consoleErrors, expectedHttpFailures,
      viewport: { width: 390, height: 844 }, clock: clock().toISOString() }, null, 2));
    console.log('Browser smoke passed: ' + checks.length + ' checks; screenshots in ' + output);
  } catch (error) {
    if (connection && sessionId) {
      try { await screenshot('failure-' + currentScreenshot); } catch {}
    }
    fs.writeFileSync(path.join(output, 'browser-smoke-report.json'), JSON.stringify({ passed: false, checks, message: error.message, consoleErrors }, null, 2));
    throw error;
  } finally {
    if (connection) {
      try { await connection.send('Browser.close'); } catch {}
      connection.close();
    }
    if (browser && browser.exitCode === null) {
      await Promise.race([new Promise(resolve => browser.once('exit', resolve)), pause(3000)]);
      if (browser.exitCode === null) browser.kill();
    }
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    const resolved = fs.realpathSync(directory);
    assert.equal(path.dirname(resolved), temporary);
    assert.ok(path.basename(resolved).startsWith('ward-browser-qa-'));
    try { fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
    catch (error) { console.error('Temporary browser profile cleanup failed: ' + error.code); }
  }
}

if (require.main === module && !process.env.NODE_TEST_CONTEXT) {
  run().catch(error => { console.error(error.message); process.exitCode = 1; });
}

module.exports = { run };
