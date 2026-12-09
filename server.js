require('dotenv').config();

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const { createGoogleLoginClient } = require('./lib/google-login');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const { promisify } = require('util');
const execFileAsync = promisify(execFile);
const multer = require('multer');
const { env, envWarnings } = require('./config/env');
const excelReader = require('./excel-reader');
const csvReader = require('./csv-reader');
const alphaSync = require('./alpha-knowledge-sync');
const seatalkBot = require('./seatalk-bot');
const appAuth = require('./lib/app-auth');
const userDirectoryLib = require('./lib/user-directory');
const logger = require('./lib/logger');
const packageInfo = require('./package.json');
const p4SyncLib = require('./lib/p4-sync');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = env.PORT;
const POLL_INTERVAL = env.POLL_INTERVAL;
const DATA_DIR = path.join(__dirname, 'data');
const EVENT_UPLOAD_TMP_DIR = path.join(__dirname, 'data', 'uploads');
const ENVIRONMENT_CONFIG_PATH = path.join(DATA_DIR, 'environment-config.json');
const USER_DIRECTORY_PATH = path.join(DATA_DIR, 'user-directory.json');
const GOOGLE_LOGIN_ENABLED = env.GOOGLE_LOGIN_ENABLED;
const GOOGLE_LOGIN_CLIENT_ID = env.GOOGLE_LOGIN_CLIENT_ID;
const GOOGLE_ALLOWED_EMAIL_DOMAINS = appAuth.normalizeAllowedEmailDomains(env.GOOGLE_LOGIN_ALLOWED_EMAIL_DOMAINS);
const APP_OWNER_EMAILS = userDirectoryLib.normalizeOwnerEmails(env.APP_OWNER_EMAILS);
const APP_SESSION_TTL_MS = env.APP_SESSION_TTL_HOURS * 60 * 60 * 1000;
const APP_SESSION_SECRET = env.APP_SESSION_SECRET;

const DEFAULT_ENVIRONMENT = 'rct';
const ENVIRONMENT_DEFS = Object.freeze({
  rct: {
    key: 'rct',
    label: 'RCT',
    source: 'csv',
    defaultEventExcelPath: env.EVENT_EXCEL_PATH || path.join(DATA_DIR, 'Event.xlsx'),
  },
});

fs.mkdirSync(EVENT_UPLOAD_TMP_DIR, { recursive: true });
fs.mkdirSync(DATA_DIR, { recursive: true });
const p4Sync = p4SyncLib.createSyncManager(DATA_DIR);

envWarnings.forEach((warning) => logger.warn('config_warning', { warning }));

const userDirectory = userDirectoryLib.createUserDirectoryStore({
  filePath: USER_DIRECTORY_PATH,
  ownerEmails: APP_OWNER_EMAILS,
});

// Google credentials are used only for interactive sign-in.
const googleLoginClient = createGoogleLoginClient({ clientId: GOOGLE_LOGIN_CLIENT_ID,
  cachePath: path.join(DATA_DIR, 'auth', 'google-signing-certificates.json') });

// --------------- Data Cache ---------------

const environmentRuntimeConfig = loadEnvironmentRuntimeConfig();
const environmentStates = createEnvironmentStates();
const runtimeState = {
  startedAt: Date.now(),
  initialLoadComplete: false,
  lastPollSuccessAt: null,
  lastPollError: '',
  lastSnapshotReason: '',
};

const upload = multer({
  dest: EVENT_UPLOAD_TMP_DIR,
  limits: { fileSize: 15 * 1024 * 1024 },
});

function loadJsonFileSafe(filePath, fallbackValue) {
  try {
    if (!fs.existsSync(filePath)) return fallbackValue;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    logger.warn('json_file_load_failed', { filePath, error: error.message });
    return fallbackValue;
  }
}

function getEnvironmentDef(envKey) {
  return ENVIRONMENT_DEFS[envKey] || ENVIRONMENT_DEFS[DEFAULT_ENVIRONMENT];
}

function loadEnvironmentRuntimeConfig() {
  const persisted = loadJsonFileSafe(ENVIRONMENT_CONFIG_PATH, {});
  const environments = persisted.environments || {};

  return {
    environments: {
      rct: {
        eventExcelOverridePath: environments.rct && environments.rct.eventExcelOverridePath
          ? String(environments.rct.eventExcelOverridePath)
          : '',
      },
    },
  };
}

function saveEnvironmentRuntimeConfig() {
  fs.writeFileSync(
    ENVIRONMENT_CONFIG_PATH,
    JSON.stringify(environmentRuntimeConfig, null, 2),
    'utf8'
  );
}

