const db = require('../config/database');
const path = require('path');
const fs = require('fs');
const { getIO } = require('./socketService');
const {
  VALID_MODES,
  DEFAULT_SPLASH_THEME,
  sanitizeText,
  sanitizeThemeConfig,
  detectScheduleOverlaps,
  resolveLiveSplashTheme
} = require('../utils/splashThemes');

const SPLASH_UPLOAD_DIR = path.join(__dirname, '../uploads/splash');
if (!fs.existsSync(SPLASH_UPLOAD_DIR)) {
  fs.mkdirSync(SPLASH_UPLOAD_DIR, { recursive: true });
}

const MAX_IMAGE_BYTES = 500 * 1024; // 500 KB
const MAX_TOTAL_THEME_BYTES = 2 * 1024 * 1024; // 2 MB

let tablesReady = false;
let cachedPublicPayload = null;

async function ensureSplashTables() {
  if (tablesReady) return;
  await db.query(`
    CREATE TABLE IF NOT EXISTS splash_themes (
      id VARCHAR(64) PRIMARY KEY,
      name VARCHAR(80) NOT NULL,
      status ENUM('draft','published','archived') NOT NULL DEFAULT 'draft',
      config JSON NOT NULL,
      is_default TINYINT(1) NOT NULL DEFAULT 0,
      schedule_json JSON NULL,
      priority INT NOT NULL DEFAULT 0,
      created_by INT NULL,
      updated_by INT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS splash_settings (
      id INT PRIMARY KEY,
      active_theme_mode ENUM('manual','scheduled','default') NOT NULL DEFAULT 'default',
      manual_theme_id VARCHAR(64) NULL,
      updated_by INT NULL,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS splash_theme_audit_logs (
      id INT AUTO_INCREMENT PRIMARY KEY,
      theme_id VARCHAR(64) NULL,
      user_id INT NULL,
      user_email VARCHAR(160) NULL,
      user_role VARCHAR(40) NULL,
      action VARCHAR(40) NOT NULL,
      details JSON NULL,
      ip_address VARCHAR(64) NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);

  const existingDefault = await db.query('SELECT id FROM splash_themes WHERE id = ? LIMIT 1', ['default']);
  if (!existingDefault || existingDefault.length === 0) {
    await db.query(
      `INSERT INTO splash_themes (id, name, status, config, is_default, schedule_json, priority)
       VALUES (?, ?, 'published', ?, 1, NULL, 0)`,
      ['default', 'Default', JSON.stringify(DEFAULT_SPLASH_THEME.config)]
    );
  }

  const existingSettings = await db.query('SELECT id FROM splash_settings WHERE id = 1 LIMIT 1');
  if (!existingSettings || existingSettings.length === 0) {
    await db.query(
      `INSERT INTO splash_settings (id, active_theme_mode, manual_theme_id) VALUES (1, 'default', NULL)`
    );
  }

  tablesReady = true;
}

function parseJsonSafe(val, fallback) {
  if (!val) return fallback;
  if (typeof val === 'object') return val;
  try {
    return JSON.parse(val);
  } catch (e) {
    return fallback;
  }
}

function formatThemeRow(row) {
  if (!row) return null;
  const config = row.is_default
    ? DEFAULT_SPLASH_THEME.config
    : sanitizeThemeConfig(parseJsonSafe(row.config, DEFAULT_SPLASH_THEME.config));
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    config,
    isDefault: Number(row.is_default) === 1,
    schedule: parseJsonSafe(row.schedule_json, null),
    priority: Number(row.priority || 0),
    createdBy: row.created_by || null,
    updatedBy: row.updated_by || null,
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : new Date().toISOString()
  };
}

function getLocalUploadBytes(urlPath) {
  if (!urlPath || typeof urlPath !== 'string') return 0;
  if (!urlPath.startsWith('/uploads/splash/')) return 0;
  const cleanRel = urlPath.split('?')[0].replace('/uploads/splash/', '');
  const fullPath = path.join(SPLASH_UPLOAD_DIR, cleanRel);
  try {
    if (fs.existsSync(fullPath)) {
      return fs.statSync(fullPath).size;
    }
  } catch (e) {}
  return 0;
}

function validateTotalAssetSize(config) {
  let total = 0;
  total += getLocalUploadBytes(config?.background?.imageUrl);
  total += getLocalUploadBytes(config?.centerLogo?.imageUrl);
  for (const ic of config?.orbitingIcons || []) {
    total += getLocalUploadBytes(ic?.imageUrl);
  }
  if (total > MAX_TOTAL_THEME_BYTES) {
    throw { statusCode: 400, message: 'Total theme assets exceed the 2 MB limit.' };
  }
}

async function writeAuditLog({ themeId = null, user, action, details = {}, ipAddress = null }) {
  try {
    await db.query(
      `INSERT INTO splash_theme_audit_logs (theme_id, user_id, user_email, user_role, action, details, ip_address)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        themeId,
        user?.id || null,
        user?.email || null,
        user?.role || null,
        action,
        JSON.stringify(details),
        ipAddress || null
      ]
    );
  } catch (e) {
    console.warn('[SplashTheme] Audit log error:', e.message);
  }
}

