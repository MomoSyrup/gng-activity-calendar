'use strict';

const fs = require('fs');
const path = require('path');
const { parse } = require('csv-parse/sync');
const XLSX = require('xlsx');

// These are the region-specific tables loaded by RCT eventservice/eventres.go.
const TABLES = Object.freeze({
  EventSetting: '', EventOverview: '仅说明页活动', EventTask: '任务活动',
  EventTaskBravo: '里程碑活动', EventGacha: '抽奖活动', EventGachaBravo: '新抽奖',
  EventRedeem: '兑换活动', EventRedeemBravo: '兑换活动',
  EventRedeemBravoCDNConfig: '', EventPromo: '宣传活动',
  EventDeathPacification: '装备返还活动', EventNewbieAttendance: '签到活动',
  EventNewbieAttendanceReward: '',
});
const SEPARATE_IDS = new Set(['EventPromo', 'EventDeathPacification']);
const ARENA_TABLES = Object.freeze({ ArenaEvent: '竞技场活动', ArenaRewardGroup: '',
  ArenaPointBonusStrategy: '', ArenaPointCapStrategy: '', ArenaCommonConfig: '' });
const BOT_MATE_TABLES = Object.freeze({ BotMateEvent: '好友分身活动', BotMateEventReward: '',
  BotMateCommonConfig: '', BotMateCharacter: '', BotMateClassPool: '' });
const URL_NAME_DEPOTS = Object.freeze({
  'URLConfig.CNSBT.xlsx': '//KD/Branches/CNSBT/Excel/URLConfig.xlsx',
  'URLConfig.RCT.xlsx': '//KD/Branches/RCT/Excel/URLConfig.xlsx',
});
const FAMILIES = Object.freeze({
  Arena: { tables: ARENA_TABLES, main: 'ArenaEvent', reward: 'ArenaRewardGroup', label: '竞技场活动' },
  BotMate: { tables: BOT_MATE_TABLES, main: 'BotMateEvent', reward: 'BotMateEventReward', label: '好友分身活动' },
  URLConfig: { tables: { URLConfig: '网页活动' }, main: 'URLConfig', label: '网页活动', strictRegional: true },
});
const SHARED_TABLE_IDS = { BotMateCharacter: 'BotMateID', BotMateClassPool: 'ClassID' };
const ARENA_HEADERS = Object.freeze({
  ArenaEvent: ['EventID', 'StartTime', 'EndTime', 'TitleCDNSubtype', 'TaskType'],
  ArenaRewardGroup: ['EventID', 'RewardIdx', 'RewardPos', 'NeedEventPoints', 'RewardID', 'RewardFrame'],
  ArenaPointBonusStrategy: ['EventID', 'StartTime', 'EndTime', 'BonusStrategyParam'],
  ArenaPointCapStrategy: ['EventID', 'StartTime', 'EndTime', 'DailyPointCap'],
  ArenaCommonConfig: ['InitialPeakPoint', 'PeakPointToRewardRate', 'PeakPointWinBonus', 'PeakPointLoseBonus',
    'PeakPointMVPBonus', 'PeakPointSVPBonus', 'PeakPointPerformance', 'PeakPoint1WinReward', 'PeakPoint2WinReward', 'PeakPoint3PlusWinReward'],
});
const BOT_MATE_HEADERS = Object.freeze({
  BotMateEvent: ['EventID', 'StartTime', 'EndTime', 'CDNtype', 'SettleCDNtype', 'WeekTaskType', 'SeasonTaskType'],
  BotMateEventReward: ['EventID', 'RewardIdx', 'RewardPos', 'RewardID', 'NeedEventPoints', 'RewardFrame'],
  BotMateCommonConfig: ['WeeklyMaxTimes', 'WeeklyMateRewardTimes', 'DailyCarriedMaxTimes', 'MatchRewardId',
    'MatchMateRewardId', 'PointsCasualWin', 'PointsCasualLose', 'PointsRankingWin', 'PointsRankingLose',
    'PointsMateCasualWin', 'PointsMateCasualLose', 'PointsMateRankingWin', 'PointsMateRankingLose',
    'PlayerBotDefaultClassGroupId', 'PlayerBotDefaultClassId', 'PlayerBotSmartLevel'],
  BotMateCharacter: ['BotMateID', 'BotId', 'ClassId', 'ClassGroupId', 'SmartLevel', 'Name', 'Rank',
    'ClassProficiency', 'CostumeIds', 'InitBuffIds'],
  BotMateClassPool: ['ClassID', 'BotID'],
});
const REQUIRED_HEADERS = { ...ARENA_HEADERS, ...BOT_MATE_HEADERS,
  URLConfig: ['ID', 'ActivityName', 'Type', 'URL', 'StartTime', 'EndTime'] };
