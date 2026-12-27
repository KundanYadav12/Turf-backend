const db = require('../config/database');
const crypto = require('crypto');
const { getSportConfig } = require('./sportsRegistry');
const { broadcastTournamentMatchUpdate, getIO } = require('./socketService');

/**
 * Tournament Engine Service
 * Reusable, multi-sport tournament management supporting:
 * - Single Round-Robin, Double Round-Robin
 * - Single Elimination Knockout with automatic seeding, byes, and next-round progression
 * - Double Elimination and Group Stage + Knockout Playoffs
 * - Conflict detection (team and court double-booking prevention)
 * - Sport-specific standings recalculation and auto-advancement
 */

/**
 * Helper to fetch tournament entity by UUID or integer ID.
 */
async function getTournamentEntity(tournamentId) {
  const intId = /^\d+$/.test(String(tournamentId).trim()) ? parseInt(tournamentId, 10) : -1;
  const rows = await db.query(
    `SELECT t.*, s.slug as sport_slug, s.name as sport_name, v.owner_id as venue_owner_id
     FROM tournaments t
     JOIN sports s ON t.sport_id = s.id
     LEFT JOIN venues v ON t.venue_id = v.id
     WHERE t.uuid = ? OR t.id = ?`,
    [String(tournamentId), intId]
  );
  return rows && rows.length > 0 ? rows[0] : null;
}

let frozenColumnsChecked = false;
async function ensureFrozenColumns() {
  if (frozenColumnsChecked) return;
  try {
    const tCols = await db.query("SHOW COLUMNS FROM tournaments LIKE 'is_standings_frozen'");
    if (!tCols || tCols.length === 0) {
      await db.query("ALTER TABLE tournaments ADD COLUMN is_standings_frozen TINYINT(1) NOT NULL DEFAULT 0 AFTER status");
    }
  } catch (e) {
    // ignore
  }
  try {
    const pCols = await db.query("SHOW COLUMNS FROM points_table LIKE 'is_frozen'");
    if (!pCols || pCols.length === 0) {
      await db.query("ALTER TABLE points_table ADD COLUMN is_frozen TINYINT(1) NOT NULL DEFAULT 0 AFTER point_difference");
    }
  } catch (e) {
    // ignore
  }
  frozenColumnsChecked = true;
}

/**
 * Validates scheduling conflicts for teams and courts.
 */
async function checkSchedulingConflicts({
  teamAId,
  teamBId,
  matchDate,
  startTime,
  endTime,
  courtId,
  excludeMatchId = null
}) {
  if (!matchDate || !startTime || !endTime) return { hasConflict: false };

  // 1. Check if Court is already booked for another match at overlapping time
  if (courtId) {
    const courtConflicts = await db.query(
      `SELECT tm.id, tm.match_number, tm.start_time, tm.end_time
       FROM tournament_matches tm
       WHERE tm.court_id = ? 
         AND tm.match_date = ? 
         AND tm.status NOT IN ('CANCELLED', 'ABANDONED')
         AND (? < tm.end_time AND ? > tm.start_time)
         AND (? IS NULL OR tm.id != ?)`,
      [courtId, matchDate, startTime, endTime, excludeMatchId, excludeMatchId]
    );

    if (courtConflicts && courtConflicts.length > 0) {
      return {
        hasConflict: true,
        type: 'COURT_OVERLAP',
        message: `Court is already assigned to Match #${courtConflicts[0].match_number} during this time (${courtConflicts[0].start_time} - ${courtConflicts[0].end_time}).`
      };
    }
  }

  // 2. Check if Team A or Team B is scheduled in an overlapping match
  const teamConflicts = await db.query(
    `SELECT tm.id, tm.match_number, tm.team_a_id, tm.team_b_id, tm.start_time, tm.end_time
     FROM tournament_matches tm
     WHERE (tm.team_a_id IN (?, ?) OR tm.team_b_id IN (?, ?))
       AND tm.match_date = ?
       AND tm.status NOT IN ('CANCELLED', 'ABANDONED')
       AND (? < tm.end_time AND ? > tm.start_time)
       AND (? IS NULL OR tm.id != ?)`,
    [teamAId, teamBId, teamAId, teamBId, matchDate, startTime, endTime, excludeMatchId, excludeMatchId]
  );

  if (teamConflicts && teamConflicts.length > 0) {
    return {
      hasConflict: true,
      type: 'TEAM_OVERLAP',
      message: `A participating team is already scheduled to play Match #${teamConflicts[0].match_number} at overlapping time (${teamConflicts[0].start_time} - ${teamConflicts[0].end_time}).`
    };
  }

  return { hasConflict: false };
}

/**
 * Standard Berger / Polygon Round-Robin pairings generator.
 * Generates N-1 rounds for N teams (or N rounds if odd number of teams with byes).
 */
function generateRoundRobinPairings(teamIds) {
  const teams = [...teamIds];
  const hasBye = teams.length % 2 !== 0;
  if (hasBye) {
    teams.push(null); // null represents a bye
  }

  const numTeams = teams.length;
  const numRounds = numTeams - 1;
  const half = numTeams / 2;
  const rounds = [];

  for (let round = 0; round < numRounds; round++) {
    const roundPairings = [];
    for (let i = 0; i < half; i++) {
      const teamA = teams[i];
      const teamB = teams[numTeams - 1 - i];

      if (teamA !== null && teamB !== null) {
        // Alternate home and away
        if (round % 2 === 1) {
          roundPairings.push({ teamAId: teamB, teamBId: teamA, roundNumber: round + 1 });
        } else {
          roundPairings.push({ teamAId: teamA, teamBId: teamB, roundNumber: round + 1 });
        }
      }
    }
    rounds.push(roundPairings);

    // Rotate teams keeping the first element fixed
    const fixed = teams[0];
    const rest = teams.slice(1);
    const last = rest.pop();
    rest.unshift(last);
    teams.splice(0, teams.length, fixed, ...rest);
  }

  return rounds;
}

/**
 * Knockout Bracket generation with Seeding and Power-of-2 Byes.
 */
function generateKnockoutBrackets(teams) {
  // Sort by seed if available
  const sortedTeams = [...teams].sort((a, b) => (a.seed_number || 999) - (b.seed_number || 999));
  const teamCount = sortedTeams.length;

  if (teamCount < 2) {
    throw new Error('At least 2 teams are required to generate a knockout bracket.');
  }

  // Next power of 2
  let bracketSize = 2;
  while (bracketSize < teamCount) {
    bracketSize *= 2;
  }

  const totalRounds = Math.log2(bracketSize);
  const byesCount = bracketSize - teamCount;

  // Standard tournament seeding bracket distribution (1 vs 16, 2 vs 15, etc.)
  let seeds = [1, 2];
  while (seeds.length < bracketSize) {
    const nextSeeds = [];
    const currentSize = seeds.length * 2;
    for (const s of seeds) {
      nextSeeds.push(s);
      nextSeeds.push(currentSize + 1 - s);
    }
    seeds = nextSeeds;
  }

  // Map seed numbers to actual teams or BYE
  const seededTeams = seeds.map(seedNum => {
    if (seedNum <= teamCount) {
      return sortedTeams[seedNum - 1];
    }
    return null; // BYE
  });

  const round1Matches = [];
  const roundNames = getKnockoutRoundNames(totalRounds);

  for (let i = 0; i < seededTeams.length; i += 2) {
    const teamA = seededTeams[i];
    const teamB = seededTeams[i + 1];

    round1Matches.push({
      roundNumber: 1,
      roundName: roundNames[0],
      teamAId: teamA ? teamA.team_id : null,
      teamBId: teamB ? teamB.team_id : null,
      isBye: !teamA || !teamB
    });
  }

  return {
    bracketSize,
    totalRounds,
    byesCount,
    roundNames,
    round1Matches
  };
}

function getKnockoutRoundNames(totalRounds) {
  const names = [];
  for (let r = 1; r <= totalRounds; r++) {
    const remainingMatches = Math.pow(2, totalRounds - r);
    if (remainingMatches === 1) names.push('FINAL');
    else if (remainingMatches === 2) names.push('SEMI_FINAL');
    else if (remainingMatches === 4) names.push('QUARTER_FINAL');
    else if (remainingMatches === 8) names.push('ROUND_OF_16');
    else if (remainingMatches === 16) names.push('ROUND_OF_32');
    else names.push(`ROUND_${r}`);
  }
  return names;
}

/**
 * Main Fixture Generator supporting all tournament formats.
 */