async function getSettingsRow() {
  const rows = await db.query('SELECT * FROM splash_settings WHERE id = 1 LIMIT 1');
  if (!rows || rows.length === 0) {
    return { activeThemeMode: 'default', manualThemeId: null, updatedAt: new Date().toISOString() };
  }
  return {
    activeThemeMode: rows[0].active_theme_mode || 'default',
    manualThemeId: rows[0].manual_theme_id || null,
    updatedAt: rows[0].updated_at ? new Date(rows[0].updated_at).toISOString() : new Date().toISOString()
  };
}

async function getAllThemesFormatted() {
  await ensureSplashTables();
  const rows = await db.query('SELECT * FROM splash_themes ORDER BY is_default DESC, priority DESC, updated_at DESC');
  return (rows || []).map(formatThemeRow);
}

function invalidateCacheAndBroadcast(payload) {
  cachedPublicPayload = payload || null;
  try {
    const io = getIO();
    if (io && payload) {
      io.emit('system:splash_updated', payload);
    }
  } catch (e) {}
}

async function getPublicActiveTheme(forceRefresh = false) {
  try {
    await ensureSplashTables();
    const [themes, settings] = await Promise.all([
      getAllThemesFormatted(),
      getSettingsRow()
    ]);

    const activeTheme = resolveLiveSplashTheme({
      themes,
      activeThemeMode: settings.activeThemeMode,
      manualThemeId: settings.manualThemeId,
      now: new Date()
    });

    const payload = {
      activeTheme,
      activeThemeMode: settings.activeThemeMode,
      manualThemeId: settings.manualThemeId,
      version: activeTheme.updatedAt || settings.updatedAt
    };
    if (forceRefresh || !cachedPublicPayload) {
      cachedPublicPayload = payload;
    }
    return payload;
  } catch (err) {
    console.warn('[SplashTheme] Public fetch error, using default:', err.message);
    return {
      activeTheme: DEFAULT_SPLASH_THEME,
      activeThemeMode: 'default',
      manualThemeId: null,
      version: DEFAULT_SPLASH_THEME.updatedAt
    };
  }
}

async function listThemesForAdmin() {
  await ensureSplashTables();
  const [themes, settings] = await Promise.all([
    getAllThemesFormatted(),
    getSettingsRow()
  ]);
  const activeTheme = resolveLiveSplashTheme({
    themes,
    activeThemeMode: settings.activeThemeMode,
    manualThemeId: settings.manualThemeId,
    now: new Date()
  });
  const overlaps = detectScheduleOverlaps(themes);
  return {
    themes,
    settings,
    activeThemeId: activeTheme?.id || 'default',
    overlaps
  };
}

function sanitizeSchedule(raw) {
  if (!raw || !raw.startDate || !raw.endDate) return null;
  const startDate = String(raw.startDate).trim().slice(0, 10);
  const endDate = String(raw.endDate).trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
    throw { statusCode: 400, message: 'Schedule dates must be in YYYY-MM-DD format.' };
  }
  return {
    startDate,
    endDate,
    repeatYearly: Boolean(raw.repeatYearly)
  };
}

async function createTheme({ name, config, schedule, priority = 0, status = 'draft', user, ipAddress }) {
  await ensureSplashTables();
  const cleanName = sanitizeText(name, 60);
  if (!cleanName || cleanName.length < 2) {
    throw { statusCode: 400, message: 'Theme name must be at least 2 characters.' };
  }
  const cleanConfig = sanitizeThemeConfig(config || {});
  validateTotalAssetSize(cleanConfig);
  const cleanSchedule = sanitizeSchedule(schedule);
  const safeStatus = ['draft', 'published'].includes(status) ? status : 'draft';
  const id = `splash-${Date.now()}-${Math.round(Math.random() * 1e5)}`;

  await db.query(
    `INSERT INTO splash_themes (id, name, status, config, is_default, schedule_json, priority, created_by, updated_by)
     VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?)`,
    [
      id,
      cleanName,
      safeStatus,
      JSON.stringify(cleanConfig),
      cleanSchedule ? JSON.stringify(cleanSchedule) : null,
      Number(priority || 0),
      user?.id || null,
      user?.id || null
    ]
  );

  await writeAuditLog({
    themeId: id,
    user,
    action: 'CREATE_THEME',
    details: { name: cleanName, status: safeStatus },
    ipAddress
  });

  const payload = await getPublicActiveTheme(true);
  invalidateCacheAndBroadcast(payload);
  return listThemesForAdmin();
}

