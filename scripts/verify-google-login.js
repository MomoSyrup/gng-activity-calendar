'use strict';
const path = require('path');
const fs = require('fs');
const { createGoogleLoginClient } = require('../lib/google-login');
async function main() {
  const appDir = path.resolve(process.argv[2] || path.join(__dirname, '..'));
  const env = require('dotenv').parse(fs.readFileSync(path.join(appDir, '.env')));
  if (!/^(true|1|yes|on)$/i.test(env.GOOGLE_LOGIN_ENABLED || '')) { console.log('Google login disabled; skipping certificate check'); return; }
  const client = createGoogleLoginClient({ clientId: env.GOOGLE_LOGIN_CLIENT_ID,
    cachePath: path.join(appDir, 'data', 'auth', 'google-signing-certificates.json'),
    request: async () => { throw new Error('Verification must use locally installed official certificates'); } });
  const { certs } = await client.getFederatedSignonCertsAsync();
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const credential = [encode({ alg: 'RS256', kid: Object.keys(certs)[0] }), encode({ iss: 'https://accounts.google.com', aud: env.GOOGLE_LOGIN_CLIENT_ID, sub: 'deployment-verification' }), 'AAAA'].join('.');
  try {
    await client.verifyIdToken({ idToken: credential, audience: env.GOOGLE_LOGIN_CLIENT_ID });
    throw new Error('An invalid signature was accepted');
  } catch (error) {
    if (!error.message.startsWith('Invalid token signature:')) throw new Error('Official certificate signature verification failed');
  }
  const response = await fetch(`http://127.0.0.1:${env.PORT || 3000}/api/auth/google`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ credential }), signal: AbortSignal.timeout(8000),
  });
  const result = await response.json();
  if (response.status !== 401 || result.error !== 'google_login_rejected' || response.headers.has('set-cookie')) throw new Error('Login signature rejection check failed');
  const health = await (await fetch(`http://127.0.0.1:${env.PORT || 3000}/healthz`, { signal: AbortSignal.timeout(5000) })).json();
  if (!health.googleLogin?.certificates?.available) throw new Error('Live Google certificate cache is unavailable');
  console.log(JSON.stringify({ googleLoginCertificatesVerified: true, invalidSignatureRejected: true, ...health.googleLogin.certificates }));
}
main().catch((error) => { console.error(error.message); process.exitCode = 1; });
