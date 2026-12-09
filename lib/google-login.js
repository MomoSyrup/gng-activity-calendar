'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { OAuth2Client } = require('google-auth-library');

const CERT_URL = 'https://www.googleapis.com/oauth2/v1/certs';
const MAX_TTL = 24 * 60 * 60 * 1000;
function validateBundle(bundle, now = Date.now()) {
  if (!bundle || bundle.version !== 1 || bundle.source !== CERT_URL ||
      !Number.isSafeInteger(bundle.fetchedAt) || !Number.isSafeInteger(bundle.expiresAt) ||
      bundle.fetchedAt > now + 60000 || bundle.expiresAt <= now ||
      bundle.expiresAt <= bundle.fetchedAt || bundle.expiresAt - bundle.fetchedAt > MAX_TTL) {
    throw new Error('Google certificate cache is invalid or expired');
  }
  const entries = Object.entries(bundle.certs || {});
  if (!entries.length || entries.length > 20) throw new Error('Invalid Google certificate collection');
  for (const [kid, pem] of entries) {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(kid) || typeof pem !== 'string' || pem.length > 16000) throw new Error('Invalid Google certificate');
    const cert = new crypto.X509Certificate(pem);
    if (cert.publicKey.asymmetricKeyType !== 'rsa' || Date.parse(cert.validFrom) > now || Date.parse(cert.validTo) < bundle.expiresAt) throw new Error('Google certificate is outside its validity period');
  }
  return bundle;
}
function bundleFromResponse(certs, headers, now = Date.now()) {
  const cacheControl = headers.get('cache-control') || '';
  const maxAge = Number(cacheControl.match(/(?:^|[,\s])max-age=(\d+)/i)?.[1]);
  const age = Number(headers.get('age') || '0');
  if (!Number.isFinite(maxAge) || maxAge <= 0 || !Number.isFinite(age) || age < 0 || /no-store/i.test(cacheControl)) throw new Error('Missing Google certificate cache lifetime');
  const expiresAt = now + Math.min(MAX_TTL, (maxAge - age) * 1000);
  return validateBundle({ version: 1, source: CERT_URL, fetchedAt: now, expiresAt, certs }, now);
}
function readBundle(file, now = Date.now()) {
  try {
    if (fs.statSync(file).size > 256 * 1024) return null;
    return validateBundle(JSON.parse(fs.readFileSync(file, 'utf8')), now);
  } catch { return null; }
}
function writeBundle(file, bundle, now = Date.now()) {
  validateBundle(bundle, now);
  const current = readBundle(file, now);
  if (current && current.fetchedAt > bundle.fetchedAt) return current;
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + '.' + crypto.randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temp, JSON.stringify(bundle), { mode: 0o600 });
    fs.renameSync(temp, file);
  } finally { if (fs.existsSync(temp)) fs.unlinkSync(temp); }
  return bundle;
}
function createGoogleLoginClient({ clientId, cachePath, request, now = Date.now }) {
  const client = new OAuth2Client({ clientId });
  const fetchCertificates = request || ((options) => client.transporter.request(options));
  let pending = null;
  let memory = null;
  function current() {
    const disk = readBundle(cachePath, now());
    if (disk) memory = disk;
    try { return validateBundle(memory, now()); } catch { return null; }
  }
  client.getFederatedSignonCertsAsync = async () => {
    const cached = current();
    if (cached) return { certs: cached.certs, format: 'PEM' };
    if (!pending) {
      pending = (async () => {
        try {
          const fetchedAt = now();
          const result = await fetchCertificates({ url: CERT_URL, timeout: 5000, retry: false, responseType: 'json' });
          memory = validateBundle(bundleFromResponse(result.data, result.headers, fetchedAt), now());
          try { memory = writeBundle(cachePath, memory, now()); } catch { /* Valid in-memory certificates remain usable. */ }
          return { certs: memory.certs, format: 'PEM' };
        } catch {
          const arrived = current();
          if (arrived) return { certs: arrived.certs, format: 'PEM' };
          throw Object.assign(new Error('登录验证服务暂时不可用，请稍后重试；管理员请检查 Google 证书同步状态。'), { code: 'google_certificates_unavailable' });
        }
      })().finally(() => { pending = null; });
    }
    return pending;
  };
  client.getCertificateStatus = () => {
    const bundle = current();
    return { available: !!bundle, expiresAt: bundle ? new Date(bundle.expiresAt).toISOString() : null };
  };
  return client;
}
module.exports = { CERT_URL, MAX_TTL, validateBundle, bundleFromResponse, readBundle, writeBundle, createGoogleLoginClient };
