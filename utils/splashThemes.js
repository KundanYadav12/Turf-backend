/**
 * Shared Splash Screen Theme model, starter templates, sanitization,
 * schedule overlap detection, and "which theme is live now" resolver.
 */

const VALID_ANIMATION_PRESETS = ['orbit', 'fade_scale', 'burst', 'slide_up'];
const VALID_MODES = ['default', 'manual', 'scheduled'];
const VALID_PARTICLES = ['none', 'diyas', 'color_burst', 'confetti', 'sparkles'];

const DEFAULT_ORBITING_ICONS = [
  { name: 'cricket', label: 'Cricket', color: '#38bdf8' },
  { name: 'soccer', label: 'Football', color: '#fb923c' },
  { name: 'badminton', label: 'Badminton', color: '#4ade80' },
  { name: 'tennis-ball', label: 'Pickleball', color: '#2dd4bf' }
];

const DEFAULT_SPLASH_THEME = {
  id: 'default',
  name: 'Default',
  status: 'published',
  isDefault: true,
  priority: 0,
  schedule: null,
  updatedAt: '2026-01-01T00:00:00.000Z',
  config: {
    background: {
      type: 'solid',
      colors: ['#0B0F17', '#0B0F17'],
      glowTop: 'rgba(16, 185, 129, 0.12)',
      glowBottom: 'rgba(56, 189, 248, 0.08)',
      imageUrl: null
    },
    centerLogo: {
      type: 'default',
      imageUrl: null
    },
    orbitingIcons: DEFAULT_ORBITING_ICONS,
    title: 'TurfSpot',
    tagline: 'TURFS • TOURNAMENTS • LIVE SCORING',
    progressColor: '#10b981',
    animationPreset: 'orbit',
    particles: 'none',
    durationMs: 1500,
    soundEnabled: false
  }
};

