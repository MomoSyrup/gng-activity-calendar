'use strict';

// Run against the server's persisted configuration before replacing its code.
const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');
const { createReader } = require('../csv-reader');
const { activePaths } = require('../lib/p4-sync');

const appDir = path.resolve(process.argv[2] || path.join(__dirname, '..'));
const envPath = path.join(appDir, '.env');
const settings = fs.existsSync(envPath) ? dotenv.parse(fs.readFileSync(envPath)) : {};
const configPath = path.join(appDir, 'data', 'environment-config.json');
const config = fs.existsSync(configPath) ? JSON.parse(fs.readFileSync(configPath, 'utf8')) : {};
const override = config.environments?.rct?.eventExcelOverridePath;
const active = activePaths(path.join(appDir, 'data'));
const excelPath = active?.excelPath || path.resolve(appDir, override || settings.EVENT_EXCEL_PATH || path.join(appDir, 'data', 'Event.xlsx'));
const reader = createReader();
reader.load(active?.csvDir || path.resolve(appDir, settings.EVENT_CSV_DIR || path.join(appDir, 'data', 'config', 'rct')), excelPath);
console.log(JSON.stringify({ dataSource: 'csv', environment: 'rct', activities: reader.getActivities().length, ...reader.getSummary(), files: reader.getSummary().files.length }));