function getEnvironmentRuntimeEntry(envKey) {
  const key = getEnvironmentDef(envKey).key;
  return environmentRuntimeConfig.environments[key];
}

function getEnvironmentSnapshotPath(envKey) {
  return path.join(DATA_DIR, `activity-snapshot-${envKey}-csv.json`);
}

function getEnvironmentUploadPath(envKey) {
  return path.join(EVENT_UPLOAD_TMP_DIR, `${envKey}-Event.xlsx`);
}

function getEnvironmentEventExcelPath(envKey) {
  const active = p4SyncLib.activePaths(DATA_DIR);
  if (active) return active.excelPath;
  const entry = getEnvironmentRuntimeEntry(envKey);
  if (entry && entry.eventExcelOverridePath) {
    return entry.eventExcelOverridePath;
  }
  return getEnvironmentDef(envKey).defaultEventExcelPath;
}

function getEventCsvDir() {
  const active = p4SyncLib.activePaths(DATA_DIR);
  if (active) return active.csvDir;
  return env.EVENT_CSV_DIR || path.join(DATA_DIR, 'config', 'rct');
}

function buildEnvironmentView(envKey) {
  const envDef = getEnvironmentDef(envKey);
  const envState = getEnvironmentState(envKey);
  return {
    key: envDef.key,
    label: envDef.label,
    source: envDef.source,
    eventCsvDir: getEventCsvDir(),
    defaultRegion: env.CALENDAR_DEFAULT_REGION,
    eventExcelPath: getEnvironmentEventExcelPath(envKey),
    eventExcelOverrideActive: !!getEnvironmentRuntimeEntry(envKey).eventExcelOverridePath,
    nameMappingManagedByP4: !!p4SyncLib.activePaths(DATA_DIR),
    lastReadSummary: envState ? envState.lastReadSummary : null,
  };
}

function createEnvironmentStates() {
  return Object.keys(ENVIRONMENT_DEFS).reduce((accumulator, envKey) => {
    accumulator[envKey] = {
      key: envKey,
      csvReader: csvReader.createReader(),
      cachedActivitiesSnapshot: [],
      hasSnapshot: false,
      lastReadSummary: null,
    };
    return accumulator;
  }, {});
}

function getEnvironmentState(envKey) {
  return environmentStates[getEnvironmentDef(envKey).key];
}

function shouldUseSecureCookies() {
  return /^https:\/\//i.test(env.CALENDAR_PUBLIC_URL || '');
}

function getCookieOptions(overrides) {
  return {
    httpOnly: true,
    sameSite: 'Lax',
    path: '/',
    secure: shouldUseSecureCookies(),
    ...(overrides || {}),
  };
}

function appendSetCookie(res, value) {
  const current = res.getHeader('Set-Cookie');
  if (!current) {
    res.setHeader('Set-Cookie', value);
    return;
  }
  const next = Array.isArray(current) ? current.concat(value) : [current, value];
  res.setHeader('Set-Cookie', next);
}

function setCookie(res, name, value, options) {
  appendSetCookie(res, appAuth.serializeCookie(name, value, getCookieOptions(options)));
}

function clearCookie(res, name) {
  appendSetCookie(
    res,
    appAuth.serializeCookie(
      name,
      '',
      getCookieOptions({
        maxAge: 0,
        expires: new Date(0),
      })
    )
  );
}

function getRequestCookies(req) {
  return appAuth.parseCookieHeader(req && req.headers ? req.headers.cookie : '');
}

function readSignedCookie(header, cookieName) {
  const cookies = appAuth.parseCookieHeader(header);
  const token = cookies[cookieName];
  const payload = appAuth.verifySignedToken(token, APP_SESSION_SECRET);
  if (!payload || appAuth.isExpired(payload)) return null;
  return payload;
}

function getAuthSession(req) {
  if (!GOOGLE_LOGIN_ENABLED) return null;
  return readSignedCookie(req && req.headers ? req.headers.cookie : '', appAuth.SESSION_COOKIE_NAME);
}

function sanitizeNextPath(value) {
  return appAuth.sanitizeNextPath(value);
}

function buildLogoutPath(nextPath) {
  return `/auth/logout?next=${encodeURIComponent(sanitizeNextPath(nextPath || '/'))}`;
}