async function updateTheme(id, { name, config, schedule, priority, status, user, ipAddress }) {
  await ensureSplashTables();
  const rows = await db.query('SELECT * FROM splash_themes WHERE id = ? LIMIT 1', [id]);
  if (!rows || rows.length === 0) {
    throw { statusCode: 404, message: 'Splash theme not found.' };
  }
  const existing = formatThemeRow(rows[0]);
  if (existing.isDefault) {
    throw { statusCode: 400, message: 'Default theme cannot be modified directly. Duplicate it to customize.' };
  }

  const cleanName = name !== undefined ? sanitizeText(name, 60) : existing.name;
  if (!cleanName || cleanName.length < 2) {
    throw { statusCode: 400, message: 'Theme name must be at least 2 characters.' };
  }
  const cleanConfig = config !== undefined ? sanitizeThemeConfig(config) : existing.config;
  validateTotalAssetSize(cleanConfig);
  const cleanSchedule = schedule !== undefined ? sanitizeSchedule(schedule) : existing.schedule;
  const cleanPriority = priority !== undefined ? Number(priority || 0) : existing.priority;
  const cleanStatus = ['draft', 'published', 'archived'].includes(status) ? status : existing.status;

  await db.query(
    `UPDATE splash_themes
     SET name = ?, status = ?, config = ?, schedule_json = ?, priority = ?, updated_by = ?, updated_at = NOW()
     WHERE id = ?`,
    [
      cleanName,
      cleanStatus,
      JSON.stringify(cleanConfig),
      cleanSchedule ? JSON.stringify(cleanSchedule) : null,
      cleanPriority,
      user?.id || null,
      id
    ]
  );

  await writeAuditLog({
    themeId: id,
    user,
    action: 'UPDATE_THEME',
    details: { name: cleanName, status: cleanStatus, priority: cleanPriority },
    ipAddress
  });

  const payload = await getPublicActiveTheme(true);
  invalidateCacheAndBroadcast(payload);
  return listThemesForAdmin();
}

async function duplicateTheme(id, { user, ipAddress }) {
  await ensureSplashTables();
  const rows = await db.query('SELECT * FROM splash_themes WHERE id = ? LIMIT 1', [id]);
  if (!rows || rows.length === 0) {
    throw { statusCode: 404, message: 'Splash theme not found.' };
  }
  const src = formatThemeRow(rows[0]);
  const copyName = sanitizeText(`${src.name} Copy`, 60);
  const newId = `splash-${Date.now()}-${Math.round(Math.random() * 1e5)}`;

  await db.query(
    `INSERT INTO splash_themes (id, name, status, config, is_default, schedule_json, priority, created_by, updated_by)
     VALUES (?, ?, 'draft', ?, 0, ?, ?, ?, ?)`,
    [
      newId,
      copyName,
      JSON.stringify(src.config),
      src.schedule ? JSON.stringify(src.schedule) : null,
      src.priority || 0,
      user?.id || null,
      user?.id || null
    ]
  );

  await writeAuditLog({
    themeId: newId,
    user,
    action: 'DUPLICATE_THEME',
    details: { sourceId: id, name: copyName },
    ipAddress
  });

  return listThemesForAdmin();
}

async function publishTheme(id, { activateManual = false, user, ipAddress }) {
  await ensureSplashTables();
  const rows = await db.query('SELECT * FROM splash_themes WHERE id = ? LIMIT 1', [id]);
  if (!rows || rows.length === 0) {
    throw { statusCode: 404, message: 'Splash theme not found.' };
  }

  await db.query(
    `UPDATE splash_themes SET status = 'published', updated_by = ?, updated_at = NOW() WHERE id = ?`,
    [user?.id || null, id]
  );

  if (activateManual) {
    await db.query(
      `UPDATE splash_settings SET active_theme_mode = 'manual', manual_theme_id = ?, updated_by = ?, updated_at = NOW() WHERE id = 1`,
      [id, user?.id || null]
    );
  }

  await writeAuditLog({
    themeId: id,
    user,
    action: 'PUBLISH_THEME',
    details: { activateManual },
    ipAddress
  });

  const payload = await getPublicActiveTheme(true);
  invalidateCacheAndBroadcast(payload);
  return listThemesForAdmin();
}

