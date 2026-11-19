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
    'staff-medicine': randomBytes(20).toString('base64url')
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
    await screenshot(currentScreenshot);
    await route('settings');
    await until(() => evaluate('document.querySelectorAll(".admin-section").length === 5 && !!document.querySelector("[data-backup-extension] button")'), 'New admin sections or backup missing');
    checks.push('Five admin sections and backup mounted');
    await mobile('Admin settings');

    const scheduler = await evaluate('fetch("/api/state").then(response=>response.json()).then(state=>state.reminderScheduler)');
    assert.equal(scheduler.enabled, true);
    assert.ok(Number.isFinite(Date.parse(scheduler.lastCheckedAt)), 'Startup automatic check must finish');
    const reminderSelector = '[data-reminder-extension] form';
    await fill(reminderSelector, { type: 'teaching', deptId: 'medicine', at: '00:01', offsetDays: 0, enabled: true });
    await submit(reminderSelector);
    await until(() => evaluate('fetch("/api/state").then(response=>response.json()).then(state=>'
      + 'state.notificationJobs.some(job=>job.type==="teaching"&&job.deptId==="medicine"&&job.status==="pending"))'),
    'Automatic check did not generate an unsent reminder');
    await route('settings?qa=automatic-reminders');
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

    async function saveCatalog(index, values, expected) {
      const selector = '.admin-section:nth-child(' + (index + 1) + ') .admin-form';
      await evaluate('document.querySelectorAll(".admin-section")[' + index + '].open=true');
      await fill(selector, values);
      await submit(selector);
      await until(() => evaluate('!!document.querySelector(".admin-section") && document.querySelector(".admin-extension").textContent.includes(' + JSON.stringify(expected) + ')'), 'Catalog save failed: ' + expected);
      checks.push('Saved ' + expected);
    }
    await saveCatalog(0, { name: '验收测试科室' }, '验收测试科室');
    let state = await evaluate('fetch("/api/state").then(response=>response.json())');
    const department = state.departments.find(item => item.name === '验收测试科室');
    assert.ok(department);
    // 教师名录已改为由账号派生（commit 2279933），不再有独立教师编辑表单。
    // 通过「账号管理」新增科室人员，断言教师名录自动出现该教师。
    await route('settings');
    const teacherPassword = randomBytes(20).toString('base64url');
    await fill('form[data-form="user"]', {
      username: 'qa.teacher', name: '验收测试教师', deptId: department.id,
      role: 'staff', active: 'true', password: teacherPassword
    });
    await submit('form[data-form="user"]');
    await until(() => evaluate('fetch("/api/state").then(r=>r.json()).then(s=>s.teachers.some(t=>t.name==="验收测试教师"))'),
      'Teacher was not derived from account');
    await route('settings');
    await until(() => evaluate('document.querySelector(".admin-extension").textContent.includes("验收测试教师")'),
      'Derived teacher not rendered in catalog');
    checks.push('Saved 验收测试教师 (derived from account)');
    await saveCatalog(2, { name: '验收测试活动' }, '验收测试活动');
    state = await evaluate('fetch("/api/state").then(response=>response.json())');
    const activityType = state.activityTypes.find(item => item.name === '验收测试活动');
    const today = RoundStore.today(clock());
    const from = today.slice(0, 7) + '-01';
    const to = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0)).toISOString().slice(0, 10);
    await saveCatalog(3, { deptId: department.id, activityTypeId: activityType.id, from, to, target: 3 }, '目标 3 次');
    await evaluate('document.querySelectorAll(".admin-section").forEach(section=>section.open=true)');
    await mobile('Expanded admin settings');
    currentScreenshot = 'admin-settings';
    await screenshot(currentScreenshot);
    await evaluate('document.querySelector(".admin-extension").scrollIntoView({block:"start"})');
    await screenshot('admin-catalog');
    await evaluate('document.querySelector("[data-backup-extension]").scrollIntoView({block:"start"})');
    await click('Array.from(document.querySelector("[data-backup-extension]").querySelectorAll("button")).find(button=>button.textContent==="创建备份")');
    await until(() => evaluate('!!document.querySelector("[data-backup-extension] a[href*=download]")'), 'Backup creation through admin page failed');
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

    await click('document.querySelector("#logout-button")');
    await login('staff-medicine');
    await route('teaching');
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
    await submit('#ward-report-form');
    await until(() => evaluate('!!document.querySelector("#memo-form")'), 'Saved record detail missing');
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
    const next = 'Array.from(document.querySelector("[data-record-list]").querySelectorAll("button")).find(button=>/下一页|加载更多/.test(button.textContent)&&!button.disabled)';
    await click(next);
    await until(() => evaluate('document.querySelector("[data-record-list] > [role=status]").textContent.includes("第 2 页")'), 'Second page did not load');
    await mobile('Paginated statistics');
    await evaluate('document.querySelector("[data-record-list]").scrollIntoView({block:"start"})');
    currentScreenshot = 'staff-pagination';
    await screenshot(currentScreenshot);
    checks.push('Server-backed statistics pagination loaded another page');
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
