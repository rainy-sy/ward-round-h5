'use strict';

const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { mkdtempSync, realpathSync, rmSync, existsSync, readdirSync, readFileSync, writeFileSync, mkdirSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const { createUploads } = require('../backend/uploads');

const partSize = 1024 * 1024;
const actor = { id: 'teacher-a', deptId: 'medicine', role: 'staff' };
const other = { id: 'teacher-b', deptId: 'medicine', role: 'staff' };
const hashOf = (bytes) => createHash('sha256').update(bytes).digest('hex');

function fixture(t) {
  const temporaryRoot = realpathSync(tmpdir());
  const directory = mkdtempSync(path.join(temporaryRoot, 'ward-round-uploads-test-'));
  const attachments = [];
  let attempts = 0;
  let failSave = false;
  let time = Date.parse('2026-11-18T00:00:00+08:00');
  const clock = () => time;
  const save = (user, meta, bytes) => {
    attempts++;
    if (failSave) throw Object.assign(new Error('保存失败，可重试'), { status: 503 });
    assert.equal(hashOf(bytes), meta.sha256);
    const attachment = { id: randomUUID(), name: meta.name, type: meta.type, size: bytes.length };
    attachments.push({ attachment, user, meta, bytes: Buffer.from(bytes) });
    return attachment;
  };
  const open = () => createUploads({ directory, save, clock });
  t.after(() => {
    const resolved = realpathSync(directory);
    if (path.dirname(resolved) === temporaryRoot && path.basename(resolved).startsWith('ward-round-uploads-test-')) {
      rmSync(resolved, { recursive: true, force: true });
    }
  });
  return {
    directory, open, uploads: open(), attachments,
    attempts: () => attempts,
    failSave: (value) => { failSave = value; },
    advance: (milliseconds) => { time += milliseconds; }
  };
}

function meta(bytes, patch = {}) {
  return { name: '带教录音.webm', type: 'audio/webm', size: bytes.length,
    sha256: hashOf(bytes), deptId: actor.deptId, teacherId: 'teacher-medicine', ...patch };
}

function response(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function frontend(f, { storage = new Map(), user = actor, interruptPart, stallCompletion } = {}) {
  const calls = [];
  const events = [];
  let currentUser = user;
  let failurePart = interruptPart;
  const fetch = async (route, options = {}) => {
    calls.push({ route, method: options.method || 'GET', credentials: options.credentials });
    try {
      if (route === '/api/session') return response(200, { user: currentUser });
      if (!currentUser) return response(401, { error: '请先登录。' });
      if (route === '/api/uploads') {
        return response(201, f.uploads.create(currentUser, JSON.parse(options.body)));
      }
      const match = /^\/api\/uploads\/([^/]+)(?:\/parts\/(\d+)|\/(complete))?$/.exec(route);
      if (!match) return response(404, { error: '接口不存在。' });
      const id = match[1];
      if (match[2] !== undefined) {
        if (Number(match[2]) === failurePart) {
          failurePart = undefined;
          throw new TypeError('模拟连接中断');
        }
        return response(200, f.uploads.putPart(currentUser, id, Number(match[2]), new Uint8Array(await options.body.arrayBuffer())));
      }
      if (match[3]) {
        const completed = response(200, f.uploads.complete(currentUser, id));
        if (!stallCompletion) return completed;
        const untilAborted = () => new Promise((_resolve, reject) => {
          options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
        });
        return stallCompletion === 'headers' ? untilAborted() : { ...completed, json: untilAborted };
      }
      return response(200, f.uploads.status(currentUser, id));
    } catch (error) {
      if (error instanceof TypeError) throw error;
      return response(error.status || 500, { error: error.message });
    }
  };
  const globals = {
    fetch, Uint8Array, Uint32Array, ArrayBuffer, Blob, Event, TextEncoder, AbortController, clearTimeout,
    setTimeout: stallCompletion ? (callback, delay) => setTimeout(callback, delay === 90_000 ? 5 : delay) : setTimeout,
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key)
    },
    dispatchEvent: (event) => { events.push(event.type); }
  };
  vm.runInNewContext(readFileSync(path.join(__dirname, '../demo/uploads.js'), 'utf8'), globals);
  return { api: globals.RoundUploads, calls, events, storage, setUser: (value) => { currentUser = value; } };
}

