/**
 * Shared Cricket "Bonus run (Power ball)" configuration, validation,
 * scoring engine, and innings recomputation helper.
 *
 * Used identically by backend, web frontend, and mobile app.
 */

const POWER_BALL_VERSION = 1;

const RETIRED_WICKET_TYPES = new Set([
  'RETIRED_HURT',
  'RETIRED_OUT',
  'RETIRED'
]);

const DEFAULT_POWER_BALL_CONFIG = Object.freeze({
  enabled: false,
  startOver: 1,
  endOver: 20,
  ballNumbers: [6],
  teamMultiplier: 2,
  wicketPenalty: 5,
  penaltyOnRunOut: true,
  floorAtZero: true,
  version: POWER_BALL_VERSION
});

function toWholeInt(val, fallback) {
  if (val === '' || val === null || val === undefined) return fallback;
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.trunc(n);
}

/**
 * Safely normalizes raw powerBall config. Never throws.
 * If config is missing/invalid, returns disabled defaults.
 */
function normalizePowerBallConfig(raw, options = {}) {
  const maxOvers = Math.max(1, toWholeInt(options.oversPerInnings, 20));
  if (!raw || typeof raw !== 'object') {
    return {
      ...DEFAULT_POWER_BALL_CONFIG,
      endOver: maxOvers
    };
  }

  const enabled = Boolean(raw.enabled);
  const startOver = Math.max(1, toWholeInt(raw.startOver, 1));
  const rawEnd = toWholeInt(raw.endOver, maxOvers);
  const endOver = Math.max(startOver, rawEnd);

  let ballNumbers = Array.isArray(raw.ballNumbers)
    ? raw.ballNumbers
        .map((b) => toWholeInt(b, NaN))
        .filter((b) => Number.isInteger(b) && b >= 1 && b <= 6)
    : [6];
  ballNumbers = Array.from(new Set(ballNumbers)).sort((a, b) => a - b);
  if (ballNumbers.length === 0 && !enabled) {
    ballNumbers = [6];
  }

  const teamMultiplier = Math.min(6, Math.max(2, toWholeInt(raw.teamMultiplier, 2)));
  const wicketPenalty = Math.max(0, toWholeInt(raw.wicketPenalty, 5));
  const penaltyOnRunOut = raw.penaltyOnRunOut !== undefined ? Boolean(raw.penaltyOnRunOut) : true;
  const floorAtZero = raw.floorAtZero !== undefined ? Boolean(raw.floorAtZero) : true;

  return {
    enabled,
    startOver,
    endOver,
    ballNumbers,
    teamMultiplier,
    wicketPenalty,
    penaltyOnRunOut,
    floorAtZero,
    version: POWER_BALL_VERSION
  };
}

/**
 * Validates user-entered Power Ball form fields.
 * Returns { valid, errors: Record<string, string> }.
 */
function validatePowerBallConfig(raw, options = {}) {
  const errors = {};
  if (!raw || !raw.enabled) {
    return { valid: true, errors };
  }

  const oversLimit = options.oversPerInnings != null
    ? toWholeInt(options.oversPerInnings, 20)
    : null;

  const startNum = Number(raw.startOver);
  const endNum = Number(raw.endOver);
  const multNum = Number(raw.teamMultiplier);
  const penNum = Number(raw.wicketPenalty);

  if (!Number.isInteger(startNum) || startNum < 1) {
    errors.startOver = 'Start over must be a whole number of at least 1.';
  }

  if (!Number.isInteger(endNum) || endNum < 1) {
    errors.endOver = 'End over must be a whole number of at least 1.';
  } else if (Number.isInteger(startNum) && endNum < startNum) {
    errors.endOver = 'End over must be greater than or equal to start over.';
  } else if (oversLimit != null && endNum > oversLimit) {
    errors.endOver = `End over cannot exceed ${oversLimit} overs per innings.`;
  }

  const balls = Array.isArray(raw.ballNumbers)
    ? raw.ballNumbers.filter((b) => Number.isInteger(Number(b)) && Number(b) >= 1 && Number(b) <= 6)
    : [];
  if (balls.length === 0) {
    errors.ballNumbers = 'Select at least one legal ball number (1 to 6).';
  }

  if (!Number.isInteger(multNum) || multNum < 2 || multNum > 6) {
    errors.teamMultiplier = 'Team run multiplier must be between 2x and 6x.';
  }

  if (raw.wicketPenalty === '' || raw.wicketPenalty === null || raw.wicketPenalty === undefined || !Number.isInteger(penNum) || penNum < 0) {
    errors.wicketPenalty = 'Wicket penalty must be a whole number of 0 or more.';
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors
  };
}

