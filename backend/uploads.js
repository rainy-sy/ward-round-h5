'use strict';

const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const partSize = 1024 * 1024;
const maximumSize = 50 * partSize;
const lifetime = 24 * 60 * 60 * 1000;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function createUploads({ directory, save, clock = () => Date.now() }) {
  if (typeof directory !== 'string' || !directory || typeof save !== 'function') {
    throw new Error('分片上传配置不完整。');
  }
  fs.mkdirSync(directory, { recursive: true });
  if (fs.lstatSync(directory).isSymbolicLink()) throw new Error('分片上传目录不能是符号链接。');
  const base = fs.realpathSync(directory);

  function now() {
    const timestamp = new Date(clock()).getTime();
    if (!Number.isFinite(timestamp)) throw new Error('上传服务时间无效。');
    return timestamp;
  }

  function sessionDirectory(id) {
    if (typeof id !== 'string' || !uuidPattern.test(id)) fail(400, '上传编号格式不正确。');
    const resolved = path.resolve(base, id);
    if (path.dirname(resolved) !== base) fail(400, '上传路径无效。');
    return resolved;
  }

  function checkedDirectory(id) {
    const resolved = sessionDirectory(id);
    let stats;
    try { stats = fs.lstatSync(resolved); } catch (error) {
      if (error.code === 'ENOENT') fail(404, '上传会话不存在，请重新选择文件。');
      throw error;
    }
    if (!stats.isDirectory() || stats.isSymbolicLink()) fail(409, '上传目录无效，请重新创建上传。');
    return resolved;
  }

  function readJson(file, optional = false) {
    let stats;
    try { stats = fs.lstatSync(file); } catch (error) {
      if (optional && error.code === 'ENOENT') return null;
      throw error;
    }
    if (!stats.isFile() || stats.isSymbolicLink() || stats.size > 64 * 1024) {
      fail(409, '上传会话文件无效，请重新创建上传。');
    }
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (error) {
      if (error instanceof SyntaxError) fail(409, '上传会话数据损坏，请重新创建上传。');
      throw error;
    }
  }

  function atomicJson(file, value) {
    const temporary = file + '.' + randomUUID() + '.tmp';
    let descriptor;
    try {
      descriptor = fs.openSync(temporary, 'wx', 0o600);
      fs.writeFileSync(descriptor, JSON.stringify(value));
      fs.fsyncSync(descriptor);
      fs.closeSync(descriptor);
      descriptor = undefined;
      fs.renameSync(temporary, file);
    } finally {
      if (descriptor !== undefined) fs.closeSync(descriptor);
      fs.rmSync(temporary, { force: true });
    }
  }

  function owner(actor, session) {
    if (!actor?.id || !actor.deptId) fail(401, '请先登录再上传文件。');
    if (actor.id !== session.ownerId) fail(404, '上传会话不存在或不属于当前账号。');
    if (actor.role !== 'admin' && actor.deptId !== session.meta.deptId) {
      fail(403, '当前账号不能继续其他科室的上传。');
    }
  }

  function sessionFor(actor, id, allowExpired = false) {
    const folder = checkedDirectory(id);
    const session = readJson(path.join(folder, 'session.json'));
    if (session.id !== id || !session.meta || !Number.isSafeInteger(session.meta.size)
        || session.meta.size <= 0 || session.meta.size > maximumSize
        || session.partCount !== Math.ceil(session.meta.size / partSize)
        || !Number.isFinite(Date.parse(session.expiresAt))) {
      fail(409, '上传会话数据无效，请重新创建上传。');
    }
    owner(actor, session);
    if (!allowExpired && Date.parse(session.expiresAt) <= now()) {
      fail(410, '上传会话已超过 24 小时，请重新选择文件。');
    }
    return { folder, session };
  }

  function expectedPartSize(session, index) {
    return Math.min(partSize, session.meta.size - index * partSize);
  }

  function partFile(folder, index) {
    return path.join(folder, 'part-' + index);
  }

  function receivedParts(folder, session) {
    const received = [];
    for (let index = 0; index < session.partCount; index++) {
      let stats;
      try { stats = fs.lstatSync(partFile(folder, index)); } catch (error) {
        if (error.code === 'ENOENT') continue;
        throw error;
      }
      if (!stats.isFile() || stats.isSymbolicLink() || stats.size !== expectedPartSize(session, index)) {
        fail(409, '已保存的分片不完整，请重新创建上传。');
      }
      received.push(index);
    }
    return received;
  }

  function receipt(folder) {
    const result = readJson(path.join(folder, 'receipt.json'), true);
    if (result && (!result.attachment || typeof result.attachment.id !== 'string')) {
      fail(409, '上传回执无效，请联系管理员。');
    }
    return result;
  }

  function view(folder, session) {
    const result = receipt(folder);
    return {
      id: session.id, partSize, partCount: session.partCount,
      received: receivedParts(folder, session), expiresAt: session.expiresAt,
      completed: Boolean(result), ...(result || {})
    };
  }

  function sweepExpired() {
    for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
      if (!entry.isDirectory() || !uuidPattern.test(entry.name)) continue;
      const folder = sessionDirectory(entry.name);
      let session;
      try { session = readJson(path.join(folder, 'session.json')); } catch { continue; }
      if (Date.parse(session.expiresAt) <= now() && !liveCompletionLock(folder)) {
        fs.rmSync(folder, { recursive: true, force: true });
      }
    }
  }

  function create(actor, input) {
    if (!actor?.id || !actor.deptId) fail(401, '请先登录再上传文件。');
    if (!input || typeof input !== 'object' || Array.isArray(input)) fail(400, '上传信息格式不正确。');
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    // 录音器常返回带参数的 MIME（如 audio/webm;codecs=opus），只保留主类型再校验。
    const type = typeof input.type === 'string'
      ? input.type.split(';')[0].trim().toLowerCase() : '';
    if (!name || name.length > 255 || /[\x00-\x1f\x7f]/.test(name)) fail(400, '请提供有效的文件名。');
    if (!/^(image|video|audio)\/[a-z0-9.+-]+$/.test(type)) fail(415, '请选择图片、视频或音频文件。');
    const limit = type.startsWith('image/') ? 10 * partSize : maximumSize;
    if (!Number.isSafeInteger(input.size) || input.size <= 0 || input.size > limit) {
      fail(413, '文件大小须大于 0，图片不超过 10 MB，音视频不超过 50 MB。');
    }
    if (typeof input.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(input.sha256)) {
      fail(400, '请提供文件的 SHA-256 校验值。');
    }
    const deptId = input.deptId ?? actor.deptId;
    if (typeof deptId !== 'string' || !deptId || deptId.length > 200) fail(400, '附件科室信息无效。');
    if (actor.role !== 'admin' && deptId !== actor.deptId) fail(403, '当前账号不能上传其他科室的文件。');
    if (input.teacherId !== undefined && (typeof input.teacherId !== 'string' || input.teacherId.length > 200)) {
      fail(400, '带教教师信息无效。');
    }
    if (input.recordId !== undefined && (typeof input.recordId !== 'string' || !input.recordId || input.recordId.length > 200)) {
      fail(400, '更正记录编号无效。');
    }
    sweepExpired();
    const id = randomUUID();
    const folder = sessionDirectory(id);
    fs.mkdirSync(folder, { mode: 0o700 });
    const session = {
      id, ownerId: actor.id, partCount: Math.ceil(input.size / partSize),
      expiresAt: new Date(now() + lifetime).toISOString(),
      meta: { name, type, ...(input.deferWatermark === true ? {deferWatermark:true} : {}),
        ...(input.capture === true ? {capture:true} : {}), size: input.size, sha256: input.sha256.toLowerCase(), deptId,
        ...(input.recordId === undefined ? {} : { recordId: input.recordId }),
        ...(input.teacherId === undefined ? {} : { teacherId: input.teacherId }) }
    };
    try { atomicJson(path.join(folder, 'session.json'), session); } catch (error) {
      fs.rmSync(folder, { recursive: true, force: true });
      throw error;
    }
    return view(folder, session);
  }

  function status(actor, id) {
    const { folder, session } = sessionFor(actor, id);
    return view(folder, session);
  }

  function putPart(actor, id, index, bytes) {
    const { folder, session } = sessionFor(actor, id);
    if (!Number.isSafeInteger(index) || index < 0 || index >= session.partCount) fail(400, '分片序号无效。');
    if (!(bytes instanceof Uint8Array) || bytes.byteLength !== expectedPartSize(session, index)) {
      fail(400, '分片大小与文件声明不一致，请重试。');
    }
    if (receipt(folder)) fail(409, '此文件已上传完成。');
    const destination = partFile(folder, index);
    const temporary = path.join(folder, 'part-' + index + '.' + randomUUID() + '.tmp');
    try {
      fs.writeFileSync(temporary, bytes, { flag: 'wx', mode: 0o600 });
      try { fs.linkSync(temporary, destination); } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        const stats = fs.lstatSync(destination);
        if (!stats.isFile() || stats.isSymbolicLink()
            || !fs.readFileSync(destination).equals(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))) {
          fail(409, '此分片已存在且内容不同，请重新选择文件。');
        }
      }
    } finally {
      fs.rmSync(temporary, { force: true });
    }
    return view(folder, session);
  }

  function clearParts(folder, session) {
    for (let index = 0; index < session.partCount; index++) fs.rmSync(partFile(folder, index), { force: true });
  }

  function liveCompletionLock(folder) {
    const file = path.join(folder, 'complete.lock');
    if (!fs.existsSync(file)) return false;
    const stats = fs.lstatSync(file);
    if (!stats.isFile() || stats.isSymbolicLink()) fail(409, '上传锁文件无效。');
    let holder;
    try { holder = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {
      return Date.now() - stats.mtimeMs < 60_000;
    }
    if (!Number.isSafeInteger(holder.pid) || holder.pid <= 0) return true;
    try {
      process.kill(holder.pid, 0);
      return true;
    } catch (error) {
      return error.code !== 'ESRCH';
    }
  }

  function completionLock(folder) {
    const file = path.join(folder, 'complete.lock');
    let descriptor;
    try { descriptor = fs.openSync(file, 'wx', 0o600); } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (liveCompletionLock(folder)) fail(409, '文件正在保存，请稍后重试。');
      fs.rmSync(file, { force: true });
      try { descriptor = fs.openSync(file, 'wx', 0o600); } catch (retryError) {
        if (retryError.code === 'EEXIST') fail(409, '文件正在保存，请稍后重试。');
        throw retryError;
      }
    }
    try {
      fs.writeFileSync(descriptor, JSON.stringify({ pid: process.pid }));
      fs.fsyncSync(descriptor);
    } catch (error) {
      fs.closeSync(descriptor);
      fs.rmSync(file, { force: true });
      throw error;
    }
    return descriptor;
  }

  function complete(actor, id) {
    const { folder, session } = sessionFor(actor, id);
    const previous = receipt(folder);
    if (previous) {
      clearParts(folder, session);
      return previous;
    }
    const lock = path.join(folder, 'complete.lock');
    const descriptor = completionLock(folder);
    const assembled = path.join(folder, 'assembled-' + randomUUID());
    let output;
    try {
      if (receivedParts(folder, session).length !== session.partCount) fail(409, '文件分片尚未上传完整。');
      output = fs.openSync(assembled, 'wx', 0o600);
      const hash = createHash('sha256');
      let total = 0;
      for (let index = 0; index < session.partCount; index++) {
        const bytes = fs.readFileSync(partFile(folder, index));
        hash.update(bytes);
        fs.writeFileSync(output, bytes);
        total += bytes.length;
      }
      fs.closeSync(output);
      output = undefined;
      if (total !== session.meta.size || hash.digest('hex') !== session.meta.sha256) {
        fail(422, '文件完整性校验失败，请重新选择原文件。');
      }
      const attachment = save(actor, { ...session.meta, uploadId: id }, fs.readFileSync(assembled));
      if (!attachment || typeof attachment.id !== 'string' || typeof attachment.then === 'function') {
        throw new Error('附件保存没有返回有效的同步回执。');
      }
      const result = { attachment };
      atomicJson(path.join(folder, 'receipt.json'), result);
      clearParts(folder, session);
      return result;
    } finally {
      if (output !== undefined) fs.closeSync(output);
      fs.closeSync(descriptor);
      fs.rmSync(assembled, { force: true });
      fs.rmSync(lock, { force: true });
    }
  }

  function discard(actor, id) {
    let current;
    try { current = sessionFor(actor, id, true); } catch (error) {
      if (error.status === 404) return false;
      throw error;
    }
    if (liveCompletionLock(current.folder)) fail(409, '文件正在保存，请稍后删除。');
    fs.rmSync(current.folder, { recursive: true, force: true });
    return true;
  }

  function invalidate() {
    let removed = 0;
    for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
      if (!entry.isDirectory() || !uuidPattern.test(entry.name)) continue;
      const folder = checkedDirectory(entry.name);
      let session;
      try { session = readJson(path.join(folder, 'session.json')); } catch { continue; }
      if (session.id !== entry.name || typeof session.ownerId !== 'string'
          || !session.meta || !Number.isSafeInteger(session.meta.size)
          || session.meta.size <= 0 || session.meta.size > maximumSize
          || session.partCount !== Math.ceil(session.meta.size / partSize)) continue;
      fs.rmSync(folder, { recursive: true, force: true });
      removed++;
    }
    return removed;
  }

  return { create, status, putPart, complete, discard, invalidate };
}

module.exports = { createUploads };
