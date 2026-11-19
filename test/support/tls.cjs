'use strict';

// Test certificates are generated inside each fixture and never reused by the app.
const { existsSync, readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function createTestTls(directory) {
  const candidates = [process.env.WARD_ROUND_TEST_OPENSSL,
    'D:/anaconda3/Library/bin/openssl.exe',
    'C:/Program Files/Git/usr/bin/openssl.exe', 'openssl'].filter(Boolean);
  const executable = candidates.find(candidate => {
    if (candidate.includes('/') && !existsSync(candidate)) return false;
    const result = spawnSync(candidate, ['version'], { windowsHide: true, encoding: 'utf8' });
    return !result.error && result.status === 0;
  });
  if (!executable) throw new Error('HTTPS regression tests require OpenSSL (or WARD_ROUND_TEST_OPENSSL).');
  const keyPath = path.join(directory, 'test-only.key');
  const certPath = path.join(directory, 'test-only.crt');
  const configPath = path.join(directory, 'test-only.cnf');
  writeFileSync(configPath, [
    '[req]', 'prompt = no', 'distinguished_name = dn', 'x509_extensions = extensions',
    '[dn]', 'CN = localhost',
    '[extensions]', 'subjectAltName = DNS:localhost,IP:127.0.0.1',
    'basicConstraints = critical,CA:TRUE',
    'keyUsage = critical,digitalSignature,keyEncipherment,keyCertSign',
    'extendedKeyUsage = serverAuth', ''
  ].join('\n'));
  const generated = spawnSync(executable, ['req', '-x509', '-newkey', 'rsa:2048', '-sha256', '-nodes',
    '-days', '1', '-keyout', keyPath, '-out', certPath, '-config', configPath],
  { windowsHide: true, encoding: 'utf8' });
  if (generated.error || generated.status !== 0) {
    throw new Error('Could not generate temporary HTTPS test certificate: '
      + (generated.error?.message || generated.stderr));
  }
  return { tlsKey: keyPath, tlsCert: certPath, ca: readFileSync(certPath) };
}

module.exports = { createTestTls };