async function generateFixtures(tournamentId, options = {}, user) {
  const tournament = await getTournamentEntity(tournamentId);
  if (!tournament) {
    throw { statusCode: 404, message: 'Tournament not found.' };
  }

  // Authorization check: Only ADMIN or the tournament creator/venue owner
  if (user.role !== 'ADMIN' && tournament.created_by !== user.id) {
    throw { statusCode: 403, message: 'You are not authorized to manage fixtures for this tournament.' };
  }

  // Check if live or completed matches already exist
  const existingMatches = await db.query(
    `SELECT id, status FROM tournament_matches 
     WHERE tournament_id = ? AND status IN ('LIVE', 'COMPLETED', 'PAUSED')`,
    [tournament.id]
  );
  if (existingMatches && existingMatches.length > 0 && !options.forceRegenerate) {
    throw {
      statusCode: 400,
      message: 'Cannot regenerate fixtures: tournament already has live or completed matches with scores. Reset completed matches before regenerating.'
    };
  }

  // Delete previously generated SCHEDULED / READY matches
  await db.query(
    `DELETE FROM tournament_matches 
     WHERE tournament_id = ? AND status IN ('SCHEDULED', 'READY')`,
    [tournament.id]
  );

  // Fetch registered teams
  const teams = await db.query(
    `SELECT tt.team_id, tt.group_name, tt.seed_number, tm.name, tm.uuid as public_id
     FROM tournament_teams tt
     JOIN teams tm ON tt.team_id = tm.id
     WHERE tt.tournament_id = ? AND tt.registration_status = 'APPROVED'
     ORDER BY tt.group_name ASC, tt.seed_number ASC, tm.name ASC`,
    [tournament.id]
  );

  if (!teams || teams.length < 2) {
    throw { statusCode: 400, message: 'Tournament must have at least 2 approved teams to generate fixtures.' };
  }

  // Get available venue courts
  const venueId = tournament.venue_id;
  let courts = [];
  if (venueId) {
    try {
      courts = await db.query(
        `SELECT id, name FROM courts WHERE venue_id = ? AND (status = 'ACTIVE' OR status IS NULL) ORDER BY id ASC`,
        [venueId]
      );
    } catch (courtErr) {
      courts = await db.query(
        `SELECT id, name FROM courts WHERE venue_id = ? ORDER BY id ASC`,
        [venueId]
      );
    }
  }
  if (!courts || courts.length === 0) {
    courts = [{ id: null, name: 'Main Court' }];
  }

  const format = (tournament.tournament_format || tournament.format || 'ROUND_ROBIN').toUpperCase();
  const generatedMatches = [];
  let matchNumberSeq = 1;

  const startDate = new Date(tournament.start_date || Date.now());
  const matchDurationMinutes = options.matchDurationMinutes || 60;
  const bufferMinutes = options.bufferMinutes || 15;
  const dailyStartTime = options.dailyStartTime || '09:00:00';
  const matchesPerDay = options.matchesPerDay || 8;

  let currentDayOffset = 0;
  let currentMatchInDay = 0;

  function getNextSlot() {
    const matchDate = new Date(startDate.getTime() + currentDayOffset * 86400000).toISOString().slice(0, 10);
    const [startHour, startMin] = dailyStartTime.split(':').map(Number);
    const totalMinutes = startHour * 60 + startMin + currentMatchInDay * (matchDurationMinutes + bufferMinutes);

    const sH = String(Math.floor(totalMinutes / 60) % 24).padStart(2, '0');
    const sM = String(totalMinutes % 60).padStart(2, '0');
    const endMinutes = totalMinutes + matchDurationMinutes;
    const eH = String(Math.floor(endMinutes / 60) % 24).padStart(2, '0');
    const eM = String(endMinutes % 60).padStart(2, '0');

    const court = courts[currentMatchInDay % courts.length];

    currentMatchInDay++;
    if (currentMatchInDay >= matchesPerDay) {
      currentMatchInDay = 0;
      currentDayOffset++;
    }

    return {
      matchDate,
      startTime: `${sH}:${sM}:00`,
      endTime: `${eH}:${eM}:00`,
      courtId: court.id,
      courtName: court.name
    };
  }

  // ── FORMAT 1: ROUND ROBIN & DOUBLE ROUND ROBIN ──
  if (format === 'ROUND_ROBIN' || format === 'LEAGUE' || format === 'DOUBLE_ROUND_ROBIN') {
    // Group teams by group_name
    const groups = {};
    for (const t of teams) {
      const gName = t.group_name || 'Group 1';
      if (!groups[gName]) groups[gName] = [];
      groups[gName].push(t.team_id);
    }

    for (const [groupName, groupTeamIds] of Object.entries(groups)) {
      if (groupTeamIds.length < 2) continue;

      const roundPairings = generateRoundRobinPairings(groupTeamIds);
      // If double round-robin, duplicate rounds with home/away inverted
      const allRounds = format === 'DOUBLE_ROUND_ROBIN'
        ? [...roundPairings, ...roundPairings.map(r => r.map(p => ({ teamAId: p.teamBId, teamBId: p.teamAId, roundNumber: p.roundNumber + roundPairings.length })))]
        : roundPairings;

      for (let rIdx = 0; rIdx < allRounds.length; rIdx++) {
        const pairings = allRounds[rIdx];
        for (const pair of pairings) {
          const slot = getNextSlot();
          const matchUuid = crypto.randomUUID();

          generatedMatches.push({
            uuid: matchUuid,
            tournamentId: tournament.id,
            matchNumber: matchNumberSeq++,
            teamAId: pair.teamAId,
            teamBId: pair.teamBId,
            venueId,
            courtId: slot.courtId,
            courtName: slot.courtName,
            matchDate: slot.matchDate,
            startTime: slot.startTime,
            endTime: slot.endTime,
            status: 'SCHEDULED',
            groupName,
            stage: 'GROUP',
            roundNumber: pair.roundNumber
          });
        }
      }
    }
  }

  // ── FORMAT 2: SINGLE ELIMINATION KNOCKOUT ──
  else if (format === 'KNOCKOUT' || format === 'SINGLE_ELIMINATION') {
    const bracket = generateKnockoutBrackets(teams);

    // Insert Round 1 matches
    for (const matchDef of bracket.round1Matches) {
      const slot = getNextSlot();
      const matchUuid = crypto.randomUUID();

      // If bye, auto-complete
      const isBye = matchDef.isBye;
      const winnerId = isBye ? (matchDef.teamAId || matchDef.teamBId) : null;
      const status = isBye ? 'COMPLETED' : 'SCHEDULED';
      const resultSummary = isBye ? 'Advanced via Bye' : null;

      generatedMatches.push({
        uuid: matchUuid,
        tournamentId: tournament.id,
        matchNumber: matchNumberSeq++,
        teamAId: matchDef.teamAId,
        teamBId: matchDef.teamBId,
        venueId,
        courtId: slot.courtId,
        courtName: slot.courtName,
        matchDate: slot.matchDate,
        startTime: slot.startTime,
        endTime: slot.endTime,
        status,
        winnerTeamId: winnerId,
        resultSummary,
        groupName: null,
        stage: matchDef.roundName,
        roundNumber: 1
      });
    }

    // Pre-create placeholder matches for subsequent rounds
    for (let r = 2; r <= bracket.totalRounds; r++) {
      const matchesInRound = Math.pow(2, bracket.totalRounds - r);
      const stageName = bracket.roundNames[r - 1];

      for (let m = 0; m < matchesInRound; m++) {
        const slot = getNextSlot();
        const matchUuid = crypto.randomUUID();

        generatedMatches.push({
          uuid: matchUuid,
          tournamentId: tournament.id,
          matchNumber: matchNumberSeq++,
          teamAId: null,
          teamBId: null,
          venueId,
          courtId: slot.courtId,
          courtName: slot.courtName,
          matchDate: slot.matchDate,
          startTime: slot.startTime,
          endTime: slot.endTime,
          status: 'SCHEDULED',
          groupName: null,
          stage: stageName,
          roundNumber: r
        });
      }
    }

    // Optional 3rd Place Playoff
    if (tournament.third_place_playoff) {
      const slot = getNextSlot();
      generatedMatches.push({
        uuid: crypto.randomUUID(),
        tournamentId: tournament.id,
        matchNumber: matchNumberSeq++,
        teamAId: null,
        teamBId: null,
        venueId,
        courtId: slot.courtId,
        courtName: slot.courtName,
        matchDate: slot.matchDate,
        startTime: slot.startTime,
        endTime: slot.endTime,
        status: 'SCHEDULED',
        groupName: null,
        stage: 'THIRD_PLACE',
        roundNumber: bracket.totalRounds
      });
    }
  }

  // ── FORMAT 3: GROUP STAGE FOLLOWED BY KNOCKOUT PLAYOFFS ──
  else if (format === 'GROUP_KNOCKOUT' || format === 'LEAGUE_KNOCKOUT') {
    // 1. Group Stage Fixtures
    const groups = {};
    for (const t of teams) {
      const gName = t.group_name || 'Group 1';
      if (!groups[gName]) groups[gName] = [];
      groups[gName].push(t.team_id);
    }

    for (const [groupName, groupTeamIds] of Object.entries(groups)) {
      if (groupTeamIds.length < 2) continue;
      const roundPairings = generateRoundRobinPairings(groupTeamIds);

      for (const pairings of roundPairings) {
        for (const pair of pairings) {
          const slot = getNextSlot();
          generatedMatches.push({
            uuid: crypto.randomUUID(),
            tournamentId: tournament.id,
            matchNumber: matchNumberSeq++,
            teamAId: pair.teamAId,
            teamBId: pair.teamBId,
            venueId,
            courtId: slot.courtId,
            courtName: slot.courtName,
            matchDate: slot.matchDate,
            startTime: slot.startTime,
            endTime: slot.endTime,
            status: 'SCHEDULED',
            groupName,
            stage: 'GROUP',
            roundNumber: pair.roundNumber
          });
        }
      }
    }

    // 2. Placeholder Playoff Matches (e.g. Semis & Final)
    const playoffSlots = 4; // Typically top 2 from Group 1 & Group 2
    const semiSlot1 = getNextSlot();
    const semiSlot2 = getNextSlot();
    const finalSlot = getNextSlot();

    generatedMatches.push({
      uuid: crypto.randomUUID(),
      tournamentId: tournament.id,
      matchNumber: matchNumberSeq++,
      teamAId: null,
      teamBId: null,
      venueId,
      courtId: semiSlot1.courtId,
      courtName: semiSlot1.courtName,
      matchDate: semiSlot1.matchDate,
      startTime: semiSlot1.startTime,
      endTime: semiSlot1.endTime,
      status: 'SCHEDULED',
      groupName: null,
      stage: 'SEMI_FINAL',
      roundNumber: 2
    });

    generatedMatches.push({
      uuid: crypto.randomUUID(),
      tournamentId: tournament.id,
      matchNumber: matchNumberSeq++,
      teamAId: null,
      teamBId: null,
      venueId,
      courtId: semiSlot2.courtId,
      courtName: semiSlot2.courtName,
      matchDate: semiSlot2.matchDate,
      startTime: semiSlot2.startTime,
      endTime: semiSlot2.endTime,
      status: 'SCHEDULED',
      groupName: null,
      stage: 'SEMI_FINAL',
      roundNumber: 2
    });

    generatedMatches.push({
      uuid: crypto.randomUUID(),
      tournamentId: tournament.id,
      matchNumber: matchNumberSeq++,
      teamAId: null,
      teamBId: null,
      venueId,
      courtId: finalSlot.courtId,
      courtName: finalSlot.courtName,
      matchDate: finalSlot.matchDate,
      startTime: finalSlot.startTime,
      endTime: finalSlot.endTime,
      status: 'SCHEDULED',
      groupName: null,
      stage: 'FINAL',
      roundNumber: 3
    });
  }

  // Batch insert all generated matches into tournament_matches
  for (const m of generatedMatches) {
    await db.query(
      `INSERT INTO tournament_matches (
        uuid, tournament_id, match_number, team_a_id, team_b_id, venue_id,
        court_id, court_name, match_date, start_time, end_time, status,
        winner_team_id, result_summary, group_name, stage, round_number,
        live_score_summary
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Yet to Start')`,
      [
        m.uuid, m.tournamentId, m.matchNumber, m.teamAId, m.teamBId, m.venueId,
        m.courtId, m.courtName, m.matchDate, m.startTime, m.endTime, m.status,
        m.winnerTeamId || null, m.resultSummary || null, m.groupName, m.stage, m.roundNumber
      ]
    );
  }

  // Initialize empty points_table entries for all registered teams
  await initializePointsTable(tournament.id, teams);

  return {
    success: true,
    message: `Generated ${generatedMatches.length} fixtures successfully for ${format} format.`,
    matchesCount: generatedMatches.length,
    format
  };
}