function buildSessionView(session) {
  if (!session) return null;
  const resolvedUser = userDirectory.resolveSession(session);
  return {
    accountId: session.sub || session.accountId || '',
    name: session.name || '',
    email: session.email || '',
    picture: session.picture || '',
    provider: session.provider || 'google',
    hostedDomain: session.hostedDomain || '',
    expiresAt: session.expiresAt || '',
    role: resolvedUser ? resolvedUser.role : userDirectoryLib.ROLE_USER,
    permissions: resolvedUser ? resolvedUser.permissions : userDirectoryLib.permissionsForRole(userDirectoryLib.ROLE_USER),
    firstLoginAt: resolvedUser ? resolvedUser.firstLoginAt : '',
    lastLoginAt: resolvedUser ? resolvedUser.lastLoginAt : '',
    lastSeenAt: resolvedUser ? resolvedUser.lastSeenAt : '',
  };
}

function getNextPathFromRequest(req) {
  const headerNext = req && req.headers ? req.headers['x-next-path'] : '';
  if (typeof headerNext === 'string' && headerNext.trim()) {
    return sanitizeNextPath(headerNext);
  }

  const referer = req && typeof req.get === 'function' ? req.get('referer') : '';
  if (referer) {
    try {
      const parsed = new URL(referer);
      return sanitizeNextPath(`${parsed.pathname || '/'}${parsed.search || ''}`);
    } catch {}
  }

  return '/';
}

function requireRctEnvironment(req, res, next) {
  const values = [req.query && req.query.env, req.body && req.body.env];
  const supported = values.every((value) => value === undefined || (
    typeof value === 'string' && ['', DEFAULT_ENVIRONMENT].includes(value.trim().toLowerCase())
  ));
  if (!supported) {
    if (req.file) fs.unlink(req.file.path, () => {});
    return res.status(400).json({
      error: 'unsupported_environment',
      message: 'Only RCT is supported.',
    });
  }
  return next();
}

function requireAuthForApi(req, res, next) {
  if (!GOOGLE_LOGIN_ENABLED) return next();
  const session = getAuthSession(req);
  if (session) {
    req.authSession = session;
    req.authUser = userDirectory.resolveSession(session);
    return next();
  }

  res.status(401).json({
    error: 'authentication_required',
    message: '请先使用 Garena Google 邮箱登录',
  });
}

function requireDataManager(req, res, next) {
  const authUser = req.authUser || userDirectory.resolveSession(req.authSession);
  if (authUser && authUser.permissions && authUser.permissions.manageData) {
    req.authUser = authUser;
    return next();
  }

  return res.status(403).json({
    error: 'forbidden',
    message: 'Only admins or the owner can upload Event.xlsx files.',
  });
}

function requireUserManager(req, res, next) {
  const authUser = req.authUser || userDirectory.resolveSession(req.authSession);
  if (authUser && authUser.permissions && authUser.permissions.manageUsers) {
    req.authUser = authUser;
    return next();
  }

  return res.status(403).json({
    error: 'forbidden',
    message: 'Only admins or the owner can manage user roles.',
  });
}

function createAppSession(payload) {
  return {
    sub: payload.sub || '',
    name: payload.name || '',
    email: payload.email || '',
    picture: payload.picture || '',
    provider: 'google',
    hostedDomain: payload.hostedDomain || '',
    exp: Date.now() + APP_SESSION_TTL_MS,
    expiresAt: new Date(Date.now() + APP_SESSION_TTL_MS).toISOString(),
  };
}

function setAppSessionCookie(res, sessionPayload) {
  const token = appAuth.createSignedToken(sessionPayload, APP_SESSION_SECRET);
  setCookie(res, appAuth.SESSION_COOKIE_NAME, token, {
    maxAge: Math.floor(APP_SESSION_TTL_MS / 1000),
  });
}

async function verifyGoogleCredential(credential) {
  const ticket = await googleLoginClient.verifyIdToken({
    idToken: credential,
    audience: GOOGLE_LOGIN_CLIENT_ID,
  });
  const payload = ticket.getPayload() || {};
  const email = String(payload.email || '').trim().toLowerCase();

  if (!payload.email_verified) {
    throw new Error('Google 账号邮箱还没有完成验证');
  }

  if (!appAuth.isAllowedGoogleEmail(email, GOOGLE_ALLOWED_EMAIL_DOMAINS)) {
    throw new Error('仅允许使用 @garena.com 和 @garena-external.com 邮箱登录');
  }

  return {
    sub: payload.sub || '',
    name: payload.name || email,
    email,
    picture: payload.picture || '',
    hostedDomain: payload.hd || '',
  };
}

