'use strict';

// 生成给领导汇报用的连贯演示截图（操作前 -> 添加数据 -> 操作后）。
// 使用隔离的临时服务器与临时数据目录，不触碰正在运行的 8443 库。
// 运行：node scripts/capture-demo-screenshots.cjs
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { startServer } = require('../server');

const output = path.resolve(__dirname, '../output/汇报截图');
const candidates = [
  process.env.WARD_ROUND_TEST_BROWSER,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe'
].filter(Boolean);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

function connect(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const pending = new Map();
    let sequence = 0;
    socket.addEventListener('error', reject, { once: true });
    socket.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      if (!message.id) return;
      const request = pending.get(message.id);
      if (!request) return;
      pending.delete(message.id);
      clearTimeout(request.timer);
      if (message.error) request.reject(new Error(message.error.message));
      else request.resolve(message.result);
    });
    socket.addEventListener('open', () => resolve({
      send(method, params = {}, sessionId) {
        const id = ++sequence;
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => { pending.delete(id); reject(new Error('timeout: ' + method)); }, 20000);
          pending.set(id, { resolve, reject, timer });
          socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
        });
      },
      close() { socket.close(); }
    }), { once: true });
  });
}

async function until(work, label, timeout = 15000) {
  const end = Date.now() + timeout;
  let lastError;
  while (Date.now() < end) {
    try { const result = await work(); if (result) return result; } catch (error) { lastError = error; }
    await pause(80);
  }
  throw new Error(label + (lastError ? ' (' + lastError.message + ')' : ''));
}