/**
 * Initializes points_table rows for all registered teams in a tournament.
 */
async function initializePointsTable(tournamentId, teams) {
  for (const t of teams) {
    const existing = await db.query(
      `SELECT id FROM points_table WHERE tournament_id = ? AND team_id = ?`,
      [tournamentId, t.team_id]
    );
    if (!existing || existing.length === 0) {
      await db.query(
        `INSERT INTO points_table (
          tournament_id, team_id, matches_played, won, lost, tied, drawn,
          no_result, points, net_run_rate, group_name, points_scored,
          points_conceded, point_difference, goals_for, goals_against,
          goal_difference, sets_won, sets_lost
        ) VALUES (?, ?, 0, 0, 0, 0, 0, 0, 0, 0.000, ?, 0, 0, 0, 0, 0, 0, 0, 0)`,
        [tournamentId, t.team_id, t.group_name || 'Group 1']
      );
    }
  }
}

/**
 * Converts cricket overs notation (e.g. 17.1, 19.5, 20.0) into decimal overs.
 * In cricket notation, the fractional part represents legal balls (balls / 6).
 */
function oversToDecimal(overs) {
  if (overs === null || overs === undefined) return 0;
  const str = String(overs).trim();
  if (!str) return 0;
  const parts = str.split('.');
  const wholeOvers = parseInt(parts[0], 10) || 0;
  const balls = parts.length > 1 ? parseInt(parts[1], 10) || 0 : 0;
  return wholeOvers + (balls / 6);
}

/**
 * Converts decimal overs back into cricket overs notation (e.g. 15.333 -> '15.2', 18.0 -> '18').
 */
function decimalToOvers(dec) {
  const num = Number(dec) || 0;
  if (num <= 0) return '0';
  const totalBalls = Math.round(num * 6);
  const wholeOvers = Math.floor(totalBalls / 6);
  const remBalls = totalBalls % 6;
  return remBalls > 0 ? `${wholeOvers}.${remBalls}` : `${wholeOvers}`;
}

// In-memory sequential queue per tournament to prevent race conditions during concurrent recalculations
const recalculationQueues = new Map();

/**
 * Authoritative Standings Recalculation Engine
 * Calculates sport-specific points, GD, NRR, game/point differentials, rankings,
 * and permanently preserves/freezes standings after tournament conclusion.
 * Thread-safe with per-tournament queuing.
 */
async function recalculateStandings(tournamentId, options = {}) {
  const normTournId = String(tournamentId);
  if (!normTournId) return;

  if (!recalculationQueues.has(normTournId)) {
    recalculationQueues.set(normTournId, Promise.resolve());
  }

  const currentChain = recalculationQueues.get(normTournId);
  const nextChain = currentChain.then(async () => {
    try {
      await _executeRecalculateStandings(tournamentId, options);
    } catch (err) {
      console.error(`❌ [recalculateStandings] Error for tournament #${normTournId}:`, err);
    }
  }).finally(() => {
    if (recalculationQueues.get(normTournId) === nextChain) {
      recalculationQueues.delete(normTournId);
    }
  });

  recalculationQueues.set(normTournId, nextChain);
  return nextChain;
}

