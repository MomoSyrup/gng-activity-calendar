'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib');
const XLSX = require('xlsx');
const { writeRegion, writeArena, writeBotMate, writeUrlConfig, writeUrlNames } = require('../test-support/csv-fixtures');
const { URL_NAME_DEPOTS } = require('../csv-reader');
const { createSyncManager, installDataset, activePaths, hash } = require('../lib/p4-sync');
const { spawn } = require('child_process');
const { once } = require('events');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gng-p4-test-'));
  t.after(() => {
    assert.equal(path.dirname(dir), os.tmpdir());
    assert.ok(path.basename(dir).startsWith('gng-p4-test-'));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}
function payload(dir, rev = 1) {
  const csv = path.join(dir, 'input'); writeRegion(csv, 'CN'); writeRegion(csv, 'SG');
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    [], [], [], ['EventID', 'EventName', ''], ['活动ID', '活动名', '活动备注'], [1, 'TXT_TEST', '同步测试活动'],
  ]), 'EventSetting');
  const excel = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  const files = Object.fromEntries(fs.readdirSync(csv).filter(name => name.endsWith('.csv')).map((name) => [name, fs.readFileSync(path.join(csv, name)).toString('base64')]));
  const nameExcels = Object.fromEntries(Object.keys(URL_NAME_DEPOTS).filter(name => fs.existsSync(path.join(csv, name))).map(name => [name, fs.readFileSync(path.join(csv, name)).toString('base64')]));
  const manifest = [...Object.keys(files), ...Object.keys(nameExcels), 'Event.xlsx'].sort().map((name) => ({ name,
    depot: name === 'Event.xlsx' ? '//KD/Branches/CNSBT/Excel/Event.xlsx' : URL_NAME_DEPOTS[name] || '//KD/Branches/RCT/Config/' + name, rev }));
  const revision = hash(JSON.stringify(manifest));
  manifest.forEach((item) => { item.sha256 = hash(item.name === 'Event.xlsx' ? excel : Buffer.from(nameExcels[item.name] || files[item.name], 'base64')); });
  return { version: 2, change: rev, revision, manifest, files, nameExcels, excel: excel.toString('base64') };
}
function encoded(value) {
  const bytes = zlib.gzipSync(JSON.stringify(value));
  return { bundle: bytes.toString('base64'), sha256: hash(bytes) };
}
test('restricted bridge rejects unsupported actions promptly without waiting for its request timeout', { timeout: 5000 }, async (t) => {
  const dir = fixture(t);
  fs.mkdirSync(path.join(dir, 'scripts'));
  fs.copyFileSync(path.join(__dirname, '../scripts/p4-sync-bridge.js'), path.join(dir, 'scripts/p4-sync-bridge.js'));
  fs.writeFileSync(path.join(dir, '.env'), 'PORT=1\n');
  const child = spawn(process.execPath, [path.join(dir, 'scripts/p4-sync-bridge.js')], {
    env: { ...process.env, NODE_PATH: path.join(__dirname, '../node_modules') }, windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  let stderr = ''; child.stderr.on('data', (chunk) => { stderr += chunk; });
  const done = once(child, 'exit');
  child.stdin.end(JSON.stringify({ action: 'unpermitted' }));
  const [code] = await done;
  assert.equal(code, 1); assert.match(stderr, /P4 sync bridge failed/);
});
test('P4 dataset changes CSV and names together and preserves the active snapshot on validation failure', (t) => {
  const dir = fixture(t); const value = payload(dir); const data = path.join(dir, 'data');
  const install = (body) => { const input = encoded(body); return installDataset(data, input.bundle, input.sha256); };
  install(value);
  const before = activePaths(data);
  assert.equal(before.regions.length, 2);
  assert.ok(fs.existsSync(before.csvDir)); assert.ok(fs.existsSync(before.excelPath));
  for (const bad of [
    { ...value, files: { ...value.files, '../outside.csv': 'eA==' } },
    { ...value, excel: Buffer.from('not a workbook').toString('base64') },
    { ...value, revision: '0'.repeat(64) },
    { ...value, manifest: value.manifest.slice(1) },
  ]) {
    assert.throws(() => install(bad));
    assert.deepEqual(activePaths(data), before);
  }
  const next = install(payload(dir, 2));
  assert.notEqual(next.directory, before.directory);
  assert.ok(fs.existsSync(before.excelPath));
  for (let rev = 3; rev <= 5; rev++) install(payload(dir, rev));
  assert.equal(fs.readdirSync(path.join(data, 'p4-sync', 'versions')).length, 3);
});
test('P4 bundles install global arena files atomically and reject partial or downgraded arena snapshots', (t) => {
  const dir = fixture(t); const data = path.join(dir, 'data');
  const old = payload(dir); const oldBundle = encoded(old);
  installDataset(data, oldBundle.bundle, oldBundle.sha256);
  writeArena(path.join(dir, 'input'));
  const expanded = payload(dir, 2); const expandedBundle = encoded(expanded);
  const installed = installDataset(data, expandedBundle.bundle, expandedBundle.sha256);
  assert.equal(installed.hasArena, true); assert.equal(installed.fileCount, 31);
  assert.deepEqual(installed.regions.map(r => r.activities), [2, 2]);
  const before = activePaths(data);
  assert.throws(() => installDataset(data, oldBundle.bundle, oldBundle.sha256), /Arena CSV removal/);
  const missing = structuredClone(expanded);
  delete missing.files['ArenaPointCapStrategy.csv'];
  const bad = encoded(missing);
  assert.throws(() => installDataset(data, bad.bundle, bad.sha256), /Missing arena CSV/);
  assert.deepEqual(activePaths(data), before);
});
test('P4 bundles retain bot mate data when an old agent or incomplete export is uploaded', (t) => {
  const dir = fixture(t); const data = path.join(dir, 'data');
  const oldBundle = encoded(payload(dir));
  installDataset(data, oldBundle.bundle, oldBundle.sha256);
  writeArena(path.join(dir, 'input')); writeBotMate(path.join(dir, 'input'));
  const expanded = payload(dir, 2); const bundle = encoded(expanded);
  const installed = installDataset(data, bundle.bundle, bundle.sha256);
  assert.equal(installed.hasBotMate, true); assert.equal(installed.fileCount, 36);
  assert.deepEqual(installed.regions.map(r => r.activities), [3, 3]);
  const before = activePaths(data);
  const missing = structuredClone(expanded); delete missing.files['BotMateClassPool.csv'];
  const bad = encoded(missing);
  assert.throws(() => installDataset(data, bad.bundle, bad.sha256), /Missing botmate CSV/);
  fs.readdirSync(path.join(dir, 'input')).filter(n => n.startsWith('BotMate')).forEach(n => fs.renameSync(path.join(dir, 'input', n), path.join(dir, n)));
  const downgraded = encoded(payload(dir, 3));
  assert.throws(() => installDataset(data, downgraded.bundle, downgraded.sha256), /BotMate CSV removal/);
  assert.deepEqual(activePaths(data), before);
});

test('P4 URL datasets atomically include regional CSV and verified name workbooks, rejecting incomplete or downgraded bundles', (t) => {
  const dir = fixture(t); const data = path.join(dir, 'data'); const oldBundle = encoded(payload(dir));
  installDataset(data, oldBundle.bundle, oldBundle.sha256);
  const csv = path.join(dir, 'input'); writeUrlConfig(csv, 'CN'); writeUrlConfig(csv, 'SG'); writeUrlNames(csv);
  const value = payload(dir, 2); const bundle = encoded(value);
  const active = installDataset(data, bundle.bundle, bundle.sha256);
  assert.equal(active.hasURLConfig, true); assert.equal(active.fileCount, 28);
  assert.deepEqual(active.regions.map(r => r.activities), [2, 2]);
  const before = activePaths(data);
  assert.ok(fs.existsSync(path.join(before.csvDir, 'URLConfig.CNSBT.xlsx')));
  const badName = structuredClone(value); badName.nameExcels['URLConfig.RCT.xlsx'] = Buffer.from('bad').toString('base64');
  const badSource = structuredClone(value); badSource.manifest.find(i => i.name === 'URLConfig.CNSBT.xlsx').depot = '//KD/Branches/DEV/Excel/URLConfig.xlsx';
  const missing = structuredClone(value); delete missing.nameExcels['URLConfig.RCT.xlsx'];
  const badPath = structuredClone(value); badPath.nameExcels['../bad.xlsx'] = 'eA==';
  for (const bad of [badName, badSource, missing, badPath]) {
    const candidate = encoded(bad); assert.throws(() => installDataset(data, candidate.bundle, candidate.sha256));
    assert.deepEqual(activePaths(data), before);
  }
  assert.throws(() => installDataset(data, oldBundle.bundle, oldBundle.sha256), /URLConfig CSV removal/);
});

test('P4 queue deduplicates requests, recovers expired leases, persists state and reports auth expiry/offline', (t) => {
  const dir = fixture(t); const data = path.join(dir, 'data');
  let now = 1000000;
  const manager = createSyncManager(data, { now: () => now });
  assert.equal(manager.authorize(''), false);
  assert.throws(manager.request, /尚未配置/);
  fs.mkdirSync(path.join(data, 'p4-sync'), { recursive: true });
  fs.writeFileSync(path.join(data, 'p4-sync', 'agent-token'), 'test-token');
  assert.equal(manager.authorize('test-token'), true);
  assert.equal(manager.authorize('错误令牌xxxxxx'), false);
  manager.request(); manager.request();
  const first = manager.claim();
  assert.ok(first.job); assert.equal(manager.claim().job, null);
  manager.request();
  const blob = encoded(payload(dir));
  manager.finish({ id: first.job.id, ...blob });
  assert.equal(manager.status().status, 'success');
  assert.equal(manager.claim().job, null);
  manager.request(); const second = manager.claim();
  manager.finish({ id: second.job.id, revision: activePaths(data).revision });
  assert.equal(manager.status().lastSuccessAt, now);
  now += 300001;
  const failed = manager.claim();
  assert.throws(() => manager.finish({ id: failed.job.id, error: 'p4_auth' }), /登录已过期/);
  assert.equal(manager.status().status, 'failed');
  assert.equal(manager.status().lastSuccessAt, 1000000);
  now += 60001; assert.equal(manager.status().agentOnline, false);
  manager.request(); const expired = manager.claim();
  now += 600001;
  assert.equal(manager.status().status, 'failed');
  const fresh = manager.claim();
  assert.notEqual(fresh.job.id, expired.job.id);
  assert.throws(() => manager.finish({ id: expired.job.id, ...blob }), /已过期/);
  const restarted = createSyncManager(data, { now: () => now });
  assert.equal(restarted.claim().job, null);
  restarted.finish({ id: fresh.job.id, revision: activePaths(data).revision });
  assert.equal(restarted.status().active.change, 1);
});
