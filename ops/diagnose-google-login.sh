#!/usr/bin/env bash
set -Eeuo pipefail
cd "${APP_DIR:-/opt/gng-activity-calendar}"
node <<'NODE'
require('dotenv').config({ quiet: true });
const dns = require('dns').promises;
const https = require('https');
const { OAuth2Client } = require('google-auth-library');
function codes(error) {
  return { name: error.name, code: error.code || null, causeCode: error.cause?.code || null,
    nested: (error.errors || error.cause?.errors || []).map(item => item.code).filter(Boolean), status: error.response?.status || null };
}
async function probe(label, url, direct) {
  const client = new OAuth2Client({ transporterOptions: { timeout: 10000, retry: false } });
  const start = Date.now();
  try {
    const result = await client.transporter.request({ url, timeout: 10000, retry: false,
      ...(direct ? { agent: new https.Agent({ family: 4 }) } : {}) });
    console.log(JSON.stringify({ label, ok: true, status: result.status, durationMs: Date.now() - start,
      cacheControl: result.headers.get('cache-control'), keys: Object.keys(result.data || {}).length }));
  } catch (error) { console.log(JSON.stringify({ label, ok: false, durationMs: Date.now() - start, ...codes(error) })); }
}
(async () => {
  console.log(JSON.stringify({ node: process.version, time: new Date().toISOString(), loginEnabled: process.env.GOOGLE_LOGIN_ENABLED,
    httpsProxyConfigured: !!(process.env.HTTPS_PROXY || process.env.https_proxy), httpProxyConfigured: !!(process.env.HTTP_PROXY || process.env.http_proxy),
    allProxyConfigured: !!(process.env.ALL_PROXY || process.env.all_proxy), tlsVerificationDisabled: process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0' }));
  for (const host of ['www.googleapis.com', 'accounts.google.com']) {
    try { console.log(JSON.stringify({ host, addresses: await dns.lookup(host, { all: true }) })); }
    catch (error) { console.log(JSON.stringify({ host, ...codes(error) })); }
  }
  await Promise.all([
    probe('certificates-default', 'https://www.googleapis.com/oauth2/v1/certs', false),
    probe('certificates-direct-ipv4', 'https://www.googleapis.com/oauth2/v1/certs', true),
    probe('openid-configuration', 'https://accounts.google.com/.well-known/openid-configuration', false),
  ]);
})();
NODE