const regionLabel = (region) => region === 'CN' ? '国服（CN）' : region + ' 服';
const namespaceFor = (table) => Object.keys(FAMILIES).find(key => Object.hasOwn(FAMILIES[key].tables, table)) || (SEPARATE_IDS.has(table) ? table : 'Event');
function isSupportedCsv(filename) {
  const match = /^([A-Za-z]+)(?:_([A-Z]+))?\.csv$/.exec(filename);
  return !!match && (Object.values(FAMILIES).some(family => Object.hasOwn(family.tables, match[1]) && (!family.strictRegional || match[2])) || (!!match[2] && Object.hasOwn(TABLES, match[1])));
}
function resolveCsvLayout(filenames, options = {}) {
  const available = new Set(filenames);
  const regions = [...new Set(filenames.flatMap((file) => {
    const match = /^([A-Za-z]+)_([A-Z]+)\.csv$/.exec(file);
    return match && Object.hasOwn(TABLES, match[1]) ? [match[2]] : [];
  }))].sort((a, b) => a === 'CN' ? -1 : b === 'CN' ? 1 : a.localeCompare(b));
  if (!regions.length) throw new Error('No EventSetting_<REGION>.csv files found');
  const files = regions.flatMap((region) => Object.keys(TABLES).map((table) => ({ region, table,
    name: `${table}_${region}.csv`, scope: 'region' })));
  for (const file of files) if (!available.has(file.name)) throw new Error(`ENOENT: missing required CSV ${file.name}`);
  const enabled = {};
  for (const [namespace, family] of Object.entries(FAMILIES)) {
    const familyFiles = filenames.filter(file => isSupportedCsv(file) && file.startsWith(namespace));
    enabled['has' + namespace] = familyFiles.length > 0;
    if (!familyFiles.length && !options['require' + namespace]) continue;
    if (!familyFiles.some(file => file === family.main + '.csv' || file.startsWith(family.main + '_'))) throw new Error(`Missing ${family.main} CSV`);
    for (const file of familyFiles) {
      const suffix = /_([A-Z]+)\.csv$/.exec(file)?.[1];
      if (suffix && !regions.includes(suffix)) throw new Error(`Unknown ${namespace.toLowerCase()} region: ${suffix}`);
    }
    for (const region of regions) {
      const select = (table) => available.has(`${table}_${region}.csv`) ? `${table}_${region}.csv` : !family.strictRegional && available.has(`${table}.csv`) ? `${table}.csv` : null;
      if (family.strictRegional && !select(family.main)) throw new Error(`Missing ${family.main}_${region}.csv`);
      if (!select(family.main)) continue;
      for (const table of Object.keys(family.tables)) {
        const name = select(table);
        if (!name) throw new Error(`Missing ${namespace.toLowerCase()} CSV ${table} for ${region}`);
        files.push({ region, table, name, scope: name === `${table}.csv` ? 'global' : 'region' });
      }
    }
  }
  return { regions, files, ...enabled };
}

function decodeCsv(buffer) {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return new TextDecoder('utf-16le').decode(buffer);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buffer); }
  catch { return new TextDecoder('gb18030').decode(buffer); }
}

