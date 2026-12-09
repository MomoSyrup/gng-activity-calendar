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
function writeBotMate(dir, region = '', rows = [[1, '2026-12-08 04:00:00', '2027-01-26 04:00:00', 670, 671, 1501, 1500]]) {
  fs.mkdirSync(dir, { recursive: true });
  const tables = {
    BotMateEvent: { headers: ['EventID', 'StartTime', 'EndTime', 'CDNtype', 'SettleCDNtype', 'WeekTaskType', 'SeasonTaskType'], rows },
    BotMateEventReward: { headers: ['EventID', 'RewardIdx', 'RewardPos', 'RewardID', 'NeedEventPoints', 'RewardFrame'], rows: rows.map(r => [r[0], 1, 6, 50100030, 30, 0]) },
    BotMateCommonConfig: { headers: ['WeeklyMaxTimes', 'WeeklyMateRewardTimes', 'DailyCarriedMaxTimes', 'MatchRewardId', 'MatchMateRewardId', 'PointsCasualWin', 'PointsCasualLose', 'PointsRankingWin', 'PointsRankingLose', 'PointsMateCasualWin', 'PointsMateCasualLose', 'PointsMateRankingWin', 'PointsMateRankingLose', 'PlayerBotDefaultClassGroupId', 'PlayerBotDefaultClassId', 'PlayerBotSmartLevel'], rows: [[50, 30, 3, 50100000, 50100001, 10, 3, 20, 6, 3, 1, 6, 2, 1, 1001, 5]] },
    BotMateCharacter: { headers: ['BotMateID', 'BotId', 'ClassId', 'ClassGroupId', 'SmartLevel', 'Name', 'Rank', 'ClassProficiency', 'CostumeIds', 'InitBuffIds'], rows: [[2001, 1, 1002, 1, 5, 'TXT_XHJ_BOTMATE_NAME_1', 1, 1, '', '']] },
    BotMateClassPool: { headers: ['ClassID', 'BotID'], rows: [[1001, 2], [1002, 1]] },
  };
  for (const [table, value] of Object.entries(tables)) {
    fs.writeFileSync(path.join(dir, table + (region ? '_' + region : '') + '.csv'),
      [value.headers, value.headers.map(() => '说明'), ...value.rows].map(r => r.join(',')).join('\n'));
  }
}
function writeUrlConfig(dir, region, rows = [[1, 'TXT_WEB', 99, 'https://example.invalid/event', '2026-12-08 11:00:00', '2026-12-29 23:59:59']]) {
  fs.mkdirSync(dir, { recursive: true });
  const headers = ['ID', 'ActivityName', 'Type', 'URL', 'StartTime', 'EndTime'];
  fs.writeFileSync(path.join(dir, `URLConfig_${region}.csv`), [headers, headers.map(() => '说明'), ...rows].map(r => r.join(',')).join('\n'));
}
function writeUrlNames(dir, primary = [[1, 'TXT_WEB', '网页活动名称']], fallback = [[1, 'TXT_WEB', '旧名称'], [2, 'TXT_OLD', '旧网页活动']]) {
  const XLSX = require('xlsx');
  for (const [name, rows] of [['URLConfig.CNSBT.xlsx', primary], ['URLConfig.RCT.xlsx', fallback]]) {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([[], [], [], ['ID', 'ActivityName', ''], ['id', '活动名', '策划备注'], ...rows]), 'URLConfig');
    XLSX.writeFile(wb, path.join(dir, name));
  }
}
module.exports = { writeRegion, writeTable, writeArena, writeBotMate, writeUrlConfig, writeUrlNames };
