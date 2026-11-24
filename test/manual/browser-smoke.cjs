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
    const address = await until(() => {
      if (browser.exitCode !== null) throw new Error('Isolated browser exited with code ' + browser.exitCode);
      if (!fs.existsSync(activePort)) return false;
      const lines = fs.readFileSync(activePort, 'utf8').trim().split(/\r?\n/);
      return 'ws://127.0.0.1:' + lines[0] + lines[1];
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
    await until(() => evaluate('document.querySelectorAll(".settings-tabs button").length === 5 && !!document.querySelector("[data-admin-section=departments]:not([hidden])")'), 'Settings tabs or department panel missing');
    checks.push('Five settings tabs with departments open by default');
    await mobile('Admin settings');
    await click('document.querySelector("[data-action=settings-tab][data-value=system]")');
    await until(() => evaluate('!!document.querySelector("[data-settings-panel=accounts] form[data-form=user]")'), 'System accounts panel did not open');
    await click('document.querySelector("[data-action=settings-panel][data-value=reminders]")');
    await until(() => evaluate('!!document.querySelector("[data-reminder-extension] form")'), 'System reminder panel did not open');

    const scheduler = await evaluate('fetch("/api/state").then(response=>response.json()).then(state=>state.reminderScheduler)');
    assert.equal(scheduler.enabled, true);
    assert.ok(Number.isFinite(Date.parse(scheduler.lastCheckedAt)), 'Startup automatic check must finish');
    const reminderSelector = '[data-reminder-extension] form';
    await fill(reminderSelector, { type: 'teaching', deptId: 'medicine', at: '00:01', offsetDays: 0, enabled: true });
    await submit(reminderSelector);
    await until(() => evaluate('fetch("/api/state").then(response=>response.json()).then(state=>'
      + 'state.notificationJobs.some(job=>job.type==="teaching"&&job.deptId==="medicine"&&job.status==="pending"))'),
    'Automatic check did not generate an unsent reminder');
    await route('settings?section=system&panel=reminders&qa=automatic-reminders');
    await until(() => evaluate('document.querySelector("[data-reminder-extension]")?.textContent.includes("待接入钉钉")'),
      'Reminder queue status missing');
    const reminderText = await evaluate('document.querySelector("[data-reminder-extension]").textContent');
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
    await submit('form[data-form="user"]');
    await until(() => evaluate('fetch("/api/state").then(r=>r.json()).then(s=>s.teachers.some(t=>t.name==="验收测试教师"))'),
      'Teacher was not derived from account');
    await route('settings?section=teachers');
    await until(() => evaluate('document.querySelector("[data-admin-section=teachers]:not([hidden])")?.textContent.includes("验收测试教师")'),
      'Derived teacher not rendered in catalog');
    checks.push('Saved 验收测试教师 (derived from account)');
    await saveCatalog('activity', 'activityTypes', { name: '验收测试活动' }, '验收测试活动');
    state = await evaluate('fetch("/api/state").then(response=>response.json())');
    const activityType = state.activityTypes.find(item => item.name === '验收测试活动');
    const today = RoundStore.today(clock());
    const from = today.slice(0, 7) + '-01';
    const to = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0)).toISOString().slice(0, 10);
    await saveCatalog('goals', 'activityPlans', { deptId: department.id, activityTypeId: activityType.id, from, to, target: 3 }, '目标 3 次');
    await evaluate('document.querySelectorAll(".admin-section").forEach(section=>section.open=true)');
    await mobile('Expanded admin settings');
    currentScreenshot = 'admin-settings';
    await screenshot(currentScreenshot);
    await evaluate('document.querySelector(".admin-extension").scrollIntoView({block:"start"})');
    await screenshot('admin-catalog');
    await click('document.querySelector("[data-action=settings-tab][data-value=schedule]")');
    const createTask = '[data-action=create-task]';
    const taskForm = 'form[data-form=teaching-task]';
    const taskFormValue = field => evaluate('document.querySelector(' + JSON.stringify(taskForm) + ').elements.namedItem(' + JSON.stringify(field) + ').value');
    const taskFormIncludes = field => evaluate('new FormData(document.querySelector(' + JSON.stringify(taskForm) + ')).has(' + JSON.stringify(field) + ')');
    const openTaskComposer = async () => {
      await until(() => evaluate('document.querySelectorAll(' + JSON.stringify(createTask) + ').length === 1'), 'Plan settings did not show exactly one task creation entry');
      await click('document.querySelector(' + JSON.stringify(createTask) + ')');
      await until(() => evaluate('!!document.querySelector(' + JSON.stringify(taskForm) + '):not([hidden])'.replace(':not([hidden])', '')),
        'Unified task composer did not open');
    };
    await until(() => evaluate('!!document.querySelector(".settings-period-card.teaching")'), 'Cycle settings did not open');
    assert.match(await evaluate('document.querySelector(".settings-period-card.teaching").textContent'), /每两周/);
    assert.match(await evaluate('document.querySelector(".settings-period-card.bedside").textContent'), /每周/);
    await openTaskComposer();
    await fill(taskForm, { type: 'bedside' });
    assert.equal(await taskFormValue('repeat'), 'weekly');
    assert.equal(await taskFormIncludes('title'), false);
    await fill(taskForm, { repeat: 'once' });
    assert.equal(await taskFormValue('type'), 'other');
    assert.equal(await taskFormIncludes('startDate'), false);
    assert.equal(await taskFormIncludes('title'), true);
    await fill(taskForm, { repeat: 'biweekly' });
    assert.equal(await taskFormValue('type'), 'teaching');
    assert.equal(await taskFormIncludes('startDate'), true);
    assert.equal(await taskFormIncludes('title'), false);
    checks.push('Unified task type and repeat settings stay synchronized and omit inactive fields');
    await click('Array.from(document.querySelectorAll(' + JSON.stringify(taskForm + ' [name=deptIds]') + ')).find(input=>input.value===' + JSON.stringify(department.id) + ')');
    const thursday = 'document.querySelector(' + JSON.stringify(taskForm + ' [name=weekdays][value="4"]') + ')';
    if (!await evaluate(thursday + '.checked')) await click(thursday);
    await fill(taskForm, { startDate: today });
    assert.match(await evaluate('document.querySelector(' + JSON.stringify(taskForm + ' [data-schedule-preview]') + ').textContent'), /11月19日/);
    await mobile('Cycle settings');
    await screenshot('admin-cycle-settings');
    await submit(taskForm);
    await until(() => evaluate('fetch("/api/state").then(r=>r.json()).then(s=>s.rules.some(rule=>rule.type==="teaching"&&rule.deptId===' + JSON.stringify(department.id) + '&&rule.weekday===4))'), 'Live cycle configuration did not save');
    await until(() => evaluate('!!document.querySelector(".settings-period-card.teaching") && !document.querySelector(' + JSON.stringify(taskForm) + ')'), 'Cycle settings did not reload after saving');
    await click('document.querySelector(\'[data-action=schedule-day][data-value="teaching/4"]\')');
    await until(() => evaluate('!!' + thursday + ' && ' + thursday + '.checked'), 'Weekday shortcut did not open the same composer with Thursday preselected');
    assert.equal(await taskFormValue('type'), 'teaching');
    assert.equal(await taskFormValue('repeat'), 'biweekly');
    checks.push('Unified composer previews and saves the real biweekly teaching schedule, and weekday shortcut prefills it');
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
    await until(() => evaluate('!!document.querySelector("[data-trend] canvas") || !!document.querySelector("[data-trend] svg")'), 'Trend visualization missing');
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
    checks.push('Activity plan metrics, trend and Excel export link');
    await click('document.querySelector("[data-stat-period=quarter]")');
    await until(() => evaluate('document.querySelector("[data-stat-period=quarter]")?.getAttribute("aria-pressed")==="true" && new URLSearchParams(location.hash.split("?")[1]).get("from")==="2026-10-01"'), 'Quarter preset did not apply');
    assert.equal(await evaluate('new URLSearchParams(location.hash.split("?")[1]).get("to")'), '2026-12-31');
    await click('document.querySelector("[data-stat-period=week]")');
    await until(() => evaluate('document.querySelector("[data-stat-period=week]")?.getAttribute("aria-pressed")==="true" && new URLSearchParams(location.hash.split("?")[1]).get("from")==="2026-11-16"'), 'Week preset did not apply');
    assert.equal(await evaluate('new URLSearchParams(location.hash.split("?")[1]).get("to")'), '2026-11-22');
    assert.ok(await evaluate('!!document.querySelector(".stats-overview") && !!document.querySelector(".stats-departments tfoot")'));
    checks.push('Statistics shortcuts use business week and quarter with lead and department totals');

    await click('document.querySelector("#logout-button")');
    await login('teacher1');
    await route('teaching');
    await until(() => evaluate('!!document.querySelector(".calendar-grid [data-action=date]")'), 'Teaching calendar missing');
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
    await evaluate(`(() => {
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
    await submit('#ward-report-form');
    await until(() => evaluate('document.querySelector("#ward-report-error")?.textContent.includes("保存结果超时") && !document.querySelector("#ward-report-form button[type=submit]").disabled'), 'Record response timeout did not restore the form');
    const committedRecord = await evaluate('fetch("/api/records?type=non-teaching").then(r=>r.json()).then(result=>result.records.find(row=>row.topic==="手机自动化验收非排班记录"))');
    assert.ok(committedRecord?.id && committedRecord.attachments.length === 1, 'The initial request saved its record and kept its attachment');
    await submit('#ward-report-form');
    await until(() => evaluate('!!document.querySelector("#memo-form")'), 'Saved record detail missing');
    assert.equal(await evaluate('new URLSearchParams(location.hash.split("?")[1]).get("id")'), committedRecord.id);
    const submittedRecords = await evaluate('fetch("/api/records?type=non-teaching").then(r=>r.json()).then(result=>result.records.filter(row=>row.topic==="手机自动化验收非排班记录"))');
    assert.equal(submittedRecords.length, 1);
    assert.deepEqual(submittedRecords[0].attachments, committedRecord.attachments);
    checks.push('Timed-out record response can be retried without losing the committed attachment or duplicating the record');
    assert.match(await evaluate('document.querySelector("#app").textContent'), /非教学日完成/);
    assert.ok(await evaluate('Array.from(document.querySelectorAll("a")).some(link=>/\\/api\\/records\\/.+\\/export/.test(link.getAttribute("href")||""))'));
    const recordExport = await evaluate('(async()=>{const link=Array.from(document.querySelectorAll("a")).find(item=>/\\/api\\/records\\/.+\\/export/.test(item.getAttribute("href")||""));'
      + 'const response=await fetch(link.href);return{status:response.status,text:await response.text()};})()');
    assert.equal(recordExport.status, 200);
    assert.ok(recordExport.text.includes('手机自动化验收非排班记录'));
    await mobile('Saved record detail');
    currentScreenshot = 'staff-record';
    await screenshot(currentScreenshot);
    checks.push('Existing non-teaching entry, genuine save, dedicated status and record export link');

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
    await click(select('[data-action=calendar-view][data-value=week]'));
    await until(() => evaluate('document.querySelectorAll(".calendar-grid.weekly [data-action=date]").length === 7'), 'Bedside week should have seven days');
    await click(select('[aria-label="下一周"]'));
    await until(() => evaluate('!!' + dateButton(RoundStore.addDays(today, 7))), 'Next week did not load');
    await click(select('[aria-label="上一周"]'));
    await until(() => evaluate('!!' + dateButton(today)), 'Previous week did not load');
    await click(dateButton(today));
    await until(() => evaluate('!!document.querySelector("[data-action=task-report]")'), 'Bedside day report link missing');
    await click(select('[data-action=task-report]'));
    await until(() => evaluate('!!document.querySelector("#ward-report-form")'), 'Bedside form missing');
    const previousDay = RoundStore.addDays(today, -1);
    await fill('#ward-report-form', { date: previousDay, teacherId, topic: '跨日床头带教验收' });
    await submit('#ward-report-form');
    await until(() => evaluate('!!document.querySelector("#memo-form")'), 'Bedside record was not saved');
    await click(backButton);
    await until(() => evaluate('document.querySelector("#app").textContent.includes("本周其他日期的完成记录")'), 'Bedside plan date should show completion from another date');
    assert.match(await evaluate('document.querySelector("#app").textContent'), /跨日床头带教验收/);
    assert.equal((await hashParams()).calendar, 'week');
    await screenshot('staff-bedside-cross-date');
    checks.push('Bedside week navigation and plan-day link to completion on another date');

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
    await route('bedside?date=2026-11-02&day=1');
    await until(() => evaluate('document.querySelector(".task-list-row")?.textContent.includes("逾期未完成")'), 'Overdue bedside fixture missing');
    assert.equal(await evaluate('!!' + select('[data-form=late]')), false);
    await route('teaching?date=' + today + '&deptId=pediatrics');
    await until(() => evaluate('!!' + select('.calendar-grid .status-dot.grace')), 'Grace-period status dot missing');
    const legend = await evaluate(select('.calendar-legend') + '.textContent');
    assert.match(legend, /待补报/);
    assert.match(legend, /补报完成/);
    assert.equal(await evaluate('document.querySelectorAll(".kpi-grid .kpi").length'), 5);
    assert.notEqual(await evaluate('getComputedStyle(' + select('.calendar-legend .status-dot.grace') + ').backgroundColor'),
      await evaluate('getComputedStyle(' + select('.calendar-legend .status-dot.late') + ').backgroundColor'));
    checks.push('Late grants are teaching-only; teaching calendar distinguishes grace, late, and five KPI cards');

    await saveCatalog('goals', 'activityPlans', { deptId: 'medicine', activityTypeId: activityType.id, from, to, target: 2 }, '目标 2 次');
    await route('settings?section=temporary');
    const temporaryPanel = '[data-admin-section=temporaryTasks]';
    await until(() => evaluate('!!' + select(temporaryPanel)), 'Temporary task management did not open');
    await openTaskComposer();
    await fill(taskForm, { type: 'other' });
    assert.equal(await taskFormValue('repeat'), 'once');
    const taskTitle = '内科病例讨论 · 临时任务验收';
    await fill(taskForm, { deptId: 'medicine', activityTypeId: activityType.id, date: today,
      title: taskTitle, note: '本科室有权限的人员代报。' });
    await submit(taskForm);
    await until(() => evaluate(select(temporaryPanel) + '?.textContent.includes(' + JSON.stringify(taskTitle) + ')'), 'Temporary task did not appear after publishing');
    const temporaryTask = await evaluate('fetch("/api/state").then(r=>r.json()).then(s=>s.tasks.find(t=>t.title===' + JSON.stringify(taskTitle) + '))');
    assert.equal(temporaryTask.source, 'temporary');
    await mobile('Temporary task management');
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
    await fill('#ward-report-form', { teacherId: alternateTeacherId, participants: '内科带教小组' });
    assert.equal(await evaluate('!!document.querySelector("#ward-report-form [name=transcript]")'), false, 'Report form should not ask for memo');
    await submit('#ward-report-form');
    await until(() => evaluate('!!' + select('#memo-form')), 'Temporary report did not save');
    const temporaryRecord = await evaluate('fetch("/api/state").then(r=>r.json()).then(s=>s.records.find(r=>r.taskId===' + JSON.stringify(temporaryTask.id) + '))');
    assert.equal(temporaryRecord.userId, 'teacher1');
    assert.equal(temporaryRecord.teacherId, alternateTeacherId);
    assert.equal(temporaryRecord.activityTypeId, activityType.id);
    assert.equal(temporaryRecord.date, today);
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
    assert.equal(await evaluate(select('[data-temporary-statistics] .card-head strong') + '.textContent'), '1 / 1');
    await mobile('Temporary task statistics');
    checks.push('Admin publishes a department task, another staff member reports, and both task and goal progress advance');

    await route('non-teaching');
    await until(() => evaluate('!!' + select('.calendar-primary .btn')), 'Admin cannot see the non-teaching entry');
    await click(select('.calendar-primary .btn'));
    await until(() => evaluate('!!' + select('#ward-report-form [name=deptId]')), 'Admin report form has no department selector');
    assert.ok(await evaluate('document.querySelector("#ward-report-form [name=deptId]").options.length >= 2'), 'Admin form should list departments');
    assert.equal(await evaluate('document.querySelector("#ward-report-form [name=teacherId]").tagName'), 'SELECT');
    await mobile('Admin delegated report form');
    await click(select('.report-heading [data-back]'));
    checks.push('Admin can open the non-teaching report form and pick a department');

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
