const http = require('node:http');
const https = require('node:https');
const { mkdirSync, readFileSync, createReadStream, statSync } = require('node:fs');
const { readFile, writeFile, mkdtemp, readdir, unlink, rmdir } = require('node:fs/promises');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { today, weekStart, addDays, summarySections, memoLimits, types } = require('./web/store');
const { createData } = require('./backend/data');
const { createMedia, isPreviewAudio } = require('./backend/media');
const { buildWorkbook } = require('./backend/export');
const { createUploads } = require('./backend/uploads');
const { createBackups } = require('./backend/backup');
const { createReminderScheduler } = require('./backend/scheduler');
const { createHttpsRedirectHandler } = require('./backend/redirect');
const { createIntegrations, maxTranscriptionBytes } = require('./backend/integrations');
const { createDingtalkDelivery } = require('./backend/dingtalk-delivery');
const { createDingtalkAuth } = require('./backend/dingtalk-auth');

const cookieName = 'ward_round_session';
const uiDirectory = path.join(__dirname, 'web');
const staticFiles = {
  '/planning.js':'planning.js', '/planning.css':'planning.css',
  '/': 'index.html',
  '/index.html': 'index.html',
  '/app.css': 'app.css',
  '/workflow.css': 'workflow.css',
  '/app.js': 'app.js',
  '/api.js': 'api.js',
  '/media.js': 'media.js',
  '/pages.js': 'pages.js',
  '/store.js': 'store.js',
  '/workflow.js': 'workflow.js',
  '/admin.js': 'admin.js', '/admin.css': 'admin.css', '/insights.js': 'insights.js', '/lists.js': 'lists.js',
  '/reminders.js': 'reminders.js',
  '/uploads.js': 'uploads.js', '/backup.js': 'backup.js'
};
const contentTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8'
};
const megabyte = 1024 * 1024;

function fault(status, message) {
  return Object.assign(new Error(message), { status });
}

function json(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(value));
}

function readBytes(request, limit) {
  const declaredLength = Number(request.headers['content-length']);
  if (declaredLength > limit) {
    request.resume();
    throw fault(413, '请求或文件超过大小限制。');
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on('data', chunk => {
      size += chunk.length;
      if (size <= limit) {
        chunks.push(chunk);
      } else {
        chunks.length = 0;
        reject(fault(413, '请求或文件超过大小限制。'));
      }
    });
    request.once('end', () => {
      if (size <= limit) resolve(Buffer.concat(chunks, size));
    });
    request.once('error', reject);
    request.once('aborted', () => reject(fault(400, '请求已中断。')));
  });
}