test('1MiB分片严格校验、所有者隔离、同片幂等及重建服务续传', (t) => {
  const f = fixture(t);
  const bytes = Buffer.alloc(partSize + 17, 0x57);
  const ticket = f.uploads.create(actor, meta(bytes));
  assert.equal(ticket.partSize, partSize);
  assert.equal(ticket.partCount, 2);
  assert.deepEqual(ticket.received, []);
  assert.throws(() => f.uploads.status(other, ticket.id), { status: 404 });
  assert.throws(() => f.uploads.status({ ...actor, deptId: 'surgery' }, ticket.id), { status: 403 });
  assert.throws(() => f.uploads.putPart(actor, ticket.id, -1, bytes), { status: 400 });
  assert.throws(() => f.uploads.putPart(actor, ticket.id, 2, bytes), { status: 400 });
  assert.throws(() => f.uploads.putPart(actor, ticket.id, 0, bytes.subarray(0, 10)), { status: 400 });
  assert.throws(() => f.uploads.putPart(actor, ticket.id, 1, bytes.subarray(0, partSize)), { status: 400 });
  assert.deepEqual(f.uploads.putPart(actor, ticket.id, 0, bytes.subarray(0, partSize)).received, [0]);
  assert.deepEqual(f.uploads.putPart(actor, ticket.id, 0, bytes.subarray(0, partSize)).received, [0]);
  assert.throws(() => f.uploads.putPart(actor, ticket.id, 0, Buffer.alloc(partSize, 0x58)), { status: 409 });
  assert.throws(() => f.uploads.complete(actor, ticket.id), { status: 409 });
  const restarted = f.open();
  assert.deepEqual(restarted.status(actor, ticket.id).received, [0]);
  restarted.putPart(actor, ticket.id, 1, bytes.subarray(partSize));
  const result = restarted.complete(actor, ticket.id);
  assert.equal(result.attachment.id, f.attachments[0].attachment.id);
  assert.deepEqual(f.attachments[0].bytes, bytes);
  assert.equal(f.attachments[0].meta.uploadId, ticket.id);
  assert.equal(f.attachments[0].meta.teacherId, 'teacher-medicine');
  assert.equal(f.open().complete(actor, ticket.id).attachment.id, result.attachment.id);
  assert.equal(f.attempts(), 1);
  assert.equal(f.open().status(actor, ticket.id).completed, true);
  assert.deepEqual(readdirSync(path.join(f.directory, ticket.id)).sort(), ['receipt.json', 'session.json']);
});

test('内容哈希错误或保存失败保留分片，重试完成不重复保存附件', (t) => {
  const f = fixture(t);
  const bytes = Buffer.from('可重试的完整文件');
  const invalid = f.uploads.create(actor, meta(bytes, { sha256: '0'.repeat(64) }));
  f.uploads.putPart(actor, invalid.id, 0, bytes);
  assert.throws(() => f.uploads.complete(actor, invalid.id), { status: 422 });
  assert.equal(f.attempts(), 0);
  assert.deepEqual(f.uploads.status(actor, invalid.id).received, [0]);
  const valid = f.uploads.create(actor, meta(bytes));
  f.uploads.putPart(actor, valid.id, 0, bytes);
  f.failSave(true);
  assert.throws(() => f.uploads.complete(actor, valid.id), { status: 503 });
  assert.deepEqual(f.open().status(actor, valid.id).received, [0]);
  assert.equal(existsSync(path.join(f.directory, valid.id, 'complete.lock')), false);
  f.failSave(false);
  const result = f.open().complete(actor, valid.id);
  assert.ok(result.attachment.id);
  assert.equal(f.attachments.length, 1);
  assert.equal(f.open().complete(actor, valid.id).attachment.id, result.attachment.id);
  assert.equal(f.attempts(), 2);
});

