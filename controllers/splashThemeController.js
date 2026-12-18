const splashThemeService = require('../services/splashThemeService');

async function getPublicActiveTheme(req, res, next) {
  try {
    const data = await splashThemeService.getPublicActiveTheme();
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function listThemes(req, res, next) {
  try {
    const data = await splashThemeService.listThemesForAdmin();
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
}

async function createTheme(req, res, next) {
  try {
    const data = await splashThemeService.createTheme({
      ...req.body,
      user: req.user,
      ipAddress: req.ip || req.headers['x-forwarded-for'] || null
    });
    res.status(201).json({ success: true, message: 'Splash theme created.', data });
  } catch (err) {
    next(err);
  }
}

async function updateTheme(req, res, next) {
  try {
    const data = await splashThemeService.updateTheme(req.params.id, {
      ...req.body,
      user: req.user,
      ipAddress: req.ip || req.headers['x-forwarded-for'] || null
    });
    res.json({ success: true, message: 'Splash theme updated.', data });
  } catch (err) {
    next(err);
  }
}

async function duplicateTheme(req, res, next) {
  try {
    const data = await splashThemeService.duplicateTheme(req.params.id, {
      user: req.user,
      ipAddress: req.ip || req.headers['x-forwarded-for'] || null
    });
    res.json({ success: true, message: 'Splash theme duplicated.', data });
  } catch (err) {
    next(err);
  }
}

async function publishTheme(req, res, next) {
  try {
    const data = await splashThemeService.publishTheme(req.params.id, {
      activateManual: Boolean(req.body?.activateManual),
      user: req.user,
      ipAddress: req.ip || req.headers['x-forwarded-for'] || null
    });
    res.json({ success: true, message: 'Splash theme published.', data });
  } catch (err) {
    next(err);
  }
}

async function archiveTheme(req, res, next) {
  try {
    const data = await splashThemeService.archiveTheme(req.params.id, {
      user: req.user,
      ipAddress: req.ip || req.headers['x-forwarded-for'] || null
    });
    res.json({ success: true, message: 'Splash theme archived.', data });
  } catch (err) {
    next(err);
  }
}

async function deleteTheme(req, res, next) {
  try {
    const data = await splashThemeService.deleteTheme(req.params.id, {
      user: req.user,
      ipAddress: req.ip || req.headers['x-forwarded-for'] || null
    });
    res.json({ success: true, message: 'Splash theme deleted.', data });
  } catch (err) {
    next(err);
  }
}

async function updateSettings(req, res, next) {
  try {
    const data = await splashThemeService.updateSettings({
      activeThemeMode: req.body?.activeThemeMode,
      manualThemeId: req.body?.manualThemeId || null,
      user: req.user,
      ipAddress: req.ip || req.headers['x-forwarded-for'] || null
    });
    res.json({ success: true, message: 'Splash activation mode updated.', data });
  } catch (err) {
    next(err);
  }
}

async function uploadAsset(req, res, next) {
  try {
    const url = await splashThemeService.processSplashAssetUpload(req.file);
    res.json({ success: true, data: { url } });
  } catch (err) {
    next(err);
  }
}

async function getAuditLogs(req, res, next) {
  try {
    const logs = await splashThemeService.getAuditLogs(req.query.limit || 30);
    res.json({ success: true, data: logs });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getPublicActiveTheme,
  listThemes,
  createTheme,
  updateTheme,
  duplicateTheme,
  publishTheme,
  archiveTheme,
  deleteTheme,
  updateSettings,
  uploadAsset,
  getAuditLogs
};

