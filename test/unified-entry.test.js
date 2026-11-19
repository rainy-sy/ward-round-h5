'use strict';

const assert = require('node:assert/strict');
const { mkdtempSync, realpathSync, rmSync } = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const test = require('node:test');
const { startServer } = require('../server');
const { createTestTls } = require('./support/tls.cjs');

const origin = 'https://localhost';
const passwords = { admin: 'unified-entry-admin-only', 'staff-medicine': 'unified-entry-staff-only' };
const close = server => !server.listening ? Promise.resolve()
  : new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));

async function listen(server, port = 0) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  return server.address().port;
}

function fixture(t) {
  const root = realpathSync(os.tmpdir());
  const directory = mkdtempSync(path.join(root, 'ward-unified-entry-'));
  const servers = [];
  t.after(async () => {
    for (const server of servers.reverse()) await close(server);
    const resolved = realpathSync(directory);
    assert.equal(path.dirname(resolved), root);
    assert.ok(path.basename(resolved).startsWith('ward-unified-entry-'));
    rmSync(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const tls = createTestTls(directory);
  const options = { port: 0, host: '127.0.0.1', dataDirectory: path.join(directory, 'data'),
    passwords, publicOrigin: origin, tlsKey: tls.tlsKey, tlsCert: tls.tlsCert,
    httpRedirectPorts: [0], reminderIntervalMs: 0,
    clock: () => new Date('2026-11-18T12:00:00+08:00') };
  return { directory, tls, options, track(server) { servers.push(server); return server; },
    async start(patch = {}) { return this.track(await startServer({ ...options, ...patch })); } };
}

function request(server, { secure = false, method = 'GET', endpoint = '/', body, cookie, ca, headers = {} } = {}) {
  const bytes = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const outgoing = (secure ? https : http).request({
      host: '127.0.0.1', port: server.address().port, path: endpoint, method, agent: false,
      ...(secure ? { ca, servername: 'localhost' } : {}),
      headers: { Host: secure ? 'localhost' : '127.0.0.1:' + server.address().port,
        ...(cookie ? { Cookie: cookie } : {}),
        ...(bytes ? { 'Content-Type': 'application/json', 'Content-Length': bytes.length } : {}), ...headers }
    }, incoming => {
      const chunks = [];
      incoming.on('data', bytes => chunks.push(bytes));
      incoming.once('error', reject);
      incoming.once('end', () => resolve({ status: incoming.statusCode, headers: incoming.headers,
        body: Buffer.concat(chunks).toString('utf8') }));
    });
    outgoing.once('error', reject);
    outgoing.setTimeout(10000, () => outgoing.destroy(new Error('Unified entry test request timed out.')));
    outgoing.end(bytes);
  });
}

async function login(server, tls, username = 'staff-medicine') {
  const response = await request(server, { secure: true, ca: tls.ca, method: 'POST', endpoint: '/api/session',
    headers: { Origin: origin }, body: { username, password: passwords[username] } });
  assert.equal(response.status, 200, response.body);
  const header = response.headers['set-cookie'][0];
  assert.match(header, /; Secure(?:;|$)/);
  assert.match(header, /; HttpOnly(?:;|$)/);
  assert.match(header, /; SameSite=Strict(?:;|$)/);
  return header.split(';')[0];
}

function snapshot(directory) {
  const database = new DatabaseSync(path.join(directory, 'data', 'ward-round.sqlite'), { readOnly: true });
  try {
    return { state: database.prepare('SELECT key, value FROM app_state ORDER BY key').all(),
      sessions: database.prepare('SELECT token_hash, user_id, expires_at FROM app_sessions ORDER BY token_hash').all(),
      audit: database.prepare('SELECT * FROM app_audit ORDER BY id').all() };
  } finally { database.close(); }
}

async function assertAvailable(port) {
  const probe = http.createServer();
  try { assert.equal(await listen(probe, port), port); }
  finally { await close(probe); }
}

test('旧 HTTP 的 GET 和 HEAD 跳转到唯一 HTTPS 地址，TLS 登录及同源会话可用', async t => {
  const f = fixture(t);
  const server = await f.start();
  assert.equal(server.httpRedirectServers.length, 1);
  const redirect = server.httpRedirectServers[0];
  const endpoint = '/index.html?type=teaching&title=%E6%9F%A5%E6%88%BF&value=a%20b';
  const get = await request(redirect, { endpoint });
  assert.equal(get.status, 302);
  assert.equal(get.headers.location, origin + endpoint);
  assert.equal(get.headers['set-cookie'], undefined);
  const head = await request(redirect, { method: 'HEAD', endpoint });
  assert.equal(head.status, 302);
  assert.equal(head.headers.location, origin + endpoint);
  assert.equal(head.body, '');
  const cookie = await login(server, f.tls);
  const state = await request(server, { secure: true, ca: f.tls.ca, cookie, endpoint: '/api/state' });
  assert.equal(state.status, 200, state.body);
  assert.equal(JSON.parse(state.body).users.find(user => user.id === 'staff-medicine').deptId, 'medicine');
  assert.equal((await request(server, { secure: true, ca: f.tls.ca, cookie, endpoint: '/api/session' })).status, 200);
});

test('旧 HTTP 的登录及上报 POST 均返回 426，不创建会话或更改业务数据', async t => {
  const f = fixture(t);
  const server = await f.start();
  const redirect = server.httpRedirectServers[0];
  assert.ok(redirect?.listening);
  const cookie = await login(server, f.tls);
  const before = snapshot(f.directory);
  const oldLogin = await request(redirect, { method: 'POST', endpoint: '/api/session',
    body: { username: 'admin', password: passwords.admin } });
  assert.equal(oldLogin.status, 426, oldLogin.body);
  assert.equal(oldLogin.headers['set-cookie'], undefined);
  assert.equal(oldLogin.headers.location, undefined, '写请求不能自动重放到 HTTPS');
  const oldRecord = await request(redirect, { method: 'POST', endpoint: '/api/records', cookie,
    body: { type: 'non-teaching', date: '2026-11-18', teacherId: 'teacher-medicine-1',
      topic: '不得通过旧 HTTP 写入', attachments: [], requestId: 'blocked-old-http-record' } });
  assert.equal(oldRecord.status, 426, oldRecord.body);
  assert.deepEqual(snapshot(f.directory), before);
});

test('关闭主 HTTPS 服务先关闭旧入口，主端口与全部别名端口都释放', async t => {
  const f = fixture(t);
  const server = await f.start({ httpRedirectPorts: [0, 0] });
  const aliases = server.httpRedirectServers;
  assert.equal(aliases.length, 2);
  const ports = [server.address().port, ...aliases.map(alias => alias.address().port)];
  const events = [];
  aliases.forEach((alias, index) => alias.once('close', () => events.push('alias-' + index)));
  server.once('close', () => events.push('main'));
  await close(server);
  assert.ok(aliases.every(alias => !alias.listening));
  assert.equal(events.at(-1), 'main', '别名必须先于主服务 close 事件释放，防止清理后仍接受旧入口请求');
  assert.equal(events.length, aliases.length + 1);
  for (const port of ports) await assertAvailable(port);
});

test('别名端口被占用时，回滚主 HTTPS 和已打开别名，同时保留原占用服务', async t => {
  const f = fixture(t);
  const occupied = f.track(http.createServer((request, response) => response.end('external fixture listener')));
  const occupiedPort = await listen(occupied);
  const mainReservation = f.track(http.createServer());
  const aliasReservation = f.track(http.createServer());
  const mainPort = await listen(mainReservation);
  const aliasPort = await listen(aliasReservation);
  await close(mainReservation);
  await close(aliasReservation);
  await assert.rejects(f.start({ port: mainPort, httpRedirectPorts: [aliasPort, occupiedPort] }),
    error => error.code === 'EADDRINUSE');
  await assertAvailable(mainPort);
  await assertAvailable(aliasPort);
  assert.ok(occupied.listening);
  const response = await request(occupied);
  assert.equal(response.status, 200);
  assert.equal(response.body, 'external fixture listener');
});

test('HTTP 跳转端口仅允许在明确配置的 HTTPS 公共入口下启用', async t => {
  const f = fixture(t);
  for (const publicOrigin of [undefined, 'http://localhost']) {
    await assert.rejects(f.start({ publicOrigin, tlsKey: undefined, tlsCert: undefined }), /HTTPS/i);
  }
});