const STARTER_TEMPLATES = [
  {
    key: 'default',
    name: 'Default',
    config: JSON.parse(JSON.stringify(DEFAULT_SPLASH_THEME.config))
  },
  {
    key: 'diwali',
    name: 'Diwali',
    config: {
      background: { type: 'gradient', colors: ['#1A0B2E', '#2D1436'], glowTop: 'rgba(245, 158, 11, 0.22)', glowBottom: 'rgba(251, 146, 60, 0.14)', imageUrl: null },
      centerLogo: { type: 'default', imageUrl: null },
      orbitingIcons: DEFAULT_ORBITING_ICONS,
      title: 'Happy Diwali!',
      tagline: 'FESTIVAL OF LIGHTS • PLAY & CELEBRATE',
      progressColor: '#f59e0b',
      animationPreset: 'burst',
      particles: 'diyas',
      durationMs: 2400,
      soundEnabled: false
    }
  },
  {
    key: 'holi',
    name: 'Holi',
    config: {
      background: { type: 'gradient', colors: ['#170F2B', '#1F1B3A'], glowTop: 'rgba(236, 72, 153, 0.22)', glowBottom: 'rgba(34, 211, 238, 0.18)', imageUrl: null },
      centerLogo: { type: 'default', imageUrl: null },
      orbitingIcons: DEFAULT_ORBITING_ICONS,
      title: 'Happy Holi!',
      tagline: 'COLORS ON THE TURF • PLAY TOGETHER',
      progressColor: '#ec4899',
      animationPreset: 'burst',
      particles: 'color_burst',
      durationMs: 2400,
      soundEnabled: false
    }
  },
  {
    key: 'independence_day',
    name: 'Independence Day',
    config: {
      background: { type: 'gradient', colors: ['#0B1524', '#0F221A'], glowTop: 'rgba(249, 115, 22, 0.2)', glowBottom: 'rgba(16, 185, 129, 0.18)', imageUrl: null },
      centerLogo: { type: 'default', imageUrl: null },
      orbitingIcons: DEFAULT_ORBITING_ICONS,
      title: 'Happy Independence Day',
      tagline: 'SPIRIT OF SPORTSMANSHIP • INDIA',
      progressColor: '#f97316',
      animationPreset: 'slide_up',
      particles: 'confetti',
      durationMs: 2400,
      soundEnabled: false
    }
  },
  {
    key: 'republic_day',
    name: 'Republic Day',
    config: {
      background: { type: 'gradient', colors: ['#0B1528', '#0D1F18'], glowTop: 'rgba(249, 115, 22, 0.18)', glowBottom: 'rgba(16, 185, 129, 0.18)', imageUrl: null },
      centerLogo: { type: 'default', imageUrl: null },
      orbitingIcons: DEFAULT_ORBITING_ICONS,
      title: 'Happy Republic Day',
      tagline: 'UNITY IN SPORT • PRIDE OF THE GAME',
      progressColor: '#38bdf8',
      animationPreset: 'fade_scale',
      particles: 'confetti',
      durationMs: 2200,
      soundEnabled: false
    }
  },
  {
    key: 'christmas',
    name: 'Christmas',
    config: {
      background: { type: 'gradient', colors: ['#091D16', '#210D12'], glowTop: 'rgba(16, 185, 129, 0.2)', glowBottom: 'rgba(239, 68, 68, 0.16)', imageUrl: null },
      centerLogo: { type: 'default', imageUrl: null },
      orbitingIcons: DEFAULT_ORBITING_ICONS,
      title: 'Merry Christmas!',
      tagline: 'JOY ON EVERY PITCH • SEASON GREETINGS',
      progressColor: '#ef4444',
      animationPreset: 'fade_scale',
      particles: 'sparkles',
      durationMs: 2200,
      soundEnabled: false
    }
  },
  {
    key: 'new_year',
    name: 'New Year',
    config: {
      background: { type: 'gradient', colors: ['#0B0F1E', '#1E1B2E'], glowTop: 'rgba(250, 204, 21, 0.2)', glowBottom: 'rgba(56, 189, 248, 0.15)', imageUrl: null },
      centerLogo: { type: 'default', imageUrl: null },
      orbitingIcons: DEFAULT_ORBITING_ICONS,
      title: 'Happy New Year!',
      tagline: 'NEW GOALS • NEW TOURNAMENTS • LET US PLAY',
      progressColor: '#facc15',
      animationPreset: 'burst',
      particles: 'confetti',
      durationMs: 2400,
      soundEnabled: false
    }
  },
  {
    key: 'eid',
    name: 'Eid',
    config: {
      background: { type: 'gradient', colors: ['#071C17', '#0E2923'], glowTop: 'rgba(16, 185, 129, 0.22)', glowBottom: 'rgba(250, 204, 21, 0.14)', imageUrl: null },
      centerLogo: { type: 'default', imageUrl: null },
      orbitingIcons: DEFAULT_ORBITING_ICONS,
      title: 'Eid Mubarak!',
      tagline: 'PEACE • JOY • COMMUNITY MATCHES',
      progressColor: '#10b981',
      animationPreset: 'fade_scale',
      particles: 'sparkles',
      durationMs: 2200,
      soundEnabled: false
    }
  },
  {
    key: 'navratri',
    name: 'Navratri',
    config: {
      background: { type: 'gradient', colors: ['#240B29', '#1D1030'], glowTop: 'rgba(217, 70, 239, 0.2)', glowBottom: 'rgba(245, 158, 11, 0.16)', imageUrl: null },
      centerLogo: { type: 'default', imageUrl: null },
      orbitingIcons: DEFAULT_ORBITING_ICONS,
      title: 'Happy Navratri!',
      tagline: 'ENERGY • RHYTHM • NIGHT TURF GAMES',
      progressColor: '#d946ef',
      animationPreset: 'orbit',
      particles: 'diyas',
      durationMs: 2200,
      soundEnabled: false
    }
  },
  {
    key: 'new_sport_launch',
    name: 'New sport launch',
    config: {
      background: { type: 'gradient', colors: ['#091926', '#0A2420'], glowTop: 'rgba(45, 212, 191, 0.22)', glowBottom: 'rgba(16, 185, 129, 0.18)', imageUrl: null },
      centerLogo: { type: 'default', imageUrl: null },
      orbitingIcons: [
        ...DEFAULT_ORBITING_ICONS,
        { name: 'tennis', label: 'Tennis', color: '#facc15' }
      ],
      title: 'New Sport Live!',
      tagline: 'BOOK COURTS & JOIN TOURNAMENTS NOW',
      progressColor: '#2dd4bf',
      animationPreset: 'slide_up',
      particles: 'confetti',
      durationMs: 2200,
      soundEnabled: false
    }
  }
];