function loadActivitySnapshotFromDisk(envKey) {
  const envState = getEnvironmentState(envKey);
  const snapshotPath = getEnvironmentSnapshotPath(envKey);
  try {
    if (!fs.existsSync(snapshotPath)) return;
    const raw = fs.readFileSync(snapshotPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      envState.cachedActivitiesSnapshot = parsed;
      envState.hasSnapshot = true;
      logger.info('activity_snapshot_loaded', { environment: envKey, count: parsed.length });
    }
  } catch (err) {
    logger.error('activity_snapshot_load_failed', { environment: envKey, error: err.message });
  }
}

function saveActivitySnapshot(envKey, activities, reason) {
  const envState = getEnvironmentState(envKey);
  const snapshotPath = getEnvironmentSnapshotPath(envKey);
  if (!Array.isArray(activities)) return;
  envState.cachedActivitiesSnapshot = activities;
  envState.hasSnapshot = true;
  try {
    fs.mkdirSync(path.dirname(snapshotPath), { recursive: true });
    fs.writeFileSync(snapshotPath + '.tmp', JSON.stringify(activities), 'utf8');
    fs.renameSync(snapshotPath + '.tmp', snapshotPath);
    envState.cachedActivitiesSnapshot = activities;
    runtimeState.lastSnapshotReason = reason || '';
    if (reason) {
      logger.info('activity_snapshot_updated', { environment: envKey, count: activities.length, reason });
    }
  } catch (err) {
    logger.error('activity_snapshot_save_failed', { environment: envKey, error: err.message });
  }
}

// --------------- Regional CSV refresh ---------------

async function pollEnvironment(envKey) {
  const envState = getEnvironmentState(envKey);
  try {
    const excelPath = getEnvironmentEventExcelPath(envKey);
    envState.csvReader.load(getEventCsvDir(), excelPath);
    const activities = envState.csvReader.getActivities();
    const changed = !envState.hasSnapshot || JSON.stringify(activities) !== JSON.stringify(envState.cachedActivitiesSnapshot);
    envState.lastReadSummary = {
      environment: envKey,
      source: 'csv',
      eventCsvDir: getEventCsvDir(),
      eventExcelPath: excelPath,
      activityCount: activities.length,
      ...envState.csvReader.getSummary(),
      readAt: new Date().toISOString(),
    };
    if (changed) {
      saveActivitySnapshot(envKey, activities, 'csv-refresh');
      io.emit('calendar:update', { environment: envKey });
      triggerAlphaSync();
    }
    runtimeState.initialLoadComplete = true;
    runtimeState.lastPollSuccessAt = envState.lastReadSummary.readAt;
    runtimeState.lastPollError = '';
    return true;
  } catch (err) {
    runtimeState.lastPollError = err.message;
    logger.error('csv_refresh_failed', { environment: envKey, error: err.message });
    return false;
  }
}

async function poll() {
  return pollEnvironment(DEFAULT_ENVIRONMENT);
}

// --------------- SeaTalk Bot Callback ---------------

function collectRawBody(req, _res, next) {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    req.rawBody = Buffer.concat(chunks);
    next();
  });
}

app.post('/callback', collectRawBody, (req, res) => {
  const rawBody = req.rawBody;
  const signature = req.headers['signature'] || '';

  console.log(`[SeaTalk] Callback hit, body length=${rawBody.length}, sig=${signature ? 'present' : 'missing'}`);

  let payload;
  try {
    payload = JSON.parse(rawBody.toString());
  } catch {
    console.error('[SeaTalk] Failed to parse JSON body');
    return res.status(400).json({ error: 'invalid json' });
  }

  console.log(`[SeaTalk] Event: ${payload.event_type}`);

  if (!seatalkBot.verifySignature(rawBody, signature)) {
    console.error('[SeaTalk] Signature verification FAILED');
    return res.status(403).json({ error: 'invalid signature' });
  }

  switch (payload.event_type) {
    case 'event_verification':
      console.log(`[SeaTalk] Returning challenge: ${payload.event.seatalk_challenge}`);
      return res.json({ seatalk_challenge: payload.event.seatalk_challenge });

    case 'message_from_bot_subscriber': {
      const employeeCode = payload.event.employee_code;
      const userMsg = (payload.event.message && payload.event.message.text && payload.event.message.text.content) || '';
      console.log(`[SeaTalk] Message from ${employeeCode}: ${userMsg}`);

      activitiesForSeaTalkPush()
        .then((activities) => seatalkBot.buildActivitySummary(activities))
        .then((reply) => seatalkBot.sendTextMessage(employeeCode, reply, true))
        .catch((err) => console.error('[SeaTalk] Reply failed:', err.message));

      return res.json({ code: 0, message: 'ok' });
    }

    case 'bot_added_to_group_chat': {
      const groupId = payload.event.group && payload.event.group.group_id;
      const groupName = payload.event.group && payload.event.group.group_name;
      console.log(`[SeaTalk] ★ Bot added to group: ${groupName} (${groupId})`);
      return res.json({ code: 0, message: 'ok' });
    }

    default:
      console.log(`[SeaTalk] Unhandled event: ${payload.event_type}`);
      return res.json({ code: 0, message: 'ok' });
  }
});

