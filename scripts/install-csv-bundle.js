'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const dotenv = require('dotenv');
const { isSupportedCsv, resolveCsvLayout, createReader } = require('../csv-reader');

function installCsvBundle(appDir, bundlePath, expectedHash) {
  appDir = path.resolve(appDir);
  const bytes = fs.readFileSync(bundlePath);
  if (!/^[a-f0-9]{64}$/.test(expectedHash) || crypto.createHash('sha256').update(bytes).digest('hex') !== expectedHash) {
    throw new Error('CSV bundle checksum mismatch');
  }
  const payload = JSON.parse(zlib.gunzipSync(bytes, { maxOutputLength: 16 * 1024 * 1024 }));
  if (payload.version !== 1 || !payload.files || !Array.isArray(payload.regions) || !payload.regions.length) throw new Error('Invalid CSV bundle manifest');
  const envPath = path.join(appDir, '.env');
  const env = fs.existsSync(envPath) ? dotenv.parse(fs.readFileSync(envPath)) : {};
  const configPath = path.join(appDir, 'data', 'environment-config.json');
  const config = fs.existsSync(configPath) ? JSON.parse(fs.readFileSync(configPath, 'utf8')) : {};
  const nameFile = path.resolve(appDir, config.environments?.rct?.eventExcelOverridePath || env.EVENT_EXCEL_PATH || 'data/Event.xlsx');
  if (crypto.createHash('sha256').update(fs.readFileSync(nameFile)).digest('hex') !== payload.nameExcelSha256) throw new Error('CNSBT name workbook checksum mismatch');
  const target = path.resolve(appDir, env.EVENT_CSV_DIR || 'data/config/rct');
  const relative = path.relative(path.join(appDir, 'data'), target);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('CSV install target must be inside the application data directory');
  const regionCodes = payload.regions.map((region) => region.code);
  if (new Set(regionCodes).size !== regionCodes.length || regionCodes.some((code) => !/^[A-Z]+$/.test(code))) throw new Error('Invalid region manifest');
  const filenames = Object.keys(payload.files);
  if (filenames.some((name) => !isSupportedCsv(name))) throw new Error('CSV bundle contains missing or unexpected filenames');
  const layout = resolveCsvLayout(filenames);
  if (layout.regions.length !== regionCodes.length || layout.regions.some((region) => !regionCodes.includes(region))) throw new Error('Region manifest does not match CSV files');
  const parent = path.dirname(target);
  fs.mkdirSync(parent, { recursive: true });
  const staging = fs.mkdtempSync(path.join(parent, 'rct-stage-'));
  for (const [name, data] of Object.entries(payload.files)) {
    if (typeof data !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data)) throw new Error('Invalid CSV encoding');
    fs.writeFileSync(path.join(staging, name), Buffer.from(data, 'base64'));
  }
  const reader = createReader();
  reader.load(staging, nameFile);
  const summary = reader.getSummary();
  if (summary.nameWarning) throw new Error(summary.nameWarning);
  for (const region of payload.regions) {
    if (!summary.regions.some((actual) => actual.code === region.code && actual.activities === region.activities)) throw new Error(`Activity count mismatch for ${region.code}`);
  }
  const backup = target + '.backup-' + crypto.randomUUID();
  const existed = fs.existsSync(target);
  if (existed) fs.renameSync(target, backup);
  try { fs.renameSync(staging, target); }
  catch (error) { if (existed) fs.renameSync(backup, target); throw error; }
  return { installedCsvFiles: filenames.length, sha256: expectedHash, regions: summary.regions, backupCreated: existed };
}

if (require.main === module) {
  console.log(JSON.stringify(installCsvBundle(process.argv[2], process.argv[3], process.argv[4] || '')));
}
module.exports = { installCsvBundle };
