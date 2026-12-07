'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const zlib = require('zlib');
const XLSX = require('xlsx');
const { writeRegion } = require('../test-support/csv-fixtures');
const { installCsvBundle } = require('../scripts/install-csv-bundle');
const hash = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

test('deployment validates the bundle and preserves the previous CSV directory', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gng-csv-install-'));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(dir).startsWith('gng-csv-install-'));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const input = path.join(dir, 'input');
  const target = path.join(dir, 'data', 'config', 'rct');
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, 'previous.txt'), 'previous release');
  const nameFile = path.join(dir, 'data', 'Event.xlsx');
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    [], [], [], ['EventID', 'EventName', ''], ['活动ID', '活动名', '活动备注'], [1, 'TXT_TEST', '部署测试活动'],
  ]), 'EventSetting');
  XLSX.writeFile(wb, nameFile);
  writeRegion(input, 'CN'); writeRegion(input, 'SG');
  const payload = { version: 1, regions: [{ code: 'CN', activities: 1 }, { code: 'SG', activities: 1 }],
    nameExcelSha256: hash(fs.readFileSync(nameFile)),
    files: Object.fromEntries(fs.readdirSync(input).map((file) => [file, fs.readFileSync(path.join(input, file)).toString('base64')])) };
  const bundle = path.join(dir, 'bundle.gz');
  function write(value) {
    const bytes = zlib.gzipSync(JSON.stringify(value)); fs.writeFileSync(bundle, bytes); return hash(bytes);
  }
  const digest = write(payload);
  assert.throws(() => installCsvBundle(dir, bundle, '0'.repeat(64)), /checksum mismatch/);
  assert.equal(fs.readFileSync(path.join(target, 'previous.txt'), 'utf8'), 'previous release');
  const result = installCsvBundle(dir, bundle, digest);
  assert.equal(result.installedCsvFiles, 26);
  assert.equal(result.backupCreated, true);
  assert.equal(result.regions.reduce((sum, r) => sum + r.activities, 0), 2);
  const backup = fs.readdirSync(path.dirname(target)).find((file) => file.startsWith('rct.backup-'));
  assert.equal(fs.readFileSync(path.join(path.dirname(target), backup, 'previous.txt'), 'utf8'), 'previous release');
  const before = fs.readFileSync(path.join(target, 'EventSetting_CN.csv'));
  const badCount = { ...payload, regions: [{ code: 'CN', activities: 99 }, { code: 'SG', activities: 1 }] };
  assert.throws(() => installCsvBundle(dir, bundle, write(badCount)), /Activity count mismatch/);
  assert.deepEqual(fs.readFileSync(path.join(target, 'EventSetting_CN.csv')), before);
  const unsafe = { ...payload, files: { ...payload.files, '../escape.csv': 'eA==' } };
  assert.throws(() => installCsvBundle(dir, bundle, write(unsafe)), /unexpected filenames/);
  assert.equal(fs.existsSync(path.join(dir, 'escape.csv')), false);
  const wrongName = { ...payload, nameExcelSha256: '0'.repeat(64) };
  assert.throws(() => installCsvBundle(dir, bundle, write(wrongName)), /name workbook checksum mismatch/);
});
