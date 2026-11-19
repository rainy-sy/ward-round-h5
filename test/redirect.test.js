'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const { createHttpsRedirectHandler } = require('../backend/redirect');

const targetOrigin = 'https://ward.example.test:9443';

async function setup(t) {
  const server = http.createServer(createHttpsRedirectHandler(targetOrigin));
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  }));
  return ({ method = 'GET', path = '/', headers = {}, body } = {}) => new Promise((resolve, reject) => {
    const request = http.request({
      hostname: '127.0.0.1', port: server.address().port, method, path,
      headers, timeout: 10000
    }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('error', reject);
      response.on('end', () => resolve({
        status: response.statusCode, headers: response.headers,
        body: Buffer.concat(chunks).toString('utf8')
      }));
    });
    request.on('error', reject);
    request.on('timeout', () => request.destroy(new Error('临时重定向测试连接超时')));
    request.end(body);
  });
}

test('GET固定跳转目标并原样保留路径、查询与编码，HEAD不返回正文', async t => {
  const send = await setup(t);
  for (const path of [
    '/', '/index.html?from=phone&tab=teaching',
    '/records/%E6%95%99%E5%AD%A6?name=a%20b&next=https%3A%2F%2Fother.test%2Fx',
    '/api/state?from=2026-11-19&to=2026-11-20'
  ]) {
    const response = await send({ path });
    assert.equal(response.status, 302);
    assert.equal(response.headers.location, targetOrigin + path);
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.equal(response.headers['set-cookie'], undefined);
    assert.equal(response.body, '');
  }
  const head = await send({ method: 'HEAD', path: '/records?id=123' });
  assert.equal(head.status, 302);
  assert.equal(head.headers.location, targetOrigin + '/records?id=123');
  assert.equal(head.body, '');
});

test('Host与Origin等输入无法改变固定目标，绝对地址和不安全路径被拒绝', async t => {
  const send = await setup(t);
  const host = await send({
    path: '/teaching?month=2026-11',
    headers: { Host: 'attacker.test:8080', Origin: 'https://attacker.test',
      'X-Forwarded-Host': 'attacker.test', 'X-Forwarded-Proto': 'http' }
  });
  assert.equal(host.status, 302);
  assert.equal(host.headers.location, targetOrigin + '/teaching?month=2026-11');
  for (const path of [
    '//attacker.test/path', '/\\attacker.test/path', 'http://attacker.test/path',
    '/%2f%2fattacker.test/path', '/path%5cattacker', '/path%0d%0aInjected%3Ayes',
    '/path?value=%00', '/bad%encoding', '/path#fragment'
  ]) {
    const response = await send({ path });
    assert.equal(response.status, 400, path);
    assert.equal(response.headers.location, undefined, path);
    assert.equal(response.headers['set-cookie'], undefined, path);
    assert.equal(response.headers['cache-control'], 'no-store');
  }
  const head = await send({ method: 'HEAD', path: '//attacker.test' });
  assert.equal(head.status, 400);
  assert.equal(head.body, '');
});

test('写请求统一426并关闭连接，不转交正文或回显Cookie及凭据', async t => {
  const send = await setup(t);
  const secret = 'private-upload-and-password';
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
    const response = await send({
      method, path: '/api/session',
      headers: {
        'Content-Type': 'application/json', Cookie: 'session=private-cookie',
        Authorization: 'Bearer private-token'
      },
      body: JSON.stringify({ password: secret, notes: secret })
    });
    assert.equal(response.status, 426);
    assert.equal(response.headers.location, undefined);
    assert.equal(response.headers['set-cookie'], undefined);
    assert.equal(response.headers.connection, 'close');
    assert.equal(response.headers['cache-control'], 'no-store');
    const result = JSON.parse(response.body);
    assert.equal(result.canonicalOrigin, targetOrigin);
    assert.match(result.error, /HTTPS.*重新登录.*重新提交/);
    assert.ok(!response.body.includes(secret));
    assert.ok(!response.body.includes('private-cookie'));
    assert.ok(!response.body.includes('private-token'));
  }
});

test('目标必须为独立HTTPS origin，拒绝账号、路径、查询、片段及模糊写法', () => {
  for (const target of [
    undefined, '', 'http://ward.test', '//ward.test', 'https:ward.test',
    'https://user:password@ward.test', 'https://@ward.test',
    'https://ward.test/path', 'https://ward.test/%2e',
    'https://ward.test?x=1', 'https://ward.test?', 'https://ward.test#x', 'https://ward.test#',
    ' https://ward.test', 'https://ward.test\n', 'https://ward.test\\evil.test',
    'https://ward.test:99999'
  ]) {
    assert.throws(() => createHttpsRedirectHandler(target), /HTTPS/, String(target));
  }
  assert.equal(typeof createHttpsRedirectHandler('https://ward.test/'), 'function');
  assert.equal(typeof createHttpsRedirectHandler('https://[::1]:9443'), 'function');
});