test('会话24小时到期、UUID路径及文件大小/声明边界', (t) => {
  const f = fixture(t);
  const bytes = Buffer.from('demo');
  assert.throws(() => f.uploads.create(actor, meta(bytes, { sha256: 'invalid' })), { status: 400 });
  assert.throws(() => f.uploads.create(actor, meta(bytes, { size: 0 })), { status: 413 });
  assert.throws(() => f.uploads.create(actor, meta(bytes, { size: 50 * partSize + 1 })), { status: 413 });
  assert.throws(() => f.uploads.create(actor, meta(bytes, { type: 'image/png', size: 10 * partSize + 1 })), { status: 413 });
  assert.throws(() => f.uploads.create(actor, meta(bytes, { deptId: 'surgery' })), { status: 403 });
  assert.throws(() => f.uploads.create(actor, meta(bytes, { type: 'text/html' })), { status: 415 });
  // 录音器会给出带编解码参数的 MIME，应归一化成主类型后正常保存。
  const codecBytes = Buffer.from('webm-codec-demo');
  const codec = f.uploads.create(actor, meta(codecBytes, { type: 'audio/webm;codecs=opus' }));
  f.uploads.putPart(actor, codec.id, 0, codecBytes);
  assert.equal(f.uploads.complete(actor, codec.id).attachment.type, 'audio/webm');
  assert.throws(() => f.uploads.status(actor, '../escape'), { status: 400 });
  assert.equal(f.uploads.discard(actor, randomUUID()), false);
  assert.equal(f.uploads.create(actor, meta(bytes, { size: 50 * partSize })).partCount, 50);
  const ticket = f.uploads.create(actor, meta(bytes));
  f.advance(24 * 60 * 60 * 1000 - 1);
  assert.equal(f.uploads.status(actor, ticket.id).completed, false);
  f.advance(1);
  assert.throws(() => f.uploads.status(actor, ticket.id), { status: 410 });
  assert.throws(() => f.uploads.putPart(actor, ticket.id, 0, bytes), { status: 410 });
  assert.equal(f.uploads.discard(actor, ticket.id), true);
  const expired = f.uploads.create(actor, meta(bytes));
  f.advance(24 * 60 * 60 * 1000);
  f.uploads.create(actor, meta(bytes));
  assert.equal(existsSync(path.join(f.directory, expired.id)), false);
});

