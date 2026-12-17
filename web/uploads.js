(function (global) {
  'use strict';

  const initialHash = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
  ];
  const constants = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];
  const cachePrefix = 'ward-round-upload-v1:';
  const memoryCache = new Map();
  const inFlight = new Map();

  function rotate(value, bits) {
    return (value >>> bits) | (value << (32 - bits));
  }

  function sha256(input) {
    const bytes = input instanceof Uint8Array
      ? input : new Uint8Array(input.buffer || input, input.byteOffset || 0, input.byteLength);
    const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64;
    const hash = [...initialHash];
    const words = new Uint32Array(64);
    const lowLength = bytes.length * 8 >>> 0;
    const highLength = Math.floor(bytes.length / 0x20000000);
    const byteAt = (offset) => {
      if (offset < bytes.length) return bytes[offset];
      if (offset === bytes.length) return 0x80;
      if (offset >= paddedLength - 8) {
        const position = offset - (paddedLength - 8);
        return (position < 4 ? highLength : lowLength) >>> ((3 - position % 4) * 8) & 0xff;
      }
      return 0;
    };
    for (let block = 0; block < paddedLength; block += 64) {
      for (let index = 0; index < 16; index++) {
        const offset = block + index * 4;
        words[index] = (byteAt(offset) << 24) | (byteAt(offset + 1) << 16)
          | (byteAt(offset + 2) << 8) | byteAt(offset + 3);
      }
      for (let index = 16; index < 64; index++) {
        const first = rotate(words[index - 15], 7) ^ rotate(words[index - 15], 18) ^ (words[index - 15] >>> 3);
        const second = rotate(words[index - 2], 17) ^ rotate(words[index - 2], 19) ^ (words[index - 2] >>> 10);
        words[index] = words[index - 16] + first + words[index - 7] + second;
      }
      let [a, b, c, d, e, f, g, h] = hash;
      for (let index = 0; index < 64; index++) {
        const sum = rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25);
        const choose = (e & f) ^ (~e & g);
        const first = h + sum + choose + constants[index] + words[index] >>> 0;
        const second = (rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22))
          + ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
        h = g;
        g = f;
        f = e;
        e = d + first >>> 0;
        d = c;
        c = b;
        b = a;
        a = first + second >>> 0;
      }
      [a, b, c, d, e, f, g, h].forEach((value, index) => { hash[index] = hash[index] + value >>> 0; });
    }
    return hash.map((word) => word.toString(16).padStart(8, '0')).join('');
  }

  async function digest(bytes) {
    if (global.crypto?.subtle?.digest) {
      try {
        const result = new Uint8Array(await global.crypto.subtle.digest('SHA-256', bytes));
        return Array.from(result, (byte) => byte.toString(16).padStart(2, '0')).join('');
      } catch { /* HTTP 页面仍可使用下方的本地校验实现。 */ }
    }
    return sha256(bytes);
  }

  function failure(status, message) {
    if (status === 401) global.dispatchEvent?.(new Event('round:session-expired'));
    return Object.assign(new Error(message), { status });
  }

  async function request(url, options = {}, timeoutMs = 35_000) {
    const controller = new global.AbortController();
    const timer = global.setTimeout(() => controller.abort(), timeoutMs);
    let response;
    let body;
    try {
      response = await global.fetch(url, { ...options, credentials: 'same-origin', signal: controller.signal });
      body = await response.json().catch(error => {
        if (controller.signal.aborted) throw error;
        return null;
      });
    } catch {
      if (controller.signal.aborted) {
        throw failure(408, '附件服务响应超时。请稍后再次提交，系统会查询并接续本次上传。');
      }
      throw failure(0, '无法连接上传服务，请检查网络后重新选择同一文件继续上传。');
    } finally {
      global.clearTimeout(timer);
    }
    if (!response.ok) {
      const detail = body?.error?.message || body?.message || body?.error;
      throw failure(response.status, response.status === 401
        ? '登录已失效，请重新登录后继续。'
        : typeof detail === 'string' ? detail : '上传失败，请重新选择同一文件继续上传。');
    }
    if (!body || typeof body !== 'object') throw failure(502, '上传服务返回的数据无效，请稍后重试。');
    return body;
  }

  function cacheRead(key) {
    if (memoryCache.has(key)) return memoryCache.get(key);
    try {
      const value = JSON.parse(global.localStorage?.getItem(key) || 'null');
      if (value && typeof value.id === 'string') return value;
    } catch { /* 浏览器限制本地存储时仍可完成本次上传。 */ }
    return null;
  }

  function cacheWrite(key, value) {
    memoryCache.set(key, value);
    try { global.localStorage?.setItem(key, JSON.stringify(value)); } catch { /* 保留当前页面内的续传信息。 */ }
  }

  function cacheRemove(key) {
    memoryCache.delete(key);
    try { global.localStorage?.removeItem(key); } catch { /* 不影响已经保存的服务端附件。 */ }
  }

  function progress(callback, phase, loaded, total, resumed) {
    try {
      callback?.({ phase, loaded, total, percent: total ? Math.round(loaded / total * 100) : 0, resumed });
    } catch { /* 进度显示失败不改变文件保存结果。 */ }
  }

  async function upload(blob, meta, key, callback) {
    let ticket;
    const cached = cacheRead(key);
    if (cached) {
      try { ticket = await request('/api/uploads/' + encodeURIComponent(cached.id)); } catch (error) {
        if (![404, 410].includes(error.status)) throw error;
        cacheRemove(key);
      }
    }
    if (!ticket) {
      ticket = await request('/api/uploads', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(meta)
      });
      cacheWrite(key, { id: ticket.id });
    }
    if (ticket.completed && ticket.attachment?.id) {
      cacheRemove(key);
      progress(callback, 'complete', blob.size, blob.size, true);
      return ticket.attachment;
    }
    if (typeof ticket.id !== 'string' || ticket.partSize !== 1024 * 1024
        || ticket.partCount !== Math.ceil(blob.size / ticket.partSize)
        || !Array.isArray(ticket.received)
        || ticket.received.some((index) => !Number.isSafeInteger(index) || index < 0 || index >= ticket.partCount)) {
      throw failure(502, '上传分片信息无效，请稍后重试。');
    }
    const received = new Set(ticket.received);
    let loaded = [...received].reduce((total, index) =>
      total + Math.min(ticket.partSize, blob.size - index * ticket.partSize), 0);
    const resumed = received.size > 0;
    progress(callback, 'uploading', loaded, blob.size, resumed);
    for (let index = 0; index < ticket.partCount; index++) {
      if (received.has(index)) continue;
      const start = index * ticket.partSize;
      const part = blob.slice(start, Math.min(start + ticket.partSize, blob.size));
      await request('/api/uploads/' + encodeURIComponent(ticket.id) + '/parts/' + index, {
        method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: part
      });
      loaded += part.size;
      progress(callback, 'uploading', loaded, blob.size, resumed);
    }
    progress(callback, 'saving', loaded, blob.size, resumed);
    const result = await request('/api/uploads/' + encodeURIComponent(ticket.id) + '/complete', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
    }, 90_000);
    if (!result.attachment?.id) throw failure(502, '附件保存结果无效，请重新选择同一文件重试。');
    cacheRemove(key);
    progress(callback, 'complete', blob.size, blob.size, resumed);
    return result.attachment;
  }

  async function send(blob, options = {}) {
    if (!blob || typeof blob.arrayBuffer !== 'function' || typeof blob.slice !== 'function' || !blob.size) {
      throw failure(400, '请选择有效的非空文件。');
    }
    const { user } = await request('/api/session');
    if (!user?.id) throw failure(401, '请先登录再上传文件。');
    progress(options.onProgress, 'hashing', 0, blob.size, false);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const sha = await digest(bytes);
    // 录音器给出的类型可能带编解码参数（audio/webm;codecs=opus），上报主类型即可。
    const declaredType = String(options.type || blob.type || '').split(';')[0].trim().toLowerCase();
    const meta = {
      name: options.name || blob.name || '附件',
      type: declaredType,
      size: blob.size,
      sha256: sha,
      ...(options.deferWatermark ? {deferWatermark:true} : {}),
      ...(options.capture ? {capture:true} : {}),
      deptId: options.deptId ?? user.deptId,
      ...(options.recordId === undefined ? {} : { recordId: options.recordId }),
      ...(options.teacherId === undefined ? {} : { teacherId: options.teacherId })
    };
    const key = cachePrefix + JSON.stringify([user.id, meta.name, meta.type, meta.size, sha, meta.deptId,
      meta.teacherId || '',meta.capture||false,meta.deferWatermark||false, ...(meta.recordId ? [meta.recordId] : [])]);
    if (inFlight.has(key)) return inFlight.get(key);
    const pending = upload(blob, meta, key, options.onProgress);
    inFlight.set(key, pending);
    try { return await pending; } finally { inFlight.delete(key); }
  }

  const api = { send, sha256 };
  global.RoundUploads = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(globalThis);
