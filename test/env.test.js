'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { validateEnv } = require('../config/env');

test('Excel-only mode starts without Google credentials', () => {
  const { env, warnings } = validateEnv({});
  assert.equal(env.PORT, 3000);
  assert.equal(env.POLL_INTERVAL, 30000);
  assert.equal(env.GOOGLE_LOGIN_ENABLED, false);
  assert.deepEqual(warnings, []);
});

test('retired Sheets credentials and proxy configuration are ignored', () => {
  const { env, warnings } = validateEnv({ GOOGLE_SHEET_ID: 'your_google_sheet_id_here', GOOGLE_API_PROXY: 'https://retired.invalid' });
  assert.equal('GOOGLE_SHEET_ID' in env, false);
  assert.equal('GOOGLE_API_PROXY' in env, false);
  assert.deepEqual(warnings, []);
});

test('validateEnv rejects partial SeaTalk configuration', () => {
  assert.throws(() => validateEnv({ SEATALK_APP_ID: 'seatalk-app' }), /SeaTalk bot integration requires/);
});

test('Google login requires both a client ID and a session secret', () => {
  for (const extra of [{}, { GOOGLE_LOGIN_CLIENT_ID: 'client' }, { APP_SESSION_SECRET: 'secret' }]) {
    assert.throws(() => validateEnv({ GOOGLE_LOGIN_ENABLED: 'true', ...extra }), /Google login requires/);
  }
});

test('Google login works independently of Sheets OAuth credentials', () => {
  const { env } = validateEnv({ GOOGLE_LOGIN_ENABLED: 'true', GOOGLE_LOGIN_CLIENT_ID: 'client', APP_SESSION_SECRET: 'secret' });
  assert.equal(env.GOOGLE_LOGIN_CLIENT_ID, 'client');
  assert.equal(env.GOOGLE_LOGIN_ENABLED, true);
});

test('legacy Google client ID remains a login-only fallback', () => {
  const { env } = validateEnv({ GOOGLE_LOGIN_ENABLED: 'true', GOOGLE_CLIENT_ID: 'legacy-client', APP_SESSION_SECRET: 'secret' });
  assert.equal(env.GOOGLE_LOGIN_CLIENT_ID, 'legacy-client');
});
