'use strict';
const path = require('path');
const fs = require('fs');
const { CERT_URL, bundleFromResponse, validateBundle, writeBundle } = require('../lib/google-login');
async function main() {
  const [mode, target, input] = process.argv.slice(2);
  if (!target || !['download', 'install'].includes(mode)) throw new Error('Usage: refresh-google-certificates.js download TARGET | install APP_DIR INPUT');
  let bundle;
  if (mode === 'download') {
    const startedAt = Date.now();
    const response = await fetch(CERT_URL, { redirect: 'error', signal: AbortSignal.timeout(15000), headers: { 'Cache-Control': 'no-cache' } });
    if (!response.ok) throw new Error('Official Google certificate endpoint returned ' + response.status);
    bundle = bundleFromResponse(await response.json(), response.headers, startedAt);
    writeBundle(path.resolve(target), bundle);
  } else {
    if (!input || fs.statSync(input).size > 256 * 1024) throw new Error('Invalid certificate bundle file');
    bundle = validateBundle(JSON.parse(fs.readFileSync(input, 'utf8')));
    bundle = writeBundle(path.join(path.resolve(target), 'data', 'auth', 'google-signing-certificates.json'), bundle);
  }
  console.log(JSON.stringify({ certificateKeys: Object.keys(bundle.certs).length, expiresAt: new Date(bundle.expiresAt).toISOString(), source: CERT_URL }));
}
main().catch((error) => { console.error(error.message); process.exitCode = 1; });