async function archiveTheme(id, { user, ipAddress }) {
  await ensureSplashTables();
  const rows = await db.query('SELECT * FROM splash_themes WHERE id = ? LIMIT 1', [id]);
  if (!rows || rows.length === 0) {
    throw { statusCode: 404, message: 'Splash theme not found.' };
  }
  if (Number(rows[0].is_default) === 1) {
    throw { statusCode: 400, message: 'Default theme cannot be archived.' };
  }

  await db.query(
    `UPDATE splash_themes SET status = 'archived', updated_by = ?, updated_at = NOW() WHERE id = ?`,
    [user?.id || null, id]
  );

  const settings = await getSettingsRow();
  if (settings.manualThemeId === id) {
    await db.query(
      `UPDATE splash_settings SET active_theme_mode = 'default', manual_theme_id = NULL, updated_by = ?, updated_at = NOW() WHERE id = 1`,
      [user?.id || null]
    );
  }

  await writeAuditLog({
    themeId: id,
    user,
    action: 'ARCHIVE_THEME',
    details: {},
    ipAddress
  });

  const payload = await getPublicActiveTheme(true);
  invalidateCacheAndBroadcast(payload);
  return listThemesForAdmin();
}

async function deleteTheme(id, { user, ipAddress }) {
  await ensureSplashTables();
  const rows = await db.query('SELECT * FROM splash_themes WHERE id = ? LIMIT 1', [id]);
  if (!rows || rows.length === 0) {
    throw { statusCode: 404, message: 'Splash theme not found.' };
  }
  if (Number(rows[0].is_default) === 1) {
    throw { statusCode: 400, message: 'Default theme cannot be deleted.' };
  }

  await db.query('DELETE FROM splash_themes WHERE id = ?', [id]);
  const settings = await getSettingsRow();
  if (settings.manualThemeId === id) {
    await db.query(
      `UPDATE splash_settings SET active_theme_mode = 'default', manual_theme_id = NULL, updated_by = ?, updated_at = NOW() WHERE id = 1`,
      [user?.id || null]
    );
  }

  await writeAuditLog({
    themeId: id,
    user,
    action: 'DELETE_THEME',
    details: { name: rows[0].name },
    ipAddress
  });

  const payload = await getPublicActiveTheme(true);
  invalidateCacheAndBroadcast(payload);
  return listThemesForAdmin();
}

async function updateSettings({ activeThemeMode, manualThemeId = null, user, ipAddress }) {
  await ensureSplashTables();
  if (!VALID_MODES.includes(activeThemeMode)) {
    throw { statusCode: 400, message: 'Invalid activeThemeMode. Use manual, scheduled, or default.' };
  }

  if (activeThemeMode === 'manual' && manualThemeId) {
    const rows = await db.query('SELECT id, status FROM splash_themes WHERE id = ? LIMIT 1', [manualThemeId]);
    if (!rows || rows.length === 0 || rows[0].status !== 'published') {
      throw { statusCode: 400, message: 'Selected manual theme must exist and be published.' };
    }
  }

  await db.query(
    `UPDATE splash_settings SET active_theme_mode = ?, manual_theme_id = ?, updated_by = ?, updated_at = NOW() WHERE id = 1`,
    [activeThemeMode, activeThemeMode === 'manual' ? manualThemeId : null, user?.id || null]
  );

  await writeAuditLog({
    themeId: manualThemeId,
    user,
    action: 'UPDATE_MODE',
    details: { activeThemeMode, manualThemeId },
    ipAddress
  });

  const payload = await getPublicActiveTheme(true);
  invalidateCacheAndBroadcast(payload);
  return listThemesForAdmin();
}

async function processSplashAssetUpload(file) {
  if (!file) throw { statusCode: 400, message: 'No image file provided.' };
  if (file.size > MAX_IMAGE_BYTES) {
    try { fs.unlinkSync(file.path); } catch (e) {}
    throw { statusCode: 400, message: 'Image exceeds maximum 500 KB size.' };
  }
  const ext = path.extname(file.originalname || '').toLowerCase();
  const finalName = `asset-${Date.now()}-${Math.round(Math.random() * 1e6)}${ext}`;
  const destPath = path.join(SPLASH_UPLOAD_DIR, finalName);
  fs.renameSync(file.path, destPath);
  return `/uploads/splash/${finalName}`;
}

async function getAuditLogs(limit = 30) {
  await ensureSplashTables();
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 30));
  return db.query(
    `SELECT * FROM splash_theme_audit_logs ORDER BY created_at DESC LIMIT ${safeLimit}`
  );
}

module.exports = {
  getPublicActiveTheme,
  listThemesForAdmin,
  createTheme,
  updateTheme,
  duplicateTheme,
  publishTheme,
  archiveTheme,
  deleteTheme,
  updateSettings,
  processSplashAssetUpload,
  getAuditLogs
};