test('纯JavaScript SHA-256匹配标准向量、多块内容及Uint8Array子视图', (t) => {
  const f = fixture(t);
  const { api } = frontend(f);
  for (const bytes of [
    Buffer.alloc(0), Buffer.from('abc'), Buffer.from('你好，教学查房'),
    Buffer.alloc(55, 0x61), Buffer.alloc(56, 0x61), Buffer.alloc(64, 0x61),
    Buffer.alloc(65, 0x61), Buffer.alloc(1000000, 0x61)
  ]) {
    assert.equal(api.sha256(bytes), hashOf(bytes));
  }
  const source = Buffer.from('xxabcyy');
  assert.equal(api.sha256(source.subarray(2, 5)), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('HTTP无SubtleCrypto中断后重开页面，仅补未收分片并清除续传缓存', async (t) => {
  const f = fixture(t);
  const bytes = Buffer.alloc(partSize + 19, 0x5a);
  const blob = new Blob([bytes], { type: 'audio/webm' });
  const first = frontend(f, { interruptPart: 1 });
  const options = { name: '教学录音.webm', type: blob.type, teacherId: 'teacher-medicine' };
  await assert.rejects(first.api.send(blob, options), { status: 0 });
  assert.equal(first.storage.size, 1);
  assert.equal(f.attachments.length, 0);
  const resumed = frontend(f, { storage: first.storage });
  const progress = [];
  const result = await resumed.api.send(blob, { ...options, onProgress: (state) => progress.push(state) });
  assert.ok(result.id);
  assert.equal(f.attachments.length, 1);
  const sent = resumed.calls.filter((call) => call.method === 'PUT').map((call) => call.route);
  assert.equal(sent.length, 1);
  assert.ok(sent[0].endsWith('/parts/1'));
  assert.ok(!resumed.calls.some((call) => call.route === '/api/uploads'));
  assert.equal(resumed.storage.size, 0);
  assert.ok(progress.some((state) => state.resumed && state.loaded === partSize));
  assert.equal(progress.at(-1).phase, 'complete');
  assert.ok(resumed.calls.every((call) => call.credentials === 'same-origin'));
});

test('完成请求超时后同一表单再次提交可取回已保存附件', async (t) => {
  for (const stallCompletion of ['headers', 'body']) {
    await t.test(stallCompletion, async (t) => {
      const f = fixture(t);
      const browser = frontend(f, { stallCompletion });
      const blob = new Blob([Buffer.from('待取回保存回执的文件')], { type: 'audio/webm' });
      const options = { name: '保存回执.webm' };
      await assert.rejects(browser.api.send(blob, options), { status: 408, message: /响应超时/ });
      assert.equal(browser.storage.size, 1);
      assert.equal(f.attempts(), 1);

      const initialCallCount = browser.calls.length;
      const recovered = await browser.api.send(blob, options);
      const retryCalls = browser.calls.slice(initialCallCount);
      assert.equal(recovered.id, f.attachments[0].attachment.id);
      assert.deepEqual(retryCalls.map(call => call.method), ['GET', 'GET']);
      assert.equal(f.attempts(), 1);
      assert.equal(browser.storage.size, 0);
    });
  }
});

test('续传缓存按实际登录账号隔离，未登录触发会话过期事件', async (t) => {
  const f = fixture(t);
  const blob = new Blob([Buffer.alloc(partSize + 3, 0x61)], { type: 'audio/webm' });
  const first = frontend(f, { interruptPart: 1 });
  const options = { name: '相同文件.webm', teacherId: 'teacher-medicine' };
  await assert.rejects(first.api.send(blob, options), { status: 0 });
  const second = frontend(f, { storage: first.storage, user: other });
  const result = await second.api.send(blob, options);
  assert.ok(result.id);
  assert.ok(second.calls.some((call) => call.route === '/api/uploads' && call.method === 'POST'));
  assert.equal(f.attachments[0].user.id, other.id);
  assert.equal(second.storage.size, 1);
  const guest = frontend(f, { user: null });
  await assert.rejects(guest.api.send(blob, options), { status: 401 });
  assert.deepEqual(guest.events, ['round:session-expired']);
  assert.equal(guest.calls.length, 1);
});

test('同一页面并发上传同一文件共用票据和完成结果', async (t) => {
  const f = fixture(t);
  const browser = frontend(f);
  const blob = new Blob([Buffer.from('并发文件')], { type: 'audio/webm' });
  const options = { name: '并发.webm' };
  const [first, second] = await Promise.all([browser.api.send(blob, options), browser.api.send(blob, options)]);
  assert.equal(first.id, second.id);
  assert.equal(f.attachments.length, 1);
  assert.equal(browser.calls.filter((call) => call.route === '/api/uploads').length, 1);
});

test('恢复后使旧上传失效，仅清理所属会话并由旧缓存自动重建', async (t) => {
  const f = fixture(t);
  const blob = new Blob([Buffer.alloc(partSize + 7, 0x62)], { type: 'audio/webm' });
  const first = frontend(f, { interruptPart: 1 });
  const options = { name: '恢复前.webm' };
  await assert.rejects(first.api.send(blob, options), { status: 0 });
  const unknownDirectory = path.join(f.directory, randomUUID());
  mkdirSync(unknownDirectory);
  writeFileSync(path.join(unknownDirectory, 'keep.txt'), 'non-upload');
  const otherFile = path.join(f.directory, randomUUID());
  writeFileSync(otherFile, 'unrelated-file');
  assert.equal(f.uploads.invalidate(), 1);
  assert.ok(existsSync(path.join(unknownDirectory, 'keep.txt')));
  assert.ok(existsSync(otherFile));
  assert.equal(f.uploads.invalidate(), 0);
  const resumed = frontend(f, { storage: first.storage });
  assert.ok((await resumed.api.send(blob, options)).id);
  assert.equal(resumed.calls.filter((call) => call.method === 'PUT').length, 2);
  assert.equal(resumed.calls.filter((call) => call.route === '/api/uploads').length, 1);
  assert.equal(resumed.storage.size, 0);
});

test('中断进程留下的完成锁可恢复，进度回调错误不改变保存结果', async (t) => {
  const f = fixture(t);
  const bytes = Buffer.from('恢复完成锁');
  const ticket = f.uploads.create(actor, meta(bytes));
  f.uploads.putPart(actor, ticket.id, 0, bytes);
  writeFileSync(path.join(f.directory, ticket.id, 'complete.lock'), JSON.stringify({ pid: 2147483647 }));
  assert.ok(f.open().complete(actor, ticket.id).attachment.id);
  assert.equal(f.attempts(), 1);
  const browser = frontend(f);
  const attachment = await browser.api.send(new Blob([bytes], { type: 'audio/webm' }), {
    name: '无进度.webm',
    onProgress: () => { throw new Error('显示失败'); }
  });
  assert.ok(attachment.id);
  assert.equal(browser.storage.size, 0);
});