// --------------- Static Files & REST API ---------------

function buildHealthPayload() {
  const snapshotCounts = Object.keys(environmentStates).reduce((accumulator, envKey) => {
    accumulator[envKey] = getEnvironmentState(envKey).cachedActivitiesSnapshot.length;
    return accumulator;
  }, {});
  return {
    status: 'ok',
    version: packageInfo.version,
    uptimeSeconds: Math.floor(process.uptime()),
    startedAt: new Date(runtimeState.startedAt).toISOString(),
    pollIntervalMs: POLL_INTERVAL,
    snapshotActivities: snapshotCounts,
    dataSource: 'csv',
    defaultRegion: env.CALENDAR_DEFAULT_REGION,
    nameWarning: getEnvironmentState(DEFAULT_ENVIRONMENT).lastReadSummary?.nameWarning || '',
    regions: getEnvironmentState(DEFAULT_ENVIRONMENT).lastReadSummary?.regions || [],
    usingSnapshot: !!runtimeState.lastPollError && getEnvironmentState(DEFAULT_ENVIRONMENT).hasSnapshot,
    lastPollSuccessAt: runtimeState.lastPollSuccessAt,
    lastPollError: runtimeState.lastPollError || null,
    initialLoadComplete: runtimeState.initialLoadComplete,
    googleLogin: { enabled: GOOGLE_LOGIN_ENABLED, certificates: googleLoginClient.getCertificateStatus() },
  };
}

function isReady() {
  return runtimeState.initialLoadComplete || Object.keys(environmentStates).some(
    (envKey) => getEnvironmentState(envKey).hasSnapshot
  );
}

app.get('/healthz', (_req, res) => {
  res.json(buildHealthPayload());
});

app.get('/readyz', (_req, res) => {
  const payload = buildHealthPayload();
  payload.ready = isReady();
  res.status(payload.ready ? 200 : 503).json(payload);
});

app.get('/api/auth/session', (req, res) => {
  const nextPath = sanitizeNextPath((req.query && req.query.next) || '/');
  const session = getAuthSession(req);
  const trackedUser = session ? userDirectory.recordSession(session, { markLogin: false }) : null;
  res.json({
    enabled: GOOGLE_LOGIN_ENABLED,
    authenticated: !!session,
    provider: 'google',
    clientId: GOOGLE_LOGIN_ENABLED ? GOOGLE_LOGIN_CLIENT_ID : '',
    allowedEmailDomains: GOOGLE_ALLOWED_EMAIL_DOMAINS,
    loginUrl: '',
    logoutUrl: GOOGLE_LOGIN_ENABLED ? buildLogoutPath(nextPath) : '',
    user: trackedUser ? { ...trackedUser, expiresAt: session.expiresAt || '' } : null,
  });
});

app.post('/api/auth/google', express.json({ limit: '256kb' }), async (req, res) => {
  if (!GOOGLE_LOGIN_ENABLED) {
    return res.status(404).json({ error: 'google_login_disabled' });
  }

  const credential = req.body && typeof req.body.credential === 'string'
    ? req.body.credential.trim()
    : '';

  if (!credential) {
    return res.status(400).json({ error: 'missing_google_credential' });
  }

  try {
    const identity = await verifyGoogleCredential(credential);
    const registeredUser = userDirectory.recordSession(identity, { markLogin: true });
    const sessionPayload = createAppSession(identity);
    setAppSessionCookie(res, sessionPayload);

    logger.info('google_login_success', {
      email: sessionPayload.email,
      hostedDomain: sessionPayload.hostedDomain,
    });

    return res.json({
      ok: true,
      enabled: true,
      authenticated: true,
      provider: 'google',
      clientId: GOOGLE_LOGIN_CLIENT_ID,
      allowedEmailDomains: GOOGLE_ALLOWED_EMAIL_DOMAINS,
      logoutUrl: buildLogoutPath(sanitizeNextPath((req.body && req.body.nextPath) || '/')),
      user: {
        ...registeredUser,
        expiresAt: sessionPayload.expiresAt || '',
      },
    });
  } catch (error) {
    const unavailable = error.code === 'google_certificates_unavailable';
    logger.warn('google_login_rejected', { code: unavailable ? error.code : 'invalid_credential_or_account' });
    return res.status(unavailable ? 503 : 401).json({
      error: unavailable ? error.code : 'google_login_rejected',
      message: unavailable ? error.message : 'Google 登录验证未通过，请使用允许的企业邮箱重新登录。',
    });
  }
});