/**
 * Extracts powerBall config safely from a tournament object or sportConfig.
 */
function extractPowerBallConfig(tournamentOrSportConfig, options = {}) {
  if (!tournamentOrSportConfig || typeof tournamentOrSportConfig !== 'object') {
    return normalizePowerBallConfig(null, options);
  }
  let sc = tournamentOrSportConfig.sportConfig || tournamentOrSportConfig.sport_config || tournamentOrSportConfig;
  if (typeof sc === 'string') {
    try {
      sc = JSON.parse(sc);
    } catch {
      sc = {};
    }
  }
  const rawPb = sc?.cricketRules?.powerBall || tournamentOrSportConfig?.cricketRules?.powerBall || null;
  if (!rawPb || typeof rawPb !== 'object') {
    return normalizePowerBallConfig(null, options);
  }
  return normalizePowerBallConfig(rawPb, options);
}

/**
 * Core rule check:
 * getPowerBallInfo(config, overNumber, legalBallNumber, options?)
 * -> { isPowerBall, multiplier, penalty, effectiveEndOver, disabledReason }
 *
 * @param {object} config - Power ball config
 * @param {number} overNumber - 1-indexed over number (e.g. 1..20)
 * @param {number} legalBallNumber - 1-indexed legal delivery in the over (1..6)
 * @param {object} options - { isSuperOver?: boolean, matchOvers?: number }
 */
function getPowerBallInfo(config, overNumber, legalBallNumber, options = {}) {
  const baseDisabled = {
    isPowerBall: false,
    multiplier: 1,
    penalty: 0,
    effectiveEndOver: 0,
    disabledReason: null
  };

  if (!config || typeof config !== 'object' || !config.enabled) {
    return baseDisabled;
  }

  if (options.isSuperOver && !options.superOverPowerBallEnabled) {
    return {
      ...baseDisabled,
      disabledReason: 'Power ball is disabled during a Super Over.'
    };
  }

  const startOver = toWholeInt(config.startOver, NaN);
  const rawEndOver = toWholeInt(config.endOver, NaN);
  const ballNumbers = Array.isArray(config.ballNumbers) ? config.ballNumbers.map(Number) : [];
  const teamMultiplier = toWholeInt(config.teamMultiplier, NaN);
  const wicketPenalty = toWholeInt(config.wicketPenalty, NaN);

  if (
    !Number.isInteger(startOver) || startOver < 1 ||
    !Number.isInteger(rawEndOver) || rawEndOver < startOver ||
    ballNumbers.length === 0 ||
    !Number.isInteger(teamMultiplier) || teamMultiplier < 2 || teamMultiplier > 6 ||
    !Number.isInteger(wicketPenalty) || wicketPenalty < 0
  ) {
    if (typeof console !== 'undefined' && console.warn) {
      console.warn('[PowerBall] Invalid power ball configuration; treating as OFF.');
    }
    return baseDisabled;
  }

  const matchOvers = options.matchOvers != null ? toWholeInt(options.matchOvers, null) : null;
  if (matchOvers != null && matchOvers < startOver) {
    return {
      ...baseDisabled,
      effectiveEndOver: matchOvers,
      disabledReason: `Power ball disabled for this match (overs limit ${matchOvers} is below start over ${startOver}).`
    };
  }

  const effectiveEndOver = matchOvers != null ? Math.min(rawEndOver, matchOvers) : rawEndOver;
  const overNum = toWholeInt(overNumber, 0);
  const ballNum = toWholeInt(legalBallNumber, 0);

  const inOverRange = (options.isSuperOver && options.superOverPowerBallEnabled)
    ? overNum === 1
    : (overNum >= startOver && overNum <= effectiveEndOver);
  const inBallList = ballNumbers.includes(ballNum);

  if (!inOverRange || !inBallList) {
    return {
      isPowerBall: false,
      multiplier: 1,
      penalty: 0,
      effectiveEndOver,
      disabledReason: null
    };
  }

  return {
    isPowerBall: true,
    multiplier: teamMultiplier,
    penalty: wicketPenalty,
    effectiveEndOver,
    disabledReason: null
  };
}