function sanitizeText(str, maxLen) {
  if (!str || typeof str !== 'string') return '';
  return str
    .replace(/[<>]/g, '')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLen);
}

function sanitizeColor(color, fallback) {
  if (!color || typeof color !== 'string') return fallback;
  const trimmed = color.trim();
  if (/^#[0-9a-fA-F]{3,8}$/.test(trimmed) || /^rgba?\([^)]+\)$/i.test(trimmed)) {
    return trimmed;
  }
  return fallback;
}

function sanitizeThemeConfig(raw = {}) {
  const def = DEFAULT_SPLASH_THEME.config;
  const bg = raw.background || {};
  const colors = Array.isArray(bg.colors) && bg.colors.length >= 2
    ? [sanitizeColor(bg.colors[0], def.background.colors[0]), sanitizeColor(bg.colors[1], def.background.colors[1])]
    : [sanitizeColor(bg.colors?.[0], def.background.colors[0]), sanitizeColor(bg.colors?.[0], def.background.colors[1])];

  let icons = Array.isArray(raw.orbitingIcons) ? raw.orbitingIcons : def.orbitingIcons;
  icons = icons
    .filter((ic) => ic && typeof ic.name === 'string' && ic.name.trim())
    .slice(0, 6)
    .map((ic) => ({
      name: sanitizeText(ic.name, 40) || 'tennis-ball',
      label: sanitizeText(ic.label || ic.name, 20),
      color: sanitizeColor(ic.color, '#10b981'),
      imageUrl: typeof ic.imageUrl === 'string' && ic.imageUrl.trim() ? ic.imageUrl.trim() : null
    }));
  if (icons.length < 3) {
    icons = [...icons, ...def.orbitingIcons].slice(0, 3);
  }

  const rawDuration = Number(raw.durationMs);
  const durationMs = Number.isFinite(rawDuration)
    ? Math.min(4000, Math.max(1500, Math.round(rawDuration)))
    : def.durationMs;

  const preset = VALID_ANIMATION_PRESETS.includes(raw.animationPreset)
    ? raw.animationPreset
    : def.animationPreset;

  const particles = VALID_PARTICLES.includes(raw.particles) ? raw.particles : 'none';

  return {
    background: {
      type: bg.type === 'gradient' ? 'gradient' : 'solid',
      colors,
      glowTop: sanitizeColor(bg.glowTop, def.background.glowTop),
      glowBottom: sanitizeColor(bg.glowBottom, def.background.glowBottom),
      imageUrl: typeof bg.imageUrl === 'string' && bg.imageUrl.trim() ? bg.imageUrl.trim() : null
    },
    centerLogo: {
      type: raw.centerLogo?.imageUrl ? 'custom' : 'default',
      imageUrl: typeof raw.centerLogo?.imageUrl === 'string' && raw.centerLogo.imageUrl.trim()
        ? raw.centerLogo.imageUrl.trim()
        : null
    },
    orbitingIcons: icons,
    title: sanitizeText(raw.title, 24) || def.title,
    tagline: sanitizeText(raw.tagline, 48) || def.tagline,
    progressColor: sanitizeColor(raw.progressColor, def.progressColor),
    animationPreset: preset,
    particles,
    durationMs,
    soundEnabled: Boolean(raw.soundEnabled)
  };
}

function parseDateOnly(str) {
  if (!str || typeof str !== 'string') return null;
  const m = str.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return { y, mo, d, mmdd: mo * 100 + d, yyyymmdd: y * 10000 + mo * 100 + d };
}

