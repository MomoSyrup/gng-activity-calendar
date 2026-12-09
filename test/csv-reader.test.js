'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const XLSX = require('xlsx');
const { createReader } = require('../csv-reader');
const { writeRegion, writeTable, writeArena, writeBotMate, writeUrlConfig, writeUrlNames } = require('../test-support/csv-fixtures');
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

test('classifies module combinations without changing their source rows or schedule', (t) => {
  const { dir, nameFile } = fixture(t);
  const cases = [
    [['EventOverview', 'EventTask', 'EventRedeem'], ['荣耀挑战活动']],
    [['EventRedeem'], ['兑换活动']],
    [['EventRedeem', 'EventOverview'], ['兑换活动']],
    [['EventTask'], ['任务活动']],
    [['EventTask', 'EventOverview'], ['任务活动']],
    [['EventOverview'], ['仅说明页活动']],
    [['EventRedeemBravo', 'EventRedeemBravoCDNConfig', 'EventOverview'], ['带出活动']],
    [['EventOverview', 'EventTask', 'EventRedeemBravo'], ['任务活动', '带出活动']],
    [['EventRedeemBravo'], ['带出活动']],
    [['EventOverview', 'EventRedeemBravo'], ['带出活动']],
    [['EventRedeemBravoCDNConfig'], ['其他活动']],
    [['EventOverview', 'EventTask', 'EventRedeem', 'EventRedeemBravo'], ['荣耀挑战活动', '带出活动']],
    [['EventTaskBravo', 'EventRedeem'], ['里程碑活动', '兑换活动']],
    [['EventGachaBravo', 'EventOverview'], ['新抽奖']],
    [['EventTask', 'EventRedeem'], ['任务活动', '兑换活动']],
    [[], ['其他活动']],
  ];
  const row = id => [id, 'TXT_TEST', '2026-12-08 11:00:00', '2026-12-22 03:59:59'];
  writeRegion(dir, 'CN', cases.map((_, i) => row(i + 1)));
  for (const table of new Set(cases.flatMap(([tables]) => tables))) {
    writeTable(dir, table, 'CN', cases.flatMap(([tables], i) => tables.includes(table) ? [row(i + 1)] : []));
  }
  // Same ID in another server cannot inherit the glory combination.
  writeRegion(dir, 'SG', [row(1)]); writeTable(dir, 'EventTask', 'SG', [row(1), row(1)]);
  const reader = createReader(); reader.load(dir, nameFile);
  for (const [i, [tables, expected]] of cases.entries()) {
    const event = reader.getActivities().find(a => a.region === 'CN' && a.eventId === i + 1);
    assert.deepEqual(event.types, expected, tables.join('+'));
    assert.equal(event.configs.length, tables.length + 1);
    assert.equal(event.startTime, '2026-12-08 11:00:00');
    assert.equal(event.endTime, '2026-12-22 03:59:59');
    assert.equal(event.scheduleConflict, false);
    assert.equal(event.classificationNote, expected.includes('荣耀挑战活动') ? '荣耀挑战＝说明页＋任务＋兑换' : undefined);
  }
  const sg = reader.getActivities().find(a => a.region === 'SG');
  assert.deepEqual(sg.types, ['任务活动']); assert.equal(sg.configs.length, 3);
  assert.equal(reader.getActivities().find(a => a.region === 'CN' && a.eventId === 1).name, '名称来自Excel');
});