function sampleImage() {
  // 生成一张正常尺寸的演示图片（带教教师水印需要足够尺寸）
  const { execFileSync } = require('node:child_process');
  const ffmpeg = process.env.WARD_ROUND_FFMPEG || 'D:/LenovoSoftstore/Install/EVluping/ffmpeg.exe';
  try {
    return execFileSync(ffmpeg, ['-f', 'lavfi', '-i', 'color=c=0x2E7D32:s=480x360:d=1',
      '-frames:v', '1', '-f', 'image2', '-c:v', 'mjpeg', 'pipe:1'], { stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    // 兜底：1x1 PNG
    return Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  }
}

async function run() {
  const executable = candidates.find(candidate => fs.existsSync(candidate));
  if (!executable) throw new Error('No Chrome/Edge executable found');
  const temp = fs.realpathSync(os.tmpdir());
  const directory = fs.mkdtempSync(path.join(temp, 'ward-demo-shots-'));
  const profile = path.join(directory, 'profile');
  fs.mkdirSync(profile);
  fs.mkdirSync(output, { recursive: true });

  const passwords = {
    admin: '123456',
    'staff-medicine': '123456',
    'staff-surgery': '123456',
    'staff-pediatrics': '123456'
  };
  // 固定"今天"，让月历、任务与统计画面稳定
  const today = '2026-11-18';
  const clock = () => new Date(today + 'T10:00:00+08:00');

  let server, browser, connection, sessionId;
  const command = (method, params) => connection.send(method, params, sessionId);
  const evaluate = async expression => {
    const result = await command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  const screenshot = async name => {
    const result = await command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false, fromSurface: true });
    fs.writeFileSync(path.join(output, name + '.png'), Buffer.from(result.data, 'base64'));
    console.log('  📷 ' + name);
  };
  const route = async hash => {
    await evaluate('location.hash = ' + JSON.stringify(hash));
    await until(() => evaluate('!document.querySelector(".session-loading") && !!document.querySelector("#app h1")'), 'route: ' + hash);
    await pause(200);
  };
  const login = async username => {
    // 先登出当前会话，再导航，确保出现登录表单
    try { await evaluate('document.querySelector("#logout-button")?.click()'); } catch {}
    await pause(200);
    await command('Page.navigate', { url: origin + '/' });
    await until(() => evaluate('!!document.querySelector(".signin-card form")'), 'login form');
    await evaluate(`(() => { const f=document.querySelector('.signin-card form');
      f.elements.namedItem('username').value=${JSON.stringify(username)};
      f.elements.namedItem('password').value='123456'; f.requestSubmit(); })()`);
    await until(() => evaluate('!!document.querySelector(".module-grid")'), 'login: ' + username);
    await pause(200);
  };

  let origin;
  try {
    server = await startServer({ port: 0, dataDirectory: path.join(directory, 'data'), passwords, clock, reminderIntervalMs: 100000 });
    origin = 'http://127.0.0.1:' + server.address().port;

    browser = spawn(executable, [
      '--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile,
      '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
      '--disable-component-update', '--disable-sync', '--metrics-recording-only', '--window-size=390,844', 'about:blank'
    ], { windowsHide: true, stdio: 'ignore' });
    const activePort = path.join(profile, 'DevToolsActivePort');
    const address = await until(() => {
      if (browser.exitCode !== null) throw new Error('browser exited ' + browser.exitCode);
      if (!fs.existsSync(activePort)) return false;
      const lines = fs.readFileSync(activePort, 'utf8').trim().split(/\r?\n/);
      return 'ws://127.0.0.1:' + lines[0] + lines[1];
    }, 'DevTools port', 20000);
    connection = await connect(address);
    const target = await connection.send('Target.createTarget', { url: 'about:blank' });
    sessionId = (await connection.send('Target.attachToTarget', { targetId: target.targetId, flatten: true })).sessionId;
    await Promise.all([
      command('Page.enable'), command('Runtime.enable'), command('Network.enable'),
      command('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })
    ]);

    console.log('== 阶段一：操作前（空库/待上报） ==');
    await login('admin');
    await screenshot('01-工作台-操作前');
    await route('teaching');
    await screenshot('02-教学查房月历-操作前');

    console.log('== 阶段二：添加数据（通过 API 造真实业务记录） ==');
    // 以 staff-medicine(李老师/内科) 身份造带附件的上报记录
    await login('staff-medicine');
    // 先拍一张上报表单（非空，展示字段结构）
    await route('report?type=non-teaching');
    await until(() => evaluate('!!document.querySelector("#ward-report-form")'), 'report form');
    await screenshot('03-上报表单');
    const seedResult = await evaluate(`(async () => {
      const state = await fetch('/api/state').then(r => r.json());
      const teachers = state.teachers.filter(t => t.deptId === 'medicine' && t.active !== false);
      const teacher = teachers[0];
      if (!teacher) return 'NO_TEACHER';
      // 用 /api/attachments 上传一张图片，拿到 attachment id
      const png = Uint8Array.from(atob('${sampleImage().toString('base64')}'), c => c.charCodeAt(0));
      async function uploadAttachment() {
        const up = await fetch('/api/attachments', { method: 'POST', headers: {
          'Content-Type': 'image/jpeg', 'X-Filename': 'ward-round-scene.jpg', 'X-Teacher-Id': teacher.id
        }, body: png });
        if (!up.ok) return [];
        const att = await up.json();
        return [{ id: att.id, name: '查房现场.jpg', type: 'image/jpeg', size: att.size }];
      }
      // 取真实的教学查房任务，绑定 taskId 才能通过校验并计入完成率
      const teachingTasks = state.tasks.filter(t => t.type === 'teaching' && t.deptId === 'medicine'
        && t.active !== false && !t.cancelledAt).sort((a, b) => a.date.localeCompare(b.date));
      const bedsideTasks = state.tasks.filter(t => t.type === 'bedside' && t.deptId === 'medicine'
        && t.active !== false && !t.cancelledAt).sort((a, b) => a.date.localeCompare(b.date));
      const records = [];
      if (teachingTasks[1]) records.push({ type: 'teaching', taskId: teachingTasks[1].id, date: teachingTasks[1].date,
        teacherId: teacher.id, topic: '高血压规范化管理教学查房', notes: '讨论血压控制目标与用药方案',
        attachments: await uploadAttachment(), requestId: 'demo-teaching-2' });
      if (teachingTasks[2]) records.push({ type: 'teaching', taskId: teachingTasks[2].id, date: teachingTasks[2].date,
        teacherId: teacher.id, topic: '冠心病介入治疗教学查房', notes: '围绕冠脉造影结果与治疗策略开展教学',
        attachments: await uploadAttachment(), requestId: 'demo-teaching-3' });
      if (bedsideTasks[0]) records.push({ type: 'bedside', taskId: bedsideTasks[0].id, date: bedsideTasks[0].date,
        teacherId: teacher.id, topic: '慢阻肺患者床头带教', notes: '示范呼吸康复指导要点',
        attachments: [], requestId: 'demo-bedside-1' });
      const out = [];
      for (const rec of records) {
        const res = await fetch('/api/records', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(rec) });
        out.push(res.status);
      }
      // 查询带附件的记录 id，用于展示详情和水印
      const listState = await fetch('/api/state').then(r => r.json());
      const withAttachment = listState.records.find(r => r.attachments && r.attachments.length);
      return JSON.stringify({ teacher: teacher.name, statuses: out,
        firstId: withAttachment ? withAttachment.id : (listState.records[0]?.id || ''),
        attachmentCount: withAttachment ? withAttachment.attachments.length : 0 });
    })()`);
    console.log('  seed: ' + seedResult);
    let firstId = '';
    try { firstId = JSON.parse(seedResult).firstId || ''; } catch {}
    await route('teaching');
    await pause(400);
    await screenshot('04-教学查房月历-操作后');

    console.log('== 阶段三：操作后（记录/统计/导出） ==');
    // 直接打开第一条成功记录的详情
    if (firstId) {
      await route('record?id=' + firstId);
      await until(() => evaluate('!!document.querySelector("#memo-form")'), 'record detail');
      await screenshot('05-记录详情-附件水印');
    } else {
      await screenshot('05-记录详情-附件水印');
    }

    // 管理员视角：统计与导出、名录、设置、提醒
    await login('admin');
    await route('statistics?type=teaching');
    await until(() => evaluate('!!document.querySelector(".stats-overview")'), 'stats');
    await screenshot('06-数据统计-操作后');

    await route('settings?section=teachers');
    await until(() => evaluate('!!document.querySelector("[data-admin-section=teachers]")'), 'teachers catalog');
    await screenshot('07-教师名录-账号同步');

    await route('settings?section=schedule');
    await until(() => evaluate('!!document.querySelector(".settings-period-card")'), 'schedule');
    await screenshot('08-周期配置');

    await route('settings?section=system');
    await until(() => evaluate('!!document.querySelector("[data-backup-extension] button")'), 'system tools');
    await evaluate('document.querySelector("[data-reminder-extension]").scrollIntoView({block:"start"})');
    await screenshot('09-提醒队列-待接入钉钉');
    await evaluate('document.querySelector("[data-backup-extension]").scrollIntoView({block:"start"})');
    await screenshot('10-备份恢复');

    // 权限对比：外科账号看不到内科数据
    await login('staff-surgery');
    await route('statistics?type=teaching');
    await until(() => evaluate('!!document.querySelector(".stats-overview")'), 'surgery stats');
    await screenshot('11-权限隔离-外科视角');

    fs.writeFileSync(path.join(output, 'capture-report.json'), JSON.stringify({
      passed: true, today, seedResult,
      note: '隔离临时库生成，非真实业务数据；仅用于演示界面与流程'
    }, null, 2));
    console.log('✅ 截图完成，输出目录：' + output);
  } catch (error) {
    fs.writeFileSync(path.join(output, 'capture-report.json'), JSON.stringify({ passed: false, message: error.message }, null, 2));
    throw error;
  } finally {
    if (connection) { try { await connection.send('Browser.close'); } catch {} connection.close(); }
    if (browser && browser.exitCode === null) {
      await Promise.race([new Promise(resolve => browser.once('exit', resolve)), pause(3000)]);
      if (browser.exitCode === null) browser.kill();
    }
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    try { fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
  }
}

if (require.main === module) {
  run().catch(error => { console.error('FAILED: ' + error.message); process.exitCode = 1; });
}
module.exports = { run };