function isScheduleActiveOnDate(schedule, nowDate = new Date()) {
  if (!schedule || !schedule.startDate || !schedule.endDate) return false;
  const start = parseDateOnly(schedule.startDate);
  const end = parseDateOnly(schedule.endDate);
  if (!start || !end) return false;

  const d = nowDate instanceof Date ? nowDate : new Date(nowDate);
  if (isNaN(d.getTime())) return false;

  const curY = d.getFullYear();
  const curMo = d.getMonth() + 1;
  const curD = d.getDate();
  const curYmd = curY * 10000 + curMo * 100 + curD;
  const curMmdd = curMo * 100 + curD;

  if (schedule.repeatYearly) {
    if (start.mmdd <= end.mmdd) {
      return curMmdd >= start.mmdd && curMmdd <= end.mmdd;
    }
    // Year-wrap (e.g. Dec 25 -> Jan 02)
    return curMmdd >= start.mmdd || curMmdd <= end.mmdd;
  }

  return curYmd >= start.yyyymmdd && curYmd <= end.yyyymmdd;
}

function schedulesOverlap(a, b) {
  if (!a?.startDate || !a?.endDate || !b?.startDate || !b?.endDate) return false;
  const sa = parseDateOnly(a.startDate);
  const ea = parseDateOnly(a.endDate);
  const sb = parseDateOnly(b.startDate);
  const eb = parseDateOnly(b.endDate);
  if (!sa || !ea || !sb || !eb) return false;

  if (a.repeatYearly || b.repeatYearly) {
    // Compare MM-DD intervals (non-wrapping fast check; handles wrapping conservatively)
    if (sa.mmdd > ea.mmdd || sb.mmdd > eb.mmdd) return true;
    return sa.mmdd <= eb.mmdd && sb.mmdd <= ea.mmdd;
  }

  return sa.yyyymmdd <= eb.yyyymmdd && sb.yyyymmdd <= ea.yyyymmdd;
}

function detectScheduleOverlaps(themes = []) {
  const scheduled = (themes || []).filter(
    (t) => t && t.status !== 'archived' && t.schedule?.startDate && t.schedule?.endDate
  );
  const overlaps = [];
  for (let i = 0; i < scheduled.length; i++) {
    for (let j = i + 1; j < scheduled.length; j++) {
      if (schedulesOverlap(scheduled[i].schedule, scheduled[j].schedule)) {
        overlaps.push({
          themeAId: scheduled[i].id,
          themeAName: scheduled[i].name,
          themeBId: scheduled[j].id,
          themeBName: scheduled[j].name
        });
      }
    }
  }
  return overlaps;
}

/**
 * Resolves which splash theme is live right now.
 */
function resolveLiveSplashTheme({
  themes = [],
  activeThemeMode = 'default',
  manualThemeId = null,
  now = new Date(),
  cachedTheme = null
} = {}) {
  const list = Array.isArray(themes) ? themes : [];
  const defaultTheme =
    list.find((t) => t && t.isDefault) ||
    (cachedTheme && cachedTheme.isDefault ? cachedTheme : null) ||
    DEFAULT_SPLASH_THEME;

  const mode = VALID_MODES.includes(activeThemeMode) ? activeThemeMode : 'default';

  if (mode === 'default') {
    return defaultTheme;
  }

  if (mode === 'manual') {
    const match = list.find(
      (t) => t && String(t.id) === String(manualThemeId) && t.status === 'published'
    );
    return match || defaultTheme;
  }

  // Scheduled mode: pick published theme active on `now` with highest priority
  const activeScheduled = list
    .filter(
      (t) =>
        t &&
        !t.isDefault &&
        t.status === 'published' &&
        isScheduleActiveOnDate(t.schedule, now)
    )
    .sort((a, b) => {
      const pDiff = Number(b.priority || 0) - Number(a.priority || 0);
      if (pDiff !== 0) return pDiff;
      return new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime();
    });

  if (activeScheduled.length > 0) {
    return activeScheduled[0];
  }

  if (list.length === 0 && cachedTheme && cachedTheme.config) {
    return {
      ...cachedTheme,
      config: sanitizeThemeConfig(cachedTheme.config)
    };
  }

  return defaultTheme;
}

module.exports = {
  VALID_ANIMATION_PRESETS,
  VALID_MODES,
  VALID_PARTICLES,
  DEFAULT_ORBITING_ICONS,
  DEFAULT_SPLASH_THEME,
  STARTER_TEMPLATES,
  sanitizeText,
  sanitizeThemeConfig,
  isScheduleActiveOnDate,
  schedulesOverlap,
  detectScheduleOverlaps,
  resolveLiveSplashTheme
};
