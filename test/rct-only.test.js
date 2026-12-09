'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');
const { once } = require('events');
const { randomBytes } = require('crypto');
const XLSX = require('xlsx');
const appAuth = require('../lib/app-auth');
const { writeRegion, writeArena, writeBotMate, writeUrlConfig, writeUrlNames } = require('../test-support/csv-fixtures');

test('RCT-only server preserves RCT data and rejects retired environments', { timeout: 30000 }, async (t) => {
  const root = path.resolve(__dirname, '..');
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'gng-rct-only-'));
  let child;
  let logs = '';
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    assert.equal(path.dirname(path.resolve(fixture)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(fixture).startsWith('gng-rct-only-'));
    fs.rmSync(fixture, { recursive: true, force: true });
  });

  for (const file of ['server.js', 'csv-reader.js', 'excel-reader.js', 'seatalk-bot.js', 'alpha-knowledge-sync.js', 'package.json']) {
    fs.copyFileSync(path.join(root, file), path.join(fixture, file));
  }
  for (const dir of ['config', 'lib', 'shared', 'public']) {
    fs.cpSync(path.join(root, dir), path.join(fixture, dir), { recursive: true });
  }
  const dataDir = path.join(fixture, 'data');
  fs.mkdirSync(dataDir);
  const configPath = path.join(dataDir, 'environment-config.json');
  const rct = {
    eventExcelOverridePath: path.join(fixture, 'missing-rct.xlsx'),
    primarySheetSources: [{ spreadsheetId: 'retired-sheet', worksheet: 'retired' }],
    includeConfigSource: false,
    configSource: {},
  };
  fs.writeFileSync(configPath, JSON.stringify({ environments: { rct, dev: {
    eventExcelOverridePath: path.join(fixture, 'must-not-read-dev.xlsx'),
  } } }));
  const rctActivities = [{ name: 'RCT fixture', startDate: '2026-12-01', endDate: '2026-12-31', types: [], rewards: [] }];
  fs.writeFileSync(path.join(dataDir, 'activity-snapshot-rct.json'), JSON.stringify(rctActivities));
  fs.writeFileSync(path.join(dataDir, 'activity-snapshot-rct-excel.json'), JSON.stringify(rctActivities));
  const devSnapshot = '[{"name":"Retired fixture"}]';
  fs.writeFileSync(path.join(dataDir, 'activity-snapshot-dev.json'), devSnapshot);

  const portServer = net.createServer();
  portServer.listen(0, '127.0.0.1');
  await once(portServer, 'listening');
  const port = portServer.address().port;
  await new Promise((resolve) => portServer.close(resolve));
  const secret = randomBytes(32).toString('hex');
  // Only OS-level variables are inherited; no real credentials or integrations.
  const childEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(path|systemroot|windir|temp|tmp|home|userprofile)$/i.test(key)));
  const launchOptions = {
    cwd: fixture,
    env: {
      ...childEnv, NODE_PATH: path.join(root, 'node_modules'), PORT: String(port),
      GOOGLE_LOGIN_ENABLED: 'true', GOOGLE_LOGIN_CLIENT_ID: 'fixture',
      EVENT_CSV_DIR: path.join(dataDir, 'config', 'rct'),
      APP_SESSION_SECRET: secret, APP_OWNER_EMAILS: 'owner@example.invalid',
      HTTPS_PROXY: 'http://127.0.0.1:1',
    },
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  };
  async function launch() {
    logs = '';
    child = spawn(process.execPath, ['server.js'], launchOptions);
    child.stdout.on('data', (chunk) => { logs += chunk; });
    child.stderr.on('data', (chunk) => { logs += chunk; });
    for (let attempt = 0; attempt < 100; attempt++) {
      if (/initial_data_(loaded|unavailable)/.test(logs)) return;
      assert.equal(child.exitCode, null, logs);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.fail('Server startup timed out: ' + logs);
  }
  await launch();
  const base = `http://127.0.0.1:${port}`;
  async function request(route, options = {}, email = 'owner@example.invalid') {
    const token = appAuth.createSignedToken({ sub: email, email, exp: Date.now() + 60000 }, secret);
    return fetch(base + route, {
      ...options,
      headers: { Cookie: `${appAuth.SESSION_COOKIE_NAME}=${token}`, ...options.headers },
      signal: AbortSignal.timeout(5000),
    });
  }
  assert.match(logs, /initial_data_unavailable/);

  await t.test('Google certificate outage returns a service error without exposing credentials or issuing a session', async () => {
    const response = await fetch(base + '/api/auth/google', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ credential: 'fixture-token-must-not-appear-in-response' }), signal: AbortSignal.timeout(7000) });
    assert.equal(response.status, 503);
    assert.equal(response.headers.has('set-cookie'), false);
    const result = await response.json();
    assert.equal(result.error, 'google_certificates_unavailable');
    assert.match(result.message, /登录验证服务暂时不可用/);
    assert.doesNotMatch(JSON.stringify(result), /fixture-token|googleapis/);
    assert.doesNotMatch(logs, /fixture-token-must-not-appear-in-response/);
  });

  await t.test('P4 manual sync requires admin and the agent endpoint rejects unscoped callers', async () => {
    assert.equal((await fetch(base + '/api/p4-sync', { method: 'POST' })).status, 401);
    assert.equal((await request('/api/p4-sync', { method: 'POST' }, 'viewer@example.invalid')).status, 403);
    assert.equal((await request('/api/p4-sync', { method: 'POST' })).status, 503);
    assert.equal((await request('/api/p4-sync/agent/claim', { method: 'POST' })).status, 403);
    const status = await (await request('/api/p4-sync')).json();
    assert.equal(status.enabled, false);
  });

  await t.test('ignores legacy Sheets configuration and snapshots without requiring Sheets credentials', async () => {
    const response = await request('/api/calendar');
    assert.equal(response.status, 200);
    const calendar = await response.json();
    assert.equal(calendar.environment.key, 'rct');
    assert.deepEqual(calendar.activities, []);
    assert.equal(calendar.environment.source, 'csv');
    assert.equal('primarySheetSources' in calendar.environment, false);
    const health = await (await request('/healthz')).json();
    assert.deepEqual(health.snapshotActivities, { rct: 0 });
    assert.equal(health.dataSource, 'csv');
    assert.equal(health.initialLoadComplete, false);
    assert.ok(health.lastPollError);
    assert.equal((await request('/readyz')).status, 503);
    assert.doesNotMatch(logs, /must-not-read-dev|"environment":"dev"/);
    assert.equal((await request('/api/calendar?env=rct')).status, 200);
  });

  await t.test('rejects retired environments on reads and writes without changing RCT', async () => {
    const before = fs.readFileSync(configPath, 'utf8');
    for (const route of ['/api/calendar', '/api/data', '/api/environment-config', '/api/event-upload']) {
      const response = await request(route + '?env=dev', { method: route === '/api/event-upload' ? 'POST' : 'GET' });
      assert.equal(response.status, 400, route);
      assert.equal((await response.json()).error, 'unsupported_environment');
    }
    const response = await request('/api/environment-config?env=rct', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ env: 'dev' }),
    });
    assert.equal(response.status, 400);
    assert.equal(fs.readFileSync(configPath, 'utf8'), before);
  });

  await t.test('retains authentication and admin-only writes', async () => {
    assert.equal((await fetch(base + '/api/calendar')).status, 401);
    assert.equal((await request('/api/environment-config', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    }, 'reader@example.invalid')).status, 403);
    assert.equal((await request('/api/event-upload', { method: 'POST' }, 'reader@example.invalid')).status, 403);
  });

  await t.test('rejects retired Sheets configuration and raw data APIs', async () => {
    const response = await request('/api/environment-config', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ primarySheetSources: [], includeConfigSource: false, configSource: {} }),
    });
    assert.equal(response.status, 410);
    assert.equal((await request('/api/data')).status, 410);
  });

  await t.test('uploads target RCT and a multipart DEV selector cannot overwrite it', async () => {
    writeRegion(path.join(dataDir, 'config', 'rct'), 'CN');
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([[], [], [], ['EventID', 'EventName', '', 'StartTime', 'EndTime'], ['活动ID', '活动名', '活动备注'], [1, 'fixture', 'RCT fixture', 50000, 60000]]), 'EventSetting');
    const bytes = XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
    const form = new FormData();
    form.append('eventFile', new Blob([bytes]), 'Event.xlsx');
    const response = await request('/api/event-upload', { method: 'POST', body: form });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).environment, 'rct');
    const calendar = await (await request('/api/calendar')).json();
    assert.equal(calendar.activities.length, 1);
    assert.equal(calendar.activities[0].eventId, 1);
    assert.equal(calendar.activities[0].name, 'RCT fixture');
    assert.equal(calendar.activities[0].startDate, '2026-12-01');
    const health = await (await request('/healthz')).json();
    assert.deepEqual(health.regions.map(({ code, activities }) => ({ code, activities })), [{ code: 'CN', activities: 1 }]);
    assert.equal((await request('/api/calendar?region=CN')).status, 200);
    assert.equal((await request('/api/calendar?region=ZZ')).status, 400);
    assert.equal(calendar.activities[0].source, 'EventSetting_CN.csv');
    const saved = JSON.parse(fs.readFileSync(configPath));
    assert.deepEqual(Object.keys(saved.environments), ['rct']);
    assert.deepEqual(Object.keys(saved.environments.rct), ['eventExcelOverridePath']);
    assert.equal((await request('/readyz')).status, 200);
    const uploadPath = path.join(dataDir, 'uploads', 'rct-Event.xlsx');
    assert.deepEqual(fs.readFileSync(uploadPath), bytes);
    const before = fs.readFileSync(configPath, 'utf8');
    const retiredForm = new FormData();
    retiredForm.append('eventFile', new Blob(['must not replace RCT']), 'Event.xlsx');
    retiredForm.append('env', 'dev');
    assert.equal((await request('/api/event-upload', { method: 'POST', body: retiredForm })).status, 400);
    assert.deepEqual(fs.readFileSync(uploadPath), bytes);
    assert.equal(fs.readFileSync(configPath, 'utf8'), before);
    assert.equal(fs.readFileSync(path.join(dataDir, 'activity-snapshot-dev.json'), 'utf8'), devSnapshot);
    assert.equal(fs.existsSync(path.join(dataDir, 'uploads', 'dev-Event.xlsx')), false);
  });
  await t.test('invalid workbooks cannot replace the current RCT file or activities', async () => {
    const uploadPath = path.join(dataDir, 'uploads', 'rct-Event.xlsx');
    const before = fs.readFileSync(uploadPath);
    const invalid = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(invalid, XLSX.utils.aoa_to_sheet([['unrelated']]), 'WrongSheet');
    const form = new FormData();
    form.append('eventFile', new Blob([XLSX.write(invalid, { type: 'buffer', bookType: 'xlsx' })]), 'Event.xlsx');
    assert.equal((await request('/api/event-upload', { method: 'POST', body: form })).status, 400);
    assert.deepEqual(fs.readFileSync(uploadPath), before);
    assert.equal((await (await request('/api/calendar')).json()).activities.length, 1);
  });

  await t.test('restart without CSV uses only the new CSV snapshot and reports degradation', async () => {
    const exited = once(child, 'exit');
    child.kill();
    await exited;
    fs.renameSync(path.join(dataDir, 'config', 'rct'), path.join(dataDir, 'config', 'previous-rct'));
    await launch();
    const calendar = await (await request('/api/calendar')).json();
    assert.equal(calendar.activities.length, 1);
    assert.equal(calendar.activities[0].source, 'EventSetting_CN.csv');
    const health = await (await request('/healthz')).json();
    assert.equal(health.usingSnapshot, true);
    assert.ok(health.lastPollError);
    assert.equal((await request('/readyz')).status, 200);
  });

  await t.test('empty CSV clears activities; Excel cannot restore rows or dates', async () => {
    writeRegion(path.join(dataDir, 'config', 'rct'), 'CN', []);
    const empty = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(empty, XLSX.utils.aoa_to_sheet([['Event ID']]), 'EventSetting');
    const form = new FormData();
    form.append('eventFile', new Blob([XLSX.write(empty, { type: 'buffer', bookType: 'xlsx' })]), 'Event.xlsx');
    assert.equal((await request('/api/event-upload', { method: 'POST', body: form })).status, 200);
    assert.deepEqual((await (await request('/api/calendar')).json()).activities, []);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dataDir, 'activity-snapshot-rct-csv.json'))), []);
    assert.equal((await request('/readyz')).status, 200);
  });

  await t.test('P4 agent installs a complete snapshot live, rejects invalid uploads and retains it after restart', async () => {
    const { hash } = require('../lib/p4-sync');
    const zlib = require('zlib');
    const csv = path.join(fixture, 'p4-input'); writeRegion(csv, 'CN'); writeRegion(csv, 'SG');
    writeArena(csv); writeBotMate(csv); writeUrlConfig(csv, 'CN'); writeUrlConfig(csv, 'SG'); writeUrlNames(csv);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([[], [], [], ['EventID', 'EventName', ''], ['活动ID', '活动名', '活动备注'], [1, 'P4_NAME', 'P4 同步活动']]), 'EventSetting');
    const excel = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    const files = Object.fromEntries(fs.readdirSync(csv).filter(name => name.endsWith('.csv')).map((name) => [name, fs.readFileSync(path.join(csv, name)).toString('base64')]));
    const { URL_NAME_DEPOTS } = require('../csv-reader');
    const nameExcels = Object.fromEntries(Object.keys(URL_NAME_DEPOTS).map(name => [name, fs.readFileSync(path.join(csv, name)).toString('base64')]));
    const manifest = [...Object.keys(files), ...Object.keys(nameExcels), 'Event.xlsx'].sort().map((name) => ({ name, depot: name === 'Event.xlsx' ? '//KD/Branches/CNSBT/Excel/Event.xlsx' : URL_NAME_DEPOTS[name] || '//KD/Branches/RCT/Config/' + name, rev: 1 }));
    const revision = hash(JSON.stringify(manifest));
    manifest.forEach((item) => { item.sha256 = hash(item.name === 'Event.xlsx' ? excel : Buffer.from(nameExcels[item.name] || files[item.name], 'base64')); });
    const bundle = zlib.gzipSync(JSON.stringify({ version: 2, change: 123, revision, manifest, files, nameExcels, excel: excel.toString('base64') }));
    fs.mkdirSync(path.join(dataDir, 'p4-sync'), { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'p4-sync', 'agent-token'), 'isolated-agent-token');
    const agentRequest = (action, body) => fetch(base + '/api/p4-sync/agent/' + action, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-P4-Agent-Token': 'isolated-agent-token' }, body: JSON.stringify(body || {}) });
    assert.equal((await request('/api/p4-sync', { method: 'POST' })).status, 202);
    const claim = await (await agentRequest('claim')).json();
    assert.equal((await agentRequest('finish', { id: claim.job.id, bundle: bundle.toString('base64'), sha256: hash(bundle) })).status, 200);
    let calendar = await (await request('/api/calendar')).json();
    assert.equal(calendar.activities.length, 8);
    assert.equal(calendar.activities.filter(a => a.namespace === 'Arena').length, 2);
    assert.equal(calendar.activities.filter(a => a.namespace === 'BotMate').length, 2);
    assert.equal(calendar.activities.filter(a => a.namespace === 'URLConfig').length, 2);
    assert.equal(calendar.activities.find(a => a.namespace === 'URLConfig').name, '网页活动名称');
    assert.equal(calendar.activities[0].name, 'P4 同步活动');
    assert.equal(calendar.environment.nameMappingManagedByP4, true);
    assert.equal((await (await request('/healthz')).json()).usingSnapshot, false);
    await request('/api/p4-sync', { method: 'POST' });
    const badClaim = await (await agentRequest('claim')).json();
    assert.equal((await agentRequest('finish', { id: badClaim.job.id, bundle: 'eA==', sha256: 'bad' })).status, 400);
    assert.equal((await (await request('/api/calendar')).json()).activities.length, 8);
    const exited = once(child, 'exit'); child.kill(); await exited; await launch();
    calendar = await (await request('/api/calendar')).json();
    assert.equal(calendar.activities.length, 8);
    assert.equal(calendar.activities[0].name, 'P4 同步活动');
    assert.equal((await (await request('/api/p4-sync')).json()).active.change, 123);
  });

});