test('web activities select only Type 99, isolate URL IDs and use each regional CSV schedule', (t) => {
  const { dir, nameFile } = fixture(t); writeRegion(dir, 'CN'); writeRegion(dir, 'SG'); writeUrlNames(dir);
  writeUrlConfig(dir, 'CN', [[1, 'TXT_WEB', 99, 'https://example.invalid/cn', '2026-12-08 11:00:00', '2026-12-29 23:59:59'],
    [99, '问卷', 9, 'https://example.invalid/survey', 'not-a-date', 'not-a-date'],
    [3, 'banner', 10, 'https://example.invalid/banner', '', ''], [4, '社群', 1, 'https://example.invalid/community', '', '']]);
  writeUrlConfig(dir, 'SG', [[1, 'TXT_WEB', 99, 'https://example.invalid/sg', '2026-12-09 04:00:00', '2027-01-01 04:00:00'],
    [2, 'TXT_OLD', 99, 'https://example.invalid/old', '', '']]);
  fs.copyFileSync(path.join(dir, 'URLConfig_CN.csv'), path.join(dir, 'URLConfig.csv'));
  const reader = createReader(); reader.load(dir, nameFile);
  const all = reader.getActivities(); const web = all.filter(a => a.namespace === 'URLConfig');
  assert.equal(all.length, 5); assert.equal(new Set(all.map(insights.getStableActivityKey)).size, 5);
  assert.equal(web.length, 3); assert.deepEqual(web.map(a => a.urlType), [99, 99, 99]);
  assert.equal(web[0].name, '网页活动名称'); assert.equal(web[0].nameSource, 'URLConfig.CNSBT.xlsx');
  assert.equal(web[1].startTime, '2026-12-09 04:00:00'); assert.equal(web[1].url, 'https://example.invalid/sg');
  assert.equal(web[2].name, '旧网页活动'); assert.equal(web[2].nameSource, 'URLConfig.RCT.xlsx');
  assert.equal(web[0].source, 'URLConfig_CN.csv'); assert.deepEqual(web[0].types, ['网页活动']);
  assert.equal(web[0].rewardsAvailable, false); assert.deepEqual(insights.getAnomalyFlags(web[0]), []);
  assert.equal(reader.getSummary().sourceFileCount, 28);
  writeUrlNames(dir, [[1, 'TXT_WEB', '更新名称'], [999, 'TXT_ONLY_EXCEL', '仅Excel活动']]); reader.load(dir, nameFile);
  assert.equal(reader.getActivities().filter(a => a.namespace === 'URLConfig').length, 3);
  assert.equal(reader.getActivities().find(a => a.namespace === 'URLConfig').name, '更新名称');
});

test('empty URL partitions clear only that region; missing, invalid and duplicate URL rows retain prior data', (t) => {
  const { dir, nameFile } = fixture(t); writeRegion(dir, 'CN'); writeRegion(dir, 'SG'); writeUrlNames(dir);
  writeUrlConfig(dir, 'CN'); writeUrlConfig(dir, 'SG');
  const reader = createReader(); reader.load(dir, nameFile);
  writeUrlConfig(dir, 'CN', []); reader.load(dir, nameFile);
  assert.deepEqual(reader.getActivities().filter(a => a.namespace === 'URLConfig').map(a => a.region), ['SG']);
  const before = reader.getActivities();
  fs.renameSync(path.join(dir, 'URLConfig_CN.csv'), path.join(dir, 'URLConfig.csv'));
  assert.throws(() => reader.load(dir, nameFile), /Missing URLConfig_CN/);
  writeUrlConfig(dir, 'CN', [[1, '活动', 99, '', '2026-02-30', '2026-12-31']]);
  assert.throws(() => reader.load(dir, nameFile), /invalid date/);
  const row = [1, '活动', 99, '', '2026-12-01', '2026-12-31']; writeUrlConfig(dir, 'CN', [row, row]);
  assert.throws(() => reader.load(dir, nameFile), /Duplicate URLConfig/);
  writeUrlConfig(dir, 'CN', [[1, '活动', 'oops', '', '', '']]);
  assert.throws(() => reader.load(dir, nameFile), /invalid Type/);
  fs.readdirSync(dir).filter(name => /^URLConfig_[A-Z]+\.csv$/.test(name)).forEach(name => fs.renameSync(path.join(dir, name), path.join(dir, 'backup-' + name)));
  assert.throws(() => reader.load(dir, nameFile), /URLConfig CSV files disappeared/); assert.equal(reader.getActivities(), before);
});

test('global bot mate tables apply to all servers with isolated IDs and shared details', (t) => {
  const { dir, nameFile } = fixture(t); writeRegion(dir, 'CN'); writeRegion(dir, 'SG'); writeArena(dir); writeBotMate(dir);
  const reader = createReader(); reader.load(dir, nameFile);
  const all = reader.getActivities(); const bot = all.filter(a => a.namespace === 'BotMate');
  assert.equal(all.length, 6); assert.equal(new Set(all.map(insights.getStableActivityKey)).size, 6);
  assert.deepEqual(bot.map(a => a.region), ['CN', 'SG']);
  for (const event of bot) {
    assert.equal(event.name, '好友分身活动'); assert.equal(event.nameMapped, null); assert.equal(event.excelName, '');
    assert.equal(event.source, 'BotMateEvent.csv'); assert.equal(event.sourceScope, 'global');
    assert.deepEqual(event.types, ['好友分身活动']);
    assert.equal(event.startTime, '2026-12-08 04:00:00'); assert.equal(event.endTime, '2027-01-26 04:00:00');
    assert.equal(event.sourceFiles.length, 5); assert.equal(event.configs.length, 6);
    assert.equal(event.rewards[0].rewardId, '50100030'); assert.equal(event.rewards[0].needEventPoints, '30');
    assert.equal(event.configs.find(c => c.table === 'BotMateCommonConfig').fields.WeeklyMaxTimes, '50');
    assert.equal(event.configs.find(c => c.table === 'BotMateCharacter').eventId, null);
    assert.equal(event.configs.filter(c => c.table === 'BotMateClassPool').length, 2);
    assert.deepEqual(insights.getAnomalyFlags(event), []);
  }
  assert.equal(reader.getSummary().sourceFileCount, 36);
  assert.equal(reader.getSummary().unmappedNames, 0);
});

