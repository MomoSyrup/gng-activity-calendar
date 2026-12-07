'use strict';
const fs = require('fs');
const path = require('path');
const { TABLES } = require('../csv-reader');
function writeTable(dir, table, region, rows = [], extraHeaders = []) {
  const headers = [table === 'EventPromo' ? 'EventPromoID' : 'EventID', 'EventName', 'StartTime', 'EndTime', ...extraHeaders];
  const quote = (value) => '"' + String(value ?? '').replace(/"/g, '""') + '"';
  fs.writeFileSync(path.join(dir, `${table}_${region}.csv`), '\ufeff' + [headers, headers.map(() => '说明'), ...rows].map((row) => row.map(quote).join(',')).join('\r\n'), 'utf8');
}
function writeRegion(dir, region, rows = [[1, 'TXT_TEST', '2026-12-01 04:00:00', '2026-12-31 03:59:59']]) {
  fs.mkdirSync(dir, { recursive: true });
  for (const table of Object.keys(TABLES)) writeTable(dir, table, region, table === 'EventSetting' ? rows : []);
}
module.exports = { writeRegion, writeTable };