app.get('/auth/jira/start', (_req, res) => {
  return res.status(410).json({
    error: 'legacy_login_removed',
    message: '??????? Google ??????',
  });
});

app.get('/auth/jira/callback', (req, res) => {
  return res.redirect(sanitizeNextPath((req.query && req.query.next) || '/'));
});

app.get('/auth/logout', (req, res) => {
  clearCookie(res, appAuth.SESSION_COOKIE_NAME);
  res.redirect(sanitizeNextPath((req.query && req.query.next) || '/'));
});

app.post('/auth/logout', (req, res) => {
  clearCookie(res, appAuth.SESSION_COOKIE_NAME);
  res.json({ ok: true });
});

const staticAssetOptions = {
  setHeaders(res) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  },
};

app.use('/shared', express.static(path.join(__dirname, 'shared'), staticAssetOptions));
app.use(express.static(path.join(__dirname, 'public'), staticAssetOptions));

app.use(['/api/data', '/api/calendar', '/api/environment-config', '/api/event-upload'], requireRctEnvironment);

app.get('/api/data', requireAuthForApi, (_req, res) => {
  res.status(410).json({ error: 'data_source_removed', message: 'Use /api/calendar for regional CSV activities.' });
});

app.get('/api/environment-config', requireAuthForApi, (req, res) => {
  const envKey = DEFAULT_ENVIRONMENT;
  res.json({
    environment: buildEnvironmentView(envKey),
  });
});

app.get('/api/p4-sync', requireAuthForApi, (_req, res) => {
  res.set('Cache-Control', 'no-store').json(p4Sync.status());
});
app.post('/api/p4-sync', requireAuthForApi, requireDataManager, requireRctEnvironment, (_req, res) => {
  try { res.status(202).json(p4Sync.request()); }
  catch (error) { res.status(error.status || 500).json({ error: error.message }); }
});
// A restricted SSH command talks to this loopback-only, scoped-token endpoint.
app.post('/api/p4-sync/agent/:action', (req, res, next) => {
  const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
  if (!local || !p4Sync.authorize(req.get('X-P4-Agent-Token'))) return res.status(403).json({ error: 'forbidden' });
  next();
}, express.json({ limit: '24mb' }), async (req, res) => {
  try {
    if (req.params.action === 'claim') return res.json(p4Sync.claim());
    if (req.params.action !== 'finish') return res.status(404).json({ error: 'unknown_action' });
    const result = p4Sync.finish(req.body || {});
    if (!await pollEnvironment(DEFAULT_ENVIRONMENT)) throw new Error('线上读取失败，请检查诊断信息');
    io.emit('p4-sync:update');
    res.json(result);
  } catch (error) {
    io.emit('p4-sync:update');
    res.status(error.status || 400).json({ error: error.message });
  }
});

app.get('/api/admin/users', requireAuthForApi, requireUserManager, (_req, res) => {
  res.json({
    users: userDirectory.listUsers(),
  });
});

app.patch('/api/admin/users/:accountId/role', requireAuthForApi, requireUserManager, express.json({ limit: '64kb' }), (req, res) => {
  try {
    const updatedUser = userDirectory.updateUserRole(
      req.authSession,
      req.params && req.params.accountId,
      req.body && req.body.role
    );
    res.json({
      ok: true,
      user: updatedUser,
      users: userDirectory.listUsers(),
    });
  } catch (error) {
    res.status(error.status || 500).json({
      error: error.code || 'role_update_failed',
      message: error.message || 'Failed to update role',
    });
  }
});

app.post('/api/environment-config', requireAuthForApi, requireDataManager, express.json({ limit: '256kb' }), requireRctEnvironment, (_req, res) => {
  res.status(410).json({ error: 'data_source_removed', message: 'Configure EVENT_CSV_DIR for RCT CSV activities. Excel uploads only update names.' });
});

