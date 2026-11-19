'use strict';

function canonicalOrigin(value) {
  if (typeof value !== 'string' || !/^https:\/\/[^/?#\\\s]+\/?$/i.test(value) || value.includes('@')) {
    throw new Error('HTTPS 跳转目标须为完整站点地址，不能包含账号、路径、查询或片段。');
  }
  let target;
  try { target = new URL(value); } catch {
    throw new Error('HTTPS 跳转目标格式无效。');
  }
  if (target.protocol !== 'https:' || !target.hostname || target.username || target.password
      || target.pathname !== '/' || target.search || target.hash) {
    throw new Error('HTTPS 跳转目标须为完整站点地址。');
  }
  return target.origin;
}

function safeTarget(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')
      || /[\\#\x00-\x20\x7f]/.test(value)
      || /%(?:0[0-9a-f]|1[0-9a-f]|7f|5c)/i.test(value)
      || /%(?![0-9a-f]{2})/i.test(value)) return false;
  const pathname = value.split('?')[0];
  try {
    const decoded = decodeURIComponent(pathname);
    return !decoded.startsWith('//') && !/[\\\x00-\x1f\x7f]/.test(decoded);
  } catch {
    return false;
  }
}

function createHttpsRedirectHandler(targetOrigin) {
  const origin = canonicalOrigin(targetOrigin);

  function json(request, response, status, message) {
    const body = JSON.stringify({ error: message, canonicalOrigin: origin });
    response.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      Connection: 'close'
    });
    response.end(request.method === 'HEAD' ? undefined : body);
  }

  return function redirect(request, response) {
    request.resume();
    response.removeHeader('Set-Cookie');
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    if (!['GET', 'HEAD'].includes(request.method)) {
      json(request, response, 426, '请刷新页面，通过 HTTPS 入口重新登录并重新提交。');
      return;
    }
    if (!safeTarget(request.url)) {
      json(request, response, 400, '请求地址无效，请使用 HTTPS 入口。');
      return;
    }
    response.writeHead(302, { Location: origin + request.url, 'Content-Length': 0 });
    response.end();
  };
}

module.exports = { createHttpsRedirectHandler };
