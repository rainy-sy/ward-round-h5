'use strict';

const { randomBytes, timingSafeEqual } = require('node:crypto');

const cookieName = 'ward_round_dingtalk_auth';
const lifetime = 10 * 60;
const maximumPending = 1024;
const statePattern = /^[A-Za-z0-9_-]{16,160}$/;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const allowedRoutes = new Set(['home', 'teaching', 'non-teaching', 'bedside', 'other']);

function cookie(value, maxAge, secure) {
  return `${cookieName}=${value}; Path=/api/integrations/dingtalk/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`
    + (secure ? '; Secure' : '');
}

function cookieToken(header) {
  for (const entry of (header || '').split(';')) {
    const [name, token] = entry.trim().split('=');
    if (name === cookieName && tokenPattern.test(token || '')) return token;
  }
  return null;
}

function createDingtalkAuth({ clock = () => new Date() } = {}) {
  const pending = new Map();

  function issue(state, secure, route) {
    if (typeof state !== 'string' || !statePattern.test(state)) throw new Error('钉钉授权状态无效。');
    const now = Number(clock());
    for (const [token, entry] of pending) {
      if (entry.expiresAt <= now) pending.delete(token);
    }
    if (pending.size >= maximumPending) pending.delete(pending.keys().next().value);
    const token = randomBytes(32).toString('base64url');
    let returnRoute = allowedRoutes.has(route) ? route : 'home';
    if (route?.startsWith('task?')) {
      const id = new URLSearchParams(route.slice(5)).get('id');
      if (id && id.length <= 256) returnRoute = 'task?' + new URLSearchParams({ id });
    }
    pending.set(token, { state, route: returnRoute, expiresAt: now + lifetime * 1000 });
    return cookie(token, lifetime, secure);
  }

  function consume(header, state) {
    const token = cookieToken(header);
    const entry = pending.get(token);
    if (entry && entry.expiresAt <= Number(clock())) pending.delete(token);
    if (entry && pending.has(token) && typeof state === 'string' && statePattern.test(state)
      && entry.state.length === state.length && timingSafeEqual(Buffer.from(entry.state), Buffer.from(state))) {
      pending.delete(token);
      return entry.route;
    }
    throw Object.assign(new Error('钉钉登录校验已失效，请返回原浏览器重新发起扫码登录。'), { status: 400 });
  }

  return { issue, consume };
}

module.exports = { createDingtalkAuth };
