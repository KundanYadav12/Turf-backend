const express = require('express');
const router = express.Router();
const { authenticateUser } = require('../middleware/authMiddleware');
const passService = require('../services/passService');

// Public shareable pass link (no auth required)
router.get('/passes/share/:shareToken', async (req, res, next) => {
  try {
    const pass = await passService.getPassByShareToken(req.params.shareToken);
    res.json({ success: true, data: pass });
  } catch (err) {
    next(err);
  }
});

// Logged-in participant's passes across all tournaments
router.get('/passes/my-passes', authenticateUser, async (req, res, next) => {
  try {
    const passes = await passService.getMyPasses(req.user);
    res.json({ success: true, data: passes });
  } catch (err) {
    next(err);
  }
});

// Global Pass Renewal Policy (read for creators/admins, update for Super Admin only)
router.get('/passes/policy', authenticateUser, async (req, res, next) => {
  try {
    const data = await passService.getGlobalPolicy();
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

router.put('/admin/passes/policy', authenticateUser, async (req, res, next) => {
  try {
    const data = await passService.updateGlobalPolicy(req.body, req.user);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

// Tournament-level Renewal Policy (Super Admin + Tournament Creator)
router.get('/tournaments/:id/passes/policy', authenticateUser, async (req, res, next) => {
  try {
    const data = await passService.getTournamentPolicy(req.params.id);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

router.put('/tournaments/:id/passes/policy', authenticateUser, async (req, res, next) => {
  try {
    const data = await passService.updateTournamentPolicy(req.params.id, req.body, req.user);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

// Creator / Super Admin: Pass Templates
router.get('/tournaments/:id/passes/templates', authenticateUser, async (req, res, next) => {
  try {
    const data = await passService.listTemplatesForCreator(req.params.id, req.user);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

router.post('/tournaments/:id/passes/templates', authenticateUser, async (req, res, next) => {
  try {
    const data = await passService.createTemplate(req.params.id, req.body, req.user);
    res.status(201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

router.put('/tournaments/:id/passes/templates/:templateId', authenticateUser, async (req, res, next) => {
  try {
    const data = await passService.updateTemplate(req.params.id, req.params.templateId, req.body, req.user);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

router.patch('/tournaments/:id/passes/templates/:templateId/toggle', authenticateUser, async (req, res, next) => {
  try {
    const data = await passService.toggleTemplateStatus(
      req.params.id,
      req.params.templateId,
      req.body?.isActive,
      req.user
    );
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

// Creator / Super Admin: Issued Passes, Auto-sync, Assign by Phone, Deactivate
router.get('/tournaments/:id/passes', authenticateUser, async (req, res, next) => {
  try {
    const data = await passService.listTournamentPasses(req.params.id, req.query, req.user);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

router.post('/tournaments/:id/passes/auto-sync', authenticateUser, async (req, res, next) => {
  try {
    const data = await passService.syncTournamentPassesForCreator(req.params.id, req.user);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

router.post('/tournaments/:id/passes/assign', authenticateUser, async (req, res, next) => {
  try {
    const data = await passService.assignPassByPhone(req.params.id, req.body, req.user);
    res.status(201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

router.patch('/tournaments/:id/passes/:passId/deactivate', authenticateUser, async (req, res, next) => {
  try {
    const deactivate = req.body?.deactivate !== false;
    const data = await passService.deactivatePass(req.params.id, req.params.passId, deactivate, req.user);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

// Authorized Scanner: Lookup Universal Barcode & Redeem Pass
router.get('/tournaments/:id/passes/lookup', authenticateUser, async (req, res, next) => {
  try {
    const data = await passService.lookupUniversalBarcode(req.params.id, req.query?.code, req.user);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

router.post('/tournaments/:id/passes/scan', authenticateUser, async (req, res, next) => {
  try {
    const data = await passService.scanPass({
      tournamentIdOrUuid: req.params.id,
      passCode: req.body?.passCode || req.body?.code,
      templateId: req.body?.templateId || null,
      scanSource: req.body?.scanSource || 'camera',
      ipAddress: req.ip,
      user: req.user
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

router.get('/tournaments/:id/passes/scans', authenticateUser, async (req, res, next) => {
  try {
    const data = await passService.listScanHistory(req.params.id, req.user);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

// Creator / Super Admin: Manage Authorized Scanners
router.get('/tournaments/:id/passes/scanners', authenticateUser, async (req, res, next) => {
  try {
    const data = await passService.listScanners(req.params.id, req.user);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

router.post('/tournaments/:id/passes/scanners', authenticateUser, async (req, res, next) => {
  try {
    const data = await passService.addScannerByPhoneOrEmail(req.params.id, req.body?.identifier, req.user);
    res.status(201).json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

router.delete('/tournaments/:id/passes/scanners/:userId', authenticateUser, async (req, res, next) => {
  try {
    const data = await passService.removeScanner(req.params.id, req.params.userId, req.user);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
