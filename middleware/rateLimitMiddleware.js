/**
 * Lightweight zero-dependency sliding-window rate limiter for Express routes.
 */
function createRateLimiter({ windowMs = 15 * 60 * 1000, max = 20, message = 'Too many requests, please try again later.', skip = null } = {}) {
  const hits = new Map();

  // Periodic cleanup to avoid unbounded memory growth
  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits.entries()) {
      if (now - entry.windowStart >= windowMs) {
        hits.delete(key);
      }
    }
  }, Math.min(windowMs, 5 * 60 * 1000));
  if (cleanupTimer.unref) cleanupTimer.unref();

  return (req, res, next) => {
    if (typeof skip === 'function' && skip(req)) {
      return next();
    }
    const clientIp =
      (req.ip || req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown')
        .toString()
        .split(',')[0]
        .trim();
    const bucketKey = req.user?.id ? `user:${req.user.id}` : `ip:${clientIp}`;

    const now = Date.now();
    let entry = hits.get(bucketKey);
    if (!entry || now - entry.windowStart >= windowMs) {
      if (hits.size >= 100000) {
        const firstKey = hits.keys().next().value;
        if (firstKey !== undefined) hits.delete(firstKey);
      }
      entry = { count: 1, windowStart: now };
      hits.set(bucketKey, entry);
      return next();
    }

    entry.count += 1;
    if (entry.count > max) {
      const retryAfterSeconds = Math.max(1, Math.ceil((entry.windowStart + windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      return res.status(429).json({
        success: false,
        message,
        code: 'RATE_LIMIT_EXCEEDED'
      });
    }

    return next();
  };
}

// Strict limiter for authentication / password reset endpoints
const authRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 25,
  message: 'Too many authentication attempts. Please wait a few minutes and try again.'
});

// General API flood protection (exempt live scoring & real-time display endpoints so scorers never hit 429)
const apiRateLimiter = createRateLimiter({
  windowMs: 60 * 1000, // 1 minute
  max: 3000,
  message: 'Too many requests. Please slow down and try again.',
  skip: (req) => {
    const url = String(req.originalUrl || req.url || '');
    return (
      url.includes('/deliveries') ||
      url.includes('/undo') ||
      url.includes('/bowler') ||
      url.includes('/toss') ||
      url.includes('/scorer') ||
      url.includes('/innings/') ||
      url.includes('/super-over') ||
      url.includes('/complete') ||
      url.includes('/cricket-summary') ||
      url.includes('/events') ||
      url.includes('/stream/status') ||
      url.includes('/pickleball') ||
      url.includes('/badminton') ||
      url.includes('/football') ||
      url.includes('/cricket-insights') ||
      url.includes('/stream/overlay-data')
    );
  }
});

module.exports = {
  createRateLimiter,
  authRateLimiter,
  apiRateLimiter
};

