const crypto = require('crypto');
const db = require('../config/database');
const {
  isValidTimeZone,
  normalizeTimeZone,
  normalizeTimeStr,
  getZonedDateAndTime,
  computeRenewalCycle,
  formatDateTimeInTimezone
} = require('../utils/passRenewal');

const UNAMBIGUOUS_CHARSET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

function getHmacSecret() {
  return process.env.PASS_HMAC_SECRET || process.env.JWT_SECRET || 'turf_eventpass_hmac_secret_2026';
}

function generatePassCode() {
  const bytes = crypto.randomBytes(9);
  let code = '';
  for (let i = 0; i < 9; i++) {
    code += UNAMBIGUOUS_CHARSET[bytes[i] % UNAMBIGUOUS_CHARSET.length];
  }
  return `TP-${code}`;
}

function generateShareToken() {
  return crypto.randomBytes(24).toString('hex');
}

function generateHmacSignature(passCode, tournamentId) {
  const payload = `${String(passCode).toUpperCase()}:${tournamentId}`;
  return crypto.createHmac('sha256', getHmacSecret()).update(payload).digest('hex');
}

function verifyHmacSignature(passCode, tournamentId, templateId, signature) {
  if (!passCode || !signature) return false;
  try {
    // Support both universal (code:tournamentId) and legacy (code:tournamentId:templateId) signatures
    const candidates = [
      generateHmacSignature(passCode, tournamentId),
      crypto.createHmac('sha256', getHmacSecret()).update(`${String(passCode).toUpperCase()}:${tournamentId}:${templateId}`).digest('hex')
    ];
    const actual = Buffer.from(String(signature), 'hex');
    return candidates.some((expected) => {
      const expBuf = Buffer.from(expected, 'hex');
      return expBuf.length === actual.length && crypto.timingSafeEqual(expBuf, actual);
    });
  } catch {
    return false;
  }
}

