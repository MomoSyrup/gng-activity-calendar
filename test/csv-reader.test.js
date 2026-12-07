'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const XLSX = require('xlsx');
const { createReader } = require('../csv-reader');
const { writeRegion, writeTable } = require('../test-support/csv-fixtures');
const insights = require('../shared/activity-insights');
const display = require('../shared/activity-display');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gng-csv-'));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(dir).startsWith('gng-csv-'));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const nameFile = path.join(dir, 'Event.xlsx');
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    [], [], [], ['EventID', 'EventName', '', 'StartTime', 'EndTime'], ['活动ID', '活动名', '活动备注'],
    [1, 'TXT_TEST', '名称来自Excel', 9999, 99999], [999, 'TXT_EXCEL_ONLY', 'Excel独有活动'],
  ]), 'EventSetting');
  XLSX.writeFile(wb, nameFile);
  return { dir, nameFile };
}

test('CSV partitions are independent; Excel only supplies names and cannot create or schedule activities', (t) => {
  const { dir, nameFile } = fixture(t);
  writeRegion(dir, 'CN');
  writeRegion(dir, 'SG', [[1, 'TXT_TEST', '2027-01-01 04:00:00', '2027-01-31 03:59:59']]);
  // No implicit inheritance from the unsuffixed workbook export.
  fs.copyFileSync(path.join(dir, 'EventSetting_CN.csv'), path.join(dir, 'EventSetting.csv'));
  writeTable(dir, 'EventTask', 'SG', [[1, 'TXT_TEST', '2027-01-02 04:00:00', '2027-01-30 03:59:59']]);
  const reader = createReader(); reader.load(dir, nameFile);
  const [cn, sg] = reader.getActivities();
  assert.equal(reader.getActivities().length, 2);
  assert.equal(cn.name, '名称来自Excel');
  assert.equal(cn.startDate, '2026-12-01');
  assert.deepEqual(cn.types, ['其他活动']);
  assert.deepEqual(sg.types, ['任务活动']);
  assert.equal(sg.startTime, '2027-01-01 04:00:00');
  assert.equal(sg.scheduleConflict, true);
  assert.equal(sg.configs[1].startTime, '2027-01-02 04:00:00');
  assert.notEqual(insights.getStableActivityKey(cn), insights.getStableActivityKey(sg));
  assert.deepEqual(display.buildPeriodIndexMap([cn, sg]), {});
  assert.deepEqual(insights.filterActivities([cn, sg], { region: 'CN' }, '2026-12-07'), [cn]);
  assert.deepEqual(insights.filterActivities([cn, sg], { source: 'EventTask_SG.csv' }, '2026-12-07'), [sg]);
});

test('independent promo and death IDs, repeated task rows, reward and CDN details are retained', (t) => {
  const { dir, nameFile } = fixture(t); writeRegion(dir, 'CN');
  const row = [1, 'TXT_TEST', '2026-12-01 04:00:00', '2026-12-31 03:59:59'];
  writeTable(dir, 'EventPromo', 'CN', [row]);
  writeTable(dir, 'EventDeathPacification', 'CN', [row]);
  writeTable(dir, 'EventTask', 'CN', [[...row, '1'], [...row, '2']], ['TaskType']);
  writeTable(dir, 'EventNewbieAttendanceReward', 'CN', [[1, '', '', '', '5001', '1'], [99, '', '', '', '999', '1']], ['RewardID', 'Day']);
  writeTable(dir, 'EventRedeemBravoCDNConfig', 'CN', [[1, '', '', '', 'path,with\n"quotes"']], ['URL']);
  const reader = createReader(); reader.load(dir, nameFile);
  const activities = reader.getActivities();
  assert.equal(activities.length, 3);
  assert.equal(new Set(activities.map(insights.getStableActivityKey)).size, 3);
  const event = activities.find((a) => a.namespace === 'Event');
  assert.equal(event.configs.filter((c) => c.table === 'EventTask').length, 2);
  assert.equal(event.rewards[0].rewardId, '5001');
  assert.equal(event.configs.find((c) => c.table === 'EventRedeemBravoCDNConfig').fields.URL, 'path,with\n"quotes"');
  assert.equal(activities.find((a) => a.namespace === 'EventPromo').nameMapped, false);
});

test('missing name workbook degrades names only, while invalid CSV retains the prior good result', (t) => {
  const { dir } = fixture(t); writeRegion(dir, 'CN');
  const reader = createReader(); reader.load(dir, path.join(dir, 'missing.xlsx'));
  assert.equal(reader.getActivities()[0].name, 'Event 1');
  assert.ok(reader.getSummary().nameWarning);
  const before = reader.getActivities();
  writeTable(dir, 'EventSetting', 'CN', [[1, '', '2026-02-30 00:00:00', '2026-12-31 00:00:00']]);
  assert.throws(() => reader.load(dir, ''), /invalid date/);
  assert.equal(reader.getActivities(), before);
});

test('empty partition tables clear data; missing or malformed tables never fall back to generic exports', (t) => {
  const { dir, nameFile } = fixture(t); writeRegion(dir, 'CN');
  const reader = createReader(); reader.load(dir, nameFile);
  writeRegion(dir, 'CN', []); reader.load(dir, nameFile);
  assert.deepEqual(reader.getActivities(), []);
  fs.renameSync(path.join(dir, 'EventTask_CN.csv'), path.join(dir, 'EventTask.csv'));
  assert.throws(() => reader.load(dir, nameFile), /ENOENT/);
  fs.writeFileSync(path.join(dir, 'EventTask_CN.csv'), 'wrong,header\n1,2');
  assert.throws(() => reader.load(dir, nameFile), /missing EventID/);
});

test('removing a regional setting table blocks refresh instead of silently dropping that server', (t) => {
  const { dir, nameFile } = fixture(t);
  writeRegion(dir, 'CN'); writeRegion(dir, 'SG');
  const reader = createReader(); reader.load(dir, nameFile);
  fs.renameSync(path.join(dir, 'EventSetting_CN.csv'), path.join(dir, 'EventSetting.csv'));
  assert.throws(() => reader.load(dir, nameFile), /ENOENT/);
  assert.equal(reader.getActivities().length, 2);
});

test('subtable time changes are reported only for the affected server', () => {
  const cn = { region: 'CN', namespace: 'Event', eventId: 1, startDate: '2026-12-01', endDate: '2026-12-31',
    configs: [{ table: 'EventTask', startTime: '2026-12-01 04:00:00', endTime: '2026-12-31 03:59:59' }] };
  const sg = { ...cn, region: 'SG' };
  const updated = { ...cn, configs: [{ ...cn.configs[0], startTime: '2026-12-01 08:00:00' }] };
  const diff = insights.diffActivityLists([cn, sg], [updated, sg]);
  assert.equal(diff.summary.date_changed, 1);
  assert.deepEqual(diff.changedStableKeys, [insights.getStableActivityKey(cn)]);
});

test('CSV changes refresh and duplicate setting IDs are rejected', (t) => {
  const { dir, nameFile } = fixture(t); writeRegion(dir, 'CN');
  const reader = createReader(); reader.load(dir, nameFile);
  const row = [1, 'TXT_TEST', '2026-12-10 04:00:00', '2026-12-31 03:59:59'];
  writeTable(dir, 'EventSetting', 'CN', [row]); reader.load(dir, nameFile);
  assert.equal(reader.getActivities()[0].startDate, '2026-12-10');
  writeTable(dir, 'EventSetting', 'CN', [row, row]);
  assert.throws(() => reader.load(dir, nameFile), /Duplicate EventSetting/);
});