function readTable(file, table) {
  const rows = parse(decodeCsv(fs.readFileSync(file)), { bom: true, skip_empty_lines: true });
  const headers = (rows[0] || []).map((value) => value.trim());
  for (const field of REQUIRED_HEADERS[table] || []) {
    if (!headers.includes(field)) throw new Error(`${path.basename(file)}: missing ${field} header`);
  }
  if (table === 'ArenaCommonConfig' || table === 'BotMateCommonConfig') {
    if (rows.length !== 3) throw new Error(`${path.basename(file)}: expected one common configuration row`);
    const fields = Object.fromEntries(headers.map((key, col) => [key, (rows[2][col] || '').trim()]));
    for (const field of REQUIRED_HEADERS[table]) {
      if (!fields[field] || !Number.isFinite(Number(fields[field]))) throw new Error(`${path.basename(file)}: invalid ${field}`);
    }
    return [{ table, file: path.basename(file), row: 3, eventId: null, fields }];
  }
  const idField = SHARED_TABLE_IDS[table] || (table === 'URLConfig' ? 'ID' : table === 'EventPromo' ? 'EventPromoID' : 'EventID');
  if (!headers.includes(idField)) throw new Error(`${path.basename(file)}: missing ${idField} header`);
  if (TABLES[table] || table === 'EventSetting') {
    for (const key of ['StartTime', 'EndTime']) {
      if (!headers.includes(key)) throw new Error(`${path.basename(file)}: missing ${key} header`);
    }
  }
  return rows.slice(1).flatMap((values, index) => {
    const fields = Object.fromEntries(headers.map((key, col) => [key, (values[col] || '').trim()]));
    // Export format: field names, one description row, then records.
    if (index === 0 && !/^\d+$/.test(fields[idField])) return [];
    if (table === 'URLConfig') {
      if (!/^\d+$/.test(fields.Type)) throw new Error(`${path.basename(file)}:${index + 2}: invalid Type`);
      if (Number(fields.Type) !== 99) return [];
    }
    if (!/^\d+$/.test(fields[idField]) || !Number.isSafeInteger(Number(fields[idField]))) {
      throw new Error(`${path.basename(file)}:${index + 2}: invalid ${idField}`);
    }
    return [{ table, file: path.basename(file), row: index + 2,
      eventId: SHARED_TABLE_IDS[table] ? null : Number(fields[idField]), fields }];
  });
}

function dateParts(value, context) {
  if (!value || value.toLowerCase() === 'null') return { date: null, time: null };
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2}):(\d{2}))?$/.exec(value);
  if (!match) throw new Error(`${context}: invalid date ${value}`);
  const [, y, m, d, hour = '0', minute = '0', second = '0'] = match;
  const check = new Date(Date.UTC(+y, +m - 1, +d));
  if (check.getUTCFullYear() !== +y || check.getUTCMonth() + 1 !== +m || check.getUTCDate() !== +d || +hour > 23 || +minute > 59 || +second > 59) {
    throw new Error(`${context}: invalid date ${value}`);
  }
  const date = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  return { date, time: `${date} ${hour.padStart(2, '0')}:${minute}:${second}` };
}

function readNames(file) {
  const byId = new Map();
  const byTable = new Map();
  const wb = XLSX.readFile(file);
  if (!wb.Sheets.EventSetting) throw new Error('Name workbook must contain EventSetting');
  const readable = (v) => v && !/^(TXT_|ITEM_NAME_|null$)/i.test(String(v));
  for (const table of Object.keys(TABLES)) {
    const sheet = wb.Sheets[table];
    if (!sheet) continue;
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, range: 0 });
    const headers = rows[3] || [];
    const notes = rows[4] || [];
    const idCol = headers.indexOf(table === 'EventPromo' ? 'EventPromoID' : 'EventID');
    const noteCol = notes.findIndex((v) => /活动备注|^备注$/.test(String(v || '')));
    const nameCol = headers.findIndex((v) => /^(EventName|Event.*Name)$/.test(String(v || '')));
    if (idCol < 0) continue;
    for (const row of rows.slice(5)) {
      if (!row || !/^\d+$/.test(String(row[idCol]))) continue;
      const name = readable(row[noteCol]) ? String(row[noteCol]) : readable(row[nameCol]) ? String(row[nameCol]) : '';
      if (!name) continue;
      const id = Number(row[idCol]);
      byTable.set(`${table}:${id}`, name);
      if (table === 'EventSetting') byId.set(id, name);
    }
  }
  return { byId, byTable };
}

function readUrlNames(files) {
  const names = new Map();
  for (const file of files) {
    const wb = XLSX.readFile(file);
    if (!wb.Sheets.URLConfig) throw new Error('URL name workbook must contain URLConfig');
    const rows = XLSX.utils.sheet_to_json(wb.Sheets.URLConfig, { header: 1, range: 0 });
    const headers = rows[3] || []; const notes = rows[4] || [];
    const idCol = headers.indexOf('ID'); const nameCol = headers.indexOf('ActivityName');
    const noteCol = notes.findIndex(v => /策划备注|活动备注|^备注$/.test(String(v || '')));
    if (idCol < 0 || nameCol < 0) throw new Error('Invalid URL name workbook headers');
    for (const row of rows.slice(5)) {
      if (!/^\d+$/.test(String(row[idCol]))) continue;
      const name = [row[noteCol], row[nameCol]].find(v => v && !/^(TXT_|ITEM_NAME_|null$)/i.test(String(v)));
      const id = Number(row[idCol]);
      if (name && !names.has(id)) names.set(id, { name: String(name), file: path.basename(file) });
    }
  }
  return names;
}

