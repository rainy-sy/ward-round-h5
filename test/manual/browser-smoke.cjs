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
    server = await startServer({ port: 0, dataDirectory: path.join(directory, 'data'), passwords });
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
    await saveCatalog(1, { name: '验收测试教师', deptId: department.id }, '验收测试教师');
    await saveCatalog(2, { name: '验收测试活动' }, '验收测试活动');
    state = await evaluate('fetch("/api/state").then(response=>response.json())');
    const activityType = state.activityTypes.find(item => item.name === '验收测试活动');
    const today = RoundStore.today();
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
    checks.push('Teaching unscheduled entry, genuine save, dedicated status and record export link');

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
          && !event.params.entry.url?.endsWith('/favicon.ico')) consoleErrors.push(event.params.entry.text);
    }
    assert.deepEqual(consoleErrors, [], 'Browser console reported application errors');
    fs.writeFileSync(path.join(output, 'browser-smoke-report.json'), JSON.stringify({ passed: true, checks, consoleErrors, viewport: { width: 390, height: 844 } }, null, 2));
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