async function _executeRecalculateStandings(tournamentId, options = {}) {
  await ensureFrozenColumns();
  const tournament = await getTournamentEntity(tournamentId);
  if (!tournament) return;

  const { force = false } = options;

  // 0. Standings Freeze check: If tournament is officially COMPLETED and frozen,
  // do not overwrite unless force is explicitly requested.
  // Ongoing tournaments should always keep recalculating standings freely!
  if (!force && tournament.status === 'COMPLETED' && tournament.is_standings_frozen) {
    console.log(`ℹ️ [recalculateStandings] Tournament #${tournament.id} is COMPLETED and standings are frozen. Skipping destructive recalculation.`);
    return;
  }

  const sportSlug = tournament.sport_slug || 'cricket';
  const sportConfig = getSportConfig(sportSlug);
  const winPts = sportConfig.standingsFormula?.winPoints ?? (sportSlug === 'football' ? 3 : 2);
  const drawPts = sportConfig.standingsFormula?.drawPoints ?? (sportConfig.standingsFormula?.tiePoints ?? 1);
  const lossPts = sportConfig.standingsFormula?.lossPoints ?? 0;

  // 1. Fetch all registered teams from tournament_teams
  const registeredTeams = await db.query(
    `SELECT tt.team_id, tm.name as team_name, tm.uuid as team_uuid, tm.logo_url as team_logo,
            COALESCE(tt.group_name, 'Group 1') as group_name
     FROM tournament_teams tt
     JOIN teams tm ON tt.team_id = tm.id
     WHERE tt.tournament_id = ? AND (tt.registration_status = 'APPROVED' OR tt.registration_status IS NULL)`,
    [tournament.id]
  );

  // 1b. Fetch all teams appearing in fixtures for this tournament (to prevent dropping teams like Borivali Blasters)
  const fixtureTeams = await db.query(
    `SELECT DISTINCT tm.id as team_id, tm.name as team_name, tm.uuid as team_uuid, tm.logo_url as team_logo,
            COALESCE(m.group_name, 'Group 1') as group_name
     FROM tournament_matches m
     JOIN teams tm ON (m.team_a_id = tm.id OR m.team_b_id = tm.id)
     WHERE m.tournament_id = ?`,
    [tournament.id]
  );

  // Helper to normalize strings for robust name matching
  const norm = (s) => String(s || '').trim().toLowerCase();

  const statsMap = {};
  const teamIdToCanonicalId = {};
  const teamNameToCanonicalId = {};

  // Step A: Register all approved tournament_teams as canonical teams
  for (const t of registeredTeams) {
    const cId = t.team_id;
    teamIdToCanonicalId[cId] = cId;
    if (t.team_name) {
      teamNameToCanonicalId[norm(t.team_name)] = cId;
    }
    statsMap[cId] = {
      teamId: cId,
      teamUuid: t.team_uuid,
      teamName: t.team_name,
      teamLogo: t.team_logo,
      groupName: t.group_name || 'Group 1',
      played: 0,
      won: 0,
      lost: 0,
      drawn: 0,
      tied: 0,
      noResult: 0,
      points: 0,
      gf: 0,
      ga: 0,
      gd: 0,
      pf: 0,
      pa: 0,
      pdiff: 0,
      setsWon: 0,
      setsLost: 0,
      runsScored: 0,
      oversFaced: 0,
      runsConceded: 0,
      oversBowled: 0,
      nrr: 0.000
    };
  }

  // Step B: Resolve fixture teams (handle alias IDs e.g. A4 #21 -> #78, and auto-include unlisted teams e.g. Borivali Blasters #6)
  for (const ft of fixtureTeams) {
    const fId = ft.team_id;
    const fNormName = norm(ft.team_name);

    if (teamIdToCanonicalId[fId]) {
      continue;
    }

    // Match by name to registered team if an alternate team ID was used in fixtures
    if (fNormName && teamNameToCanonicalId[fNormName]) {
      const canonicalId = teamNameToCanonicalId[fNormName];
      teamIdToCanonicalId[fId] = canonicalId;
      console.log(`🔗 [recalculateStandings] Aliasing fixture team #${fId} ("${ft.team_name}") to registered team #${canonicalId}.`);
      continue;
    }

    // Fixture team not in tournament_teams: auto-include in standings and tournament_teams
    const cId = fId;
    teamIdToCanonicalId[cId] = cId;
    if (fNormName) {
      teamNameToCanonicalId[fNormName] = cId;
    }
    const assignedGroup = ft.group_name || 'Group 1';
    statsMap[cId] = {
      teamId: cId,
      teamUuid: ft.team_uuid,
      teamName: ft.team_name,
      teamLogo: ft.team_logo,
      groupName: assignedGroup,
      played: 0,
      won: 0,
      lost: 0,
      drawn: 0,
      tied: 0,
      noResult: 0,
      points: 0,
      gf: 0,
      ga: 0,
      gd: 0,
      pf: 0,
      pa: 0,
      pdiff: 0,
      setsWon: 0,
      setsLost: 0,
      runsScored: 0,
      oversFaced: 0,
      runsConceded: 0,
      oversBowled: 0,
      nrr: 0.000
    };
    console.log(`➕ [recalculateStandings] Auto-including fixture team #${cId} ("${ft.team_name}") in ${assignedGroup} standings.`);

    try {
      await db.query(
        `INSERT IGNORE INTO tournament_teams (tournament_id, team_id, registration_status, group_name)
         VALUES (?, ?, 'APPROVED', ?)`,
        [tournament.id, cId, assignedGroup]
      );
    } catch (regErr) {
      console.error(`⚠️ [recalculateStandings] Could not auto-insert tournament_teams row for #${cId}:`, regErr.message);
    }
  }

  // 2. Fetch all completed group/league matches (case-insensitive & tolerant of stored values)
  const matches = await db.query(
    `SELECT tm.*, 
            COALESCE(tm.team_a_score, 0) as score_a,
            COALESCE(tm.team_b_score, 0) as score_b
     FROM tournament_matches tm
     WHERE tm.tournament_id = ? 
       AND UPPER(TRIM(tm.status)) = 'COMPLETED'
       AND UPPER(TRIM(tm.status)) NOT IN ('LIVE', 'SCHEDULED', 'READY', 'PAUSED', 'INNINGS_BREAK', 'CANCELLED', 'ABANDONED')
       AND (tm.counts_in_standings = 1 OR tm.counts_in_standings IS NULL)
       AND (
         tm.group_name IS NOT NULL
         OR UPPER(TRIM(COALESCE(tm.stage, 'GROUP'))) LIKE 'GROUP%'
         OR UPPER(TRIM(COALESCE(tm.stage, 'GROUP'))) IN ('GROUP', 'LEAGUE', 'ROUND_ROBIN', 'REGULAR')
         OR UPPER(TRIM(COALESCE(tm.category, 'LEAGUE'))) IN ('LEAGUE', 'GROUP', 'ROUND_ROBIN', 'DOUBLES', 'SINGLES', 'MATCH', 'PICKLEBALL')
         OR tm.stage IS NULL
       )
       AND UPPER(TRIM(COALESCE(tm.stage, ''))) NOT IN ('KNOCKOUT', 'PLAYOFF', 'ROUND_OF_16', 'QUARTER_FINAL', 'SEMI_FINAL', 'THIRD_PLACE', 'FINAL')
       AND UPPER(TRIM(COALESCE(tm.category, ''))) NOT IN ('KNOCKOUT', 'PLAYOFF', 'ROUND_OF_16', 'QUARTER_FINAL', 'SEMI_FINAL', 'THIRD_PLACE', 'FINAL')`,
    [tournament.id]
  );

  // 2b. ANTI-ZEROING SAFETY GUARD:
  // If no completed matches were found, but points_table already contains non-zero match records,
  // do NOT wipe valid historical standings with all zeros!
  if (matches.length === 0 && !force) {
    const existingPts = await db.query(
      `SELECT SUM(matches_played) as total_played, SUM(points) as total_points 
       FROM points_table WHERE tournament_id = ?`,
      [tournament.id]
    );
    const existingPlayed = Number(existingPts[0]?.total_played || 0);
    if (existingPlayed > 0) {
      console.warn(`⚠️ [recalculateStandings] Refusing to zero out non-zero standings table for tournament #${tournament.id} when 0 completed matches returned.`);
      return;
    }
  }

  // Fetch cricket innings for completed matches if sport is cricket
  const cricketInningsMap = {};
  if (sportSlug === 'cricket') {
    const inningsRows = await db.query(
      `SELECT ci.*, cm.total_overs as match_quota_overs
       FROM cricket_innings ci
       JOIN tournament_matches tm ON ci.match_id = tm.id
       LEFT JOIN cricket_matches cm ON cm.match_id = tm.id
       WHERE tm.tournament_id = ? AND UPPER(TRIM(tm.status)) = 'COMPLETED'
       ORDER BY ci.match_id ASC, ci.innings_number ASC`,
      [tournament.id]
    );
    for (const inn of inningsRows) {
      if (!cricketInningsMap[inn.match_id]) cricketInningsMap[inn.match_id] = [];
      cricketInningsMap[inn.match_id].push(inn);
    }
  }

  // Aggregate results from matches
  for (const m of matches) {
    const canonicalAId = teamIdToCanonicalId[m.team_a_id] || m.team_a_id;
    const canonicalBId = teamIdToCanonicalId[m.team_b_id] || m.team_b_id;

    if (canonicalAId === canonicalBId) {
      console.warn(`⚠️ [recalculateStandings] Match #${m.id} has identical canonical team IDs (${canonicalAId}), skipping duplicate self-play.`);
      continue;
    }

    const tA = statsMap[canonicalAId];
    const tB = statsMap[canonicalBId];
    if (!tA || !tB) {
      console.warn(`⚠️ [recalculateStandings] Match #${m.id} references unresolvable team IDs (Team A: ${m.team_a_id}, Team B: ${m.team_b_id})`);
      continue;
    }

    tA.played++;
    tB.played++;

    const scoreA = Number(m.score_a) || 0;
    const scoreB = Number(m.score_b) || 0;

    // Goals / Points For and Against
    tA.gf += scoreA;
    tA.ga += scoreB;
    tB.gf += scoreB;
    tB.ga += scoreA;

    tA.pf += scoreA;
    tA.pa += scoreB;
    tB.pf += scoreB;
    tB.pa += scoreA;

    // For racket sports (Badminton, Tennis, Table Tennis, Pickleball), parse individual game scores if available
    if (['badminton', 'tennis', 'table_tennis', 'pickleball'].includes(sportSlug) && m.sport_state) {
      try {
        const state = typeof m.sport_state === 'string' ? JSON.parse(m.sport_state) : m.sport_state;
        if (state && Array.isArray(state.gameScores)) {
          let rallyA = 0;
          let rallyB = 0;
          let setsA = 0;
          let setsB = 0;
          for (const g of state.gameScores) {
            if (g && (g.teamA > 0 || g.teamB > 0 || g.winner)) {
              rallyA += (Number(g.teamA) || 0);
              rallyB += (Number(g.teamB) || 0);
              if (g.winner === 'A') setsA++;
              else if (g.winner === 'B') setsB++;
            }
          }
          if (rallyA > 0 || rallyB > 0) {
            // Adjust points scored/conceded with actual rally points
            tA.pf = (tA.pf - scoreA) + rallyA;
            tA.pa = (tA.pa - scoreB) + rallyB;
            tB.pf = (tB.pf - scoreB) + rallyB;
            tB.pa = (tB.pa - scoreA) + rallyA;
            tA.setsWon += (setsA || scoreA);
            tA.setsLost += (setsB || scoreB);
            tB.setsWon += (setsB || scoreB);
            tB.setsLost += (setsA || scoreA);
          } else {
            tA.setsWon += scoreA;
            tA.setsLost += scoreB;
            tB.setsWon += scoreB;
            tB.setsLost += scoreA;
          }
        } else {
          tA.setsWon += scoreA;
          tA.setsLost += scoreB;
          tB.setsWon += scoreB;
          tB.setsLost += scoreA;
        }
      } catch (e) {
        tA.setsWon += scoreA;
        tA.setsLost += scoreB;
        tB.setsWon += scoreB;
        tB.setsLost += scoreA;
      }
    }

    // Cricket Innings data for Net Run Rate
    if (sportSlug === 'cricket') {
      const innings = cricketInningsMap[m.id];
      if (innings && innings.length > 0) {
        for (const inn of innings) {
          const tBat = statsMap[inn.batting_team_id];
          const tBowl = statsMap[inn.bowling_team_id];
          const matchQuota = inn.match_quota_overs || 20;
          const isAllOut = Number(inn.total_wickets) >= 10;
          const decOvers = oversToDecimal(inn.total_overs_bowled);
          const effectiveOvers = isAllOut ? matchQuota : decOvers;

          if (tBat) {
            tBat.runsScored += Number(inn.total_runs) || 0;
            tBat.oversFaced += effectiveOvers;
          }
          if (tBowl) {
            tBowl.runsConceded += Number(inn.total_runs) || 0;
            tBowl.oversBowled += effectiveOvers;
          }
        }
      } else if (m.sport_state) {
        try {
          const state = typeof m.sport_state === 'string' ? JSON.parse(m.sport_state) : m.sport_state;
          if (state.innings1 && state.innings2) {
            const processInnings = (innObj, defaultBatId, defaultBowlId) => {
              const batId = innObj.battingTeamId || defaultBatId;
              const bowlId = innObj.bowlingTeamId || defaultBowlId;
              const tBat = statsMap[batId];
              const tBowl = statsMap[bowlId];
              const matchQuota = state.totalOvers || 20;
              const isAllOut = Number(innObj.wickets) >= 10;
              const decOvers = oversToDecimal(innObj.overs);
              const effectiveOvers = isAllOut ? matchQuota : decOvers;
              if (tBat) {
                tBat.runsScored += Number(innObj.runs || innObj.totalRuns) || 0;
                tBat.oversFaced += effectiveOvers;
              }
              if (tBowl) {
                tBowl.runsConceded += Number(innObj.runs || innObj.totalRuns) || 0;
                tBowl.oversBowled += effectiveOvers;
              }
            };
            processInnings(state.innings1, m.team_a_id, m.team_b_id);
            processInnings(state.innings2, m.team_b_id, m.team_a_id);
          }
        } catch (e) {}
      }
    }

    // Win, Loss, Draw determination with robust score fallback and canonical mapping
    let winnerId = m.winner_team_id;
    let canonicalWinnerId = winnerId ? (teamIdToCanonicalId[winnerId] || winnerId) : null;
    if (!canonicalWinnerId) {
      if (scoreA > scoreB) canonicalWinnerId = canonicalAId;
      else if (scoreB > scoreA) canonicalWinnerId = canonicalBId;
    }

    if (canonicalWinnerId === canonicalAId) {
      tA.won++;
      tA.points += winPts;
      tB.lost++;
      tB.points += lossPts;
    } else if (canonicalWinnerId === canonicalBId) {
      tB.won++;
      tB.points += winPts;
      tA.lost++;
      tA.points += lossPts;
    } else if (sportSlug === 'cricket') {
      const resText = String(m.result_summary || '').toUpperCase();
      if (resText.includes('NO RESULT') || resText.includes('ABANDONED')) {
        tA.noResult++;
        tB.noResult++;
      } else if (resText.includes('DRAW')) {
        tA.drawn++;
        tB.drawn++;
      } else {
        tA.tied++;
        tB.tied++;
      }
      tA.points += drawPts;
      tB.points += drawPts;
    } else {
      // Draw / Tie
      tA.drawn++;
      tA.points += drawPts;
      tB.drawn++;
      tB.points += drawPts;
    }
  }

  // Compute differentials and sport-specific metrics
  for (const t of Object.values(statsMap)) {
    t.gd = t.gf - t.ga;
    t.pdiff = t.pf - t.pa;

    if (sportSlug === 'cricket') {
      const runRateFor = t.oversFaced > 0 ? (t.runsScored / t.oversFaced) : 0;
      const runRateAgainst = t.oversBowled > 0 ? (t.runsConceded / t.oversBowled) : 0;
      const rawNrr = runRateFor - runRateAgainst;
      t.nrr = Math.abs(rawNrr) < 0.0001 ? 0 : parseFloat(rawNrr.toFixed(3));
    }
  }

  // Check tournament completion: if all scheduled tournament matches have concluded, freeze standings
  const [matchCounts] = await db.query(
    `SELECT 
       COUNT(*) as total_fixtures,
       SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END) as completed_fixtures,
       SUM(CASE WHEN status NOT IN ('COMPLETED', 'CANCELLED') THEN 1 ELSE 0 END) as pending_fixtures
     FROM tournament_matches
     WHERE tournament_id = ?`,
    [tournament.id]
  );
  const totalFixtures = Number(matchCounts?.total_fixtures || 0);
  const pendingFixtures = Number(matchCounts?.pending_fixtures || 0);
  const isFinished = totalFixtures > 0 && pendingFixtures === 0 && tournament.status === 'COMPLETED';
  const shouldFreeze = Boolean((tournament.is_standings_frozen && tournament.status === 'COMPLETED') || isFinished);

  if (tournament.status === 'COMPLETED' && shouldFreeze && !tournament.is_standings_frozen) {
    try {
      await db.query(`UPDATE tournaments SET is_standings_frozen = 1 WHERE id = ?`, [tournament.id]);
      tournament.is_standings_frozen = 1;
    } catch (e) {
      // column may not exist on unmigrated database
    }
  } else if (tournament.status !== 'COMPLETED' && tournament.is_standings_frozen) {
    // If tournament is actively ongoing, ensure it is NOT frozen so standings update with every match!
    try {
      await db.query(`UPDATE tournaments SET is_standings_frozen = 0 WHERE id = ?`, [tournament.id]);
      tournament.is_standings_frozen = 0;
    } catch (e) {}
  }

  // Update points_table in database with all metrics and freeze status
  for (const s of Object.values(statsMap)) {
    try {
      await db.query(
        `INSERT INTO points_table (
          tournament_id, team_id, matches_played, won, lost, tied, drawn,
          points, points_scored, points_conceded, point_difference,
          goals_for, goals_against, goal_difference, sets_won, sets_lost, net_run_rate, group_name, is_frozen
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE
          matches_played = VALUES(matches_played),
          won = VALUES(won),
          lost = VALUES(lost),
          tied = VALUES(tied),
          drawn = VALUES(drawn),
          points = VALUES(points),
          points_scored = VALUES(points_scored),
          points_conceded = VALUES(points_conceded),
          point_difference = VALUES(point_difference),
          goals_for = VALUES(goals_for),
          goals_against = VALUES(goals_against),
          goal_difference = VALUES(goal_difference),
          sets_won = VALUES(sets_won),
          sets_lost = VALUES(sets_lost),
          net_run_rate = VALUES(net_run_rate),
          group_name = VALUES(group_name),
          is_frozen = VALUES(is_frozen)`,
        [
          tournament.id, s.teamId, s.played, s.won, s.lost, sportSlug === 'cricket' ? (s.tied || 0) : s.drawn, s.drawn,
          s.points, s.pf, s.pa, s.pdiff,
          s.gf, s.ga, s.gd, s.setsWon, s.setsLost, s.nrr, s.groupName, shouldFreeze ? 1 : 0
        ]
      );
    } catch (insertErr) {
      if (insertErr.code === 'ER_BAD_FIELD_ERROR' || (insertErr.message && insertErr.message.includes('is_frozen'))) {
        await db.query(
          `INSERT INTO points_table (
            tournament_id, team_id, matches_played, won, lost, tied, drawn,
            points, points_scored, points_conceded, point_difference,
            goals_for, goals_against, goal_difference, sets_won, sets_lost, net_run_rate, group_name
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON DUPLICATE KEY UPDATE
            matches_played = VALUES(matches_played),
            won = VALUES(won),
            lost = VALUES(lost),
            tied = VALUES(tied),
            drawn = VALUES(drawn),
            points = VALUES(points),
            points_scored = VALUES(points_scored),
            points_conceded = VALUES(points_conceded),
            point_difference = VALUES(point_difference),
            goals_for = VALUES(goals_for),
            goals_against = VALUES(goals_against),
            goal_difference = VALUES(goal_difference),
            sets_won = VALUES(sets_won),
            sets_lost = VALUES(sets_lost),
            net_run_rate = VALUES(net_run_rate),
            group_name = VALUES(group_name)`,
          [
            tournament.id, s.teamId, s.played, s.won, s.lost, sportSlug === 'cricket' ? (s.tied || 0) : s.drawn, s.drawn,
            s.points, s.pf, s.pa, s.pdiff,
            s.gf, s.ga, s.gd, s.setsWon, s.setsLost, s.nrr, s.groupName
          ]
        );
      } else {
        throw insertErr;
      }
    }
  }

  // Broadcast standings update event via Socket.IO (skip on read-only GET self-healing)
  if (options.emitSocket !== false) {
    const io = getIO();
    if (io) {
      io.to(`tournament:${tournament.uuid}`).emit('tournament:standingsUpdated', {
        tournamentId: tournament.uuid,
        tournamentUuid: tournament.uuid,
        tournamentNumericId: tournament.id,
        isFrozen: shouldFreeze,
        timestamp: new Date().toISOString()
      });
      io.to(`tournament:${tournament.id}`).emit('tournament:standingsUpdated', {
        tournamentId: tournament.id,
        tournamentUuid: tournament.uuid,
        tournamentNumericId: tournament.id,
        isFrozen: shouldFreeze,
        timestamp: new Date().toISOString()
      });
    }
  }
}