app.post('/api/seatalk-push', (req, res) => {
  if (req.headers['x-internal-key'] !== (env.SEATALK_SIGNING_SECRET || '')) {
    return res.status(403).json({ error: 'forbidden' });
  }
  activitiesForSeaTalkPush()
    .then((activities) => seatalkBot.buildActivitySummary(activities))
    .then((summary) => seatalkBot.pushToGroup(summary, true))
    .then((resp) => {
      res.json({ ok: true, groupId: env.SEATALK_GROUP_ID, resp });
    })
    .catch((err) => {
      res.status(500).json({ error: err.message });
    });
});

app.post('/api/seatalk-image-push', express.json(), async (req, res) => {
  if (req.headers['x-internal-key'] !== (env.SEATALK_SIGNING_SECRET || '')) {
    return res.status(403).json({ error: 'forbidden' });
  }
  const targetGroupId = (req.body && req.body.group_id) || env.SEATALK_GROUP_ID;
  if (!targetGroupId) {
    return res.status(400).json({ error: 'no group_id' });
  }
  try {
    await poll();
    const scriptPath = path.join(__dirname, 'scripts', 'send-group-calendar-image-push.js');
    const { stdout, stderr } = await execFileAsync(process.execPath, [scriptPath, targetGroupId], {
      cwd: __dirname,
      encoding: 'utf8',
      maxBuffer: 1024 * 1024 * 16,
      env: process.env,
      timeout: 120000,
    });
    if (stderr && stderr.trim()) console.warn('[image-push] stderr:', stderr.trim());
    res.json({ ok: true, groupId: targetGroupId, output: (stdout || '').trim() });
  } catch (err) {
    console.error('[image-push] Error:', err.message);
    res.status(500).json({ error: err.stderr || err.message });
  }
});

function buildTypedActivities(envKey) {
  return getEnvironmentState(envKey).cachedActivitiesSnapshot;
}

/** 推送使用默认服务器，避免将不同服务器活动混为一组。 */
async function activitiesForSeaTalkPush() {
  await poll();
  return buildTypedActivities('rct').filter((activity) => activity.region === env.CALENDAR_DEFAULT_REGION);
}

function triggerAlphaSync() {
  const apiKey = env.ALPHA_KNOWLEDGE_API_KEY;
  if (!apiKey) return;
  try {
    const activities = buildTypedActivities('rct').filter((activity) => activity.region === env.CALENDAR_DEFAULT_REGION);
    const expertId = env.ALPHA_KNOWLEDGE_EXPERT_ID || '7420';
    const citationURL = env.ALPHA_KNOWLEDGE_CITATION_URL || '';
    alphaSync.sync(activities, apiKey, expertId, citationURL);
  } catch (err) {
    console.error('[AlphaKnowledge] Trigger error:', err.message);
  }
}

async function pushDailyCalendarImageToGroup() {
  const groupId = env.SEATALK_GROUP_ID;
  if (!groupId) {
    throw new Error('SEATALK_GROUP_ID not configured');
  }
  const scriptPath = path.join(__dirname, 'scripts', 'send-group-calendar-image-push.js');
  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const { stdout } = await execFileAsync(process.execPath, [scriptPath, groupId], {
        cwd: __dirname,
        encoding: 'utf8',
        maxBuffer: 1024 * 1024 * 16,
        env: process.env,
        timeout: 120000,
      });
      logger.info('seatalk_daily_image_push_done', { output: (stdout || '').trim() });
      return;
    } catch (err) {
      const msg = err.stderr || err.stdout || err.message || '';
      const retriable = /ETIMEDOUT|ECONNRESET|socket hang up|timeout/i.test(msg);
      if (!retriable || attempt >= maxAttempts) {
        throw new Error(
          `daily image push failed (${err.code}): ${msg}`
        );
      }
      const delay = 5000 * attempt;
      console.warn(`[SeaTalk] Image push attempt ${attempt} failed (${msg.slice(0, 120)}), retrying in ${delay}ms...`);
      await new Promise(r => setTimeout(r, delay));
    }
  }
}

function isExcelFilename(name) {
  return /\.xlsx$/i.test(String(name || ''));
}