function toSqlDateStr(val) {
  if (!val) return null;
  if (val instanceof Date) {
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, '0');
    const d = String(val.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  const s = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const d = new Date(s);
  if (!isNaN(d.getTime())) return toSqlDateStr(d);
  return null;
}

function normalizePhone(phone) {
  if (!phone) return '';
  return String(phone).replace(/[^0-9+]/g, '').trim();
}

function getPhoneTail10(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  return digits.length > 10 ? digits.slice(-10) : digits;
}

function isTimeWithinSlot(currentTimeStr, slotStart, slotEnd) {
  if (!slotStart || !slotEnd) return true;
  if (slotStart <= slotEnd) {
    return currentTimeStr >= slotStart && currentTimeStr <= slotEnd;
  }
  return currentTimeStr >= slotStart || currentTimeStr <= slotEnd;
}

function parseLayoutConfig(val) {
  if (!val) return null;
  if (typeof val === 'object') return val;
  try {
    return JSON.parse(val);
  } catch {
    return null;
  }
}

function isSuperAdminUser(user) {
  const role = String(user?.role || '').toUpperCase();
  return role === 'SUPER_ADMIN' || role === 'ADMIN';
}

async function resolveTournament(publicOrInternalId) {
  const isNum = /^\d+$/.test(String(publicOrInternalId || '').trim());
  const rows = await db.query(
    `SELECT t.*, s.name as sport_name, s.slug as sport_slug, v.name as venue_name, v.city as venue_city
     FROM tournaments t
     LEFT JOIN sports s ON t.sport_id = s.id
     LEFT JOIN venues v ON t.venue_id = v.id
     WHERE ${isNum ? 't.id = ?' : 't.uuid = ?'}
     LIMIT 1`,
    [isNum ? parseInt(publicOrInternalId, 10) : String(publicOrInternalId).trim()]
  );
  return rows[0] || null;
}

async function assertTournamentCreatorOrAdmin(tournamentIdOrUuid, user) {
  if (!user || !user.id) {
    throw { statusCode: 401, message: 'Authentication required.' };
  }
  const tournament = await resolveTournament(tournamentIdOrUuid);
  if (!tournament) {
    throw { statusCode: 404, message: 'Tournament not found.' };
  }
  if (Number(tournament.created_by) !== Number(user.id) && !isSuperAdminUser(user)) {
    throw { statusCode: 403, message: 'Forbidden. Only the tournament creator can access Pass Management.' };
  }
  return tournament;
}

async function assertAuthorizedScanner(tournamentIdOrUuid, user) {
  if (!user || !user.id) {
    throw { statusCode: 401, message: 'Authentication required.' };
  }
  const tournament = await resolveTournament(tournamentIdOrUuid);
  if (!tournament) {
    throw { statusCode: 404, message: 'Tournament not found.' };
  }
  if (Number(tournament.created_by) === Number(user.id)) {
    return { tournament, role: 'CREATOR' };
  }
  if (isSuperAdminUser(user)) {
    return { tournament, role: 'SUPER_ADMIN' };
  }
  const rows = await db.query(
    'SELECT id FROM tournament_pass_scanners WHERE tournament_id = ? AND user_id = ? LIMIT 1',
    [tournament.id, user.id]
  );
  if (rows.length > 0) {
    return { tournament, role: 'AUTHORIZED_SCANNER' };
  }
  throw { statusCode: 403, message: 'Unauthorized. You are not an authorized scanner for this tournament.' };
}

// =============================================================================
// GLOBAL & TOURNAMENT RENEWAL POLICIES (Super Admin + Creator)
// =============================================================================

function formatPolicyRow(row) {
  if (!row) {
    return {
      allowCreatorRenewalConfig: true,
      allowDaily: true,
      allowCustomInterval: true,
      allowNoRenewal: true,
      minIntervalHours: 1,
      defaultRenewalMode: 'DAILY',
      defaultRenewalTime: '00:00',
      defaultTimezone: 'Asia/Kolkata'
    };
  }
  return {
    scope: row.scope,
    allowCreatorRenewalConfig: Boolean(row.allow_creator_renewal_config),
    allowDaily: Boolean(row.allow_daily),
    allowCustomInterval: Boolean(row.allow_custom_interval),
    allowNoRenewal: Boolean(row.allow_no_renewal),
    minIntervalHours: Number(row.min_interval_hours || 1),
    defaultRenewalMode: row.default_renewal_mode || 'DAILY',
    defaultRenewalTime: row.default_renewal_time ? String(row.default_renewal_time).slice(0, 5) : '00:00',
    defaultTimezone: row.default_timezone || 'Asia/Kolkata'
  };
}

async function getGlobalPolicy() {
  const rows = await db.query("SELECT * FROM tournament_pass_policies WHERE scope = 'GLOBAL' LIMIT 1");
  return formatPolicyRow(rows[0] || null);
}

async function updateGlobalPolicy(payload, user) {
  if (!isSuperAdminUser(user)) {
    throw { statusCode: 403, message: 'Forbidden. Only Super Admin can update global renewal policy.' };
  }
  const current = await getGlobalPolicy();
  const allowCreator = payload.allowCreatorRenewalConfig !== undefined ? (payload.allowCreatorRenewalConfig ? 1 : 0) : (current.allowCreatorRenewalConfig ? 1 : 0);
  const allowDaily = payload.allowDaily !== undefined ? (payload.allowDaily ? 1 : 0) : (current.allowDaily ? 1 : 0);
  const allowCustom = payload.allowCustomInterval !== undefined ? (payload.allowCustomInterval ? 1 : 0) : (current.allowCustomInterval ? 1 : 0);
  const allowNone = payload.allowNoRenewal !== undefined ? (payload.allowNoRenewal ? 1 : 0) : (current.allowNoRenewal ? 1 : 0);
  const minInterval = Math.max(1, parseInt(payload.minIntervalHours ?? current.minIntervalHours, 10) || 1);
  const defaultMode = ['NONE', 'DAILY', 'CUSTOM_INTERVAL'].includes(String(payload.defaultRenewalMode || '').toUpperCase())
    ? String(payload.defaultRenewalMode).toUpperCase()
    : current.defaultRenewalMode;
  const defaultTime = normalizeTimeStr(payload.defaultRenewalTime || current.defaultRenewalTime, '00:00:00');
  const defaultTz = normalizeTimeZone(payload.defaultTimezone || current.defaultTimezone);

  const existing = await db.query("SELECT id FROM tournament_pass_policies WHERE scope = 'GLOBAL' LIMIT 1");
  if (existing.length > 0) {
    await db.query(
      `UPDATE tournament_pass_policies
       SET allow_creator_renewal_config = ?, allow_daily = ?, allow_custom_interval = ?, allow_no_renewal = ?,
           min_interval_hours = ?, default_renewal_mode = ?, default_renewal_time = ?, default_timezone = ?, updated_by = ?
       WHERE id = ?`,
      [allowCreator, allowDaily, allowCustom, allowNone, minInterval, defaultMode, defaultTime, defaultTz, user.id, existing[0].id]
    );
  } else {
    await db.query(
      `INSERT INTO tournament_pass_policies
       (scope, tournament_id, allow_creator_renewal_config, allow_daily, allow_custom_interval, allow_no_renewal, min_interval_hours, default_renewal_mode, default_renewal_time, default_timezone, updated_by)
       VALUES ('GLOBAL', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [allowCreator, allowDaily, allowCustom, allowNone, minInterval, defaultMode, defaultTime, defaultTz, user.id]
    );
  }
  return getGlobalPolicy();
}

async function getTournamentPolicy(tournamentIdOrUuid) {
  const tournament = await resolveTournament(tournamentIdOrUuid);
  if (!tournament) throw { statusCode: 404, message: 'Tournament not found.' };
  const globalPolicy = await getGlobalPolicy();
  const rows = await db.query(
    "SELECT * FROM tournament_pass_policies WHERE scope = 'TOURNAMENT' AND tournament_id = ? LIMIT 1",
    [tournament.id]
  );
  if (rows.length === 0) {
    return {
      ...globalPolicy,
      tournamentId: tournament.uuid,
      globalPolicy
    };
  }
  const tPol = formatPolicyRow(rows[0]);
  return {
    ...tPol,
    // Global restrictions always apply as ceiling
    allowCreatorRenewalConfig: globalPolicy.allowCreatorRenewalConfig && tPol.allowCreatorRenewalConfig,
    allowDaily: globalPolicy.allowDaily && tPol.allowDaily,
    allowCustomInterval: globalPolicy.allowCustomInterval && tPol.allowCustomInterval,
    allowNoRenewal: globalPolicy.allowNoRenewal && tPol.allowNoRenewal,
    minIntervalHours: Math.max(globalPolicy.minIntervalHours, tPol.minIntervalHours),
    tournamentId: tournament.uuid,
    globalPolicy
  };
}

async function updateTournamentPolicy(tournamentIdOrUuid, payload, user) {
  const tournament = await assertTournamentCreatorOrAdmin(tournamentIdOrUuid, user);
  const globalPolicy = await getGlobalPolicy();
  const isAdmin = isSuperAdminUser(user);

  if (!isAdmin && !globalPolicy.allowCreatorRenewalConfig) {
    throw { statusCode: 403, message: 'Renewal policy changes are locked by Super Admin.' };
  }

  const current = await getTournamentPolicy(tournament.id);
  const defaultMode = ['NONE', 'DAILY', 'CUSTOM_INTERVAL'].includes(String(payload.defaultRenewalMode || '').toUpperCase())
    ? String(payload.defaultRenewalMode).toUpperCase()
    : current.defaultRenewalMode;

  if (!isAdmin) {
    if (defaultMode === 'DAILY' && !globalPolicy.allowDaily) throw { statusCode: 403, message: 'Daily renewal is disabled by Super Admin policy.' };
    if (defaultMode === 'CUSTOM_INTERVAL' && !globalPolicy.allowCustomInterval) throw { statusCode: 403, message: 'Custom interval renewal is disabled by Super Admin policy.' };
    if (defaultMode === 'NONE' && !globalPolicy.allowNoRenewal) throw { statusCode: 403, message: 'One-time (no renewal) mode is disabled by Super Admin policy.' };
  }

  const defaultTime = normalizeTimeStr(payload.defaultRenewalTime || current.defaultRenewalTime, '00:00:00');
  const defaultTz = payload.defaultTimezone
    ? (isValidTimeZone(payload.defaultTimezone) ? payload.defaultTimezone.trim() : (() => { throw { statusCode: 400, message: 'Invalid IANA timezone.' }; })())
    : current.defaultTimezone;

  const allowCreator = isAdmin && payload.allowCreatorRenewalConfig !== undefined
    ? (payload.allowCreatorRenewalConfig ? 1 : 0)
    : (current.allowCreatorRenewalConfig ? 1 : 0);
  const allowDaily = isAdmin && payload.allowDaily !== undefined ? (payload.allowDaily ? 1 : 0) : (current.allowDaily ? 1 : 0);
  const allowCustom = isAdmin && payload.allowCustomInterval !== undefined ? (payload.allowCustomInterval ? 1 : 0) : (current.allowCustomInterval ? 1 : 0);
  const allowNone = isAdmin && payload.allowNoRenewal !== undefined ? (payload.allowNoRenewal ? 1 : 0) : (current.allowNoRenewal ? 1 : 0);
  const minInterval = isAdmin && payload.minIntervalHours !== undefined
    ? Math.max(1, parseInt(payload.minIntervalHours, 10) || 1)
    : current.minIntervalHours;

  const existing = await db.query(
    "SELECT id FROM tournament_pass_policies WHERE scope = 'TOURNAMENT' AND tournament_id = ? LIMIT 1",
    [tournament.id]
  );

  if (existing.length > 0) {
    await db.query(
      `UPDATE tournament_pass_policies
       SET allow_creator_renewal_config = ?, allow_daily = ?, allow_custom_interval = ?, allow_no_renewal = ?,
           min_interval_hours = ?, default_renewal_mode = ?, default_renewal_time = ?, default_timezone = ?, updated_by = ?
       WHERE id = ?`,
      [allowCreator, allowDaily, allowCustom, allowNone, minInterval, defaultMode, defaultTime, defaultTz, user.id, existing[0].id]
    );
  } else {
    await db.query(
      `INSERT INTO tournament_pass_policies
       (scope, tournament_id, allow_creator_renewal_config, allow_daily, allow_custom_interval, allow_no_renewal, min_interval_hours, default_renewal_mode, default_renewal_time, default_timezone, updated_by)
       VALUES ('TOURNAMENT', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [tournament.id, allowCreator, allowDaily, allowCustom, allowNone, minInterval, defaultMode, defaultTime, defaultTz, user.id]
    );
  }

  // Also apply updated default renewal time/timezone to active templates if creator requests sync
  if (payload.applyToExistingTemplates) {
    await db.query(
      'UPDATE tournament_pass_templates SET renewal_mode = ?, renewal_time = ?, timezone = ? WHERE tournament_id = ?',
      [defaultMode, defaultTime, defaultTz, tournament.id]
    );
  }

  return getTournamentPolicy(tournament.id);
}

// =============================================================================
// PASS FORMATTING & CYCLE ELIGIBILITY
// =============================================================================

function evaluatePassEligibility(row, cycleRedemption = null, now = new Date()) {
  const cycle = computeRenewalCycle(row, now);
  const zoned = getZonedDateAndTime(now, cycle.timezone);
  const validFrom = toSqlDateStr(row.valid_from);
  const validUntil = toSqlDateStr(row.valid_until);
  const rawStatus = String(row.status || 'VALID').toUpperCase();

  if (rawStatus === 'DEACTIVATED' || row.template_is_active === 0) {
    return {
      status: 'DEACTIVATED',
      eligible: false,
      cycle,
      lastScannedAt: cycleRedemption?.redeemed_at || row.scanned_at || null,
      lastScannedFormatted: formatDateTimeInTimezone(cycleRedemption?.redeemed_at || row.scanned_at, cycle.timezone),
      reason: 'Pass is deactivated'
    };
  }

  if (validUntil && zoned.dateStr > validUntil) {
    return {
      status: 'EXPIRED',
      eligible: false,
      cycle,
      lastScannedAt: cycleRedemption?.redeemed_at || row.scanned_at || null,
      lastScannedFormatted: formatDateTimeInTimezone(cycleRedemption?.redeemed_at || row.scanned_at, cycle.timezone),
      reason: `Expired on ${validUntil}`
    };
  }

  if (cycleRedemption) {
    return {
      status: 'USED',
      eligible: false,
      alreadyScanned: true,
      cycle,
      lastScannedAt: cycleRedemption.redeemed_at,
      lastScannedFormatted: formatDateTimeInTimezone(cycleRedemption.redeemed_at, cycle.timezone),
      lastScannerName: cycleRedemption.scanner_name || row.scanned_by_name || null,
      reason: 'Already scanned in current cycle'
    };
  }

  if (cycle.renewalMode === 'NONE' && Number(row.scan_count || 0) > 0) {
    return {
      status: 'USED',
      eligible: false,
      alreadyScanned: true,
      cycle,
      lastScannedAt: row.scanned_at,
      lastScannedFormatted: formatDateTimeInTimezone(row.scanned_at, cycle.timezone),
      lastScannerName: row.scanned_by_name || null,
      reason: 'Already used (one-time pass)'
    };
  }

  if (validFrom && zoned.dateStr < validFrom) {
    return {
      status: 'NOT_ACTIVE_YET',
      eligible: false,
      cycle,
      lastScannedAt: null,
      lastScannedFormatted: '—',
      reason: `Valid starting ${validFrom}`
    };
  }

  if (row.slot_start_time && row.slot_end_time) {
    const startSlot = String(row.slot_start_time);
    const endSlot = String(row.slot_end_time);
    if (!isTimeWithinSlot(zoned.timeStr, startSlot, endSlot)) {
      return {
        status: 'OUTSIDE_TIME_SLOT',
        eligible: false,
        cycle,
        lastScannedAt: null,
        lastScannedFormatted: '—',
        reason: `Active only ${startSlot.slice(0, 5)} – ${endSlot.slice(0, 5)} (${cycle.timezone})`
      };
    }
  }

  return {
    status: 'VALID',
    eligible: true,
    cycle,
    lastScannedAt: row.scanned_at || null,
    lastScannedFormatted: row.scanned_at ? formatDateTimeInTimezone(row.scanned_at, cycle.timezone) : '—',
    reason: 'Eligible for scan'
  };
}

function formatPassRecord(row, cycleRedemption = null, now = new Date()) {
  const evalRes = evaluatePassEligibility(row, cycleRedemption, now);
  const displayStatus = evalRes.status === 'OUTSIDE_TIME_SLOT' || evalRes.status === 'NOT_ACTIVE_YET'
    ? 'VALID'
    : evalRes.status;

  return {
    id: row.uuid,
    internalId: row.id,
    templateId: row.template_uuid || row.template_id,
    templateInternalId: row.template_id,
    tournamentId: row.tournament_uuid || row.tournament_id,
    tournamentName: row.tournament_name || null,
    tournamentCity: row.tournament_city || row.venue_city || null,
    venueName: row.venue_name || null,
    sportName: row.sport_name || null,
    passName: row.template_name || row.pass_name || 'Tournament Pass',
    passType: row.pass_type || 'GENERAL_ENTRY',
    mealCategory: row.meal_category || null,
    description: row.template_description || null,
    backgroundImage: row.background_image || null,
    accentColor: row.accent_color || '#059669',
    textColor: row.text_color || '#ffffff',
    layoutConfig: parseLayoutConfig(row.layout_config),
    passCode: row.universal_code || row.pass_code,
    universalCode: row.universal_code || row.pass_code,
    shareToken: row.share_token,
    userId: row.user_id || null,
    holderName: row.holder_name,
    holderPhone: row.holder_phone || null,
    holderEmail: row.holder_email || null,
    teamName: row.team_name || null,
    status: displayStatus,
    liveEligibility: evalRes.status,
    eligibleNow: evalRes.eligible,
    eligibilityReason: evalRes.reason,
    rawStatus: row.status,
    validFrom: toSqlDateStr(row.valid_from),
    validUntil: toSqlDateStr(row.valid_until),
    slotStartTime: row.slot_start_time ? String(row.slot_start_time).slice(0, 5) : null,
    slotEndTime: row.slot_end_time ? String(row.slot_end_time).slice(0, 5) : null,
    renewalMode: evalRes.cycle.renewalMode,
    renewalIntervalHours: evalRes.cycle.renewalIntervalHours,
    renewalTime: evalRes.cycle.renewalTime,
    timezone: evalRes.cycle.timezone,
    cycleKey: evalRes.cycle.cycleKey,
    renewalLabel: evalRes.cycle.cycleLabel,
    nextRenewalAt: evalRes.cycle.nextRenewalAt,
    scannedAt: evalRes.lastScannedAt,
    lastScannedFormatted: evalRes.lastScannedFormatted,
    scannedByName: evalRes.lastScannerName || row.scanned_by_name || null,
    scanCount: Number(row.scan_count || 0),
    assignedVia: row.assigned_via || 'AUTO',
    createdAt: row.created_at
  };
}

async function attachCycleRedemptions(rows, now = new Date()) {
  if (!rows || rows.length === 0) return [];
  const passIds = rows.map((r) => r.id);
  const placeholders = passIds.map(() => '?').join(',');
  const redemptions = await db.query(
    `SELECT * FROM tournament_pass_redemptions WHERE pass_id IN (${placeholders})`,
    passIds
  );
  const redemptionMap = new Map();
  for (const red of redemptions) {
    redemptionMap.set(`${red.pass_id}:${red.cycle_key}`, red);
  }

  return rows.map((row) => {
    const cycle = computeRenewalCycle(row, now);
    const matchRed = redemptionMap.get(`${row.id}:${cycle.cycleKey}`) || null;
    return formatPassRecord(row, matchRed, now);
  });
}

// =============================================================================
// UNIVERSAL PARTICIPANT BARCODE (1 BARCODE PER PARTICIPANT PER TOURNAMENT)
// =============================================================================

async function ensureParticipantUniversalBarcode(conn, {
  tournamentId,
  userId = null,
  holderName,
  holderPhone = null,
  holderEmail = null,
  teamName = null
}) {
  const cleanPhone = normalizePhone(holderPhone);
  const tail10 = getPhoneTail10(cleanPhone);

  let existing = [];
  if (userId) {
    const [rows] = await conn.query(
      'SELECT * FROM tournament_participant_barcodes WHERE tournament_id = ? AND user_id = ? LIMIT 1',
      [tournamentId, userId]
    );
    existing = rows;
  }

  if (existing.length === 0 && tail10) {
    const [rows] = await conn.query(
      'SELECT * FROM tournament_participant_barcodes WHERE tournament_id = ? AND RIGHT(REPLACE(REPLACE(holder_phone, "+", ""), " ", ""), 10) = ? LIMIT 1',
      [tournamentId, tail10]
    );
    existing = rows;
  }

  if (existing.length > 0) {
    const pb = existing[0];
    if (userId && !pb.user_id) {
      await conn.query('UPDATE tournament_participant_barcodes SET user_id = ? WHERE id = ?', [userId, pb.id]);
      pb.user_id = userId;
    }
    return pb;
  }

  let universalCode = generatePassCode();
  for (let i = 0; i < 6; i++) {
    const [dup] = await conn.query(
      'SELECT id FROM tournament_participant_barcodes WHERE universal_code = ? LIMIT 1',
      [universalCode]
    );
    if (dup.length === 0) break;
    universalCode = generatePassCode();
  }

  const uuid = crypto.randomUUID();
  const hmacSig = generateHmacSignature(universalCode, tournamentId);
  const [ins] = await conn.query(
    `INSERT INTO tournament_participant_barcodes
     (uuid, tournament_id, user_id, holder_name, holder_phone, holder_email, team_name, universal_code, hmac_sig)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      uuid,
      tournamentId,
      userId || null,
      String(holderName || 'Participant').trim().slice(0, 150),
      cleanPhone || null,
      holderEmail || null,
      teamName || null,
      universalCode,
      hmacSig
    ]
  );

  return {
    id: ins.insertId,
    uuid,
    tournament_id: tournamentId,
    user_id: userId || null,
    universal_code: universalCode,
    hmac_sig: hmacSig
  };
}

/**
 * Idempotently issues a pass for a specific template & participant,
 * always reusing the participant's single universal barcode for this tournament.
 */
async function issuePassForParticipant(conn, {
  template,
  tournamentId,
  userId = null,
  holderName,
  holderPhone = null,
  holderEmail = null,
  teamName = null,
  assignedVia = 'AUTO'
}) {
  const cleanPhone = normalizePhone(holderPhone);
  const tail10 = getPhoneTail10(cleanPhone);

  if (userId) {
    const [existingByUser] = await conn.query(
      'SELECT id FROM tournament_passes WHERE template_id = ? AND user_id = ? LIMIT 1',
      [template.id, userId]
    );
    if (existingByUser.length > 0) return null;
  }

  if (tail10) {
    const [existingByPhone] = await conn.query(
      'SELECT id, user_id FROM tournament_passes WHERE template_id = ? AND RIGHT(REPLACE(REPLACE(holder_phone, "+", ""), " ", ""), 10) = ? LIMIT 1',
      [template.id, tail10]
    );
    if (existingByPhone.length > 0) {
      if (userId && !existingByPhone[0].user_id) {
        await conn.query('UPDATE tournament_passes SET user_id = ? WHERE id = ?', [userId, existingByPhone[0].id]);
      }
      return null;
    }
  }

  const pb = await ensureParticipantUniversalBarcode(conn, {
    tournamentId,
    userId,
    holderName,
    holderPhone: cleanPhone,
    holderEmail,
    teamName
  });

  const uuid = crypto.randomUUID();
  const shareToken = generateShareToken();

  await conn.query(
    `INSERT INTO tournament_passes (
      uuid, template_id, tournament_id, participant_barcode_id, pass_code, share_token, hmac_sig,
      user_id, holder_name, holder_phone, holder_email, team_name,
      status, valid_from, valid_until, slot_start_time, slot_end_time, assigned_via
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'VALID', ?, ?, ?, ?, ?)`,
    [
      uuid,
      template.id,
      tournamentId,
      pb.id,
      pb.universal_code,
      shareToken,
      pb.hmac_sig,
      userId || null,
      String(holderName || 'Participant').trim().slice(0, 150),
      cleanPhone || null,
      holderEmail || null,
      teamName || null,
      toSqlDateStr(template.valid_from),
      toSqlDateStr(template.valid_until),
      template.slot_start_time || null,
      template.slot_end_time || null,
      assignedVia
    ]
  );

  return { uuid, passCode: pb.universal_code, shareToken };
}

async function syncParticipantsForTournament(tournamentId) {
  const templates = await db.query(
    'SELECT * FROM tournament_pass_templates WHERE tournament_id = ? AND is_active = 1 AND auto_assign_participants = 1',
    [tournamentId]
  );
  if (!templates || templates.length === 0) return { issuedCount: 0 };

  const regPlayers = await db.query(
    `SELECT tpr.user_id, COALESCE(u.full_name, tpr.full_name) as full_name,
            COALESCE(u.phone, tpr.phone) as phone, COALESCE(u.email, tpr.email) as email
     FROM tournament_player_registrations tpr
     LEFT JOIN users u ON tpr.user_id = u.id
     WHERE tpr.tournament_id = ? AND tpr.status IN ('APPROVED', 'PENDING')`,
    [tournamentId]
  ).catch(() => []);

  const teamPlayers = await db.query(
    `SELECT u.id as user_id, u.full_name, u.phone, u.email, t.name as team_name
     FROM tournament_teams tt
     JOIN teams t ON tt.team_id = t.id
     JOIN team_members tm ON tm.team_id = t.id AND tm.deleted_at IS NULL
     JOIN users u ON tm.user_id = u.id
     WHERE tt.tournament_id = ? AND tt.registration_status = 'APPROVED'`,
    [tournamentId]
  ).catch(() => []);

  const participantMap = new Map();
  for (const p of [...teamPlayers, ...regPlayers]) {
    const tail = getPhoneTail10(p.phone);
    const key = p.user_id ? `u:${p.user_id}` : (tail ? `p:${tail}` : null);
    if (!key) continue;
    const prev = participantMap.get(key) || {};
    participantMap.set(key, {
      userId: p.user_id || prev.userId || null,
      holderName: p.full_name || prev.holderName || 'Participant',
      holderPhone: p.phone || prev.holderPhone || null,
      holderEmail: p.email || prev.holderEmail || null,
      teamName: p.team_name || prev.teamName || null
    });
  }

  let issuedCount = 0;
  await db.transaction(async (conn) => {
    for (const template of templates) {
      for (const participant of participantMap.values()) {
        const res = await issuePassForParticipant(conn, {
          template,
          tournamentId,
          ...participant,
          assignedVia: 'AUTO'
        });
        if (res) issuedCount += 1;
      }
    }
  });

  return { issuedCount };
}

async function syncPassesForUser(user) {
  if (!user || !user.id) return;

  const tail10 = getPhoneTail10(user.phone);
  if (tail10) {
    await db.query(
      `UPDATE tournament_passes
       SET user_id = ?
       WHERE user_id IS NULL AND RIGHT(REPLACE(REPLACE(holder_phone, "+", ""), " ", ""), 10) = ?`,
      [user.id, tail10]
    );
    await db.query(
      `UPDATE tournament_participant_barcodes
       SET user_id = ?
       WHERE user_id IS NULL AND RIGHT(REPLACE(REPLACE(holder_phone, "+", ""), " ", ""), 10) = ?`,
      [user.id, tail10]
    );
  }

  const tRows = await db.query(
    `SELECT DISTINCT tournament_id FROM (
       SELECT tt.tournament_id
       FROM tournament_teams tt
       JOIN team_members tm ON tt.team_id = tm.team_id AND tm.deleted_at IS NULL
       WHERE tm.user_id = ? AND tt.registration_status = 'APPROVED'
       UNION
       SELECT tpr.tournament_id
       FROM tournament_player_registrations tpr
       WHERE tpr.user_id = ? AND tpr.status IN ('APPROVED', 'PENDING')
     ) as user_tournaments`,
    [user.id, user.id]
  ).catch(() => []);

  for (const row of tRows) {
    await syncParticipantsForTournament(row.tournament_id);
  }
}

// =============================================================================
// TEMPLATES CRUD (WITH RENEWAL SETTINGS & POLICY VALIDATION)
// =============================================================================

function resolveAndValidateRenewalSettings(payload, policy, user, fallback = {}) {
  const isAdmin = isSuperAdminUser(user);
  const renewalMode = payload.renewalMode !== undefined
    ? String(payload.renewalMode).toUpperCase()
    : (fallback.renewalMode || policy.defaultRenewalMode || 'DAILY');

  if (!['NONE', 'DAILY', 'CUSTOM_INTERVAL'].includes(renewalMode)) {
    throw { statusCode: 400, message: 'Invalid renewal mode. Must be NONE, DAILY, or CUSTOM_INTERVAL.' };
  }

  if (!isAdmin && payload.renewalMode !== undefined) {
    if (!policy.allowCreatorRenewalConfig && renewalMode !== policy.defaultRenewalMode) {
      throw { statusCode: 403, message: 'Renewal configuration is restricted by Super Admin.' };
    }
    if (renewalMode === 'DAILY' && !policy.allowDaily) throw { statusCode: 403, message: 'Daily renewal is disabled by policy.' };
    if (renewalMode === 'CUSTOM_INTERVAL' && !policy.allowCustomInterval) throw { statusCode: 403, message: 'Custom interval renewal is disabled by policy.' };
    if (renewalMode === 'NONE' && !policy.allowNoRenewal) throw { statusCode: 403, message: 'One-time (no renewal) mode is disabled by policy.' };
  }

  const renewalIntervalHours = Math.max(
    1,
    parseInt(payload.renewalIntervalHours ?? fallback.renewalIntervalHours ?? 24, 10) || 24
  );
  if (!isAdmin && renewalMode === 'CUSTOM_INTERVAL' && renewalIntervalHours < policy.minIntervalHours) {
    throw { statusCode: 400, message: `Minimum renewal interval allowed is ${policy.minIntervalHours} hour(s).` };
  }

  const renewalTime = normalizeTimeStr(
    payload.renewalTime !== undefined ? payload.renewalTime : (fallback.renewalTime || policy.defaultRenewalTime),
    '00:00:00'
  );
  const timezone = payload.timezone !== undefined
    ? (isValidTimeZone(payload.timezone) ? payload.timezone.trim() : (() => { throw { statusCode: 400, message: 'Invalid timezone.' }; })())
    : normalizeTimeZone(fallback.timezone || policy.defaultTimezone || 'Asia/Kolkata');

  return { renewalMode, renewalIntervalHours, renewalTime, timezone };
}

async function listTemplatesForCreator(tournamentIdOrUuid, user) {
  const tournament = await assertTournamentCreatorOrAdmin(tournamentIdOrUuid, user);
  const rows = await db.query(
    `SELECT tpt.*,
            COUNT(tp.id) as total_issued,
            SUM(CASE WHEN tp.status = 'DEACTIVATED' THEN 1 ELSE 0 END) as deactivated_count
     FROM tournament_pass_templates tpt
     LEFT JOIN tournament_passes tp ON tp.template_id = tpt.id
     WHERE tpt.tournament_id = ?
     GROUP BY tpt.id
     ORDER BY tpt.created_at DESC`,
    [tournament.id]
  );

  // Count cycle redemptions per template
  const now = new Date();
  const formatted = [];
  for (const r of rows) {
    const cycle = computeRenewalCycle(r, now);
    const [redCountRow] = await db.query(
      'SELECT COUNT(*) as cnt FROM tournament_pass_redemptions WHERE template_id = ? AND cycle_key = ?',
      [r.id, cycle.cycleKey]
    );
    const usedInCycle = Number(redCountRow?.cnt || 0);
    const totalIssued = Number(r.total_issued || 0);
    const deactivated = Number(r.deactivated_count || 0);
    formatted.push({
      id: r.uuid,
      internalId: r.id,
      tournamentId: tournament.uuid,
      name: r.name,
      passType: r.pass_type,
      mealCategory: r.meal_category,
      description: r.description,
      validFrom: toSqlDateStr(r.valid_from),
      validUntil: toSqlDateStr(r.valid_until),
      slotStartTime: r.slot_start_time ? String(r.slot_start_time).slice(0, 5) : null,
      slotEndTime: r.slot_end_time ? String(r.slot_end_time).slice(0, 5) : null,
      backgroundImage: r.background_image || null,
      accentColor: r.accent_color || '#059669',
      textColor: r.text_color || '#ffffff',
      layoutConfig: parseLayoutConfig(r.layout_config),
      renewalMode: cycle.renewalMode,
      renewalIntervalHours: cycle.renewalIntervalHours,
      renewalTime: cycle.renewalTime,
      timezone: cycle.timezone,
      renewalLabel: cycle.cycleLabel,
      nextRenewalAt: cycle.nextRenewalAt,
      autoAssignParticipants: Boolean(r.auto_assign_participants),
      isActive: Boolean(r.is_active),
      stats: {
        totalIssued,
        valid: Math.max(0, totalIssued - usedInCycle - deactivated),
        used: usedInCycle,
        deactivated
      },
      createdAt: r.created_at
    });
  }
  return formatted;
}

async function createTemplate(tournamentIdOrUuid, payload, user) {
  const tournament = await assertTournamentCreatorOrAdmin(tournamentIdOrUuid, user);
  const policy = await getTournamentPolicy(tournament.id);

  const name = String(payload.name || '').trim();
  if (name.length < 2) {
    throw { statusCode: 400, message: 'Pass name is required (at least 2 characters).' };
  }

  const passType = String(payload.passType || 'GENERAL_ENTRY').toUpperCase() === 'MEAL' ? 'MEAL' : 'GENERAL_ENTRY';
  const rawCategory = String(payload.mealCategory || '').trim();
  const mealCategory = rawCategory ? rawCategory.toUpperCase().slice(0, 50) : (passType === 'MEAL' ? 'CUSTOM' : 'ENTRY');
  const validFrom = toSqlDateStr(payload.validFrom || tournament.start_date || new Date());
  const validUntil = toSqlDateStr(payload.validUntil || tournament.end_date || validFrom);
  if (!validFrom || !validUntil || validUntil < validFrom) {
    throw { statusCode: 400, message: 'Valid from/until dates are required and end date must be on or after start date.' };
  }

  const slotStartTime = normalizeTimeStr(payload.slotStartTime, null);
  const slotEndTime = normalizeTimeStr(payload.slotEndTime, null);
  const backgroundImage = payload.backgroundImage && String(payload.backgroundImage).length <= 800000
    ? String(payload.backgroundImage)
    : null;
  if (payload.backgroundImage && String(payload.backgroundImage).length > 800000) {
    throw { statusCode: 400, message: 'Background image exceeds maximum compressed size limit (500 KB).' };
  }

  const { renewalMode, renewalIntervalHours, renewalTime, timezone } = resolveAndValidateRenewalSettings(payload, policy, user);

  const uuid = crypto.randomUUID();
  const autoAssign = payload.autoAssignParticipants !== false ? 1 : 0;
  const layoutConfigJson = payload.layoutConfig ? JSON.stringify(payload.layoutConfig) : null;

  const ins = await db.query(
    `INSERT INTO tournament_pass_templates (
      uuid, tournament_id, created_by, name, pass_type, meal_category, description,
      valid_from, valid_until, slot_start_time, slot_end_time,
      background_image, accent_color, text_color, layout_config,
      renewal_mode, renewal_interval_hours, renewal_time, timezone,
      auto_assign_participants, is_active
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
    [
      uuid,
      tournament.id,
      user.id,
      name.slice(0, 150),
      passType,
      mealCategory,
      payload.description ? String(payload.description).trim() : null,
      validFrom,
      validUntil,
      slotStartTime,
      slotEndTime,
      backgroundImage,
      payload.accentColor || '#059669',
      payload.textColor || '#ffffff',
      layoutConfigJson,
      renewalMode,
      renewalIntervalHours,
      renewalTime,
      timezone,
      autoAssign
    ]
  );

  let syncRes = { issuedCount: 0 };
  if (autoAssign) {
    syncRes = await syncParticipantsForTournament(tournament.id);
  }

  const templates = await listTemplatesForCreator(tournament.id, user);
  const created = templates.find((t) => t.internalId === ins.insertId) || templates[0];
  return { template: created, autoIssuedCount: syncRes.issuedCount };
}

async function updateTemplate(tournamentIdOrUuid, templateUuidOrId, payload, user) {
  const tournament = await assertTournamentCreatorOrAdmin(tournamentIdOrUuid, user);
  const policy = await getTournamentPolicy(tournament.id);
  const isNum = /^\d+$/.test(String(templateUuidOrId));
  const [tpl] = await db.query(
    `SELECT * FROM tournament_pass_templates WHERE tournament_id = ? AND ${isNum ? 'id = ?' : 'uuid = ?'} LIMIT 1`,
    [tournament.id, isNum ? parseInt(templateUuidOrId, 10) : String(templateUuidOrId)]
  );
  if (!tpl) {
    throw { statusCode: 404, message: 'Pass template not found.' };
  }

  const name = payload.name !== undefined ? String(payload.name).trim() : tpl.name;
  const passType = payload.passType !== undefined
    ? (String(payload.passType).toUpperCase() === 'MEAL' ? 'MEAL' : 'GENERAL_ENTRY')
    : tpl.pass_type;
  const mealCategory = payload.mealCategory !== undefined
    ? String(payload.mealCategory).toUpperCase().slice(0, 50)
    : tpl.meal_category;
  const validFrom = payload.validFrom !== undefined ? toSqlDateStr(payload.validFrom) : toSqlDateStr(tpl.valid_from);
  const validUntil = payload.validUntil !== undefined ? toSqlDateStr(payload.validUntil) : toSqlDateStr(tpl.valid_until);
  if (!validFrom || !validUntil || validUntil < validFrom) {
    throw { statusCode: 400, message: 'Invalid validity date range.' };
  }
  const slotStartTime = payload.slotStartTime !== undefined ? normalizeTimeStr(payload.slotStartTime, null) : tpl.slot_start_time;
  const slotEndTime = payload.slotEndTime !== undefined ? normalizeTimeStr(payload.slotEndTime, null) : tpl.slot_end_time;
  const autoAssign = payload.autoAssignParticipants !== undefined ? (payload.autoAssignParticipants ? 1 : 0) : tpl.auto_assign_participants;

  let backgroundImage = tpl.background_image;
  if (payload.removeBackground) {
    backgroundImage = null;
  } else if (payload.backgroundImage !== undefined) {
    if (payload.backgroundImage && String(payload.backgroundImage).length > 800000) {
      throw { statusCode: 400, message: 'Background image exceeds maximum compressed size limit (500 KB).' };
    }
    backgroundImage = payload.backgroundImage || null;
  }

  const layoutConfigJson = payload.layoutConfig !== undefined
    ? (payload.layoutConfig ? JSON.stringify(payload.layoutConfig) : null)
    : (tpl.layout_config ? (typeof tpl.layout_config === 'string' ? tpl.layout_config : JSON.stringify(tpl.layout_config)) : null);

  const { renewalMode, renewalIntervalHours, renewalTime, timezone } = resolveAndValidateRenewalSettings(payload, policy, user, {
    renewalMode: tpl.renewal_mode,
    renewalIntervalHours: tpl.renewal_interval_hours,
    renewalTime: tpl.renewal_time,
    timezone: tpl.timezone
  });

  await db.query(
    `UPDATE tournament_pass_templates
     SET name = ?, pass_type = ?, meal_category = ?, description = ?,
         valid_from = ?, valid_until = ?, slot_start_time = ?, slot_end_time = ?,
         background_image = ?, accent_color = ?, text_color = ?, layout_config = ?,
         renewal_mode = ?, renewal_interval_hours = ?, renewal_time = ?, timezone = ?,
         auto_assign_participants = ?
     WHERE id = ?`,
    [
      name.slice(0, 150),
      passType,
      mealCategory,
      payload.description !== undefined ? (payload.description ? String(payload.description).trim() : null) : tpl.description,
      validFrom,
      validUntil,
      slotStartTime,
      slotEndTime,
      backgroundImage,
      payload.accentColor || tpl.accent_color || '#059669',
      payload.textColor || tpl.text_color || '#ffffff',
      layoutConfigJson,
      renewalMode,
      renewalIntervalHours,
      renewalTime,
      timezone,
      autoAssign,
      tpl.id
    ]
  );

  await db.query(
    `UPDATE tournament_passes
     SET valid_from = ?, valid_until = ?, slot_start_time = ?, slot_end_time = ?
     WHERE template_id = ? AND status != 'DEACTIVATED'`,
    [validFrom, validUntil, slotStartTime, slotEndTime, tpl.id]
  );

  if (autoAssign) {
    await syncParticipantsForTournament(tournament.id);
  }

  const templates = await listTemplatesForCreator(tournament.id, user);
  return templates.find((t) => t.internalId === tpl.id);
}

async function toggleTemplateStatus(tournamentIdOrUuid, templateUuidOrId, isActive, user) {
  const tournament = await assertTournamentCreatorOrAdmin(tournamentIdOrUuid, user);
  const isNum = /^\d+$/.test(String(templateUuidOrId));
  const [tpl] = await db.query(
    `SELECT * FROM tournament_pass_templates WHERE tournament_id = ? AND ${isNum ? 'id = ?' : 'uuid = ?'} LIMIT 1`,
    [tournament.id, isNum ? parseInt(templateUuidOrId, 10) : String(templateUuidOrId)]
  );
  if (!tpl) throw { statusCode: 404, message: 'Pass template not found.' };
  const activeVal = isActive !== undefined ? (isActive ? 1 : 0) : (tpl.is_active ? 0 : 1);
  await db.query('UPDATE tournament_pass_templates SET is_active = ? WHERE id = ?', [activeVal, tpl.id]);
  if (!activeVal) {
    await db.query(
      `UPDATE tournament_passes SET status = 'DEACTIVATED' WHERE template_id = ? AND status = 'VALID'`,
      [tpl.id]
    );
  } else {
    await db.query(
      `UPDATE tournament_passes SET status = 'VALID' WHERE template_id = ? AND status = 'DEACTIVATED'`,
      [tpl.id]
    );
  }
  return { isActive: Boolean(activeVal) };
}

// =============================================================================
// PASS QUERIES, PHONE ASSIGNMENT & PUBLIC SHARE
// =============================================================================

const PASS_SELECT_BASE = `
  SELECT tp.*,
         tpb.universal_code,
         tpt.uuid as template_uuid, tpt.name as template_name, tpt.pass_type, tpt.meal_category,
         tpt.description as template_description, tpt.background_image, tpt.accent_color, tpt.text_color, tpt.layout_config,
         tpt.renewal_mode, tpt.renewal_interval_hours, tpt.renewal_time, tpt.timezone,
         tpt.is_active as template_is_active,
         t.uuid as tournament_uuid, t.name as tournament_name, v.name as venue_name, v.city as venue_city,
         s.name as sport_name,
         su.full_name as scanned_by_name
  FROM tournament_passes tp
  LEFT JOIN tournament_participant_barcodes tpb ON tp.participant_barcode_id = tpb.id
  JOIN tournament_pass_templates tpt ON tp.template_id = tpt.id
  JOIN tournaments t ON tp.tournament_id = t.id
  LEFT JOIN venues v ON t.venue_id = v.id
  LEFT JOIN sports s ON t.sport_id = s.id
  LEFT JOIN users su ON tp.scanned_by = su.id
`;

async function listTournamentPasses(tournamentIdOrUuid, queryParams = {}, user) {
  const tournament = await assertTournamentCreatorOrAdmin(tournamentIdOrUuid, user);
  const { status, templateId, search } = queryParams;

  let where = 'WHERE tp.tournament_id = ?';
  const params = [tournament.id];

  if (templateId && templateId !== 'ALL') {
    const isNum = /^\d+$/.test(String(templateId));
    where += isNum ? ' AND tpt.id = ?' : ' AND tpt.uuid = ?';
    params.push(isNum ? parseInt(templateId, 10) : String(templateId));
  }

  if (search && String(search).trim()) {
    const q = `%${String(search).trim()}%`;
    where += ' AND (tp.holder_name LIKE ? OR tp.holder_phone LIKE ? OR tp.pass_code LIKE ? OR tp.team_name LIKE ?)';
    params.push(q, q, q, q);
  }

  const rows = await db.query(`${PASS_SELECT_BASE} ${where} ORDER BY tp.created_at DESC`, params);
  let formatted = await attachCycleRedemptions(rows);

  const stats = {
    total: formatted.length,
    valid: formatted.filter((p) => p.status === 'VALID').length,
    used: formatted.filter((p) => p.status === 'USED').length,
    expired: formatted.filter((p) => p.status === 'EXPIRED').length,
    deactivated: formatted.filter((p) => p.status === 'DEACTIVATED').length
  };

  if (status && status !== 'ALL') {
    const st = String(status).toUpperCase();
    formatted = formatted.filter((p) => p.status === st);
  }

  return { passes: formatted, stats };
}

async function assignPassByPhone(tournamentIdOrUuid, payload, user) {
  const tournament = await assertTournamentCreatorOrAdmin(tournamentIdOrUuid, user);
  const { templateId, phone, holderName, teamName } = payload;

  const cleanPhone = normalizePhone(phone);
  const tail10 = getPhoneTail10(cleanPhone);
  if (!tail10 || tail10.length < 7) {
    throw { statusCode: 400, message: 'A valid phone number is required.' };
  }

  const isNum = /^\d+$/.test(String(templateId || ''));
  const [tpl] = await db.query(
    `SELECT * FROM tournament_pass_templates WHERE tournament_id = ? AND ${isNum ? 'id = ?' : 'uuid = ?'} LIMIT 1`,
    [tournament.id, isNum ? parseInt(templateId, 10) : String(templateId)]
  );
  if (!tpl) {
    throw { statusCode: 404, message: 'Pass template not found.' };
  }

  const [matchedUser] = await db.query(
    'SELECT id, full_name, phone, email FROM users WHERE RIGHT(REPLACE(REPLACE(phone, "+", ""), " ", ""), 10) = ? LIMIT 1',
    [tail10]
  );

  const resolvedName = (holderName && String(holderName).trim()) || matchedUser?.full_name || `Guest (${cleanPhone})`;
  const resolvedUserId = matchedUser?.id || null;
  const resolvedEmail = matchedUser?.email || null;

  let resultPass = null;
  await db.transaction(async (conn) => {
    const [existing] = await conn.query(
      'SELECT * FROM tournament_passes WHERE template_id = ? AND RIGHT(REPLACE(REPLACE(holder_phone, "+", ""), " ", ""), 10) = ? LIMIT 1',
      [tpl.id, tail10]
    );
    if (existing.length > 0) {
      if (resolvedUserId && !existing[0].user_id) {
        await conn.query('UPDATE tournament_passes SET user_id = ? WHERE id = ?', [resolvedUserId, existing[0].id]);
      }
      resultPass = { alreadyExisted: true, uuid: existing[0].uuid, passCode: existing[0].pass_code, shareToken: existing[0].share_token };
      return;
    }

    const created = await issuePassForParticipant(conn, {
      template: tpl,
      tournamentId: tournament.id,
      userId: resolvedUserId,
      holderName: resolvedName,
      holderPhone: cleanPhone,
      holderEmail: resolvedEmail,
      teamName: teamName || null,
      assignedVia: 'PHONE_SHARE'
    });
    resultPass = { alreadyExisted: false, ...created };
  });

  const rows = await db.query(`${PASS_SELECT_BASE} WHERE tp.uuid = ? LIMIT 1`, [resultPass.uuid]);
  const formatted = await attachCycleRedemptions(rows);

  return {
    pass: formatted[0] || null,
    linkedToExistingUser: Boolean(matchedUser),
    alreadyExisted: Boolean(resultPass.alreadyExisted)
  };
}

async function deactivatePass(tournamentIdOrUuid, passUuidOrId, deactivate = true, user) {
  const tournament = await assertTournamentCreatorOrAdmin(tournamentIdOrUuid, user);
  const isNum = /^\d+$/.test(String(passUuidOrId));
  const [pass] = await db.query(
    `SELECT * FROM tournament_passes WHERE tournament_id = ? AND ${isNum ? 'id = ?' : 'uuid = ?'} LIMIT 1`,
    [tournament.id, isNum ? parseInt(passUuidOrId, 10) : String(passUuidOrId)]
  );
  if (!pass) throw { statusCode: 404, message: 'Pass not found.' };
  const nextStatus = deactivate ? 'DEACTIVATED' : 'VALID';
  await db.query('UPDATE tournament_passes SET status = ? WHERE id = ?', [nextStatus, pass.id]);
  return { status: nextStatus };
}

async function getPassByShareToken(shareToken) {
  if (!shareToken || String(shareToken).trim().length < 16) {
    throw { statusCode: 404, message: 'Invalid pass link.' };
  }
  const rows = await db.query(`${PASS_SELECT_BASE} WHERE tp.share_token = ? LIMIT 1`, [String(shareToken).trim()]);
  if (!rows || rows.length === 0) {
    throw { statusCode: 404, message: 'Pass not found or link expired.' };
  }
  const formatted = await attachCycleRedemptions(rows);
  return formatted[0];
}

async function getMyPasses(user) {
  await syncPassesForUser(user);
  const rows = await db.query(`${PASS_SELECT_BASE} WHERE tp.user_id = ? ORDER BY tp.created_at DESC`, [user.id]);
  return attachCycleRedemptions(rows);
}

// =============================================================================
// UNIVERSAL BARCODE LOOKUP & ATOMIC PER-PASS CYCLE REDEMPTION
// =============================================================================

async function lookupUniversalBarcode(tournamentIdOrUuid, passCode, user, customNow = null) {
  const { tournament } = await assertAuthorizedScanner(tournamentIdOrUuid, user);
  const cleanCode = String(passCode || '').trim().toUpperCase();
  if (!cleanCode) throw { statusCode: 400, message: 'Pass code is required.' };
  const now = customNow ? new Date(customNow) : new Date();

  const rows = await db.query(
    `${PASS_SELECT_BASE} WHERE tp.pass_code = ? AND tp.tournament_id = ? ORDER BY tpt.id ASC`,
    [cleanCode, tournament.id]
  );

  if (rows.length === 0) {
    const otherRows = await db.query('SELECT tournament_id FROM tournament_passes WHERE pass_code = ? LIMIT 1', [cleanCode]);
    return {
      found: false,
      status: 'INVALID',
      message: otherRows.length > 0
        ? 'This barcode belongs to a different tournament.'
        : `Invalid pass code (${cleanCode}).`,
      passes: []
    };
  }

  const formatted = await attachCycleRedemptions(rows, now);
  return {
    found: true,
    universalCode: cleanCode,
    participant: {
      holderName: formatted[0].holderName,
      holderPhone: formatted[0].holderPhone,
      teamName: formatted[0].teamName,
      tournamentName: formatted[0].tournamentName
    },
    passes: formatted
  };
}

/**
 * Atomic barcode validation & per-pass cycle redemption.
 * One participant = One universal barcode; each pass type (Breakfast, Lunch, Dinner, General Entry)
 * tracks its own redemption cycle independently in tournament_pass_redemptions.
 */
async function scanPass({
  tournamentIdOrUuid,
  passCode,
  templateId = null,
  scanSource = 'camera',
  ipAddress = null,
  user,
  customNow = null
}) {
  const { tournament, role } = await assertAuthorizedScanner(tournamentIdOrUuid, user);
  const cleanCode = String(passCode || '').trim().toUpperCase();
  const now = customNow ? new Date(customNow) : new Date();

  if (!cleanCode) {
    return { valid: false, status: 'INVALID', message: 'Please enter or scan a pass barcode.' };
  }

  return await db.transaction(async (conn) => {
    const [rows] = await conn.query(
      `${PASS_SELECT_BASE} WHERE tp.pass_code = ? ORDER BY tpt.id ASC FOR UPDATE`,
      [cleanCode]
    );

    const logScan = async (passId, result, reason) => {
      await conn.query(
        `INSERT INTO tournament_pass_scans (
          pass_id, tournament_id, pass_code, scanner_user_id, scanner_name, scanner_role,
          scan_result, reason, scan_source, ip_address, scanned_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          passId || null,
          tournament.id,
          cleanCode,
          user.id,
          user.full_name || user.email || 'Organizer',
          role,
          result,
          reason,
          scanSource || 'camera',
          ipAddress || null,
          now
        ]
      );
    };

    if (!rows || rows.length === 0) {
      await logScan(null, 'INVALID', 'Pass code not found');
      return {
        valid: false,
        status: 'INVALID',
        message: `Invalid pass code (${cleanCode}). Not found in system.`
      };
    }

    const tournamentPasses = rows.filter((r) => Number(r.tournament_id) === Number(tournament.id));
    if (tournamentPasses.length === 0) {
      await logScan(rows[0].id, 'INVALID', 'Pass belongs to a different tournament');
      return {
        valid: false,
        status: 'INVALID',
        message: 'Unauthorized: this barcode belongs to another tournament.'
      };
    }

    // Load current cycle redemptions for all matching passes inside the transaction
    const passIds = tournamentPasses.map((p) => p.id);
    const placeholders = passIds.map(() => '?').join(',');
    const [redRows] = await conn.query(
      `SELECT * FROM tournament_pass_redemptions WHERE pass_id IN (${placeholders})`,
      passIds
    );
    const redMap = new Map();
    for (const r of redRows) {
      redMap.set(`${r.pass_id}:${r.cycle_key}`, r);
    }

    const evaluated = tournamentPasses.map((row) => {
      const cycle = computeRenewalCycle(row, now);
      const red = redMap.get(`${row.id}:${cycle.cycleKey}`) || null;
      const evalRes = evaluatePassEligibility(row, red, now);
      return { row, cycle, red, evalRes, formatted: formatPassRecord(row, red, now) };
    });

    // Determine target pass
    let target = null;
    if (templateId) {
      target = evaluated.find(
        (e) => String(e.row.template_uuid) === String(templateId) || String(e.row.template_id) === String(templateId)
      );
      if (!target) {
        await logScan(null, 'INVALID', 'Selected pass type not assigned to participant');
        return {
          valid: false,
          status: 'INVALID',
          message: 'Participant does not have the selected pass type.'
        };
      }
    } else {
      const eligibleOnes = evaluated.filter((e) => e.evalRes.eligible);
      if (eligibleOnes.length === 1) {
        target = eligibleOnes[0];
      } else if (eligibleOnes.length > 1) {
        // Multiple passes are eligible simultaneously (e.g., Lunch + General Entry) -> let scanner choose without consuming wrong one
        return {
          valid: false,
          status: 'SELECT_PASS',
          requiresSelection: true,
          message: 'Participant has multiple eligible passes. Choose which pass to redeem.',
          participant: {
            holderName: evaluated[0].formatted.holderName,
            holderPhone: evaluated[0].formatted.holderPhone,
            teamName: evaluated[0].formatted.teamName
          },
          passes: evaluated.map((e) => e.formatted)
        };
      } else {
        // 0 eligible passes -> prioritize reporting ALREADY_SCANNED if any pass was already scanned in current cycle
        target =
          evaluated.find((e) => e.evalRes.alreadyScanned) ||
          evaluated.find((e) => e.evalRes.status === 'OUTSIDE_TIME_SLOT') ||
          evaluated.find((e) => e.evalRes.status === 'EXPIRED') ||
          evaluated[0];
      }
    }

    const { row: pass, cycle, evalRes } = target;

    if (!verifyHmacSignature(pass.pass_code, pass.tournament_id, pass.template_id, pass.hmac_sig)) {
      await logScan(pass.id, 'INVALID', 'HMAC signature mismatch');
      return { valid: false, status: 'INVALID', message: 'Pass failed cryptographic verification.' };
    }

    if (evalRes.status === 'DEACTIVATED') {
      await logScan(pass.id, 'DEACTIVATED', 'Pass or template is deactivated');
      return {
        valid: false,
        status: 'DEACTIVATED',
        message: 'This pass has been deactivated by the tournament creator.',
        pass: target.formatted,
        passes: evaluated.map((e) => e.formatted)
      };
    }

    if (evalRes.alreadyScanned) {
      await logScan(pass.id, 'USED', `ALREADY SCANNED in cycle ${cycle.cycleKey}`);
      return {
        valid: false,
        status: 'ALREADY_SCANNED',
        message: `ALREADY SCANNED (${pass.template_name})`,
        lastScannedAt: evalRes.lastScannedAt,
        lastScannedFormatted: evalRes.lastScannedFormatted,
        pass: target.formatted,
        passes: evaluated.map((e) => e.formatted)
      };
    }

    if (evalRes.status === 'EXPIRED') {
      await logScan(pass.id, 'EXPIRED', evalRes.reason);
      return {
        valid: false,
        status: 'EXPIRED',
        message: `Pass EXPIRED (${evalRes.reason}).`,
        pass: target.formatted,
        passes: evaluated.map((e) => e.formatted)
      };
    }

    if (evalRes.status === 'NOT_ACTIVE_YET' || evalRes.status === 'OUTSIDE_TIME_SLOT') {
      await logScan(pass.id, 'OUTSIDE_TIME_SLOT', evalRes.reason);
      return {
        valid: false,
        status: 'OUTSIDE_TIME_SLOT',
        message: `${evalRes.reason}. Pass remains valid for its slot.`,
        pass: target.formatted,
        passes: evaluated.map((e) => e.formatted)
      };
    }

    // Atomic per-cycle insertion (UNIQUE KEY uq_tpr_pass_cycle prevents concurrent double-redemption)
    try {
      await conn.query(
        `INSERT INTO tournament_pass_redemptions
         (pass_id, template_id, tournament_id, universal_code, cycle_key, redeemed_at, redeemed_by, scanner_name, scan_source, ip_address)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          pass.id,
          pass.template_id,
          tournament.id,
          cleanCode,
          cycle.cycleKey,
          now,
          user.id,
          user.full_name || user.email || 'Organizer',
          scanSource || 'camera',
          ipAddress || null
        ]
      );
    } catch (dupErr) {
      if (dupErr && dupErr.code === 'ER_DUP_ENTRY') {
        await logScan(pass.id, 'USED', 'Concurrent scan prevented by atomic cycle lock');
        return {
          valid: false,
          status: 'ALREADY_SCANNED',
          message: `ALREADY SCANNED (${pass.template_name})`,
          lastScannedAt: now,
          lastScannedFormatted: formatDateTimeInTimezone(now, cycle.timezone),
          pass: target.formatted,
          passes: evaluated.map((e) => e.formatted)
        };
      }
      throw dupErr;
    }

    await conn.query(
      `UPDATE tournament_passes
       SET scan_count = scan_count + 1, scanned_at = ?, scanned_by = ?
       WHERE id = ?`,
      [now, user.id, pass.id]
    );

    await logScan(pass.id, 'VALID', `Redeemed ${pass.template_name} (${cycle.cycleKey})`);

    const updatedRed = {
      redeemed_at: now,
      scanner_name: user.full_name || user.email || 'Organizer'
    };
    const updatedTargetFormatted = formatPassRecord(
      { ...pass, scan_count: Number(pass.scan_count || 0) + 1, scanned_at: now, scanned_by_name: updatedRed.scanner_name },
      updatedRed,
      now
    );

    return {
      valid: true,
      status: 'VALID',
      message: `VALID — ${pass.template_name} redeemed for ${pass.holder_name}!`,
      pass: updatedTargetFormatted,
      passes: evaluated.map((e) => (e.row.id === pass.id ? updatedTargetFormatted : e.formatted))
    };
  });
}

async function listScanHistory(tournamentIdOrUuid, user) {
  const { tournament } = await assertAuthorizedScanner(tournamentIdOrUuid, user);
  const rows = await db.query(
    `SELECT tps.*, tp.holder_name, tp.holder_phone, tpt.name as template_name, tpt.pass_type, tpt.meal_category
     FROM tournament_pass_scans tps
     LEFT JOIN tournament_passes tp ON tps.pass_id = tp.id
     LEFT JOIN tournament_pass_templates tpt ON tp.template_id = tpt.id
     WHERE tps.tournament_id = ?
     ORDER BY tps.scanned_at DESC
     LIMIT 250`,
    [tournament.id]
  );
  return rows.map((r) => ({
    id: r.id,
    passCode: r.pass_code,
    holderName: r.holder_name || null,
    holderPhone: r.holder_phone || null,
    passName: r.template_name || null,
    passType: r.pass_type || null,
    mealCategory: r.meal_category || null,
    scannerName: r.scanner_name,
    scannerRole: r.scanner_role,
    scanResult: r.scan_result,
    reason: r.reason,
    scanSource: r.scan_source,
    scannedAt: r.scanned_at
  }));
}

async function listScanners(tournamentIdOrUuid, user) {
  const tournament = await assertTournamentCreatorOrAdmin(tournamentIdOrUuid, user);
  return db.query(
    `SELECT tps.id, u.id as user_id, u.full_name, u.email, u.phone, tps.created_at
     FROM tournament_pass_scanners tps
     JOIN users u ON tps.user_id = u.id
     WHERE tps.tournament_id = ?
     ORDER BY tps.created_at DESC`,
    [tournament.id]
  );
}

async function addScannerByPhoneOrEmail(tournamentIdOrUuid, identifier, user) {
  const tournament = await assertTournamentCreatorOrAdmin(tournamentIdOrUuid, user);
  const clean = String(identifier || '').trim();
  if (!clean) throw { statusCode: 400, message: 'Phone number or email is required.' };
  const tail10 = getPhoneTail10(clean);
  const rows = await db.query(
    `SELECT id, full_name, email, phone FROM users
     WHERE email = ? ${tail10.length >= 7 ? 'OR RIGHT(REPLACE(REPLACE(phone, "+", ""), " ", ""), 10) = ?' : ''}
     LIMIT 1`,
    tail10.length >= 7 ? [clean, tail10] : [clean]
  );
  if (!rows || rows.length === 0) {
    throw { statusCode: 404, message: 'No Turf user found with that phone or email.' };
  }
  const targetUser = rows[0];
  await db.query(
    'INSERT IGNORE INTO tournament_pass_scanners (tournament_id, user_id, added_by) VALUES (?, ?, ?)',
    [tournament.id, targetUser.id, user.id]
  );
  return targetUser;
}

async function removeScanner(tournamentIdOrUuid, scannerUserId, user) {
  const tournament = await assertTournamentCreatorOrAdmin(tournamentIdOrUuid, user);
  await db.query(
    'DELETE FROM tournament_pass_scanners WHERE tournament_id = ? AND user_id = ?',
    [tournament.id, parseInt(scannerUserId, 10)]
  );
  return { removed: true };
}

async function syncTournamentPassesForCreator(tournamentIdOrUuid, user) {
  const tournament = await assertTournamentCreatorOrAdmin(tournamentIdOrUuid, user);
  return syncParticipantsForTournament(tournament.id);
}

module.exports = {
  generatePassCode,
  generateShareToken,
  generateHmacSignature,
  verifyHmacSignature,
  isTimeWithinSlot,
  getGlobalPolicy,
  updateGlobalPolicy,
  getTournamentPolicy,
  updateTournamentPolicy,
  listTemplatesForCreator,
  createTemplate,
  updateTemplate,
  toggleTemplateStatus,
  listTournamentPasses,
  syncParticipantsForTournament,
  syncTournamentPassesForCreator,
  assignPassByPhone,
  deactivatePass,
  getPassByShareToken,
  getMyPasses,
  lookupUniversalBarcode,
  scanPass,
  listScanHistory,
  listScanners,
  addScannerByPhoneOrEmail,
  removeScanner
};