/**
 * Returns tournament standings grouped by group_name with full rankings.
 * Self-heals if rows are unpopulated, and maintains freeze stability after tournament.
 */
async function getTournamentStandings(tournamentId) {
  const tournament = await getTournamentEntity(tournamentId);
  if (!tournament) {
    throw { statusCode: 404, message: 'Tournament not found.' };
  }

  const sportSlug = tournament.sport_slug || 'cricket';

  await ensureFrozenColumns();

  // 1. Check if standings need self-healing recalculation
  let standingsMeta = null;
  try {
    const res = await db.query(
      `SELECT COUNT(*) as row_count, 
              COALESCE(SUM(matches_played), 0) as total_played, 
              COALESCE(SUM(points), 0) as total_points,
              COALESCE(MAX(is_frozen), 0) as any_frozen
       FROM points_table WHERE tournament_id = ?`,
      [tournament.id]
    );
    standingsMeta = res?.[0] || null;
  } catch (err) {
    if (err.code === 'ER_BAD_FIELD_ERROR' || (err.message && err.message.includes('is_frozen'))) {
      const res = await db.query(
        `SELECT COUNT(*) as row_count, 
                COALESCE(SUM(matches_played), 0) as total_played, 
                COALESCE(SUM(points), 0) as total_points,
                0 as any_frozen
         FROM points_table WHERE tournament_id = ?`,
        [tournament.id]
      );
      standingsMeta = res?.[0] || null;
    } else {
      throw err;
    }
  }

  const [completedMatchMeta] = await db.query(
    `SELECT COUNT(*) as completed_count 
     FROM tournament_matches 
     WHERE tournament_id = ? AND status = 'COMPLETED'`,
    [tournament.id]
  );
  const completedCount = Number(completedMatchMeta?.completed_count || 0);
  const totalPlayed = Number(standingsMeta?.total_played || 0);

  // 1. Authoritative Recalculation on Read: Keep standings dynamic without emitting Socket.IO loops
  const isTournamentCompleted = tournament.status === 'COMPLETED';
  if (!isTournamentCompleted) {
    try {
      await recalculateStandings(tournament.id, { force: true, emitSocket: false });
    } catch (recalcErr) {
      console.error(`❌ [getTournamentStandings] Error recalculating standings on read for tournament #${tournament.id}:`, recalcErr);
    }
  } else {
    // If completed but points_table has no played matches yet, auto-heal once without emitting socket loop
    if (completedCount > 0 && totalPlayed === 0) {
      console.log(`⚡ [getTournamentStandings] Self-healing standings for tournament #${tournament.id} (${completedCount} completed matches vs ${totalPlayed} in table).`);
      await recalculateStandings(tournament.id, { force: true, emitSocket: false });
    }
  }

  // 2. Determine freeze status
  const [matchCounts] = await db.query(
    `SELECT 
       COUNT(*) as total_fixtures,
       SUM(CASE WHEN status NOT IN ('COMPLETED', 'CANCELLED') THEN 1 ELSE 0 END) as pending_fixtures
     FROM tournament_matches
     WHERE tournament_id = ?`,
    [tournament.id]
  );
  const totalFixtures = Number(matchCounts?.total_fixtures || 0);
  const pendingFixtures = Number(matchCounts?.pending_fixtures || 0);
  const isFinished = totalFixtures > 0 && pendingFixtures === 0;
  const isFrozen = Boolean(tournament.is_standings_frozen || tournament.status === 'COMPLETED' || standingsMeta?.any_frozen || isFinished);

  // 3. Order criteria by sport
  let orderByClause = 'pt.points DESC, pt.point_difference DESC, pt.won DESC';
  if (sportSlug === 'pickleball') {
    // Pickleball standard: Points -> Most wins -> Point Differential (PD) -> Points Scored (PF) -> Least Points Conceded (PA) -> Team name
    orderByClause = 'pt.points DESC, pt.won DESC, pt.point_difference DESC, pt.points_scored DESC, pt.points_conceded ASC, tm.name ASC';
  } else if (sportSlug === 'football') {
    orderByClause = 'pt.points DESC, pt.goal_difference DESC, pt.won DESC, pt.goals_for DESC';
  } else if (sportSlug === 'cricket') {
    orderByClause = 'pt.points DESC, pt.net_run_rate DESC, pt.won DESC';
  }

  const rows = await db.query(
    `SELECT 
      pt.*,
      COALESCE(pt.drawn, pt.tied, 0) as draws,
      COALESCE(pt.group_name, 'Group 1') as group_name,
      tm.uuid as team_public_id,
      tm.name as team_name,
      tm.logo_url as team_logo
     FROM points_table pt
     JOIN teams tm ON pt.team_id = tm.id
     WHERE pt.tournament_id = ?
     ORDER BY pt.group_name ASC, ${orderByClause}`,
    [tournament.id]
  );

  // Fetch completed matches for head-to-head tiebreakers & Cricket Last 5 form
  const completedMatches = await db.query(
    `SELECT tm.id, tm.match_number, tm.match_date, tm.team_a_id, tm.team_b_id, tm.winner_team_id, tm.result_summary,
            tm.team_a_score, tm.team_b_score,
            tA.name as team_a_name, tB.name as team_b_name, tW.name as winner_name
     FROM tournament_matches tm
     LEFT JOIN teams tA ON tm.team_a_id = tA.id
     LEFT JOIN teams tB ON tm.team_b_id = tB.id
     LEFT JOIN teams tW ON tm.winner_team_id = tW.id
     WHERE tm.tournament_id = ? AND UPPER(TRIM(tm.status)) = 'COMPLETED'
     ORDER BY tm.match_date ASC, tm.match_number ASC, tm.id ASC`,
    [tournament.id]
  );

  // Cricket-only: compute For (Runs/Overs), Against (Runs/Overs) and Last 5 form per team
  const cricketTeamExtra = {};
  if (sportSlug === 'cricket') {
    const completedMatchIds = completedMatches.map((m) => m.id);
    if (completedMatchIds.length > 0) {
      const placeholders = completedMatchIds.map(() => '?').join(',');
      const innRows = await db.query(
        `SELECT ci.match_id, ci.batting_team_id, ci.bowling_team_id, ci.total_runs, ci.total_wickets, ci.total_overs_bowled,
                COALESCE(cm.total_overs, 20) as match_quota_overs
         FROM cricket_innings ci
         LEFT JOIN cricket_matches cm ON ci.match_id = cm.match_id
         WHERE ci.match_id IN (${placeholders})`,
        completedMatchIds
      );
      for (const inn of innRows || []) {
        const batId = Number(inn.batting_team_id);
        const bowlId = Number(inn.bowling_team_id);
        const runs = Number(inn.total_runs) || 0;
        const isAllOut = Number(inn.total_wickets) >= 10;
        const decOv = isAllOut ? Number(inn.match_quota_overs || 20) : oversToDecimal(inn.total_overs_bowled);
        if (batId) {
          if (!cricketTeamExtra[batId]) cricketTeamExtra[batId] = { runsFor: 0, oversFor: 0, runsAgainst: 0, oversAgainst: 0, form: [] };
          cricketTeamExtra[batId].runsFor += runs;
          cricketTeamExtra[batId].oversFor += decOv;
        }
        if (bowlId) {
          if (!cricketTeamExtra[bowlId]) cricketTeamExtra[bowlId] = { runsFor: 0, oversFor: 0, runsAgainst: 0, oversAgainst: 0, form: [] };
          cricketTeamExtra[bowlId].runsAgainst += runs;
          cricketTeamExtra[bowlId].oversAgainst += decOv;
        }
      }
    }

    for (const m of completedMatches) {
      const aId = Number(m.team_a_id);
      const bId = Number(m.team_b_id);
      const wId = m.winner_team_id ? Number(m.winner_team_id) : null;
      const resText = String(m.result_summary || '').toUpperCase();
      const isNr = resText.includes('NO RESULT') || resText.includes('ABANDONED');
      if (aId && !cricketTeamExtra[aId]) cricketTeamExtra[aId] = { runsFor: 0, oversFor: 0, runsAgainst: 0, oversAgainst: 0, form: [] };
      if (bId && !cricketTeamExtra[bId]) cricketTeamExtra[bId] = { runsFor: 0, oversFor: 0, runsAgainst: 0, oversAgainst: 0, form: [] };
      if (wId && aId && bId) {
        if (wId === aId) {
          cricketTeamExtra[aId].form.push('W');
          cricketTeamExtra[bId].form.push('L');
        } else if (wId === bId) {
          cricketTeamExtra[bId].form.push('W');
          cricketTeamExtra[aId].form.push('L');
        }
      } else if (aId && bId) {
        const tag = isNr ? 'NR' : 'T';
        cricketTeamExtra[aId].form.push(tag);
        cricketTeamExtra[bId].form.push(tag);
      }
    }
  }

  // Initialize all configured groups (e.g. Group 1, Group 2) so every group renders a separate table
  const numGroups = Math.max(1, parseInt(tournament.groups_count || tournament.groupsCount || 1, 10));
  const groups = {};
  for (let g = 1; g <= numGroups; g++) {
    groups[`Group ${g}`] = [];
  }

  for (const r of rows) {
    const gName = r.group_name || 'Group 1';
    if (!groups[gName]) groups[gName] = [];

    const pDiff = r.point_difference != null ? r.point_difference : ((r.points_scored || 0) - (r.points_conceded || 0));
    const gDiff = r.goal_difference != null ? r.goal_difference : pDiff;
    const cExtra = sportSlug === 'cricket' ? (cricketTeamExtra[Number(r.team_id)] || null) : null;
    const runsFor = cExtra ? cExtra.runsFor : (r.points_scored || 0);
    const runsAgainst = cExtra ? cExtra.runsAgainst : (r.points_conceded || 0);
    const oversForStr = cExtra ? decimalToOvers(cExtra.oversFor) : '0';
    const oversAgainstStr = cExtra ? decimalToOvers(cExtra.oversAgainst) : '0';

    groups[gName].push({
      teamId: r.team_public_id,
      internalTeamId: r.team_id,
      name: r.team_name,
      teamName: r.team_name,
      logo: r.team_logo,
      logoUrl: r.team_logo,
      groupName: gName,
      played: r.matches_played || 0,
      won: r.won || 0,
      lost: r.lost || 0,
      drawn: sportSlug === 'cricket' ? (r.drawn || 0) : (r.draws || 0),
      tied: r.tied || 0,
      noResult: r.no_result || 0,
      points: r.points || 0,
      goalsFor: r.goals_for || r.points_scored || 0,
      goalsAgainst: r.goals_against || r.points_conceded || 0,
      goalDifference: gDiff,
      pointsFor: r.points_scored || 0,
      pointsScored: r.points_scored || 0,
      pointsAgainst: r.points_conceded || 0,
      pointsConceded: r.points_conceded || 0,
      pointDifference: pDiff,
      diff: pDiff,
      netRunRate: parseFloat(r.net_run_rate) || 0.000,
      ...(sportSlug === 'cricket' ? {
        runsFor,
        oversFor: oversForStr,
        forDisplay: `${runsFor}/${oversForStr}`,
        runsAgainst,
        oversAgainst: oversAgainstStr,
        againstDisplay: `${runsAgainst}/${oversAgainstStr}`,
        last5: cExtra ? cExtra.form.slice(-5) : []
      } : {}),
      setsWon: r.sets_won || 0,
      setsLost: r.sets_lost || 0,
      isFrozen
    });
  }

  // Helper for head-to-head lookup between two teams
  const getHeadToHeadWinner = (x, y) => {
    const xNorm = (x.name || '').toLowerCase().trim();
    const yNorm = (y.name || '').toLowerCase().trim();
    const h2h = completedMatches.find(m => {
      const aNorm = (m.team_a_name || '').toLowerCase().trim();
      const bNorm = (m.team_b_name || '').toLowerCase().trim();
      const isA_X = m.team_a_id === x.internalTeamId || (aNorm && aNorm === xNorm);
      const isB_Y = m.team_b_id === y.internalTeamId || (bNorm && bNorm === yNorm);
      const isA_Y = m.team_a_id === y.internalTeamId || (aNorm && aNorm === yNorm);
      const isB_X = m.team_b_id === x.internalTeamId || (bNorm && bNorm === xNorm);
      return (isA_X && isB_Y) || (isA_Y && isB_X);
    });
    if (!h2h) return 0;
    const wNorm = (h2h.winner_name || '').toLowerCase().trim();
    if (h2h.winner_team_id === x.internalTeamId || (wNorm && wNorm === xNorm)) return -1;
    if (h2h.winner_team_id === y.internalTeamId || (wNorm && wNorm === yNorm)) return 1;
    return 0;
  };

  // Calculate ranks with head-to-head tiebreak logic per sport
  for (const gName of Object.keys(groups)) {
    const list = groups[gName];

    list.sort((x, y) => {
      // 1. Total Tournament Points
      if ((y.points || 0) !== (x.points || 0)) {
        return (y.points || 0) - (x.points || 0);
      }

      // 2. Cricket: Points -> NRR -> Wins -> Head-to-Head -> Runs Scored -> Team Name
      if (sportSlug === 'cricket') {
        const nrrY = parseFloat(y.netRunRate || 0);
        const nrrX = parseFloat(x.netRunRate || 0);
        if (Math.abs(nrrY - nrrX) > 0.0001) return nrrY - nrrX;
        if ((y.won || 0) !== (x.won || 0)) return (y.won || 0) - (x.won || 0);
        const h2h = getHeadToHeadWinner(x, y);
        if (h2h !== 0) return h2h;
        const rfY = (y.pointsScored || y.runsScored || 0);
        const rfX = (x.pointsScored || x.runsScored || 0);
        if (rfY !== rfX) return rfY - rfX;
        return (x.name || '').localeCompare(y.name || '');
      }

      // 3. Football / Futsal: Points -> Goal Difference -> Goals For -> Head-to-Head -> Wins -> Team Name
      if (sportSlug === 'football' || sportSlug === 'futsal') {
        const gdY = y.goalDifference != null ? y.goalDifference : ((y.goalsFor || 0) - (y.goalsAgainst || 0));
        const gdX = x.goalDifference != null ? x.goalDifference : ((x.goalsFor || 0) - (x.goalsAgainst || 0));
        if (gdY !== gdX) return gdY - gdX;
        const gfY = y.goalsFor || 0;
        const gfX = x.goalsFor || 0;
        if (gfY !== gfX) return gfY - gfX;
        const h2h = getHeadToHeadWinner(x, y);
        if (h2h !== 0) return h2h;
        if ((y.won || 0) !== (x.won || 0)) return (y.won || 0) - (x.won || 0);
        return (x.name || '').localeCompare(y.name || '');
      }

      // 4. Pickleball: Points -> Wins -> Head-to-Head -> Point Diff (PD) -> Points For (PF) -> Least Points Against (PA) -> Team Name
      if (sportSlug === 'pickleball') {
        if ((y.won || 0) !== (x.won || 0)) return (y.won || 0) - (x.won || 0);
        const h2h = getHeadToHeadWinner(x, y);
        if (h2h !== 0) return h2h;
        const diffY = y.pointDifference != null ? y.pointDifference : ((y.pointsScored || 0) - (y.pointsConceded || 0));
        const diffX = x.pointDifference != null ? x.pointDifference : ((x.pointsScored || 0) - (x.pointsConceded || 0));
        if (diffY !== diffX) return diffY - diffX;
        const pfY = y.pointsScored || y.pointsFor || 0;
        const pfX = x.pointsScored || x.pointsFor || 0;
        if (pfY !== pfX) return pfY - pfX;
        const paY = y.pointsConceded || y.pointsAgainst || 0;
        const paX = x.pointsConceded || x.pointsAgainst || 0;
        if (paX !== paY) return paX - paY;
        return (x.name || '').localeCompare(y.name || '');
      }

      // 5. Badminton / Tennis / Table Tennis / General multi-sport:
      // Points -> Wins -> Head-to-Head -> Sets Won -> Diff -> For -> Team Name
      if ((y.won || 0) !== (x.won || 0)) return (y.won || 0) - (x.won || 0);
      const h2h = getHeadToHeadWinner(x, y);
      if (h2h !== 0) return h2h;
      if ((y.setsWon || 0) !== (x.setsWon || 0)) return (y.setsWon || 0) - (x.setsWon || 0);
      const diffY = y.pointDifference != null ? y.pointDifference : (y.goalDifference != null ? y.goalDifference : 0);
      const diffX = x.pointDifference != null ? x.pointDifference : (x.goalDifference != null ? x.goalDifference : 0);
      if (diffY !== diffX) return diffY - diffX;
      const forY = y.pointsScored || y.goalsFor || y.pointsFor || 0;
      const forX = x.pointsScored || x.goalsFor || x.pointsFor || 0;
      if (forY !== forX) return forY - forX;
      return (x.name || '').localeCompare(y.name || '');
    });

    list.forEach((team, idx) => {
      team.rank = idx + 1;
      team.isQualified = idx < (tournament.playoff_teams_per_group || 2);
    });
  }

  let rankingRules = null;
  if (sportSlug === 'pickleball') {
    rankingRules = [
      '1. Total Points (2 per Win)',
      '2. Total Matches Won',
      '3. Head-to-Head Result',
      '4. Point Differential (PD)',
      '5. Points Scored (PF)',
      '6. Least Points Conceded (PA)'
    ];
  } else if (sportSlug === 'cricket') {
    rankingRules = [
      '1. Total Points (2 per Win, 1 per Tie/NR)',
      '2. Net Run Rate (NRR)',
      '3. Total Matches Won',
      '4. Head-to-Head Result'
    ];
  } else if (sportSlug === 'football' || sportSlug === 'futsal') {
    rankingRules = [
      '1. Total Points (3 per Win, 1 per Draw)',
      '2. Goal Difference (GD)',
      '3. Goals Scored (GF)',
      '4. Head-to-Head Result',
      '5. Total Matches Won'
    ];
  } else if (['badminton', 'tennis', 'table_tennis'].includes(sportSlug)) {
    rankingRules = [
      '1. Total Points',
      '2. Matches Won',
      '3. Head-to-Head Result',
      '4. Sets Won',
      '5. Point Differential (PD)'
    ];
  }

  return {
    tournamentId: tournament.uuid,
    tournamentName: tournament.name,
    sportSlug,
    format: tournament.tournament_format || tournament.format,
    isFrozen,
    status: tournament.status,
    rankingRules,
    groups,
    standings: groups // Both groups and standings for universal frontend compatibility
  };
}

