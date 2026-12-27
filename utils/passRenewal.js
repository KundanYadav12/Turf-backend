/**
 * Timezone-aware pass renewal cycle & validity calculator.
 * Uses native Intl.DateTimeFormat for any IANA timezone (default: Asia/Kolkata).
 */

function isValidTimeZone(tz) {
  if (!tz || typeof tz !== 'string') return false;
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz.trim() });
    return true;
  } catch {
    return false;
  }
}

function normalizeTimeZone(tz) {
  return isValidTimeZone(tz) ? tz.trim() : 'Asia/Kolkata';
}

function normalizeTimeStr(val, fallback = '00:00:00') {
  if (!val) return fallback;
  const s = String(val).trim();
  if (/^\d{2}:\d{2}$/.test(s)) return `${s}:00`;
  if (/^\d{2}:\d{2}:\d{2}$/.test(s)) return s;
  return fallback;
}

function getZonedDateAndTime(now = new Date(), timeZone = 'Asia/Kolkata') {
  const tz = normalizeTimeZone(timeZone);
  const d = now instanceof Date ? now : new Date(now);
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  });
  const parts = formatter.formatToParts(d);
  const map = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  const year = parseInt(map.year, 10);
  const month = parseInt(map.month, 10);
  const day = parseInt(map.day, 10);
  let hour = parseInt(map.hour, 10);
  if (hour === 24) hour = 0;
  const minute = parseInt(map.minute, 10);
  const second = parseInt(map.second, 10);

  const pad = (n) => String(n).padStart(2, '0');
  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    dateStr: `${year}-${pad(month)}-${pad(day)}`,
    timeStr: `${pad(hour)}:${pad(minute)}:${pad(second)}`,
    timeZone: tz
  };
}

function getTimezoneOffsetMs(date, timeZone = 'Asia/Kolkata') {
  const z = getZonedDateAndTime(date, timeZone);
  const asUtc = Date.UTC(z.year, z.month - 1, z.day, z.hour, z.minute, z.second);
  return asUtc - date.getTime();
}

function zonedWallTimeToUtcDate(dateStr, timeStr = '00:00:00', timeZone = 'Asia/Kolkata') {
  const [y, m, d] = String(dateStr).slice(0, 10).split('-').map((n) => parseInt(n, 10));
  const [hh, mm, ss] = normalizeTimeStr(timeStr).split(':').map((n) => parseInt(n, 10));
  const roughUtc = new Date(Date.UTC(y, m - 1, d, hh, mm, ss));
  const offset = getTimezoneOffsetMs(roughUtc, timeZone);
  return new Date(roughUtc.getTime() - offset);
}

function shiftDateStr(dateStr, deltaDays) {
  const [y, m, d] = String(dateStr).slice(0, 10).split('-').map((n) => parseInt(n, 10));
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const pad = (n) => String(n).padStart(2, '0');
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

function computeRenewalCycle(template, now = new Date()) {
  const d = now instanceof Date ? now : new Date(now);
  const renewalMode = String(template.renewal_mode || template.renewalMode || 'DAILY').toUpperCase();
  const renewalTime = normalizeTimeStr(template.renewal_time || template.renewalTime, '00:00:00');
  const renewalIntervalHours = Math.max(1, parseInt(template.renewal_interval_hours || template.renewalIntervalHours || 24, 10));
  const timezone = normalizeTimeZone(template.timezone || 'Asia/Kolkata');

  if (renewalMode === 'NONE') {
    return {
      renewalMode: 'NONE',
      renewalTime: renewalTime.slice(0, 5),
      renewalIntervalHours,
      timezone,
      cycleKey: 'LIFETIME',
      cycleLabel: 'One-time (No renewal)',
      nextRenewalAt: null
    };
  }

  const zoned = getZonedDateAndTime(d, timezone);

  if (renewalMode === 'CUSTOM_INTERVAL') {
    const validFromStr = String(template.valid_from || template.validFrom || zoned.dateStr).slice(0, 10);
    const anchorDate = zonedWallTimeToUtcDate(validFromStr, renewalTime, timezone);
    const intervalMs = renewalIntervalHours * 3600 * 1000;
    const diffMs = d.getTime() - anchorDate.getTime();
    const bucket = diffMs >= 0 ? Math.floor(diffMs / intervalMs) : 0;
    const nextUtc = new Date(anchorDate.getTime() + (bucket + 1) * intervalMs);
    return {
      renewalMode: 'CUSTOM_INTERVAL',
      renewalTime: renewalTime.slice(0, 5),
      renewalIntervalHours,
      timezone,
      cycleKey: `INT-${bucket}`,
      cycleLabel: `Every ${renewalIntervalHours}h`,
      nextRenewalAt: nextUtc.toISOString()
    };
  }

  // DAILY
  const beforeReset = zoned.timeStr < renewalTime;
  const cycleDateStr = beforeReset ? shiftDateStr(zoned.dateStr, -1) : zoned.dateStr;
  const nextBoundaryDateStr = beforeReset ? zoned.dateStr : shiftDateStr(zoned.dateStr, 1);
  const nextUtc = zonedWallTimeToUtcDate(nextBoundaryDateStr, renewalTime, timezone);

  return {
    renewalMode: 'DAILY',
    renewalTime: renewalTime.slice(0, 5),
    renewalIntervalHours: 24,
    timezone,
    cycleKey: `DAY-${cycleDateStr}`,
    cycleLabel: `Daily at ${renewalTime.slice(0, 5)} (${timezone})`,
    nextRenewalAt: nextUtc.toISOString()
  };
}

function formatDateTimeInTimezone(dateInput, timeZone = 'Asia/Kolkata') {
  if (!dateInput) return '—';
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-IN', {
    timeZone: normalizeTimeZone(timeZone),
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true
  });
}

module.exports = {
  isValidTimeZone,
  normalizeTimeZone,
  normalizeTimeStr,
  getZonedDateAndTime,
  zonedWallTimeToUtcDate,
  computeRenewalCycle,
  formatDateTimeInTimezone
};

