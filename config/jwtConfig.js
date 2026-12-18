const DEV_FALLBACK_JWT_SECRET = 'super_secret_sports_booking_jwt_key_2026_safe';
let warnedWeakSecret = false;

/**
 * Returns the JWT signing/verification secret.
 * Logs a critical warning in production if JWT_SECRET is missing or weak,
 * without crashing the server into a 502 outage.
 */
function getJwtSecret() {
  const secret = process.env.JWT_SECRET;
  const isProd = process.env.NODE_ENV === 'production';

  if (isProd && (!secret || secret.trim().length < 24 || secret === DEV_FALLBACK_JWT_SECRET)) {
    if (!warnedWeakSecret) {
      warnedWeakSecret = true;
      console.error(
        '[Security] WARNING: JWT_SECRET in production .env is missing, short (<24 chars), or using the default key. Please set a strong unique JWT_SECRET in backend/.env and restart!'
      );
    }
  }

  return secret || DEV_FALLBACK_JWT_SECRET;
}

module.exports = {
  getJwtSecret
};