test('bot mate overrides apply per table and empty regional schedules suppress only their own server', (t) => {
  const { dir, nameFile } = fixture(t); writeRegion(dir, 'CN'); writeRegion(dir, 'SG'); writeBotMate(dir);
  fs.writeFileSync(path.join(dir, 'BotMateEventReward_CN.csv'), 'EventID,RewardIdx,RewardPos,RewardID,NeedEventPoints,RewardFrame\nID,编号,位置,奖励,积分,边框\n1,1,10,9999,50,1\n99,1,10,8888,50,1');
  const reader = createReader(); reader.load(dir, nameFile);
  const bot = () => reader.getActivities().filter(a => a.namespace === 'BotMate');
  assert.equal(bot().length, 2); assert.equal(bot()[0].rewards[0].rewardId, '9999'); assert.equal(bot()[1].rewards[0].rewardId, '50100030');
  assert.equal(bot()[0].configs.find(c => c.table === 'BotMateEventReward').scope, 'region');
  writeBotMate(dir, 'CN', [[1, '2026-12-20 04:00:00', '2027-01-20 04:00:00', 670, 671, 1501, 1500]]);
  reader.load(dir, nameFile); assert.equal(bot()[0].startDate, '2026-12-20'); assert.equal(bot()[1].startDate, '2026-12-08');
  writeBotMate(dir, 'CN', []); reader.load(dir, nameFile);
  assert.deepEqual(bot().map(a => a.region), ['SG']);
  fs.writeFileSync(path.join(dir, 'BotMateCharacter_SG.csv'), 'BotMateID,BotId\n说明,说明\n2001,1');
  const before = reader.getActivities();
  assert.throws(() => reader.load(dir, nameFile), /missing ClassId/); assert.equal(reader.getActivities(), before);
});

test('missing, duplicate or invalid bot mate exports retain the prior data', (t) => {
  const { dir, nameFile } = fixture(t); writeRegion(dir, 'CN'); writeBotMate(dir);
  const reader = createReader(); reader.load(dir, nameFile); const before = reader.getActivities();
  fs.renameSync(path.join(dir, 'BotMateClassPool.csv'), path.join(dir, 'pool-backup.csv'));
  assert.throws(() => reader.load(dir, nameFile), /Missing botmate CSV/);
  const row = [1, '2026-12-08', '2027-01-26', 670, 671, 1501, 1500];
  writeBotMate(dir, '', [row, row]); assert.throws(() => reader.load(dir, nameFile), /Duplicate BotMateEvent/);
  writeBotMate(dir, '', [[1, '2026-02-30', '2027-01-26', 670, 671, 1501, 1500]]);
  assert.throws(() => reader.load(dir, nameFile), /invalid date/);
  fs.readdirSync(dir).filter(name => name.startsWith('BotMate')).forEach(name => fs.renameSync(path.join(dir, name), path.join(dir, 'backup-' + name)));
  assert.throws(() => reader.load(dir, nameFile), /BotMate CSV files disappeared/); assert.equal(reader.getActivities(), before);
});