app.get('/api/calendar', requireAuthForApi, (req, res) => {
  try {
    const envKey = DEFAULT_ENVIRONMENT;
    let activities = buildTypedActivities(envKey);
    const region = String(req.query.region || 'all').toUpperCase();
    const regions = getEnvironmentState(envKey).lastReadSummary?.regions || [...new Set(activities.map((a) => a.region))].map((code) => ({ code, label: csvReader.regionLabel(code) }));
    if (region !== 'ALL') {
      if (!regions.some((entry) => entry.code === region)) return res.status(400).json({ error: 'unsupported_region' });
      activities = activities.filter((activity) => activity.region === region);
    }
    res.json({
      environment: buildEnvironmentView(envKey),
      regions,
      activities,
    });
  } catch (err) {
    console.error('Calendar parse error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/event-upload', requireAuthForApi, requireDataManager, upload.single('eventFile'), requireRctEnvironment, async (req, res) => {
  if (p4SyncLib.activePaths(DATA_DIR)) {
    if (req.file) fs.unlinkSync(req.file.path);
    return res.status(409).json({ error: '名称映射已由 P4 同步管理，请提交 CNSBT Excel 后点击立即同步' });
  }
  const envKey = DEFAULT_ENVIRONMENT;
  if (!req.file) return res.status(400).json({ error: '请先选择 Event.xlsx 文件' });

  const originalName = req.file.originalname || '';
  if (!isExcelFilename(originalName)) {
    fs.unlink(req.file.path, () => {});
    return res.status(400).json({ error: '仅支持 .xlsx 文件' });
  }

  try {
    excelReader.parseExcelFile(req.file.path);
  } catch (err) {
    fs.unlink(req.file.path, () => {});
    return res.status(400).json({ error: 'invalid_event_excel', message: err.message });
  }

  try {
    csvReader.createReader().load(getEventCsvDir(), req.file.path);
  } catch (err) {
    fs.unlink(req.file.path, () => {});
    return res.status(503).json({ error: 'csv_source_unavailable', message: err.message });
  }

  try {
    const uploadPath = getEnvironmentUploadPath(envKey);
    const runtimeEntry = getEnvironmentRuntimeEntry(envKey);
    fs.mkdirSync(path.dirname(uploadPath), { recursive: true });
    fs.renameSync(req.file.path, uploadPath);
    runtimeEntry.eventExcelOverridePath = uploadPath;
    saveEnvironmentRuntimeConfig();
    if (!await pollEnvironment(envKey)) throw new Error(runtimeState.lastPollError);
    const activities = buildTypedActivities(envKey);
    return res.json({
      ok: true,
      message: '名称映射表已更新；活动与排期仍以 RCT CSV 为准',
      file: originalName,
      environment: envKey,
      activities: activities.length,
    });
  } catch (err) {
    try { fs.unlinkSync(req.file.path); } catch {}
    console.error('[event-upload] Failed:', err.message);
    return res.status(500).json({ error: '上传失败：' + err.message });
  }
});

// --------------- WebSocket ---------------

io.use((socket, next) => {
  if (!GOOGLE_LOGIN_ENABLED) return next();
  const session = readSignedCookie(
    socket && socket.request && socket.request.headers ? socket.request.headers.cookie || '' : '',
    appAuth.SESSION_COOKIE_NAME
  );
  if (!session) {
    return next(new Error('authentication_required'));
  }
  socket.request.authSession = session;
  return next();
});

io.on('connection', (socket) => {
  console.log(`Client connected  (id: ${socket.id})`);

  socket.emit('calendar:update', { environment: DEFAULT_ENVIRONMENT });

  socket.on('disconnect', () => {
    console.log(`Client disconnected (id: ${socket.id})`);
  });
});

// --------------- Start ---------------

server.listen(PORT, '0.0.0.0', async () => {
  logger.info('server_started', {
    port: PORT,
    version: packageInfo.version,
    node: process.version,
  });

  Object.keys(ENVIRONMENT_DEFS).forEach((envKey) => {
    loadActivitySnapshotFromDisk(envKey);
  });

  const loaded = await poll();
  logger.info(loaded ? 'initial_data_loaded' : 'initial_data_unavailable', {
    source: 'csv',
    activities: buildTypedActivities(DEFAULT_ENVIRONMENT).length,
  });

  triggerAlphaSync();

  // Periodic re-sync (every 30 min) to keep "today" calculations fresh
  setInterval(triggerAlphaSync, 30 * 60 * 1000);

  // SeaTalk workday group push at 10:30 Beijing time (UTC+8)
  // >>> 暂停定时推送：当前无活动，待恢复时取消注释以下代码 <<<
  // if (env.SEATALK_APP_ID) {
  //   seatalkBot.scheduleDailyPush(
  //     10,
  //     30,
  //     activitiesForSeaTalkPush,
  //     async () => pushDailyCalendarImageToGroup()
  //   );
  // }

  setInterval(poll, POLL_INTERVAL);
});
