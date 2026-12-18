const DEV_FALLBACK_JWT_SECRET = 'super_secret_sports_booking_jwt_key_2026_safe';

/**
 * Returns the JWT signing/verification secret.
 * In production, refuses to run with a missing or known default secret.
 */
function getJwtSecret() {
  const secret = process.env.JWT_SECRET;
  const isProd = process.env.NODE_ENV === 'production';

  if (isProd && (!secret || secret.trim().length < 24 || secret === DEV_FALLBACK_JWT_SECRET)) {
    throw new Error(
      '[Security] FATAL: JWT_SECRET must be set to a strong unique secret (24+ chars) in production.'
    );
  }

  return secret || DEV_FALLBACK_JWT_SECRET;
}

module.exports = {
  getJwtSecret
};

