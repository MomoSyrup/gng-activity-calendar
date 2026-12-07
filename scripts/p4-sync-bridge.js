'use strict';
// This is the only command permitted by the dedicated agent SSH key.
const fs = require('fs');
const path = require('path');
const appDir = path.resolve(__dirname, '..');
const env = require('dotenv').parse(fs.readFileSync(path.join(appDir, '.env')));
async function main() {
  const chunks = []; let size = 0;
  const timer = setTimeout(() => process.exit(1), 90000);
  timer.unref();
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 24 * 1024 * 1024) throw new Error('Request too large');
    chunks.push(chunk);
  }
  const { action, body = {} } = JSON.parse(Buffer.concat(chunks));
  if (!['claim', 'finish'].includes(action)) throw new Error('Action not allowed');
  const token = fs.readFileSync(path.join(appDir, 'data', 'p4-sync', 'agent-token'), 'utf8').trim();
  const response = await fetch(`http://127.0.0.1:${Number(env.PORT) || 3000}/api/p4-sync/agent/${action}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-P4-Agent-Token': token },
    body: JSON.stringify(body), signal: AbortSignal.timeout(60000),
  });
  process.stdout.write(JSON.stringify({ ok: response.ok, result: await response.json() }));
  clearTimeout(timer);
}
main().catch(() => { process.stderr.write('P4 sync bridge failed\n'); process.exitCode = 1; });
