'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { CERT_URL, validateBundle, bundleFromResponse, writeBundle, createGoogleLoginClient } = require('../lib/google-login');

test('Google signing certificate cache preserves identity verification during an upstream outage', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gng-google-login-'));
  t.after(() => {
    assert.equal(path.dirname(dir), os.tmpdir());
    assert.ok(path.basename(dir).startsWith('gng-google-login-'));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const openssl = process.platform === 'win32' ? 'C:/Program Files/Git/usr/bin/openssl.exe' : 'openssl';
  execFileSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=Isolated-Google-Login-Test', '-days', '2',
    '-keyout', path.join(dir, 'test-key.pem'), '-out', path.join(dir, 'test-cert.pem')], { stdio: 'pipe', windowsHide: true });
  const pem = fs.readFileSync(path.join(dir, 'test-cert.pem'), 'utf8');
  const privateKey = fs.readFileSync(path.join(dir, 'test-key.pem'));
  let now = Date.now();
  const initialNow = now;
  const bundle = { version: 1, source: CERT_URL, fetchedAt: now, expiresAt: now + 600000, certs: { 'test-key': pem } };
  const cachePath = path.join(dir, 'cache.json');
  let calls = 0;
  const unavailable = async () => { calls++; throw new Error('ETIMEDOUT'); };
  const createClient = () => createGoogleLoginClient({ clientId: 'expected-audience', cachePath, request: unavailable, now: () => now });
  const seconds = Math.floor(now / 1000);
  function token(overrides = {}, kid = 'test-key') {
    const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const data = encode({ alg: 'RS256', kid }) + '.' + encode({ iss: 'https://accounts.google.com', aud: 'expected-audience', sub: 'fixture',
      email: 'fixture@garena.com', email_verified: true, iat: seconds, exp: seconds + 600, ...overrides });
    return data + '.' + crypto.sign('RSA-SHA256', Buffer.from(data), privateKey).toString('base64url');
  }
  const verify = (client, idToken) => client.verifyIdToken({ idToken, audience: 'expected-audience' });
  writeBundle(cachePath, bundle, now);
  const client = createClient();
  await t.test('valid signed identity is accepted from fresh disk certificates without a network request', async () => {
    assert.equal((await verify(client, token())).getPayload().email, 'fixture@garena.com');
    assert.equal((await verify(createClient(), token())).getPayload().sub, 'fixture');
    assert.equal(calls, 0);
  });
  await t.test('signature, audience, issuer and expiration checks remain enforced', async () => {
    const value = token(); const parts = value.split('.'); parts[2] = 'AAAA';
    await assert.rejects(verify(client, parts.join('.')), /Invalid token signature/);
    await assert.rejects(verify(client, token({ aud: 'wrong-audience' })), /Wrong recipient/);
    await assert.rejects(verify(client, token({ iss: 'https://attacker.invalid' })), /Invalid issuer/);
    await assert.rejects(verify(client, token({ iat: seconds - 7200, exp: seconds - 3600 })), /Token used too late/);
  });
  await t.test('expired certificates fail closed during an outage', async () => {
    now = bundle.expiresAt + 1;
    await assert.rejects(verify(client, token()), { code: 'google_certificates_unavailable' });
    assert.equal(client.getCertificateStatus().available, false);
    now = initialNow;
  });
  await t.test('atomic rotation is observed without restarting the login client', async () => {
    writeBundle(cachePath, { ...bundle, fetchedAt: now + 1, certs: { 'rotated-key': pem } }, now);
    assert.equal((await verify(client, token({}, 'rotated-key'))).getPayload().sub, 'fixture');
    await assert.rejects(verify(client, token()), /No pem found/);
  });
  await t.test('Age reduces cache lifetime and malformed or expired bundles cannot replace valid keys', () => {
    const response = bundleFromResponse({ 'test-key': pem }, new Headers({ 'cache-control': 'public, max-age=600', age: '100' }), now);
    assert.equal(response.expiresAt - now, 500000);
    const before = fs.readFileSync(cachePath, 'utf8');
    for (const invalid of [
      { ...bundle, source: 'https://attacker.invalid' },
      { ...bundle, expiresAt: now },
      { ...bundle, expiresAt: now + 25 * 3600000 },
      { ...bundle, fetchedAt: now + 120000 },
      { ...bundle, certs: { fake: 'not a certificate' } },
    ]) assert.throws(() => writeBundle(cachePath, invalid, now));
    assert.equal(fs.readFileSync(cachePath, 'utf8'), before);
    assert.throws(() => bundleFromResponse(bundle.certs, new Headers({ 'cache-control': 'max-age=1', age: '10' }), now));
    assert.throws(() => bundleFromResponse(bundle.certs, new Headers(), now));
    assert.throws(() => validateBundle({ ...bundle, certs: {} }, now));
  });
  await t.test('concurrent cache misses share one bounded fetch and persist the fetched certificates', async () => {
    let requests = 0;
    const freshPath = path.join(dir, 'fresh.json');
    const fresh = createGoogleLoginClient({ clientId: 'expected-audience', cachePath: freshPath, now: () => now,
      request: async (options) => {
        requests++;
        assert.equal(options.url, CERT_URL); assert.equal(options.retry, false); assert.equal(options.timeout, 5000);
        await new Promise(resolve => setTimeout(resolve, 10));
        return { data: bundle.certs, headers: new Headers({ 'cache-control': 'max-age=600' }) };
      } });
    await Promise.all([verify(fresh, token()), verify(fresh, token()), verify(fresh, token())]);
    assert.equal(requests, 1); assert.ok(fs.existsSync(freshPath));
  });
  await t.test('a response that expires during download cannot extend the trusted lifetime', async () => {
    const slow = createGoogleLoginClient({ clientId: 'expected-audience', cachePath: path.join(dir, 'slow.json'), now: () => now,
      request: async () => { now += 2000; return { data: bundle.certs, headers: new Headers({ 'cache-control': 'max-age=1' }) }; } });
    await assert.rejects(verify(slow, token()), { code: 'google_certificates_unavailable' });
    assert.equal(slow.getCertificateStatus().available, false);
    now = initialNow;
  });
});