function classifyEvent(configs) {
  const types = [...new Set(configs.map(record => TABLES[record.table]).filter(Boolean))];
  const core = ['仅说明页活动', '任务活动', '兑换活动'];
  const overview = types.includes(core[0]);
  const task = types.includes(core[1]);
  const redeem = types.includes(core[2]);
  if (overview && task && redeem) {
    return { types: ['荣耀挑战活动', ...types.filter(type => !core.includes(type))],
      classificationNote: '荣耀挑战＝说明页＋任务＋兑换' };
  }
  // Product classification: a task-only activity is also labelled as redemption.
  // EventTaskBravo remains a separate milestone module.
  if (task !== redeem && types.every(type => core.includes(type))) return { types: ['兑换活动'] };
  const classified = types.filter(type => type !== core[0] || types.length === 1);
  return { types: classified.length ? classified : ['其他活动'] };
}

function createReader() {
  let activities = [];
  let summary = null;
  let signature = '';

  function load(configDir, nameExcelPath) {
    const filenames = fs.readdirSync(configDir);
    const layout = resolveCsvLayout(filenames);
    const { regions } = layout;
    for (const namespace of Object.keys(FAMILIES)) {
      if (summary?.['has' + namespace] && !layout['has' + namespace]) throw new Error(`${namespace} CSV files disappeared; previous data retained`);
    }
    const files = layout.files.map((file) => ({ ...file, path: path.join(configDir, file.name) }));
    const urlNameFiles = layout.hasURLConfig ? Object.keys(URL_NAME_DEPOTS).map(name => path.join(configDir, name)) : [];
    // A partial export must not silently erase a server's data or inherit the base table.
    const nextSignature = JSON.stringify(files.map((file) => {
      const stat = fs.statSync(file.path);
      return [file.path, stat.size, stat.mtimeMs, stat.ctimeMs];
    }).concat([nameExcelPath && fs.existsSync(nameExcelPath)
      ? [nameExcelPath, fs.statSync(nameExcelPath).mtimeMs, fs.statSync(nameExcelPath).size, fs.statSync(nameExcelPath).ctimeMs]
      : [nameExcelPath, 'missing']], urlNameFiles.map(file => fs.existsSync(file)
      ? [file, fs.statSync(file).mtimeMs, fs.statSync(file).size, fs.statSync(file).ctimeMs] : [file, 'missing'])));
    if (nextSignature === signature) return;
    let names = { byId: new Map(), byTable: new Map() };
    let nameWarning = '';
    try { names = readNames(nameExcelPath); }
    catch (error) { nameWarning = error.message; }
    let urlNames = new Map();
    try { if (urlNameFiles.length) urlNames = readUrlNames(urlNameFiles); }
    catch (error) { nameWarning = [nameWarning, error.message].filter(Boolean).join('; '); }
    const groups = new Map();
    const fileSummary = [];
    const commonByRegion = new Map();
    const tableCache = new Map();
    for (const file of files) {
      if (!tableCache.has(file.path)) tableCache.set(file.path, readTable(file.path, file.table));
      const records = tableCache.get(file.path);
      fileSummary.push({ region: file.region, table: file.table, file: path.basename(file.path), scope: file.scope, rows: records.length });
      if (file.table.endsWith('CommonConfig') || SHARED_TABLE_IDS[file.table]) {
        const sharedKey = `${file.region}:${namespaceFor(file.table)}`;
        commonByRegion.set(sharedKey, [...(commonByRegion.get(sharedKey) || []), ...records.map(record => ({ ...record, scope: file.scope }))]);
        continue;
      }
      for (const record of records) {
        const key = `${file.region}:${namespaceFor(file.table)}:${record.eventId}`;
        if (!groups.has(key)) groups.set(key, { region: file.region, namespace: namespaceFor(file.table), eventId: record.eventId, configs: [] });
        const start = dateParts(record.fields.StartTime, `${record.file}:${record.row}`);
        const end = dateParts(record.fields.EndTime, `${record.file}:${record.row}`);
        if (start.time && end.time && end.time < start.time) throw new Error(`${record.file}:${record.row}: end before start`);
        groups.get(key).configs.push({ ...record, scope: file.scope, startDate: start.date, endDate: end.date, startTime: start.time, endTime: end.time });
      }
    }
    const next = [];
    for (const group of groups.values()) {
      const family = FAMILIES[group.namespace];
      if (family) {
        const main = group.configs.filter((record) => record.table === family.main);
        if (main.length > 1) throw new Error(`Duplicate ${family.main} ID: ${group.region}/${group.eventId}`);
        if (!main.length) continue;
        const primary = main[0];
        const isWeb = group.namespace === 'URLConfig';
        const urlName = isWeb && urlNames.get(group.eventId);
        const csvName = isWeb && primary.fields.ActivityName && !/^(TXT_|ITEM_NAME_|null$)/i.test(primary.fields.ActivityName) ? primary.fields.ActivityName : '';
        group.configs.push(...(commonByRegion.get(`${group.region}:${group.namespace}`) || []));
        next.push({ ...group, regionLabel: regionLabel(group.region), name: isWeb ? urlName?.name || csvName || `网页活动 ${group.eventId}` : family.label,
          nameSource: isWeb ? urlName?.file || (csvName ? 'csv' : 'config-id') : 'activity-type',
          excelName: urlName?.name || '', nameMapped: isWeb ? !!(urlName || csvName) : null,
          nameKey: isWeb ? primary.fields.ActivityName : '', source: primary.file,
          ...(isWeb ? { url: primary.fields.URL, urlType: 99 } : {}),
          sourceFiles: [...new Set(group.configs.map((record) => record.file))], category: family.main,
          sourceScope: primary.scope, startDate: primary.startDate, endDate: primary.endDate,
          startTime: primary.startTime, endTime: primary.endTime, timeBasis: 'server-local', types: [family.label],
          rewards: group.configs.filter((record) => record.table === family.reward).map((record) => ({
            name: `Reward ${record.fields.RewardID}`, rewardId: record.fields.RewardID,
            rewardIndex: record.fields.RewardIdx, needEventPoints: record.fields.NeedEventPoints,
          })), rewardsAvailable: !isWeb, scheduleConflict: false, missingSetting: false });
        continue;
      }
      const settings = group.configs.filter((r) => r.table === 'EventSetting');
      if (settings.length > 1) throw new Error(`Duplicate EventSetting ID: ${group.region}/${group.eventId}`);
      const scheduled = group.configs.filter((r) => TABLES[r.table] || r.table === 'EventSetting');
      // CDN and reward detail rows enrich activities; they cannot create calendar entries.
      if (!scheduled.length) continue;
      const primary = settings[0] || scheduled[0];
      const name = (group.namespace === 'Event' && names.byId.get(group.eventId)) || names.byTable.get(`${primary.table}:${group.eventId}`) || '';
      const classification = classifyEvent(group.configs);
      const rewards = group.configs.filter((r) => r.table === 'EventNewbieAttendanceReward').map((r) => ({
        name: `Reward ${r.fields.RewardID}`, rewardId: r.fields.RewardID, day: r.fields.Day,
      }));
      next.push({
        ...group, regionLabel: regionLabel(group.region), name: name || `${group.namespace} ${group.eventId}`,
        excelName: name, nameMapped: !!name, nameKey: primary.fields.EventName || primary.fields.EventPromoName || '',
        source: primary.file, sourceFiles: [...new Set(group.configs.map((r) => r.file))], category: primary.table,
        startDate: primary.startDate, endDate: primary.endDate, startTime: primary.startTime, endTime: primary.endTime,
        timeBasis: 'server-local', ...classification,
        rewards, rewardsAvailable: group.configs.some((r) => r.table === 'EventNewbieAttendance'),
        scheduleConflict: scheduled.some((r) => r.startTime !== primary.startTime || r.endTime !== primary.endTime),
        missingSetting: group.namespace === 'Event' && !settings.length,
      });
    }
    next.sort((a, b) => a.region.localeCompare(b.region) || (a.startDate || '9').localeCompare(b.startDate || '9') || a.eventId - b.eventId);
    activities = next;
    summary = { regions: regions.map((code) => ({ code, label: regionLabel(code), activities: next.filter((a) => a.region === code).length })),
      files: fileSummary, sourceFileCount: tableCache.size, hasArena: layout.hasArena, hasBotMate: layout.hasBotMate, hasURLConfig: layout.hasURLConfig,
      nameWarning, unmappedNames: next.filter((a) => a.nameMapped === false).length,
      scheduleConflicts: next.filter((a) => a.scheduleConflict).length };
    signature = nextSignature;
  }
  return { load, getActivities: () => activities, getSummary: () => summary };
}

module.exports = { TABLES, ARENA_TABLES, BOT_MATE_TABLES, URL_NAME_DEPOTS, isSupportedCsv, resolveCsvLayout, regionLabel, createReader, readNames, readTable };
