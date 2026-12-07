'use strict';
const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');
const { createReader } = require('../csv-reader');
const { activePaths } = require('../lib/p4-sync');

async function main() {
  const appDir = path.resolve(process.argv[2] || path.join(__dirname, '..'));
  const env = dotenv.parse(fs.readFileSync(path.join(appDir, '.env')));
  const configPath = path.join(appDir, 'data', 'environment-config.json');
  const config = fs.existsSync(configPath) ? JSON.parse(fs.readFileSync(configPath, 'utf8')) : {};
  const reader = createReader();
  const active = activePaths(path.join(appDir, 'data'));
  reader.load(active?.csvDir || path.resolve(appDir, env.EVENT_CSV_DIR || 'data/config/rct'),
    active?.excelPath || path.resolve(appDir, config.environments?.rct?.eventExcelOverridePath || env.EVENT_EXCEL_PATH || 'data/Event.xlsx'));
  const base = `http://127.0.0.1:${env.PORT || 3000}`;
  const health = await (await fetch(base + '/healthz', { signal: AbortSignal.timeout(5000) })).json();
  const ready = await fetch(base + '/readyz', { signal: AbortSignal.timeout(5000) });
  if (!ready.ok || health.dataSource !== 'csv' || !health.initialLoadComplete || health.usingSnapshot || health.lastPollError || health.nameWarning) throw new Error('Live CSV readiness check failed');
  const expected = reader.getSummary().regions;
  if (health.snapshotActivities.rct !== reader.getActivities().length || health.regions?.length !== expected.length || expected.some((r) => !health.regions.some((actual) => actual.code === r.code && actual.activities === r.activities))) throw new Error('Live regional counts do not match the installed CSV files');
  console.log(JSON.stringify({ verified: true, source: 'RCT CSV with CNSBT names', total: reader.getActivities().length, regions: health.regions }));
}
main().catch((error) => { console.error(error.message); process.exitCode = 1; });
