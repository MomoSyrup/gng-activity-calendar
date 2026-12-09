'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const net = require('net');
const zlib = require('zlib');
const { execFile } = require('child_process');
const { promisify } = require('util');
const { Client } = require('ssh2');
const { isSupportedCsv, resolveCsvLayout, createReader, URL_NAME_DEPOTS } = require('../csv-reader');
const { hash } = require('../lib/p4-sync');
const exec = promisify(execFile);
const CONFIG = path.resolve(process.env.P4_AGENT_CONFIG || path.join(__dirname, '..', 'data', 'p4-agent', 'config.json'));
function remote(config, action, body = {}) {
  return new Promise((resolve, reject) => {
    const client = new Client();
    const timer = setTimeout(() => { client.destroy(); reject(new Error('bridge_timeout')); }, 90000);
    const finish = (error, value) => { clearTimeout(timer); client.end(); error ? reject(error) : resolve(value); };
    client.once('error', () => finish(new Error('bridge_unavailable')));
    client.once('ready', () => client.exec('p4-sync', (error, stream) => {
      if (error) return finish(new Error('bridge_unavailable'));
      let output = ''; let size = 0;
      stream.on('data', (chunk) => {
        size += chunk.length;
        if (size > 1024 * 1024) { stream.destroy(); finish(new Error('bridge_response_limit')); }
        else output += chunk.toString();
      });
      stream.on('close', () => {
        try {
          const value = JSON.parse(output);
          if (!value.ok) return finish(new Error('server_rejected'));
          finish(null, value.result);
        } catch { finish(new Error('bridge_invalid_response')); }
      });
      stream.end(JSON.stringify({ action, body }));
    }));
    client.connect({ host: config.host, port: Number(config.port) || 22, username: config.user,
      privateKey: fs.readFileSync(config.keyPath), hostHash: 'sha256',
      hostVerifier: (fingerprint) => config.hostFingerprints.includes(fingerprint), readyTimeout: 20000 });
  });
}
async function p4(config, args) {
  try {
    const result = await exec(config.p4Executable || 'p4', ['-p', config.p4Port, '-u', config.p4User, '-c', config.p4Client, ...args],
      { windowsHide: true, timeout: 60000, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' });
    return result.stdout;
  } catch (error) {
    const text = String(error.stderr || '') + String(error.stdout || '');
    throw new Error(/password|ticket|login|session has expired/i.test(text) ? 'p4_auth' : 'p4_unavailable');
  }
}
async function collect(config, previousRevision) {
  await p4(config, ['login', '-s']);
  const csvDepot = '//KD/Branches/RCT/Config/';
  const excelDepot = '//KD/Branches/CNSBT/Excel/Event.xlsx';
  const nameDepots = { 'Event.xlsx': excelDepot, ...URL_NAME_DEPOTS };
  const nameForDepot = Object.fromEntries(Object.entries(nameDepots).map(([name, depot]) => [depot, name]));
  const changes = await p4(config, ['changes', '-m', '1', '-s', 'submitted', csvDepot + '...', ...Object.values(nameDepots)]);
  const change = Math.max(...[...changes.matchAll(/Change (\d+)/g)].map((match) => Number(match[1])));
  if (!Number.isSafeInteger(change)) throw new Error('p4_unavailable');
  const listing = await p4(config, ['-ztag', '-Mj', 'files', csvDepot + '*@' + change, ...Object.values(nameDepots).map(depot => depot + '@' + change)]);
  const manifest = listing.trim().split(/\r?\n/).map((line) => JSON.parse(line))
    .filter((file) => file.depotFile && !['delete', 'move/delete', 'purge'].includes(file.action))
    .filter((file) => nameForDepot[file.depotFile] || isSupportedCsv(file.depotFile.slice(csvDepot.length)))
    .map((file) => ({ name: nameForDepot[file.depotFile] || file.depotFile.split('/').pop(), depot: file.depotFile, rev: Number(file.rev) }))
    .sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  if (Object.keys(nameDepots).some(name => !manifest.some(item => item.name === name))) throw new Error('invalid_data');
  resolveCsvLayout(manifest.filter(item => isSupportedCsv(item.name)).map((item) => item.name), { requireArena: true, requireBotMate: true, requireURLConfig: true });
  const revision = hash(JSON.stringify(manifest));
  if (revision === previousRevision) return { revision, change };
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'gng-p4-agent-'));
  const started = Date.now();
  try {
    fs.mkdirSync(path.join(staging, 'config'));
    const files = {}; const nameExcels = {}; let excel;
    for (const file of manifest) {
      if (Date.now() - started > 7 * 60000) throw new Error('p4_unavailable');
      const dest = path.join(staging, file.name === 'Event.xlsx' ? '' : 'config', file.name);
      // p4 print reads pinned submitted revisions; it does not sync or change the user's workspace.
      await p4(config, ['print', '-q', '-o', dest, file.depot + '#' + file.rev]);
      const bytes = fs.readFileSync(dest);
      file.sha256 = hash(bytes);
      if (file.name === 'Event.xlsx') excel = bytes.toString('base64');
      else if (Object.hasOwn(URL_NAME_DEPOTS, file.name)) nameExcels[file.name] = bytes.toString('base64');
      else files[file.name] = bytes.toString('base64');
    }
    try {
      const reader = createReader(); reader.load(path.join(staging, 'config'), path.join(staging, 'Event.xlsx'));
      if (reader.getSummary().nameWarning || !reader.getActivities().length) throw new Error('invalid_data');
    } catch { throw new Error('invalid_data'); }
    const bundle = zlib.gzipSync(JSON.stringify({ version: 2, change, revision, manifest, files, excel, nameExcels }));
    return { revision, change, bundle: bundle.toString('base64'), sha256: hash(bundle) };
  } finally {
    if (path.dirname(staging) !== os.tmpdir() || !path.basename(staging).startsWith('gng-p4-agent-')) throw new Error('Invalid staging path');
    fs.rmSync(staging, { recursive: true, force: true });
  }
}
function log(message) {
  const file = path.join(path.dirname(CONFIG), 'agent.log');
  if (fs.existsSync(file) && fs.statSync(file).size > 1024 * 1024) fs.renameSync(file, file + '.previous');
  fs.appendFileSync(file, new Date().toISOString() + ' ' + message + '\n');
}
async function tick(config) {
  const claim = await remote(config, 'claim');
  if (!claim.job) return;
  log('sync_started');
  const heartbeat = setInterval(() => remote(config, 'claim').catch(() => {}), 20000);
  try {
    let result;
    try { result = await collect(config, claim.revision); }
    catch (error) {
      const code = ['p4_auth', 'p4_unavailable', 'invalid_data'].includes(error.message) ? error.message : 'invalid_data';
      await remote(config, 'finish', { id: claim.job.id, error: code }).catch(() => {});
      log(code); return;
    }
    await remote(config, 'finish', { id: claim.job.id, ...result });
    log(result.bundle ? 'sync_success CL ' + result.change : 'no_changes');
  } finally { clearInterval(heartbeat); }
}
async function main() {
  const config = JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
  if (process.argv.includes('--once')) { await tick(config); return; }
  const guard = net.createServer((socket) => socket.end());
  guard.on('error', () => process.exit(0));
  await new Promise((resolve) => guard.listen(process.platform === 'win32' ? '\\\\.\\pipe\\gng-calendar-p4-sync-agent' : path.join(os.tmpdir(), 'gng-calendar-p4-sync-agent.sock'), resolve));
  for (;;) {
    try { await tick(config); } catch { log('connection_failed'); }
    await new Promise((resolve) => setTimeout(resolve, 15000));
  }
}
if (require.main === module) main().catch(() => { log('agent_start_failed'); process.exitCode = 1; });
module.exports = { collect, remote, tick };
