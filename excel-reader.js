const fs = require('fs');
const XLSX = require('xlsx');

const HEADER_ROWS = 5;

const TYPE_MAP = {
  EventTask: '任务活动',
  EventGacha: '抽奖活动',
  EventRedeem: '兑换活动',
  EventGachaBravo: '新抽奖',
};

function excelSerialToDate(serial) {
  if (typeof serial !== 'number' || serial < 1) return null;
  const utcDays = Math.floor(serial) - 25569;
  const d = new Date(utcDays * 86400000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function parseExcelFile(fpath) {
  if (!fpath || !fs.existsSync(fpath)) {
    throw new Error(`Event.xlsx not found: ${fpath || '(not configured)'}`);
  }

  const wb = XLSX.readFile(fpath);

  const settings = [];
  const settingsSheet = wb.Sheets['EventSetting'];
  if (!settingsSheet) throw new Error('Event.xlsx must contain an EventSetting worksheet');
  if (settingsSheet) {
    const rows = XLSX.utils.sheet_to_json(settingsSheet, { header: 1, range: 0 });
    for (let i = HEADER_ROWS; i < rows.length; i++) {
      const row = rows[i];
      if (!row || row[0] == null) continue;
      settings.push({
        eventId: row[0],
        name: String(row[1] || ''),
        note: String(row[2] || ''),
        startDate: excelSerialToDate(row[3]),
        endDate: excelSerialToDate(row[4]),
      });
    }
  }

  const typesByEventId = {};
  for (const [sheetName, label] of Object.entries(TYPE_MAP)) {
    const ws = wb.Sheets[sheetName];
    if (!ws) continue;
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, range: 0 });
    for (let i = HEADER_ROWS; i < rows.length; i++) {
      const eid = rows[i] && rows[i][0];
      if (eid == null) continue;
      if (!typesByEventId[eid]) typesByEventId[eid] = [];
      if (!typesByEventId[eid].includes(label)) {
        typesByEventId[eid].push(label);
      }
    }
  }

  const overviewIds = new Set();
  const overviewSheet = wb.Sheets['EventOverview'];
  if (overviewSheet) {
    const rows = XLSX.utils.sheet_to_json(overviewSheet, { header: 1, range: 0 });
    for (let i = HEADER_ROWS; i < rows.length; i++) {
      const eid = rows[i] && rows[i][0];
      if (eid != null) overviewIds.add(eid);
    }
  }

  return { settings, typesByEventId, overviewIds };
}

function createReader() {
  let cachedSettings = [];
  let cachedTypesByEventId = {};
  let cachedOverviewIds = new Set();
  let lastSignature = '';
  let filePath = null;

  function load(fpath) {
    const nextPath = fpath || filePath;
    if (!nextPath) throw new Error('Event.xlsx path is not configured');
    const stat = fs.statSync(nextPath);
    const signature = `${nextPath}|${stat.mtimeMs}|${stat.size}|${stat.ctimeMs}`;
    if (signature === lastSignature) return;
    const result = parseExcelFile(nextPath);
    cachedSettings = result.settings;
    cachedTypesByEventId = result.typesByEventId;
    cachedOverviewIds = result.overviewIds;
    filePath = nextPath;
    lastSignature = signature;
    console.log(`[excel-reader] Loaded ${cachedSettings.length} events from ${filePath}`);
  }

  function getActivities() {
    return cachedSettings.map((setting) => {
      const name = setting.note || setting.name || `Event ${setting.eventId}`;
      let types = cachedTypesByEventId[setting.eventId] || [];
      if (types.length === 0) {
        types = cachedOverviewIds.has(setting.eventId)
          ? ['仅说明页活动']
          : [/h5|网页/i.test(`${setting.note} ${setting.name}`) ? '网页活动' : '其他活动'];
      }
      return {
        name,
        source: 'Event.xlsx',
        category: 'EventSetting',
        startDate: setting.startDate,
        endDate: setting.endDate,
        eventId: setting.eventId,
        excelName: setting.note || setting.name,
        types: [...types],
        rewards: [],
        rewardsAvailable: false,
      };
    }).sort((a, b) => (a.startDate || '9').localeCompare(b.startDate || '9'));
  }

  function getEventSettings() {
    return cachedSettings;
  }

  function getEventTypes() {
    return cachedTypesByEventId;
  }

  function getOverviewIds() {
    return cachedOverviewIds;
  }

  function getFilePath() {
    return filePath;
  }

  return {
    load,
    getActivities,
    getEventSettings,
    getEventTypes,
    getOverviewIds,
    getFilePath,
  };
}

const defaultReader = createReader();

module.exports = {
  parseExcelFile,
  createReader,
  load: defaultReader.load,
  getEventSettings: defaultReader.getEventSettings,
  getEventTypes: defaultReader.getEventTypes,
  getOverviewIds: defaultReader.getOverviewIds,
  getFilePath: defaultReader.getFilePath,
};
