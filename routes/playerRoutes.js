const express = require('express');
const router = express.Router();
const statisticsAwardsService = require('../services/statisticsAwardsService');
const playerHistoryService = require('../services/playerHistoryService');
const { authenticateUser, optionalAuthenticateUser } = require('../middleware/authMiddleware');

// 1. GET /api/players/search - Search Players by name, sport, city, or role
router.get('/search', async (req, res, next) => {
  try {
    const players = await statisticsAwardsService.searchPlayers(req.query);
    res.json({ success: true, data: players });
  } catch (error) {
    next(error);
  }
});

// 2. GET /api/players - List players with active sports profiles for directory/sitemap
router.get('/', async (req, res, next) => {
  try {
    const db = require('../config/database');
    const players = await db.query(
      `SELECT DISTINCT u.id, u.full_name, u.profile_photo, u.city, u.primary_sport_slug, u.updated_at 
       FROM users u 
       WHERE u.status = 'ACTIVE'
       ORDER BY u.id DESC LIMIT 100`
    );
    res.json({ success: true, data: players });
  } catch (error) {
    next(error);
  }
});

// 3. GET /api/players/:id/history - Chronological Match-by-Match Performance History (Paginated + Privacy)
router.get('/:id/history', optionalAuthenticateUser, async (req, res, next) => {
  try {
    const data = await playerHistoryService.getPlayerHistoryOverview(req.params.id, req.user, req.query);
    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
});

// 3b. GET /api/players/:id/stats - Player Summary Stats
router.get('/:id/stats', optionalAuthenticateUser, async (req, res, next) => {
  try {
    const data = await playerHistoryService.getPlayerHistoryOverview(req.params.id, req.user, req.query);
    res.json({ success: true, data: data.stats });
  } catch (error) {
    next(error);
  }
});

// 3c. GET /api/players/:id/highlights - Player Career Highlights
router.get('/:id/highlights', optionalAuthenticateUser, async (req, res, next) => {
  try {
    const data = await playerHistoryService.getPlayerHistoryOverview(req.params.id, req.user, req.query);
    res.json({ success: true, data: data.highlights });
  } catch (error) {
    next(error);
  }
});

// 3d. PUT /api/players/:id/history-privacy - Update Match History Privacy
router.put('/:id/history-privacy', authenticateUser, async (req, res, next) => {
  try {
    const result = await playerHistoryService.updateHistoryPrivacy(
      req.params.id,
      req.body?.privacySetting,
      req.user
    );
    res.json({ success: true, message: 'Match history privacy updated.', data: result });
  } catch (error) {
    next(error);
  }
});

// 3e. GET /api/players/:id/cricket-profile - CricHeroes-style 8-tab Cricket Player Profile
router.get('/:id/cricket-profile', optionalAuthenticateUser, async (req, res, next) => {
  try {
    const cricketInsightsService = require('../services/cricketInsightsService');
    const data = await cricketInsightsService.getCricketPlayerProfile(req.params.id);
    if (!data) {
      return res.status(404).json({ success: false, message: 'Player not found.' });
    }
    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
});

// 4. GET /api/players/:id - Detailed Player Career Profile with Actual Stats & Privacy Masking
router.get('/:id', optionalAuthenticateUser, async (req, res, next) => {
  try {
    const profile = await statisticsAwardsService.getPlayerProfile(req.params.id, req.user);
    res.json({ success: true, data: profile });
  } catch (error) {
    next(error);
  }
});

// 5. PUT /api/players/:id - Update Player Profile Details (Self or Admin)
router.put('/:id', authenticateUser, async (req, res, next) => {
  try {
    const updated = await statisticsAwardsService.updatePlayerProfile(req.params.id, req.body, req.user);
    res.json({ success: true, message: 'Profile updated successfully!', data: updated });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
