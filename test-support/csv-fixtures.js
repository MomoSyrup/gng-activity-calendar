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
function writeArena(dir, region = '', rows = [[1, '2026-12-11 20:00:00', '2026-12-13 23:59:59', 616, '']]) {
  fs.mkdirSync(dir, { recursive: true });
  const tables = {
    ArenaEvent: { headers: ['EventID', 'StartTime', 'EndTime', 'TitleCDNSubtype', 'TaskType'], rows },
    ArenaRewardGroup: { headers: ['EventID', 'RewardIdx', 'RewardPos', 'NeedEventPoints', 'RewardID', 'RewardFrame'], rows: rows.map(r => [r[0], 1, 20, 400, 5001, 0]) },
    ArenaPointBonusStrategy: { headers: ['EventID', 'StartTime', 'EndTime', 'BonusStrategyParam'], rows: rows.map(r => [r[0], r[1], r[2], 1.25]) },
    ArenaPointCapStrategy: { headers: ['EventID', 'StartTime', 'EndTime', 'DailyPointCap'], rows: rows.map(r => [r[0], r[1], r[2], 1500]) },
    ArenaCommonConfig: { headers: ['InitialPeakPoint', 'PeakPointToRewardRate', 'PeakPointWinBonus', 'PeakPointLoseBonus', 'PeakPointMVPBonus', 'PeakPointSVPBonus', 'PeakPointPerformance', 'PeakPoint1WinReward', 'PeakPoint2WinReward', 'PeakPoint3PlusWinReward'], rows: [[800, 1, 60, 20, 50, 40, 2.1, 10, 20, 30]] },
  };
  for (const [table, value] of Object.entries(tables)) {
    fs.writeFileSync(path.join(dir, table + (region ? '_' + region : '') + '.csv'),
      [value.headers, value.headers.map(() => '说明'), ...value.rows].map(r => r.join(',')).join('\n'));
  }
}
module.exports = { writeRegion, writeTable, writeArena };
