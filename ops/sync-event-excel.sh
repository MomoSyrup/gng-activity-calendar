#!/usr/bin/env bash
set -Eeuo pipefail
: "${APP_DIR:?APP_DIR is required}"
: "${INCOMING_FILE:?INCOMING_FILE is required}"
: "${EXPECTED_SHA256:?EXPECTED_SHA256 is required}"
cd "$APP_DIR"
[[ "$EXPECTED_SHA256" =~ ^[a-f0-9]{64}$ ]]
printf '%s  %s\n' "$EXPECTED_SHA256" "$INCOMING_FILE" | sha256sum --check

# Validate before touching the live source; retain the old file and configuration.
node -e 'require("./excel-reader").parseExcelFile(process.env.INCOMING_FILE); const e=require("dotenv").parse(require("fs").readFileSync(".env")); const r=require("./csv-reader").createReader();r.load(e.EVENT_CSV_DIR||"data/config/rct",process.env.INCOMING_FILE);console.log(JSON.stringify({validatedActivities:r.getActivities().length}));'
mkdir -p data/backups data/uploads
BACKUP_DIR="$(mktemp -d "$APP_DIR/data/backups/cnsbt-XXXXXXXX")"
export BACKUP_DIR
if [[ -f data/environment-config.json ]]; then cp data/environment-config.json "$BACKUP_DIR/environment-config.json"; fi
if [[ -f data/uploads/cnsbt-Event.xlsx ]]; then cp data/uploads/cnsbt-Event.xlsx "$BACKUP_DIR/cnsbt-Event.xlsx"; fi
rollback() {
  if [[ -f "$BACKUP_DIR/environment-config.json" ]]; then
    cp "$BACKUP_DIR/environment-config.json" data/environment-config.json
  else
    rm -f data/environment-config.json
  fi
  if [[ -f "$BACKUP_DIR/cnsbt-Event.xlsx" ]]; then cp "$BACKUP_DIR/cnsbt-Event.xlsx" data/uploads/cnsbt-Event.xlsx; fi
  pm2 restart gng-activity-calendar --update-env
  echo 'CNSBT sync failed; previous source configuration restored.' >&2
}
trap 'rollback' ERR
node <<'NODE'
const fs = require('fs');
const path = require('path');
const target = path.resolve('data/uploads/cnsbt-Event.xlsx');
fs.copyFileSync(process.env.INCOMING_FILE, target + '.tmp');
fs.renameSync(target + '.tmp', target);
const config = { environments: { rct: { eventExcelOverridePath: target } } };
fs.writeFileSync('data/environment-config.json.tmp', JSON.stringify(config, null, 2));
fs.renameSync('data/environment-config.json.tmp', 'data/environment-config.json');
NODE
pm2 restart gng-activity-calendar --update-env
export APP_PORT="$(node -e 'const fs=require("fs");const e=require("dotenv").parse(fs.readFileSync(".env"));process.stdout.write(e.PORT||"3000");')"
node <<'NODE'
const fs = require('fs');
const crypto = require('crypto');
const reader = require('./csv-reader').createReader();
const env = require('dotenv').parse(fs.readFileSync('.env'));
const config = JSON.parse(fs.readFileSync('data/environment-config.json', 'utf8'));
const file = config.environments.rct.eventExcelOverridePath;
if (crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== process.env.EXPECTED_SHA256) throw new Error('Installed file hash mismatch');
reader.load(env.EVENT_CSV_DIR || 'data/config/rct', file);
const expectedCount = reader.getActivities().length;
(async () => {
  for (let i=0; i<15; i++) {
    try {
      const base = 'http://127.0.0.1:' + process.env.APP_PORT;
      const ready = await fetch(base + '/readyz', { signal: AbortSignal.timeout(2000) });
      const health = await (await fetch(base + '/healthz', { signal: AbortSignal.timeout(2000) })).json();
      if (ready.ok && health.dataSource === 'csv' && health.initialLoadComplete && !health.lastPollError && !health.usingSnapshot && health.snapshotActivities.rct === expectedCount) {
        console.log(JSON.stringify({ source: 'RCT CSV with CNSBT names', sha256: process.env.EXPECTED_SHA256, activities: expectedCount, health }));
        return;
      }
    } catch (_) {}
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
  throw new Error('CNSBT live data verification failed');
})().catch(error => { console.error(error.message); process.exitCode = 1; });
NODE
trap - ERR
rm -f "$INCOMING_FILE"
echo 'CNSBT name workbook synchronized; RCT CSV data verified successfully.'