async function readJson(request, limit = 64 * 1024) {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw fault(415, '请发送 JSON 数据。');
  }
  const bytes = await readBytes(request, limit);
  try {
    const value = JSON.parse(bytes.toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch {
    throw fault(400, '请求数据格式不正确。');
  }
}

function tokenFrom(request) {
  const cookies = request.headers.cookie?.split(';') || [];
  for (const cookie of cookies) {
    const [name, value] = cookie.trim().split('=');
    if (name === cookieName && /^[\w-]{24,120}$/.test(value || '')) return value;
  }
  return null;
}

function setSession(response, token, secure) {
  const maxAge = token ? 12 * 60 * 60 : 0;
  response.setHeader('Set-Cookie', `${cookieName}=${token || ''}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`);
}

function enforceRequest(request, network) {
  const host = (request.headers.host || '').toLowerCase();
  const port = request.socket.localPort;
  const scheme = request.socket.encrypted ? 'https:' : 'http:';
  const local = network.host === '127.0.0.1'
    && [`127.0.0.1:${port}`, `localhost:${port}`].includes(host);
  const origin = network.origin?.origin || `${scheme}//${host}`;
  if (!(network.origin ? host === network.origin.host : local)) {
    throw fault(403, '请使用已配置的查房系统地址。');
  }
  if (request.method === 'GET' || request.method === 'HEAD') return;
  if (request.headers['sec-fetch-site'] === 'cross-site'
      || (request.headers.origin && request.headers.origin !== origin)) {
    throw fault(403, '此操作必须从查房系统页面发起。');
  }
}

function sendAttachment(request, response, attachment) {
  const size = attachment.size;
  const name = encodeURIComponent(attachment.name).replace(/['()*]/g, char => '%' + char.charCodeAt(0).toString(16));
  response.setHeader('Content-Type', attachment.type);
  response.setHeader('Content-Disposition', "inline; filename*=UTF-8''" + name);
  response.setHeader('Accept-Ranges', 'bytes');

  let start = 0;
  let end = size - 1;
  let status = 200;
  const range = request.headers.range;
  if (range) {
    const matches = /^bytes=(\d*)-(\d*)$/.exec(range);
    start = matches?.[1] ? Number(matches[1]) : Math.max(0, size - Number(matches?.[2]));
    end = matches?.[1] && matches[2] ? Math.min(Number(matches[2]), size - 1) : size - 1;
    if (!matches || (!matches[1] && !matches[2]) || !Number.isSafeInteger(start)
        || !Number.isSafeInteger(end) || start > end || start >= size) {
      response.writeHead(416, { 'Content-Range': `bytes */${size}` });
      response.end();
      return;
    }
    status = 206;
    response.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
  }
  response.writeHead(status, { 'Content-Length': end - start + 1 });
  if (request.method === 'HEAD') {
    response.end();
    return;
  }
  const stream = createReadStream(attachment.path, { start, end });
  stream.once('error', () => response.destroy());
  response.once('close', () => stream.destroy());
  stream.pipe(response);
}

function configureHeaders(response) {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
    + "img-src 'self' blob: data:; media-src 'self' blob:; object-src 'none'; "
    + "frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
}

function parsePage(query) {
  const number = (name, fallback, max) => {
    const raw = query.get(name);
    if (raw === null) return fallback;
    if (!/^[1-9]\d*$/.test(raw) || Number(raw) > max) throw fault(400, '分页参数无效。');
    return Number(raw);
  };
  return { page: number('page', 1, 1_000_000), pageSize: number('pageSize', 20, 100) };
}

function dateRange(query) {
  const { from, to } = Object.fromEntries(query);
  const valid = value => {
    const time = Date.parse(value + 'T00:00:00Z');
    return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(time)
      && new Date(time).toISOString().slice(0, 10) === value;
  };
  if ((from && !valid(from)) || (to && !valid(to)) || (from && to && from > to)) {
    throw fault(400, '请选择有效的日期范围。');
  }
  return { from, to };
}

function recordsPage(state, query) {
  const { from, to } = dateRange(query);
  const { page, pageSize } = parsePage(query);
  const selected = state.records.filter(record => {
    if (record.voidedAt && query.get('includeVoided') !== '1') return false;
    if ((from && record.date < from) || (to && record.date > to)) return false;
    return ['type', 'deptId', 'teacherId', 'activityTypeId'].every(key =>
      !query.get(key) || record[key] === query.get(key) || (key==='teacherId' && record.coTeachers?.some(t=>t.id===query.get(key))));
  }).sort((first, second) => second.submittedAt.localeCompare(first.submittedAt) || second.id.localeCompare(first.id));
  return { records: selected.slice((page - 1) * pageSize, page * pageSize), total: selected.length, page, pageSize };
}

function scopedState(state, query) {
  const { from, to } = dateRange(query);
  const explicitRecord = state.records.find(record => record.id === query.get('recordId'));
  const explicitTaskId = query.get('taskId') || explicitRecord?.taskId;
  const inRange=date=>(!from || date>=from) && (!to || date<=to);
  const tasks=state.tasks.filter(task=>task.id===explicitTaskId || inRange(task.date));
  const taskIds=new Set(tasks.map(task=>task.id));
  const records=state.records.filter(record=>record.id===explicitRecord?.id || taskIds.has(record.taskId) || inRange(record.date));
  return { ...state, tasks, records };
}

function requestHandler(data, media, network) {
  const loginAttempts = new Map();
  const permitted = user => user && (!network.allowedUsers || network.allowedUsers.includes(user.id)) ? user : null;
  if (data.db.dialect !== 'mysql') data.db.exec('CREATE TABLE IF NOT EXISTS upload_receipts(upload_id TEXT PRIMARY KEY, attachment_id TEXT NOT NULL, metadata_json TEXT NOT NULL) STRICT');
  const watermarks = require('./backend/watermarks').createWatermarks(data,media);
  function attachmentInput(actor, input) {
    data.authorizeUpload(actor);
    const deptId = input.deptId || actor.deptId;
    const state = data.state(actor);
    const department = state.departments.find(item => item.id === deptId && item.active !== false);
    if (!department) throw fault(400, '请选择启用的附件所属科室。');
    if (actor.role !== 'admin' && actor.deptId !== deptId) throw fault(403, '当前账号不能上传其他科室的附件。');
    const record = input.recordId && state.records.find(item => item.id === input.recordId && item.deptId === deptId && !item.voidedAt);
    if (input.recordId && !record) throw fault(404, '找不到可更正的记录。');
    const teacher = state.teachers.find(item => item.id === input.teacherId && item.deptId === deptId && item.active !== false);
    const teacherName = (record && record.teacherId === input.teacherId ? record.teacherName : '') || teacher?.name;
    const visual = /^(image|video)\//.test(input.type);
    if (visual && !state.allowAlbum && !input.capture) throw fault(400, '当前只允许现场拍摄图片或视频。');
    if (visual && !teacherName && !input.deferWatermark) throw fault(400, '请先选择有效的带教教师再上传图片或视频。');
    const moment = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'medium', hourCycle: 'h23' })
      .format(new Date(network.clock()));
    if (visual && input.deferWatermark) return {...input,deptId,watermark:undefined,
      stamp:{at:moment,by:actor.name,department:department.name}};
    return { ...input, deptId, watermark: teacherName ? [teacherName, '上传时间 ' + moment, actor.name, department.name].join('\n') : undefined };
  }
  function discardUnused(actor,id) {
    const removed=media.discard(actor,id,data.read());
    if (removed) data.mediaTransaction(s=>{if(s.watermarks) delete s.watermarks[id];});
    return removed;
  }
  function readableAttachment(actor, id, state) {
    const file = media.get(actor, id, state);
    if (!file || actor.role === 'admin') return file;
    const links = state.records.filter(record => [...(record.attachments || []),
      ...(record.revisions || []).flatMap(revision => revision.previous?.attachments || [])].some(attachment => attachment.id === id));
    if (!links.length) return file;
    const visibleIds = new Set(data.state(actor).records.map(record => record.id));
    return links.some(record => visibleIds.has(record.id)) ? file : null;
  }
  async function transcribeAttachment(attachment) {
    if (!attachment) throw fault(404, '找不到这段录音，请重新上传后再转写。');
    if (!/^audio\//.test(attachment.type || '')) throw fault(400, '只有录音文件可以转写。');
    if (attachment.size > maxTranscriptionBytes) {
      const folder = await mkdtemp(path.join(tmpdir(), 'ward-transcribe-'));
      try {
        const encoder = network.ffmpegPath || process.env.WARD_ROUND_FFMPEG || 'ffmpeg';
        try {
          await promisify(execFile)(encoder, ['-nostdin', '-loglevel', 'error', '-protocol_whitelist', 'file,pipe',
            '-i', attachment.path, '-map', '0:a:0', '-ac', '1', '-ar', '16000', '-c:a', 'libmp3lame', '-b:a', '48k',
            '-f', 'segment', '-segment_time', '600', '-reset_timestamps', '1', path.join(folder, '%06d.mp3')],
          { windowsHide: true, timeout: 180000 });
        } catch {
          throw fault(503, '长录音分段处理失败，请核对服务端 FFmpeg 音频编码配置。原始录音已保留。');
        }
        const chunks = (await readdir(folder)).filter(file => /^\d{6}\.mp3$/.test(file)).sort();
        if (!chunks.length) throw fault(422, '录音没有可转写的音轨。');
        const results = [];
        for (const chunk of chunks) {
          const blob = new Blob([await readFile(path.join(folder, chunk))], { type: 'audio/mpeg' });
          results.push(await network.integrations.transcribe(blob, blob.type));
        }
        return { transcript: results.map(part => part.transcript).join('\n'), source: 'ai',
          ...(results.every(part => part.summary) ? { summary: results.map(part => part.summary).join('\n\n') } : {}) };
      } finally {
        for (const file of await readdir(folder)) await unlink(path.join(folder, file));
        await rmdir(folder);
      }
    }
    const bytes = await readFile(attachment.path);
    return network.integrations.transcribe(new Blob([bytes], { type: attachment.type }), attachment.type);
  }
  const transcriptionConfigured = network.integrations.status().transcribe?.configured === true;
  let transcriptionRunning = false;
  let transcriptionClosed = false;
  function scheduleTranscription() {
    if (!transcriptionConfigured || transcriptionRunning || transcriptionClosed) return;
    transcriptionRunning = true;
    setImmediate(() => {
      drainTranscriptions().catch(() => console.error('后台转写队列处理失败。'))
        .finally(() => { transcriptionRunning = false; });
    });
  }
  async function drainTranscriptions() {
    while (!transcriptionClosed) {
      const snapshot = data.read();
      const record = snapshot.records.find(item => item.transcription?.status === 'queued');
      if (!record) return;
      const ids = record.transcription.attachmentIds || [record.transcription.attachmentId];
      const transcripts = [];
      const failedIds = [];
      let providerSummary;
      let summary;
      let summaryStatus;
      if (!record.voidedAt && !record.memo?.transcript && record.memo?.status !== 'confirmed') {
        for (const [index, id] of ids.entries()) {
          if (transcriptionClosed) return;
          try {
            const attachment = media.get({ id: record.userId, deptId: record.deptId }, id, snapshot);
            const result = await transcribeAttachment(attachment);
            transcripts.push((ids.length > 1 ? '录音 ' + (index + 1) + '\n' : '') + result.transcript);
            if (ids.length === 1) providerSummary = result.summary;
          } catch { failedIds.push(id); }
        }
      }
      const transcript = transcripts.join('\n\n');
      if (!transcriptionClosed && transcript && transcript.length <= memoLimits.transcript && !record.memo?.text) {
        let sections = summarySections(record.type, providerSummary);
        if (!sections && network.integrations.status().summarize?.configured) {
          try {
            const result = await network.integrations.summarize(record.topic, transcript, record.type);
            sections = summarySections(record.type, result.text);
          } catch { /* The transcript remains usable when the summary service fails. */ }
          if (!sections) summaryStatus = 'failed';
        }
        if (sections) {
          summary = sections.map(({ heading, content }) => heading + '：' + content).join('\n\n');
          summaryStatus = 'completed';
        } else if (!summaryStatus) summaryStatus = 'unavailable';
      }
      if (!transcriptionClosed) data.finishTranscription(record, { transcript, summary, summaryStatus, failedIds });
    }
  }
  const uploads = createUploads({ directory: path.join(network.dataDirectory, 'uploads'), save(actor, meta, bytes) {
    const receipt = data.db.prepare('SELECT metadata_json FROM upload_receipts WHERE upload_id=?').get(meta.uploadId);
    if (receipt) return JSON.parse(receipt.metadata_json);
    const input = attachmentInput(actor, { ...meta, bytes });
    data.db.exec('BEGIN IMMEDIATE');
    try {
      const attachment = media.save(actor, input);
      if (input.stamp) watermarks.defer(attachment.id,input.stamp);
      data.db.prepare('INSERT INTO upload_receipts VALUES(?,?,?)').run(meta.uploadId, attachment.id, JSON.stringify(attachment));
      data.db.exec('COMMIT'); return attachment;
    } catch (error) { if (data.db.isTransaction) data.db.exec('ROLLBACK'); throw error; }
  }});
  const backups = createBackups({
    db: data.db, directory: network.dataDirectory, authorize: data.authorizeAdmin, audit: data.auditBackup, clock: network.clock,
    validateRestore: () => validateEntryAccounts(data, network, true)
  });
  const intervalHours = Number(process.env.WARD_ROUND_BACKUP_HOURS ?? 24);
  const backupInterval = Number.isFinite(intervalHours) && intervalHours > 0 && intervalHours <= 720
    ? Math.max(60000, intervalHours * 3600000) : 0;
  let backupTimer;
  function checkBackup() {
    try {
      const actor = data.read().users.find(user => user.active !== false && user.role === 'admin'
        && data.db.prepare('SELECT 1 FROM app_credentials WHERE user_id=?').get(user.id));
      if (actor) backups.createIfDue(actor, backupInterval);
    } catch (error) { console.error('自动备份失败：' + error.message); }
  }
  const scheduler = createReminderScheduler({ intervalMs: network.reminderIntervalMs, now: network.clock,
    async run(actor) {
      const admin = actor || data.read().users.find(user => user.active !== false && user.role === 'admin'
        && data.db.prepare('SELECT 1 FROM app_credentials WHERE user_id=?').get(user.id));
      if (!admin) throw fault(503, '没有启用的教务管理员，暂时无法自动检查提醒。');
      const summary = data.runReminders(admin);
      // 站内队列建好后同一轮把工作通知发出去；未配置钉钉时 deliver 直接返回空对象。
      const delivered = await data.deliverReminders(admin, network.delivery);
      if (!delivered.channelStatus) return summary;
      return { ...summary, channelStatus: delivered.channelStatus, delivery: {
        submitted: delivered.submitted, sent: delivered.sent, pending: delivered.pending } };
    },
    onError: error => console.error('自动检查提醒失败：' + error.message)
  });
  network.closeServices = () => {
    watermarks.close();
    transcriptionClosed = true;
    scheduler.close();
    clearInterval(backupTimer);
    backups.close();
  };
  network.startServices = async () => {
    scheduleTranscription();
    watermarks.schedule();
    await scheduler.start();
    if (!backupInterval) return;
    checkBackup();
    backupTimer = setInterval(checkBackup, Math.min(backupInterval, 60 * 60 * 1000));
    backupTimer.unref();
  };
  function checkLoginRate(request) {
    const address = request.socket.remoteAddress;
    const now = Date.now();
    if (loginAttempts.size > 1000) {
      for (const [key, entry] of loginAttempts) {
        if (entry.until <= now) loginAttempts.delete(key);
      }
    }
    const previous = loginAttempts.get(address);
    const entry = previous && previous.until > now ? previous : { attempts: 0, until: now + 60_000 };
    entry.attempts++;
    loginAttempts.set(address, entry);
    if (entry.attempts > 15) throw fault(429, '登录尝试过于频繁，请稍后再试。');
  }
  return async (request, response) => {
    configureHeaders(response);
    try {
      enforceRequest(request, network);
      if (!request.url?.startsWith('/') || request.url.startsWith('//')) throw fault(400, '无效的请求地址。');
      const url = new URL(request.url, 'http://localhost');
      const route = url.pathname;
      const { method } = request;

      if (!route.startsWith('/api/')) {
        if (!['GET', 'HEAD'].includes(method)) throw fault(405, '请求方式不支持。');
        if (!Object.hasOwn(staticFiles, route)) throw fault(404, '找不到页面。');
        const file = staticFiles[route];
        let content = await readFile(path.join(uiDirectory, file));
        if (file === 'index.html') {
          content = Buffer.from(content.toString('utf8')
            .replace('</head>', '<meta name="ward-round-backend" content="shared">\n</head>'));
        }
        response.writeHead(200, {
          'Content-Type': contentTypes[path.extname(file)], 'Content-Length': content.length,
          'Cache-Control': 'no-store'
        });
        response.end(method === 'HEAD' ? undefined : content);
        return;
      }

      const token = tokenFrom(request);

      // 集成状态与钉钉免登：登录前可用，让登录页决定展示哪些入口。
      if (method === 'GET' && route === '/api/integrations/status') {
        const status = network.integrations.status();
        status.notifyUser = network.delivery.status();
        if(network.delivery.identityConfig)status.mobile=network.delivery.identityConfig;
        return json(response, 200, status);
      }
      if (method==='GET' && route==='/api/integrations/dingtalk/sdk' && network.delivery.identityConfig && process.env.WARD_ROUND_DINGTALK_SDK_PATH) {
        const sdk=await readFile(process.env.WARD_ROUND_DINGTALK_SDK_PATH);
        response.writeHead(200,{'Content-Type':'text/javascript;charset=utf-8'});return response.end(sdk);
      }
      if(method==='POST' && route==='/api/integrations/dingtalk/mobile'){
        checkLoginRate(request);
        if(!network.delivery.identityConfig) throw fault(503,'钉钉免登尚未配置。');
        const {code}=await readJson(request,4096);
        const id=await network.delivery.employee(code);
        const session=data.loginByEmployee(id);
        if(!session)throw fault(403,'当前钉钉成员尚未加入教学名册。');
        if(!permitted(session.user)){data.logout(session.token);throw fault(403,'此账号未开通当前访问入口。');}
        if(token)data.logout(token);
        setSession(response,session.token,network.secure);
        loginAttempts.delete(request.socket.remoteAddress);
        return json(response,200,{user:session.user});
      }
      if (method === 'GET' && route === '/api/integrations/dingtalk/auth-url') {
        const result = network.integrations.authUrl();
        // 把 state 绑到浏览器 cookie，回调时校验同一次扫码，避免他人构造回调链接。
        response.setHeader('Set-Cookie',
          network.dingtalkAuth.issue(result.state, network.secure, url.searchParams.get('route') || 'home'));
        return json(response, 200, result);
      }
      if (method === 'POST' && route === '/api/integrations/dingtalk/login') {
        checkLoginRate(request);
        const { code, state } = await readJson(request, 4096);
        const returnRoute = network.dingtalkAuth.consume(request.headers.cookie, state);
        const identity = await network.integrations.dingtalkIdentity(code);
        const session = data.loginByDingtalk(identity.openId);
        if (!session) throw fault(403, '该钉钉账号尚未绑定本系统账号，请联系教务管理员。');
        if (!permitted(session.user)) {
          data.logout(session.token);
          throw fault(403, '此账号未开通当前访问入口。');
        }
        if (token) data.logout(token);
        setSession(response, session.token, network.secure);
        loginAttempts.delete(request.socket.remoteAddress);
        return json(response, 200, { user: session.user, openId: identity.openId, returnRoute });
      }

      if (route === '/api/session') {
        if (method === 'GET') return json(response, 200, { user: permitted(data.authenticate(token)) });
        if (method === 'POST') {
          checkLoginRate(request);
          const { username, password } = await readJson(request, 4096);
          const session = data.login(username, password);
          if (!session) throw fault(401, '账号或密码不正确。');
          if (!permitted(session.user)) {
            data.logout(session.token);
            throw fault(401, '此账号未开通当前访问入口。');
          }
          loginAttempts.delete(request.socket.remoteAddress);
          if (token) data.logout(token);
          setSession(response, session.token, network.secure);
          return json(response, 200, { user: session.user });
        }
        if (method === 'DELETE') {
          if (token) data.logout(token);
          setSession(response, null, network.secure);
          response.writeHead(204).end();
          return;
        }
        throw fault(405, '请求方式不支持。');
      }

      const actor = permitted(data.authenticate(token));
      if (!actor) throw fault(401, '请先登录。');

      // AI 纪要草稿：未配置模型时自动退回本地规则，前端无需分支。
      if (method === 'POST' && route === '/api/integrations/summarize') {
        const { topic, transcript, type } = await readJson(request, 768 * 1024);
        const result = await network.integrations.summarize(topic, transcript,type);
        return json(response, 200, result);
      }
      // 上报页仅预览纪要，不在这里创建记录，也不保存上传的录音。
      if (method === 'POST' && route === '/api/integrations/recording-preview') {
        const type = url.searchParams.get('type');
        if (!types.includes(type)) throw fault(400, '请选择有效的活动类型。');
        data.authorizeRecordingPreview(actor, type);
        if (!transcriptionConfigured) throw fault(409, '转写服务尚未配置。');
        const mime = (request.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
        if (!mime.startsWith('audio/')) throw fault(415, '只支持录音。');
        const bytes = await readBytes(request, 50 * megabyte);
        if (!isPreviewAudio(mime, bytes)) throw fault(415, '录音文件内容或格式无效。');
        let result;
        if (bytes.length <= maxTranscriptionBytes) {
          result = await network.integrations.transcribe(new Blob([bytes], { type: mime }), mime);
        } else {
          const directory = await mkdtemp(path.join(tmpdir(), 'ward-preview-'));
          const file = path.join(directory, 'recording');
          try {
            await writeFile(file, bytes);
            result = await transcribeAttachment({ path: file, type: mime, size: bytes.length });
          } finally {
            try { await unlink(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
            await rmdir(directory);
          }
        }
        const transcript = result.transcript;
        if (transcript.length > memoLimits.transcript) throw fault(422, '转写结果过长，请缩短录音后重试。');
        let sections = summarySections(type, result.summary);
        let summaryStatus = 'unavailable';
        if (!sections && network.integrations.status().summarize?.configured) {
          try {
            const summary = await network.integrations.summarize('', transcript, type);
            sections = summarySections(type, summary.text);
          } catch { /* 转写成功时保留原文，即使总结服务失败。 */ }
          summaryStatus = 'failed';
        }
        const summary = sections?.map(({ heading, content }) => heading + '：' + content).join('\n\n');
        return json(response, 200, { transcript, ...(summary?.length <= memoLimits.text ? { summary, summaryStatus:'completed' } : { summaryStatus }) });
      }
      // 录音转写：直接读已上传的音频附件，避免二次上传。
      if (method === 'POST' && route === '/api/integrations/transcribe') {
        const { attachmentId } = await readJson(request, 4096);
        const attachment = readableAttachment(actor, attachmentId, data.read());
        return json(response, 200, await transcribeAttachment(attachment));
      }
      if (method === 'POST' && route === '/api/integrations/notify-test') {
        data.authorizeAdmin(actor);
        const { message } = await readJson(request, 8192);
        const result = await network.integrations.notify(message);
        return json(response, 200, result);
      }
      if (method === 'GET' && route === '/api/integrations/dingtalk/bindings') {
        return json(response, 200, { bindings: data.listDingtalkBindings(actor) });
      }
      if (method === 'POST' && route === '/api/integrations/dingtalk/bindings') {
        return json(response, 201, data.saveDingtalkBinding(actor, await readJson(request)));
      }
      if (method === 'DELETE' && route.startsWith('/api/integrations/dingtalk/bindings/')) {
        const openId = decodeURIComponent(route.slice('/api/integrations/dingtalk/bindings/'.length));
        return json(response, 200, data.removeDingtalkBinding(actor, openId));
      }

      if (method === 'GET' && route === '/api/state') {
        const query = url.searchParams;
        if (query.get('workbench') === '1') {
          const businessDate = today(network.clock());
          const yesterday = addDays(businessDate, -1);
          const monday = weekStart(businessDate);
          query.set('from', yesterday < monday ? yesterday : monday);
          query.set('to', addDays(businessDate, 7));
        }
        const state = data.state(actor, query.get('from') || undefined, query.get('to') || undefined,query.get('statsType'));
        state.canSendExcel=Boolean(network.delivery.configured && data.dingtalkNotificationRecipient(actor.id));
        if (actor.role === 'admin') state.reminderScheduler = scheduler.snapshot();
        state.transcriptionConfigured = transcriptionConfigured;
        return json(response, 200, query.get('scoped') === '1' ? scopedState(state, query) : state);
      }
      if (method === 'GET' && route === '/api/records') {
        const range = dateRange(url.searchParams);
        return json(response, 200, recordsPage(data.state(actor, range.from, range.to), url.searchParams));
      }
      if (method==='POST' && route==='/api/calendar-rules') {
        const result=data.calendarRules(actor,await readJson(request));
        if (network.delivery?.configured) data.deliverReminders(actor,network.delivery).catch(e=>console.error('通知处理失败',e.message));
        return json(response,200,result);
      }
      if(method==='POST' && route==='/api/goals') return json(response,200,data.saveGoals(actor,await readJson(request)));
      if (method==='POST' && route==='/api/upload-settings') {
        const body=await readJson(request);
        if (!body || typeof body!=='object' || Array.isArray(body)) throw fault(400,'请提交有效的上传设置。');
        const {allowAlbum,watermarkFields}=body;
        return json(response,200,data.saveUploadSettings(actor,{allowAlbum,watermarkFields}));
      }
      if (route==='/api/directory/teachers' && ['GET','POST'].includes(method)) {
        data.authorizeAdmin(actor);
        const selection=method==='POST'?await readJson(request):undefined;
        if(method==='POST' && !selection) throw fault(400,'请选择需要添加的教师。');
        const {directory,mock}=await require('./backend/directory').readDirectory();
        return json(response,200,{...data.directoryTeachers(actor,directory,selection,mock),mock});
      }
      if (method==='POST' && route==='/api/directory/sync') {
        data.authorizeAdmin(actor);
        const {digest} = await readJson(request);
        const {directory,mock}=await require('./backend/directory').readDirectory();
        const preview=data.syncDirectory(actor,directory,false,true,mock);
        const hash=require('node:crypto').createHash('sha256').update(JSON.stringify({directory,preview})).digest('hex');
        if(!digest) return json(response,200,{...preview,digest:hash,mock});
        if(hash!==digest) throw fault(409,'组织资料已变更，请重新预览。');
        return json(response,200,data.syncDirectory(actor,directory,true,true,mock));
      }
      if (method==='POST' && route==='/api/drafts') {
        const body=await readJson(request, 1024 * 1024);
        const old=data.read().drafts?.find(d=>d.id===body.id && d.userId===actor.id);
        const draft=data.saveDraft(actor,body,media.canonicalize);
        for (const ref of old?.attachments || []) if(!draft.attachments.some(a=>a.id===ref.id)) discardUnused(actor,ref.id);
        return json(response,200,draft);
      }
      const draftMatch=/^\/api\/drafts\/([a-f0-9-]+)$/.exec(route);
      if (method==='DELETE' && draftMatch) {
        const refs=data.deleteDraft(actor,draftMatch[1],Number(url.searchParams.get('version')));
        for(const ref of refs) discardUnused(actor,ref.id);
        return json(response,200,{deleted:true});
      }
      const retry=/^\/api\/watermarks\/([a-f0-9-]+)$/.exec(route);
      if (method==='POST' && retry) {
        watermarks.retry(actor,retry[1]);
        return json(response,200,{queued:true});
      }
      if(method==='POST' && route==='/api/member-settings') return json(response,200,data.changeMember(actor,await readJson(request)));
      if (method==='POST' && ['/api/users','/api/teachers'].includes(route)) {
        data.authorizeAdmin(actor);
        throw fault(410,'请从钉钉通讯录添加人员。职称和管理员请在人员管理中设置。');
      }
      const catalogRoutes = { '/api/departments': 'saveDepartment',
        '/api/applications': 'saveApplication' };
      if (method === 'POST' && Object.hasOwn(catalogRoutes, route)) {
        return json(response, 200, data[catalogRoutes[route]](actor, await readJson(request)));
      }
      if (method==='POST' && ['/api/rules/batch','/api/rules','/api/activity-plans','/api/temporary-tasks'].includes(route)) {
        data.authorizeAdmin(actor);
        throw fault(410,'请从日历选择教学查房或床头带教排班。');
      }
      if ((method === 'GET' && route === '/api/exports/records.xlsx') || (method==='POST' && route==='/api/exports/dingtalk')) {
        const { from, to } = dateRange(url.searchParams);
        const type=url.searchParams.get('type');
        const state = data.state(actor, from, to,from && to ? type : undefined);
        const filters = Object.fromEntries(['type', 'from', 'to', 'deptId', 'teacherId', 'activityTypeId', 'sort', 'dir']
          .filter(key => url.searchParams.has(key)).map(key => [key, url.searchParams.get(key)]));
        const origin=network.origin?.origin || ((network.secure?'https':'http')+'://'+request.headers.host);
        const kind=url.searchParams.get('kind')==='summary'?'summary':'detail';
        const bytes = buildWorkbook({ ...filters, kind, origin, state, asOf: state.asOf });
        if(method==='POST'){
          const recipient=data.dingtalkNotificationRecipient(actor.id);
          if(!network.delivery.configured || !network.delivery.sendFile || !recipient)throw fault(409,'钉钉工作通知未配置或当前人员尚未绑定，可直接下载 Excel。');
          const sent=await network.delivery.sendFile(recipient,bytes,'教学活动'+(kind==='summary'?'汇总':'明细')+'.xlsx');
          return json(response,202,sent);
        }
        response.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': 'attachment; filename="ward-round-records.xlsx"', 'Content-Length': bytes.length });
        return response.end(bytes);
      }
      if (/^\/api\/records\/[^/]+\/(archive|export(?:\.pdf)?)$/.test(route)) throw fault(410,'请在数据统计中按权限导出。');
      if (method === 'GET' && route === '/api/audit') {
        return json(response, 200, { auditLogs: data.audit(actor) });
      }
      if (route === '/api/backups' && method === 'GET') return json(response, 200, { backups: backups.list(actor) });
      if (route === '/api/backups' && method === 'POST') return json(response, 201, backups.create(actor));
      if (route === '/api/backups/import' && method === 'POST') {
        data.authorizeAdmin(actor);
        if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/gzip') {
          throw fault(415, '请选择系统下载的 .json.gz 备份文件。');
        }
        const imported = await backups.importArchive(request, () => permitted(data.authenticate(token)));
        return json(response, 201, imported);
      }
      const backupMatch = /^\/api\/backups\/([^/]+)\/(download|restore)$/.exec(route);
      if (backupMatch && backupMatch[2] === 'restore' && method === 'POST') {
        const input = await readJson(request);
        const result = backups.restore(permitted(data.authenticate(token)), decodeURIComponent(backupMatch[1]), input.confirmation);
        watermarks.schedule();
        try { uploads.invalidate(); } catch (error) { console.error('数据已恢复，旧上传缓存清理失败：' + error.message); }
        json(response, 200, result);
        scheduleTranscription();
        return;
      }
      if (backupMatch && backupMatch[2] === 'download' && method === 'GET') {
        const file = backups.download(actor, decodeURIComponent(backupMatch[1]));
        response.writeHead(200, { 'Content-Type': 'application/gzip', 'Content-Disposition': `attachment; filename="${file.name}"`, 'Content-Length': statSync(file.path).size });
        createReadStream(file.path).on('error', error => response.destroy(error)).pipe(response);
        return;
      }
      if (route === '/api/uploads' && method === 'POST') { data.authorizeUpload(actor); return json(response, 201, uploads.create(actor, await readJson(request))); }
      const uploadMatch = /^\/api\/uploads\/([^/]+)(?:\/(complete|parts\/([0-9]+)))?$/.exec(route);
      if (uploadMatch) {
        const id = decodeURIComponent(uploadMatch[1]);
        if (['PUT', 'POST'].includes(method)) data.authorizeUpload(actor);
        if (!uploadMatch[2] && method === 'GET') return json(response, 200, uploads.status(actor, id));
        if (!uploadMatch[2] && method === 'DELETE') return json(response, 200, { discarded: uploads.discard(actor, id) });
        if (uploadMatch[3] !== undefined && method === 'PUT') return json(response, 200, uploads.putPart(actor, id, Number(uploadMatch[3]), await readBytes(request, 1024 * 1024)));
        if (uploadMatch[2] === 'complete' && method === 'POST') return json(response, 201, uploads.complete(actor, id));
      }
      if (method === 'POST' && route === '/api/activity-types') {
        return json(response, 201, data.saveActivityType(actor, await readJson(request)));
      }
      if (method === 'POST' && route === '/api/reminders') {
        return json(response, 201, data.saveReminder(actor, await readJson(request)));
      }
      if (method === 'POST' && route === '/api/reminders/run') {
        data.authorizeAdmin(actor);
        return json(response, 200, await scheduler.check(actor));
      }
      if (method === 'POST' && route === '/api/records') {
        const report=await readJson(request, 1024 * 1024);
        const record = data.submit(actor, report, media.canonicalize, { autoTranscribe: transcriptionConfigured });
        json(response, 200, record);
        watermarks.schedule(); if (record.transcription?.status === 'queued') scheduleTranscription();
        return;
      }
      const recordMatch = /^\/api\/records\/([^/]+)$/.exec(route);
      if (recordMatch) {
        const id = decodeURIComponent(recordMatch[1]);
        if (method === 'GET') {
          const record = data.state(actor).records.find(item => item.id === id);
          if (!record) throw fault(404, '找不到可访问的记录。');
          return json(response, 200, record);
        }
        if (method==='PATCH' || method==='DELETE') throw fault(409,'已提交的记录不可更改。');
      }
      if (/^\/api\/records\/[^/]+\/void$/.test(route)) throw fault(409,'已提交的记录不可撤销。');
      if (/^\/api\/tasks\/[^/]+\/late-authorization$/.test(route)) throw fault(410,'请直接从排班上报。');
      const memoMatch = /^\/api\/records\/([^/]+)\/memo$/.exec(route);
      if (method === 'PATCH' && memoMatch) {
        return json(response, 200, data.updateMemo(actor, decodeURIComponent(memoMatch[1]), await readJson(request, 1024 * 1024)));
      }
      if (method === 'POST' && route === '/api/attachments') {
        data.authorizeUpload(actor);
        const type = (request.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
        const encodedName = request.headers['x-filename'];
        if (!encodedName) throw fault(400, '请提供附件文件名。');
        const name = decodeURIComponent(encodedName);
        const bytes = await readBytes(request, (type.startsWith('image/') ? 10 : 50) * megabyte);
        const duration = request.headers['x-video-duration'] === undefined ? undefined : Number(request.headers['x-video-duration']);
        return json(response, 201, media.save(actor, attachmentInput(actor, { name, type, bytes, duration,
          deptId: request.headers['x-department-id'], teacherId: request.headers['x-teacher-id'], recordId: request.headers['x-record-id'] })));
      }
      const attachmentMatch = /^\/api\/attachments\/([^/]+)$/.exec(route);
      if (attachmentMatch && ['GET', 'HEAD', 'DELETE'].includes(method)) {
        const id = decodeURIComponent(attachmentMatch[1]);
        const state = data.read();
        if (method === 'DELETE') {
          if (!discardUnused(actor,id)) throw fault(404, '附件不存在或无法删除。');
          response.writeHead(204).end();
        } else {
          const attachment = readableAttachment(actor, id, state);
          if (!attachment) throw fault(404, '找不到可访问的附件。');
          sendAttachment(request, response, attachment);
        }
        return;
      }
      throw fault(404, '找不到接口。');
    } catch (error) {
      request.resume();
      if (!response.headersSent && !response.destroyed) {
        const configured = error.status ?? error.statusCode;
        const status = configured >= 400 && configured <= 599 ? configured
          : error instanceof URIError ? 400 : 500;
        if (status >= 500) console.error(error);
        const message = status >= 500 && status !== 503 ? '服务暂时不可用，请重试。' : error.message;
        json(response, status, { error: message, code: error.code || 'HTTP_' + status });
      }
    }
  };
}

function validateEntryAccounts(data, network, restoring = false) {
  const reject = message => {
    throw restoring ? fault(409, message) : new Error(message);
  };
  if (network.allowedUsers) {
    const find = data.db.prepare(`
      SELECT role FROM app_users WHERE id = ? AND active = 1
      AND EXISTS (SELECT 1 FROM app_credentials WHERE user_id = app_users.id)
    `);
    const allowed = network.allowedUsers.map(id => find.get(id));
    if (allowed.some(user => !user)) {
      reject(restoring ? '备份中缺少访问名单内已启用并设置密码的账号。请在本机管理入口核对账号后再恢复。'
        : '访问入口的账号名单无效，请选择启用且设置密码的账号。');
    }
    if (restoring && !allowed.some(user => user.role === 'admin')) {
      reject('备份中的访问名单没有可用的教务管理员。请在本机管理入口核对账号后再恢复。');
    }
  }
  if ((network.external || network.requireIndividualPasswords) && data.hasDefaultCredentials(network.allowedUsers)) {
    reject(restoring ? '备份仍含启用的演示默认密码。请在本机管理入口恢复并重置密码后重新创建备份。'
      : '当前数据库仍有启用的演示默认密码。请先在本机管理页面重置密码或停用对应账号。');
  }
}

function networkConfiguration({ host, publicOrigin, tlsKey, tlsCert }) {
  if (!['127.0.0.1', '0.0.0.0'].includes(host)) {
    throw new Error('WARD_ROUND_HOST 可配置为 127.0.0.1 或 0.0.0.0。');
  }
  let origin;
  if (publicOrigin) {
    origin = new URL(publicOrigin);
    if (!['http:', 'https:'].includes(origin.protocol) || origin.pathname !== '/'
        || origin.username || origin.password || origin.search || origin.hash) {
      throw new Error('WARD_ROUND_PUBLIC_ORIGIN 必须是完整的 HTTP 或 HTTPS 站点地址。');
    }
  }
  if (host !== '127.0.0.1' && !origin) throw new Error('局域网模式需要配置 WARD_ROUND_PUBLIC_ORIGIN。');
  if (Boolean(tlsKey) !== Boolean(tlsCert)) throw new Error('HTTPS 需要同时配置证书和私钥文件。');
  if (tlsKey && origin && origin.protocol !== 'https:') throw new Error('HTTPS 证书需要匹配 HTTPS 公开地址。');
  if (host !== '127.0.0.1' && origin.protocol === 'https:' && !tlsKey) {
    throw new Error('局域网 HTTPS 模式需要配置证书。反向代理模式请保持监听本机。');
  }
  const external = host !== '127.0.0.1' || (origin && !['127.0.0.1', 'localhost'].includes(origin.hostname));
  return {
    host, origin, external: Boolean(external),
    secure: Boolean(tlsKey) || origin?.protocol === 'https:',
    tls: tlsKey ? { key: readFileSync(tlsKey), cert: readFileSync(tlsCert) } : null
  };
}

function redirectConfiguration(value, network, mainPort) {
  let ports = value;
  if (typeof value === 'string') {
    ports = value.trim() ? value.split(',').map(part => {
      if (!/^\d{1,5}$/.test(part.trim())) throw new Error('HTTP 跳转端口须为逗号分隔的整数。');
      return Number(part.trim());
    }) : [];
  }
  if (!Array.isArray(ports) || ports.length > 8 || ports.some(port => !Number.isInteger(port) || port < 0 || port > 65535)) {
    throw new Error('HTTP 跳转端口配置无效。');
  }
  const fixedPorts = ports.filter(port => port !== 0);
  if (new Set(fixedPorts).size !== fixedPorts.length || fixedPorts.includes(mainPort)) throw new Error('HTTP 跳转端口不能重复或占用业务端口。');
  if (ports.length && network.origin?.protocol !== 'https:') throw new Error('统一入口需要配置 HTTPS 公开地址。');
  return ports;
}

function closeListener(listener) {
  return new Promise(resolve => {
    if (!listener?.listening) return resolve();
    listener.close(() => resolve());
    listener.closeIdleConnections?.();
  });
}

async function startServer({
  mysql = require('./backend/mysql').mysqlConfig(),
  port = Number(process.env.WARD_ROUND_PORT ?? 8787),
  dataDirectory = process.env.WARD_ROUND_DATA_DIR || path.join(__dirname, '.ward-round-data'),
  passwords,
  initialState,
  requireIndividualPasswords = false,
  clock,
  host = process.env.WARD_ROUND_HOST || '127.0.0.1',
  publicOrigin = process.env.WARD_ROUND_PUBLIC_ORIGIN,
  tlsKey = process.env.WARD_ROUND_TLS_KEY,
  tlsCert = process.env.WARD_ROUND_TLS_CERT,
  reminderIntervalMs = Number(process.env.WARD_ROUND_REMINDER_INTERVAL_MS ?? 60000),
  httpRedirectPorts = process.env.WARD_ROUND_HTTP_REDIRECT_PORTS || [],
  allowedUsers = process.env.WARD_ROUND_ALLOWED_USERS?.split(',').map(value => value.trim()).filter(Boolean),
  transcribeWithTindamate,
  integrations = createIntegrations({ clock: clock || (() => new Date()), transcribeWithTindamate }),
  delivery = createDingtalkDelivery({ clock: clock || (() => new Date()), env: process.env, publicOrigin }),
  dingtalkAuth = createDingtalkAuth({ clock: clock || (() => new Date()) })
} = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('无效的端口。');
  const network = networkConfiguration({ host, publicOrigin, tlsKey, tlsCert });
  network.requireIndividualPasswords = requireIndividualPasswords;
  const redirectPorts = redirectConfiguration(httpRedirectPorts, network, port);
  network.dataDirectory = dataDirectory;
  network.clock = clock || (() => new Date());
  network.reminderIntervalMs = reminderIntervalMs;
  network.integrations = integrations;
  network.delivery = delivery;
  network.dingtalkAuth = dingtalkAuth;
  mkdirSync(dataDirectory, { recursive: true });
  const data = createData({ databasePath: path.join(dataDirectory, 'ward-round.sqlite'), mysql, passwords, clock, initialState });
  let media;
  let server;
  const redirectServers = [];
  try {
    if (allowedUsers !== undefined) {
      if (!Array.isArray(allowedUsers) || !allowedUsers.length || allowedUsers.length > 100
          || !allowedUsers.every(id => typeof id === 'string')) {
        throw new Error('访问入口的账号名单无效，请选择启用且设置密码的账号。');
      }
      network.allowedUsers = [...new Set(allowedUsers)];
    }
    validateEntryAccounts(data, network);
    media = createMedia(data.db, { directory: path.join(dataDirectory, 'attachments') });
    const handler = requestHandler(data, media, network);
    server = network.tls ? https.createServer({ ...network.tls, requestTimeout: 60000 }, handler)
      : http.createServer({ requestTimeout: 60000 }, handler);
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.removeListener('error', reject);
        resolve();
      });
    });
    for (const redirectPort of redirectPorts) {
      const redirect = http.createServer({ requestTimeout: 10000, headersTimeout: 10000 }, createHttpsRedirectHandler(network.origin.origin));
      redirectServers.push(redirect);
      await new Promise((resolve, reject) => {
        const failed = error => reject(error);
        redirect.once('error', failed);
        redirect.listen(redirectPort, host, () => {
          redirect.removeListener('error', failed);
          resolve();
        });
      });
    }
    await network.startServices?.();
  } catch (error) {
    await Promise.all(redirectServers.map(closeListener));
    await closeListener(server);
    network.closeServices?.();
    media?.cleanup?.();
    data.close();
    throw error;
  }
  server.once('close', () => {
    network.closeServices?.();
    media.cleanup?.();
    data.close();
  });
  const originalClose = server.close;
  let closingRedirects;
  server.close = function close(callback) {
    closingRedirects ||= Promise.all(redirectServers.map(closeListener));
    closingRedirects.then(() => originalClose.call(server, callback));
    return server;
  };
  server.httpRedirectServers = redirectServers;
  server.wardRoundUrl = network.origin?.origin || `${network.secure ? 'https' : 'http'}://127.0.0.1:${server.address().port}`;
  return server;
}

module.exports = { startServer, networkConfiguration };

if (require.main === module) {
  require('./scripts/start-production.cjs').main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
