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
const regionLabel = (region) => region === 'CN' ? '国服（CN）' : region + ' 服';
const namespaceFor = (table) => SEPARATE_IDS.has(table) ? table : 'Event';

function decodeCsv(buffer) {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return new TextDecoder('utf-16le').decode(buffer);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buffer); }
  catch { return new TextDecoder('gb18030').decode(buffer); }
}

function readTable(file, table) {
  const rows = parse(decodeCsv(fs.readFileSync(file)), { bom: true, skip_empty_lines: true });
  const headers = (rows[0] || []).map((value) => value.trim());
  const idField = table === 'EventPromo' ? 'EventPromoID' : 'EventID';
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
    if (!/^\d+$/.test(fields[idField]) || !Number.isSafeInteger(Number(fields[idField]))) {
      throw new Error(`${path.basename(file)}:${index + 2}: invalid ${idField}`);
    }
    return [{ table, file: path.basename(file), row: index + 2, eventId: Number(fields[idField]), fields }];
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

function createReader() {
  let activities = [];
  let summary = null;
  let signature = '';

  function load(configDir, nameExcelPath) {
    const filenames = fs.readdirSync(configDir);
    const regions = [...new Set(filenames.flatMap((file) => {
      const match = /^([A-Za-z]+)_([A-Z]+)\.csv$/.exec(file);
      return match && Object.hasOwn(TABLES, match[1]) ? [match[2]] : [];
    }))].sort((a, b) => a === 'CN' ? -1 : b === 'CN' ? 1 : a.localeCompare(b));
    if (!regions.length) throw new Error('No EventSetting_<REGION>.csv files found in ' + configDir);
    const files = regions.flatMap((region) => Object.keys(TABLES).map((table) => ({
      region, table, path: path.join(configDir, `${table}_${region}.csv`),
    })));
    // A partial export must not silently erase a server's data or inherit the base table.
    const nextSignature = JSON.stringify(files.map((file) => {
      const stat = fs.statSync(file.path);
      return [file.path, stat.size, stat.mtimeMs, stat.ctimeMs];
    }).concat([nameExcelPath && fs.existsSync(nameExcelPath)
      ? [nameExcelPath, fs.statSync(nameExcelPath).mtimeMs, fs.statSync(nameExcelPath).size, fs.statSync(nameExcelPath).ctimeMs]
      : [nameExcelPath, 'missing']]));
    if (nextSignature === signature) return;
    let names = { byId: new Map(), byTable: new Map() };
    let nameWarning = '';
    try { names = readNames(nameExcelPath); }
    catch (error) { nameWarning = error.message; }
    const groups = new Map();
    const fileSummary = [];
    for (const file of files) {
      const records = readTable(file.path, file.table);
      fileSummary.push({ region: file.region, table: file.table, file: path.basename(file.path), rows: records.length });
      for (const record of records) {
        const key = `${file.region}:${namespaceFor(file.table)}:${record.eventId}`;
        if (!groups.has(key)) groups.set(key, { region: file.region, namespace: namespaceFor(file.table), eventId: record.eventId, configs: [] });
        const start = dateParts(record.fields.StartTime, `${record.file}:${record.row}`);
        const end = dateParts(record.fields.EndTime, `${record.file}:${record.row}`);
        if (start.time && end.time && end.time < start.time) throw new Error(`${record.file}:${record.row}: end before start`);
        groups.get(key).configs.push({ ...record, startDate: start.date, endDate: end.date, startTime: start.time, endTime: end.time });
      }
    }
    const next = [];
    for (const group of groups.values()) {
      const settings = group.configs.filter((r) => r.table === 'EventSetting');
      if (settings.length > 1) throw new Error(`Duplicate EventSetting ID: ${group.region}/${group.eventId}`);
      const scheduled = group.configs.filter((r) => TABLES[r.table] || r.table === 'EventSetting');
      // CDN and reward detail rows enrich activities; they cannot create calendar entries.
      if (!scheduled.length) continue;
      const primary = settings[0] || scheduled[0];
      const name = (group.namespace === 'Event' && names.byId.get(group.eventId)) || names.byTable.get(`${primary.table}:${group.eventId}`) || '';
      const types = [...new Set(group.configs.map((r) => TABLES[r.table]).filter(Boolean))];
      const rewards = group.configs.filter((r) => r.table === 'EventNewbieAttendanceReward').map((r) => ({
        name: `Reward ${r.fields.RewardID}`, rewardId: r.fields.RewardID, day: r.fields.Day,
      }));
      next.push({
        ...group, regionLabel: regionLabel(group.region), name: name || `${group.namespace} ${group.eventId}`,
        excelName: name, nameMapped: !!name, nameKey: primary.fields.EventName || primary.fields.EventPromoName || '',
        source: primary.file, sourceFiles: [...new Set(group.configs.map((r) => r.file))], category: primary.table,
        startDate: primary.startDate, endDate: primary.endDate, startTime: primary.startTime, endTime: primary.endTime,
        timeBasis: 'server-local', types: types.length ? types : ['其他活动'],
        rewards, rewardsAvailable: group.configs.some((r) => r.table === 'EventNewbieAttendance'),
        scheduleConflict: scheduled.some((r) => r.startTime !== primary.startTime || r.endTime !== primary.endTime),
        missingSetting: group.namespace === 'Event' && !settings.length,
      });
    }
    next.sort((a, b) => a.region.localeCompare(b.region) || (a.startDate || '9').localeCompare(b.startDate || '9') || a.eventId - b.eventId);
    activities = next;
    summary = { regions: regions.map((code) => ({ code, label: regionLabel(code), activities: next.filter((a) => a.region === code).length })),
      files: fileSummary, nameWarning, unmappedNames: next.filter((a) => !a.nameMapped).length,
      scheduleConflicts: next.filter((a) => a.scheduleConflict).length };
    signature = nextSignature;
  }
  return { load, getActivities: () => activities, getSummary: () => summary };
}

module.exports = { TABLES, regionLabel, createReader, readNames, readTable };
