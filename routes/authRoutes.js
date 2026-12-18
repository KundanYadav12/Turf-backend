const express = require('express');
const router = express.Router();
const authController = require('../controllers/authController');
const { authenticateUser } = require('../middleware/authMiddleware');
const { authRateLimiter } = require('../middleware/rateLimitMiddleware');

router.post('/register', authRateLimiter, authController.register);
router.post('/login', authRateLimiter, authController.login);
router.get('/me', authenticateUser, authController.getMe);
router.post('/forgot-password', authRateLimiter, authController.forgotPassword);
router.post('/verify-reset-code', authRateLimiter, authController.verifyResetCode);
router.post('/reset-password', authRateLimiter, authController.resetPassword);

module.exports = router;