/**
 * Calculates the exact outcome for a single delivery.
 *
 * Rules:
 * - Only LEGAL deliveries consume a power ball slot (wide/no-ball do not).
 * - Multiplier applies ONLY to runs off the bat on a legal power ball.
 * - Byes, leg byes, wides, no-ball penalty runs are NEVER multiplied.
 * - Batter always receives actual runs off the bat (1x).
 * - Bowler runs conceded counts actual runs only (no bonus, no penalty).
 * - Wicket penalty applies on dismissal on a power ball (respecting penaltyOnRunOut,
 *   and never on retired hurt / retired out).
 * - If runs are scored and dismissal happens on the same ball (e.g. run-out after 1 run),
 *   both multiplied runs and penalty apply.
 */
function calculatePowerBallBallOutcome({
  config,
  overNumber,
  legalBallsCompletedInOver = 0,
  runsOffBat = 0,
  extraRuns = 0,
  isWide = false,
  isNoBall = false,
  isBye = false,
  isLegBye = false,
  isWicket = false,
  wicketType = null,
  isSuperOver = false,
  superOverPowerBallEnabled = false,
  matchOvers = null
}) {
  const isLegalBall = !isWide && !isNoBall;
  const targetLegalBallNumber = isLegalBall ? legalBallsCompletedInOver + 1 : legalBallsCompletedInOver + 1;

  const info = isLegalBall
    ? getPowerBallInfo(config, overNumber, targetLegalBallNumber, { isSuperOver, superOverPowerBallEnabled, matchOvers })
    : { isPowerBall: false, multiplier: 1, penalty: 0, effectiveEndOver: 0, disabledReason: null };

  const batRuns = (isWide || isBye || isLegBye) ? 0 : Math.max(0, toWholeInt(runsOffBat, 0));
  const extRuns = Math.max(0, toWholeInt(extraRuns, 0));

  let extrasTotal = 0;
  let bowlerRunsConceded = 0;

  if (isWide) {
    extrasTotal = 1 + extRuns;
    bowlerRunsConceded = extrasTotal;
  } else if (isNoBall) {
    extrasTotal = 1 + extRuns;
    bowlerRunsConceded = 1 + batRuns + (isBye || isLegBye ? 0 : extRuns);
  } else if (isBye || isLegBye) {
    extrasTotal = Math.max(0, toWholeInt(runsOffBat, 0)) + extRuns;
    bowlerRunsConceded = 0;
  } else {
    extrasTotal = extRuns;
    bowlerRunsConceded = batRuns;
  }

  let bonusRuns = 0;
  let penaltyRuns = 0;

  if (info.isPowerBall) {
    if (batRuns > 0 && info.multiplier > 1) {
      bonusRuns = batRuns * (info.multiplier - 1);
    }

    if (isWicket) {
      const normalizedWicket = String(wicketType || '').toUpperCase().trim();
      const isRetired = RETIRED_WICKET_TYPES.has(normalizedWicket);
      const isRunOut = normalizedWicket === 'RUN_OUT';
      const penaltyAllowed = !isRetired && (!isRunOut || config?.penaltyOnRunOut !== false);
      if (penaltyAllowed && info.penalty > 0) {
        penaltyRuns = info.penalty;
      }
    }
  }

  const rawTeamRunsDelta = batRuns + extrasTotal + bonusRuns - penaltyRuns;

  return {
    isLegalBall,
    legalBallNumber: isLegalBall ? targetLegalBallNumber : legalBallsCompletedInOver,
    isPowerBall: info.isPowerBall,
    multiplier: info.multiplier,
    batterRuns: batRuns,
    extrasRuns: extrasTotal,
    bonusRuns,
    penaltyRuns,
    rawTeamRunsDelta,
    bowlerRunsConceded,
    disabledReason: info.disabledReason
  };
}

