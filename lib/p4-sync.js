'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { isSupportedCsv, resolveCsvLayout, createReader, URL_NAME_DEPOTS } = require('../csv-reader');
const INTERVAL = 5 * 60 * 1000;
const LEASE = 10 * 60 * 1000;
const hash = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

function atomicJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = file + '.' + crypto.randomUUID() + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(value), { mode: 0o600 });
  fs.renameSync(temp, file);
}
function readJson(file, fallback) {
  if (!fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
function activePaths(dataDir) {
  const active = readJson(path.join(dataDir, 'p4-sync', 'active.json'), null);
  if (!active) return null;
  if (!/^[a-f0-9-]{36}$/.test(active.directory)) throw new Error('Invalid P4 dataset pointer');
  const root = path.join(dataDir, 'p4-sync', 'versions', active.directory);
  return { ...active, csvDir: path.join(root, 'config'), excelPath: path.join(root, 'Event.xlsx') };
}
function decode(value) {
  if (typeof value !== 'string' || !value.length || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) throw new Error('Invalid base64 file');
  return Buffer.from(value, 'base64');
}
function installDataset(dataDir, encoded, expectedHash) {
  const bytes = decode(encoded);
  if (hash(bytes) !== expectedHash) throw new Error('Bundle checksum mismatch');
  const payload = JSON.parse(zlib.gunzipSync(bytes, { maxOutputLength: 32 * 1024 * 1024 }));
  if (payload.version !== 2 || !Number.isSafeInteger(payload.change) || payload.change <= 0 || !Array.isArray(payload.manifest)) throw new Error('Invalid P4 manifest');
  const names = Object.keys(payload.files || {});
  if (names.some((name) => !isSupportedCsv(name))) throw new Error('Missing or unexpected regional CSV files');
  const layout = resolveCsvLayout(names);
  const { regions } = layout;
  if (!regions.includes('CN')) throw new Error('Missing CN regional CSV files');
  const nameExcels = payload.nameExcels || {};
  const extraNames = Object.keys(nameExcels);
  if (extraNames.some(name => !Object.hasOwn(URL_NAME_DEPOTS, name))) throw new Error('Unexpected name workbook');
  if (layout.hasURLConfig && Object.keys(URL_NAME_DEPOTS).some(name => !extraNames.includes(name))) throw new Error('Missing URL name workbooks');
  const expected = new Set([...names, 'Event.xlsx', ...extraNames]);
  if (payload.manifest.length !== expected.size) throw new Error('Incomplete revision manifest');
  for (const item of payload.manifest) {
    const depot = item.name === 'Event.xlsx' ? '//KD/Branches/CNSBT/Excel/Event.xlsx' : URL_NAME_DEPOTS[item.name] || '//KD/Branches/RCT/Config/' + item.name;
    if (!expected.delete(item.name) || item.depot !== depot || !Number.isSafeInteger(item.rev) || item.rev < 1 || !/^[a-f0-9]{64}$/.test(item.sha256)) throw new Error('Invalid file revision');
  }
  const revision = hash(JSON.stringify(payload.manifest.map(({ name, depot, rev }) => ({ name, depot, rev }))));
  if (revision !== payload.revision) throw new Error('Revision fingerprint mismatch');
  const previous = activePaths(dataDir);
  if (previous?.hasArena && !layout.hasArena) throw new Error('Arena CSV removal requires review');
  if (previous?.hasBotMate && !layout.hasBotMate) throw new Error('BotMate CSV removal requires review');
  if (previous?.hasURLConfig && !layout.hasURLConfig) throw new Error('URLConfig CSV removal requires review');
  // Dropping a server silently would hide activities. Require an explicit reviewed migration.
  if (previous && previous.regions.some((region) => !regions.includes(region.code))) throw new Error('Region removal requires review');
  const directory = crypto.randomUUID();
  const versions = path.join(dataDir, 'p4-sync', 'versions');
  const root = path.join(versions, directory);
  fs.mkdirSync(path.join(root, 'config'), { recursive: true });
  let committed = false;
  try {
    for (const item of payload.manifest) {
      const content = decode(item.name === 'Event.xlsx' ? payload.excel : nameExcels[item.name] || payload.files[item.name]);
      if (hash(content) !== item.sha256) throw new Error('File checksum mismatch');
      fs.writeFileSync(path.join(root, item.name === 'Event.xlsx' ? '' : 'config', item.name), content);
    }
    const reader = createReader();
    reader.load(path.join(root, 'config'), path.join(root, 'Event.xlsx'));
    const summary = reader.getSummary();
    if (summary.nameWarning) throw new Error('Invalid CNSBT name workbook');
    if (!reader.getActivities().length) throw new Error('Empty P4 activity dataset');
    const active = { directory, revision, change: payload.change, activatedAt: new Date().toISOString(), regions: summary.regions, fileCount: names.length, hasArena: layout.hasArena, hasBotMate: layout.hasBotMate, hasURLConfig: layout.hasURLConfig };
    atomicJson(path.join(root, 'manifest.json'), payload.manifest);
    atomicJson(path.join(dataDir, 'p4-sync', 'active.json'), active);
    committed = true;
    // Keep the current dataset and two previous complete snapshots.
    try {
      const old = fs.readdirSync(versions).filter((name) => /^[a-f0-9-]{36}$/.test(name) && name !== directory)
        .sort((a, b) => fs.statSync(path.join(versions, b)).mtimeMs - fs.statSync(path.join(versions, a)).mtimeMs);
      old.slice(2).forEach((name) => fs.rmSync(path.join(versions, name), { recursive: true, force: true }));
    } catch { /* Retention failure must not roll back an already committed dataset. */ }
    return active;
  } finally {
    if (!committed) fs.rmSync(root, { recursive: true, force: true });
  }
}

function createSyncManager(dataDir, options = {}) {
  const now = options.now || Date.now;
  const stateFile = path.join(dataDir, 'p4-sync', 'state.json');
  const tokenFile = path.join(dataDir, 'p4-sync', 'agent-token');
  let state = readJson(stateFile, {});
  const save = () => atomicJson(stateFile, state);
  function enabled() { return fs.existsSync(tokenFile); }
  function expire() {
    if (state.job && now() - state.job.startedAt >= LEASE) {
      state.job = null; state.status = 'failed'; state.error = '同步超时，保留上一次成功数据'; save();
    }
  }
  function status() {
    expire();
    const active = activePaths(dataDir);
    return { enabled: enabled(), status: state.job ? 'running' : state.queued ? 'queued' : state.status || 'idle',
      agentOnline: !!state.heartbeatAt && now() - state.heartbeatAt < 60000,
      heartbeatAt: state.heartbeatAt || null, lastAttemptAt: state.lastAttemptAt || null,
      lastSuccessAt: state.lastSuccessAt || null, error: state.error || '',
      nextCheckAt: (state.lastAttemptAt || now()) + INTERVAL, intervalSeconds: INTERVAL / 1000,
      active: active && { change: active.change, activatedAt: active.activatedAt, fileCount: active.fileCount, regions: active.regions } };
  }
  function authorize(token) {
    if (!enabled() || typeof token !== 'string') return false;
    const expected = fs.readFileSync(tokenFile, 'utf8').trim();
    return Buffer.byteLength(token) === Buffer.byteLength(expected) && crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expected));
  }
  function request() {
    if (!enabled()) throw Object.assign(new Error('同步代理尚未配置'), { status: 503 });
    expire();
    if (!state.job && !state.queued) { state.queued = true; save(); }
    return status();
  }
  function claim() {
    expire(); state.heartbeatAt = now();
    if (!state.job && (state.queued || !state.lastAttemptAt || now() - state.lastAttemptAt >= INTERVAL)) {
      state.job = { id: crypto.randomUUID(), startedAt: now() };
      state.lastAttemptAt = now(); state.queued = false; state.error = '';
      save();
      return { job: state.job, revision: activePaths(dataDir)?.revision || null };
    }
    save(); return { job: null };
  }
  function finish(body) {
    expire();
    if (!state.job || body.id !== state.job.id) throw Object.assign(new Error('同步任务已过期'), { status: 409 });
    try {
      if (body.error) throw new Error(({ p4_auth: 'P4 登录已过期，请在这台电脑的 P4V 或命令行重新登录', p4_unavailable: 'P4 不可达，请检查公司网络和 P4 登录', invalid_data: 'P4 数据校验失败，保留上一次成功数据' })[body.error] || '同步失败，保留上一次成功数据');
      if (body.bundle) installDataset(dataDir, body.bundle, body.sha256);
      else if (!body.revision || body.revision !== activePaths(dataDir)?.revision) throw new Error('未提供有效的 P4 数据版本');
      state.status = 'success'; state.error = ''; state.lastSuccessAt = now();
    } catch (error) {
      state.status = 'failed'; state.error = error.message; throw error;
    } finally {
      state.job = null; state.heartbeatAt = now(); save();
    }
    return status();
  }
  return { status, authorize, request, claim, finish };
}
module.exports = { activePaths, atomicJson, installDataset, createSyncManager, hash };
