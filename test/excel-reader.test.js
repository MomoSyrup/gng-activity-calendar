'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const XLSX = require('xlsx');
const { createReader } = require('../excel-reader');

test('Excel activities use workbook dates, IDs, names and types without Sheets enrichment', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gng-excel-reader-'));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(dir).startsWith('gng-excel-reader-'));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const workbook = XLSX.utils.book_new();
  const serial = (date) => Date.parse(date + 'T00:00:00Z') / 86400000 + 25569;
  const rows = [[], [], [], [], [],
    [1, 'task', '任务名称', serial('2026-12-01'), serial('2026-12-31')],
    [2, 'overview', '说明页', serial('2026-12-02'), null],
    [3, 'h5-event', '', null, null],
  ];
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), 'EventSetting');
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([[], [], [], [], [], [1]]), 'EventTask');
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([[], [], [], [], [], [2]]), 'EventOverview');
  const file = path.join(dir, 'Event.xlsx');
  XLSX.writeFile(workbook, file);
  const reader = createReader();
  reader.load(file);
  const activities = reader.getActivities();
  assert.equal(activities.length, 3);
  assert.deepEqual(activities[0], {
    name: '任务名称', source: 'Event.xlsx', category: 'EventSetting',
    startDate: '2026-12-01', endDate: '2026-12-31', eventId: 1,
    excelName: '任务名称', types: ['任务活动'], rewards: [], rewardsAvailable: false,
  });
  assert.deepEqual(activities[1].types, ['仅说明页活动']);
  assert.equal(activities[1].endDate, null);
  assert.deepEqual(activities[2].types, ['网页活动']);

  const replacement = path.join(dir, 'replacement.xlsx');
  const empty = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(empty, XLSX.utils.aoa_to_sheet([['Event ID']]), 'EventSetting');
  XLSX.writeFile(empty, replacement);
  const originalTime = fs.statSync(file).mtime;
  fs.utimesSync(replacement, originalTime, originalTime);
  reader.load(replacement);
  assert.deepEqual(reader.getActivities(), []);
  assert.throws(() => reader.load(path.join(dir, 'missing.xlsx')), /ENOENT/);
});