/**
 * Applies a ball's team delta to current totalRuns, honoring floorAtZero.
 */
function applyTeamScoreWithFloor(currentTotal, rawDelta, floorAtZero = true) {
  const next = (Number(currentTotal) || 0) + (Number(rawDelta) || 0);
  return floorAtZero ? Math.max(0, next) : next;
}

/**
 * Recomputes an entire innings from ordered ball events so undo/edits
 * always reconcile:
 * teamTotal = batterRuns + extras + bonusRuns - penaltyRuns (with floorAtZero per ball or total).
 */
function recomputeInningsFromBalls(balls = [], config = null, options = {}) {
  const floorAtZero = config?.enabled ? config.floorAtZero !== false : true;
  const isSuperOver = Boolean(options.isSuperOver);
  const matchOvers = options.matchOvers != null ? options.matchOvers : null;

  let overNumber = 1;
  let legalBallsInOver = 0;
  let totalLegalBalls = 0;
  let totalRuns = 0;
  let batterRunsTotal = 0;
  let extrasTotal = 0;
  let bonusRunsTotal = 0;
  let penaltyRunsTotal = 0;
  let wickets = 0;
  const extras = { wide: 0, noBall: 0, bye: 0, legBye: 0, total: 0 };

  const processedBalls = [];

  for (const ball of balls) {
    const outcome = calculatePowerBallBallOutcome({
      config,
      overNumber,
      legalBallsCompletedInOver: legalBallsInOver,
      runsOffBat: ball.runsScored ?? ball.runs_scored ?? ball.runs ?? 0,
      extraRuns: ball.extraRuns ?? ball.extra_runs ?? 0,
      isWide: Boolean(ball.isWide ?? ball.is_wide),
      isNoBall: Boolean(ball.isNoBall ?? ball.is_no_ball),
      isBye: Boolean(ball.isBye ?? ball.is_bye),
      isLegBye: Boolean(ball.isLegBye ?? ball.is_leg_bye),
      isWicket: Boolean(ball.isWicket ?? ball.is_wicket),
      wicketType: ball.wicketType ?? ball.wicket_type ?? null,
      isSuperOver,
      matchOvers
    });

    batterRunsTotal += outcome.batterRuns;
    extrasTotal += outcome.extrasRuns;
    bonusRunsTotal += outcome.bonusRuns;
    penaltyRunsTotal += outcome.penaltyRuns;
    totalRuns = applyTeamScoreWithFloor(totalRuns, outcome.rawTeamRunsDelta, floorAtZero);

    if (ball.isWide || ball.is_wide) extras.wide += outcome.extrasRuns;
    else if (ball.isNoBall || ball.is_no_ball) extras.noBall += outcome.extrasRuns;
    else if (ball.isBye || ball.is_bye) extras.bye += outcome.extrasRuns;
    else if (ball.isLegBye || ball.is_leg_bye) extras.legBye += outcome.extrasRuns;
    extras.total = extrasTotal;

    if (ball.isWicket || ball.is_wicket) {
      wickets += 1;
    }

    const ballOver = overNumber;
    const ballSlot = outcome.legalBallNumber;

    if (outcome.isLegalBall) {
      legalBallsInOver += 1;
      totalLegalBalls += 1;
      if (legalBallsInOver >= 6) {
        overNumber += 1;
        legalBallsInOver = 0;
      }
    }

    processedBalls.push({
      ...ball,
      overNumber: ballOver,
      legalBallNumber: ballSlot,
      isPowerBall: outcome.isPowerBall,
      bonusRuns: outcome.bonusRuns,
      penaltyRuns: outcome.penaltyRuns,
      teamTotalAfterBall: totalRuns
    });
  }

  const completedOvers = Math.floor(totalLegalBalls / 6);
  const remBalls = totalLegalBalls % 6;

  return {
    totalRuns,
    batterRunsTotal,
    extrasTotal,
    bonusRunsTotal,
    penaltyRunsTotal,
    wickets,
    totalLegalBalls,
    oversDisplay: `${completedOvers}.${remBalls}`,
    extras,
    currentOverNumber: overNumber,
    legalBallsInCurrentOver: legalBallsInOver,
    processedBalls
  };
}