test('global arena tables create separate activities for every server and retain all five configuration tables', (t) => {
  const { dir, nameFile } = fixture(t); writeRegion(dir, 'CN'); writeRegion(dir, 'SG'); writeArena(dir);
  const reader = createReader(); reader.load(dir, nameFile);
  assert.equal(reader.getActivities().length, 4);
  const arena = reader.getActivities().filter(a => a.namespace === 'Arena');
  assert.deepEqual(arena.map(a => a.region), ['CN', 'SG']);
  assert.equal(new Set(reader.getActivities().map(insights.getStableActivityKey)).size, 4);
  for (const event of arena) {
    assert.equal(event.name, '竞技场活动'); assert.equal(event.excelName, '');
    assert.equal(event.source, 'ArenaEvent.csv'); assert.equal(event.sourceScope, 'global');
    assert.equal(event.startTime, '2026-12-11 20:00:00'); assert.deepEqual(event.types, ['竞技场活动']);
    assert.equal(event.configs.length, 5); assert.equal(event.rewards[0].needEventPoints, '400');
    assert.equal(event.configs.find(c => c.table === 'ArenaPointCapStrategy').fields.DailyPointCap, '1500');
    assert.equal(event.configs.find(c => c.table === 'ArenaCommonConfig').fields.InitialPeakPoint, '800');
    assert.deepEqual(insights.getAnomalyFlags(event), []);
  }
  assert.equal(reader.getSummary().sourceFileCount, 31);
  assert.equal(reader.getSummary().unmappedNames, 0);
});

test('arena regional tables override global tables, including empty tables; malformed overrides cannot fall back', (t) => {
  const { dir, nameFile } = fixture(t); writeRegion(dir, 'CN'); writeRegion(dir, 'SG'); writeArena(dir);
  writeArena(dir, 'CN', [[1, '2027-01-01 20:00:00', '2027-01-03 23:59:59', 616, '']]);
  const reader = createReader(); reader.load(dir, nameFile);
  assert.equal(reader.getActivities().find(a => a.namespace === 'Arena' && a.region === 'CN').startDate, '2027-01-01');
  assert.equal(reader.getActivities().find(a => a.namespace === 'Arena' && a.region === 'SG').startDate, '2026-12-11');
  writeArena(dir, 'CN', []); reader.load(dir, nameFile);
  assert.deepEqual(reader.getActivities().filter(a => a.namespace === 'Arena').map(a => a.region), ['SG']);
  const before = reader.getActivities();
  fs.writeFileSync(path.join(dir, 'ArenaEvent_CN.csv'), 'bad,header\n1,2');
  assert.throws(() => reader.load(dir, nameFile), /missing EventID/);
  assert.equal(reader.getActivities(), before);
});

test('arena strategy windows do not create extra events or override the main schedule', (t) => {
  const { dir, nameFile } = fixture(t); writeRegion(dir, 'CN'); writeArena(dir);
  fs.writeFileSync(path.join(dir, 'ArenaPointBonusStrategy_CN.csv'), 'EventID,StartTime,EndTime,BonusStrategyParam\nID,开始,结束,加成\n1,2026-12-12 20:00:00,2026-12-12 23:59:59,2\n99,2026-12-12 20:00:00,2026-12-12 23:59:59,3');
  const reader = createReader(); reader.load(dir, nameFile);
  const arena = reader.getActivities().filter(a => a.namespace === 'Arena');
  assert.equal(arena.length, 1); assert.equal(arena[0].startDate, '2026-12-11');
  assert.equal(arena[0].scheduleConflict, false);
  assert.equal(arena[0].configs.find(c => c.table === 'ArenaPointBonusStrategy').fields.BonusStrategyParam, '2');
  assert.equal(arena[0].configs.find(c => c.table === 'ArenaPointBonusStrategy').scope, 'region');
});

test('incomplete or duplicate arena exports preserve the previous good dataset', (t) => {
  const { dir, nameFile } = fixture(t); writeRegion(dir, 'CN'); writeArena(dir);
  const reader = createReader(); reader.load(dir, nameFile); const before = reader.getActivities();
  fs.renameSync(path.join(dir, 'ArenaRewardGroup.csv'), path.join(dir, 'rewards-backup.csv'));
  assert.throws(() => reader.load(dir, nameFile), /Missing arena CSV/); assert.equal(reader.getActivities(), before);
  writeArena(dir, '', [[1, '2026-12-11', '2026-12-13', 616, ''], [1, '2026-12-11', '2026-12-13', 616, '']]);
  assert.throws(() => reader.load(dir, nameFile), /Duplicate ArenaEvent/);
  fs.readdirSync(dir).filter(name => name.startsWith('Arena')).forEach(name => fs.renameSync(path.join(dir, name), path.join(dir, 'backup-' + name)));
  assert.throws(() => reader.load(dir, nameFile), /Arena CSV files disappeared/); assert.equal(reader.getActivities(), before);
});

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