/**
 * Knockout Auto-Progression:
 * Advances the winner of a completed match to the correct next round match.
 */
async function advanceKnockoutWinner(matchId, winnerTeamId, loserTeamId = null) {
  const [match] = await db.query(
    `SELECT tm.*, t.third_place_playoff, t.uuid as tournament_uuid 
     FROM tournament_matches tm
     JOIN tournaments t ON tm.tournament_id = t.id
     WHERE tm.id = ?`,
    [matchId]
  );

  if (!match || !winnerTeamId) return;

  let targetMatchId = null;
  let isTeamA = true;

  // 1. Direct next_match_id link if present
  if (match.next_match_id) {
    targetMatchId = match.next_match_id;
    isTeamA = match.bracket_target_team !== 'TEAM_B';
  } else {
    // 2. Category-based advancement: Quarter-Final -> Semi-Final -> Final
    if (match.category === 'Quarter-Final' || match.category === 'Semi-Final') {
      const nextCategory = match.category === 'Quarter-Final' ? 'Semi-Final' : 'Final';
      const nextMatches = await db.query(
        `SELECT id, match_number, team_a_id, team_b_id, bracket_slot 
         FROM tournament_matches 
         WHERE tournament_id = ? AND category = ? 
         ORDER BY match_number ASC`,
        [match.tournament_id, nextCategory]
      );

      if (nextMatches.length > 0) {
        const curMatches = await db.query(
          `SELECT id, match_number, bracket_slot 
           FROM tournament_matches 
           WHERE tournament_id = ? AND category = ? 
           ORDER BY match_number ASC`,
          [match.tournament_id, match.category]
        );
        const matchIdx = curMatches.findIndex(m => m.id === match.id);
        if (matchIdx !== -1) {
          const tIdx = Math.floor(matchIdx / 2);
          if (nextMatches[tIdx]) {
            targetMatchId = nextMatches[tIdx].id;
            isTeamA = matchIdx % 2 === 0;
          }
        }
      }
    }

    // 3. Round-based fallback
    if (!targetMatchId) {
      const currentRound = match.round_number || 1;
      const nextRound = currentRound + 1;
      const nextRoundMatches = await db.query(
        `SELECT tm.id, tm.match_number, tm.team_a_id, tm.team_b_id, tm.stage
         FROM tournament_matches tm
         WHERE tm.tournament_id = ? 
           AND tm.round_number = ?
           AND tm.stage != 'THIRD_PLACE'
         ORDER BY tm.match_number ASC`,
        [match.tournament_id, nextRound]
      );

      if (nextRoundMatches && nextRoundMatches.length > 0) {
        const currentRoundMatches = await db.query(
          `SELECT id FROM tournament_matches 
           WHERE tournament_id = ? AND round_number = ? AND stage != 'THIRD_PLACE'
           ORDER BY match_number ASC`,
          [match.tournament_id, currentRound]
        );
        const matchIdx = currentRoundMatches.findIndex(m => m.id === match.id);
        if (matchIdx !== -1) {
          const tIdx = Math.floor(matchIdx / 2);
          if (nextRoundMatches[tIdx]) {
            targetMatchId = nextRoundMatches[tIdx].id;
            isTeamA = matchIdx % 2 === 0;
          }
        }
      }
    }
  }

  // Update target match with advancing team
  if (targetMatchId) {
    if (isTeamA) {
      await db.query(`UPDATE tournament_matches SET team_a_id = ? WHERE id = ?`, [winnerTeamId, targetMatchId]);
    } else {
      await db.query(`UPDATE tournament_matches SET team_b_id = ? WHERE id = ?`, [winnerTeamId, targetMatchId]);
    }

    const io = getIO();
    if (io) {
      io.to(`tournament:${match.tournament_uuid || match.tournament_id}`).emit('tournament:matchesUpdated', {
        tournamentId: match.tournament_uuid || match.tournament_id,
        advancedWinnerId: winnerTeamId,
        targetMatchId
      });
    }
  }

  // Handle Third-Place Playoff if this was a Semi-Final
  if (match.stage === 'SEMI_FINAL' && loserTeamId && match.third_place_playoff) {
    const [thirdPlaceMatch] = await db.query(
      `SELECT id, team_a_id, team_b_id FROM tournament_matches 
       WHERE tournament_id = ? AND stage = 'THIRD_PLACE'`,
      [match.tournament_id]
    );

    if (thirdPlaceMatch) {
      if (!thirdPlaceMatch.team_a_id) {
        await db.query(`UPDATE tournament_matches SET team_a_id = ? WHERE id = ?`, [loserTeamId, thirdPlaceMatch.id]);
      } else if (!thirdPlaceMatch.team_b_id) {
        await db.query(`UPDATE tournament_matches SET team_b_id = ? WHERE id = ?`, [loserTeamId, thirdPlaceMatch.id]);
      }
    }
  }
}

module.exports = {
  getTournamentEntity,
  checkSchedulingConflicts,
  generateRoundRobinPairings,
  generateKnockoutBrackets,
  generateFixtures,
  recalculateStandings,
  getTournamentStandings,
  advanceKnockoutWinner
};