/**
 * Formats a human-readable summary sentence for the form and public rules card.
 */
function formatPowerBallSummary(config) {
  if (!config || !config.enabled) {
    return 'Bonus run (Power ball) is currently disabled.';
  }
  const balls = Array.isArray(config.ballNumbers) && config.ballNumbers.length > 0
    ? [...config.ballNumbers].sort((a, b) => a - b)
    : [6];
  const ballLabel = balls.length === 1
    ? `ball ${balls[0]}`
    : `balls ${balls.slice(0, -1).join(', ')} and ${balls[balls.length - 1]}`;
  const overLabel = Number(config.startOver) === Number(config.endOver)
    ? `over ${config.startOver}`
    : `overs ${config.startOver} to ${config.endOver}`;
  const mult = Number(config.teamMultiplier) || 2;
  const pen = Number(config.wicketPenalty) || 0;
  const wicketPart = pen > 0 ? `Wicket = −${pen} team.` : 'Wicket = no team penalty.';

  return `Power ball: ${ballLabel} of ${overLabel}. Six = +${6 * mult} team and +6 batter. Single = +${1 * mult} team and +1 batter. ${wicketPart}`;
}

/**
 * Generates example outcome rows for the form preview table.
 */
function getPowerBallExampleRows(config) {
  const mult = Math.max(2, Number(config?.teamMultiplier) || 2);
  const pen = Math.max(0, Number(config?.wicketPenalty) || 0);
  return [
    { outcome: 'Dot', team: '0', batter: '0' },
    { outcome: '1', team: `+${1 * mult}`, batter: '+1' },
    { outcome: '2', team: `+${2 * mult}`, batter: '+2' },
    { outcome: '4', team: `+${4 * mult}`, batter: '+4' },
    { outcome: '6', team: `+${6 * mult}`, batter: '+6' },
    { outcome: 'Wicket', team: pen > 0 ? `−${pen}` : '0', batter: '0' }
  ];
}

/**
 * Generates concise toast message for a power ball event in the live scorer.
 */
function formatPowerBallToastMessage({ isPowerBall, batterRuns = 0, bonusRuns = 0, penaltyRuns = 0, isWicket = false }) {
  if (!isPowerBall) return null;
  const teamBat = batterRuns + bonusRuns;
  const runLabel =
    batterRuns === 6 ? 'Six' :
    batterRuns === 4 ? 'Four' :
    batterRuns === 1 ? 'Single' :
    batterRuns === 0 ? 'Dot' : `${batterRuns} runs`;

  if (isWicket && penaltyRuns > 0 && batterRuns > 0) {
    return `${runLabel} + Wicket • Team +${teamBat} −${penaltyRuns}, batter +${batterRuns}`;
  }
  if (isWicket && penaltyRuns > 0) {
    return `Wicket • Team −${penaltyRuns}`;
  }
  if (batterRuns > 0) {
    return `${runLabel} • Team +${teamBat}, batter +${batterRuns}`;
  }
  return 'Power ball • Dot (0)';
}

module.exports = {
  POWER_BALL_VERSION,
  DEFAULT_POWER_BALL_CONFIG,
  normalizePowerBallConfig,
  validatePowerBallConfig,
  extractPowerBallConfig,
  getPowerBallInfo,
  calculatePowerBallBallOutcome,
  applyTeamScoreWithFloor,
  recomputeInningsFromBalls,
  formatPowerBallSummary,
  getPowerBallExampleRows,
  formatPowerBallToastMessage
};
