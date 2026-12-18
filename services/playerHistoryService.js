const db = require('../config/database');
const {
  VALID_PRIVACY_SETTINGS,
  deriveMatchOutcome,
  getContributionNumericScore,
  getPlayerStats,
  getPlayerHighlights,
  canViewPlayerHistory
} = require('../utils/playerHistory');

let privacyColumnChecked = false;
const historyCache = new Map();
const CACHE_TTL_MS = 30 * 1000;

async function ensurePrivacyColumn() {
  if (privacyColumnChecked) return;
  try {
    const cols = await db.query('DESCRIBE users');
    const names = (cols || []).map((c) => c.Field);
    if (!names.includes('history_privacy')) {
      await db.query(
        "ALTER TABLE users ADD COLUMN history_privacy ENUM('EVERYONE','TEAMMATES','ONLY_ME') NOT NULL DEFAULT 'EVERYONE'"
      );
      console.log('✅ Added history_privacy column to users');
    }
    privacyColumnChecked = true;
  } catch (e) {
    console.warn('[PlayerHistory] Privacy column check warning:', e.message);
  }
}

function getStageLabelFromCategory(cat) {
  const s = String(cat || '').toLowerCase();
  if (s.includes('final') && !s.includes('semi') && !s.includes('quarter')) return 'Final';
  if (s.includes('semi')) return 'Semi final';
  if (s.includes('quarter')) return 'Quarter final';
  if (s.includes('16') || s.includes('r16')) return 'Round of 16';
  if (s.includes('third') || s.includes('bronze')) return 'Third place';
  if (s.includes('group')) return 'Group';
  return 'League';
}

async function getSharedTeamIds(userAId, userBId) {
  if (!userAId || !userBId) return [];
  const rows = await db.query(
    `SELECT DISTINCT a.team_id
     FROM team_members a
     JOIN team_members b ON a.team_id = b.team_id
     WHERE a.user_id = ? AND b.user_id = ?
       AND a.deleted_at IS NULL AND b.deleted_at IS NULL`,
    [userAId, userBId]
  );
  return (rows || []).map((r) => r.team_id);
}

async function buildPlayerMatches(playerId, publicOnly = false) {
  const cacheKey = `${playerId}:${publicOnly ? 'pub' : 'priv'}`;
  const cached = historyCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
    return cached.data;
  }

  // 1. All teams the player belongs to (across all tournaments & sports)
  const memberRows = await db.query(
    `SELECT tm.id as member_id, tm.team_id, tm.player_name, t.name as team_name
     FROM team_members tm
     JOIN teams t ON tm.team_id = t.id
     WHERE tm.user_id = ? AND tm.deleted_at IS NULL`,
    [playerId]
  );

  if (!memberRows || memberRows.length === 0) {
    return { matches: [], tournaments: [] };
  }

  const teamIds = [...new Set(memberRows.map((m) => Number(m.team_id)))];
  const memberIds = memberRows.map((m) => Number(m.member_id));
  const placeholders = teamIds.map(() => '?').join(',');

  const publicClause = publicOnly ? "AND tr.status NOT IN ('DRAFT')" : '';

  // 2. Fetch all matches for those teams
  const rawMatches = await db.query(
    `SELECT
       m.id as internal_id,
       m.uuid as match_id,
       m.match_number,
       m.match_date,
       m.start_time,
       m.status,
       m.category,
       m.team_a_id,
       m.team_b_id,
       m.team_a_score,
       m.team_b_score,
       m.winner_team_id,
       m.live_score_summary,
       m.result_summary,
       m.created_at,
       ta.name as team_a_name,
       tb.name as team_b_name,
       tr.id as tournament_internal_id,
       tr.uuid as tournament_id,
       tr.name as tournament_name,
       tr.status as tournament_status,
       tr.winner_team_id as tournament_winner_team_id,
       COALESCE(s.name, s.slug, 'Sport') as sport_name,
       COALESCE(s.slug, 'sport') as sport_slug,
       c.name as venue_name
     FROM tournament_matches m
     JOIN tournaments tr ON m.tournament_id = tr.id
     LEFT JOIN sports s ON tr.sport_id = s.id
     LEFT JOIN courts c ON m.court_id = c.id
     LEFT JOIN teams ta ON m.team_a_id = ta.id
     LEFT JOIN teams tb ON m.team_b_id = tb.id
     WHERE (m.team_a_id IN (${placeholders}) OR m.team_b_id IN (${placeholders}))
       ${publicClause}
     ORDER BY COALESCE(m.match_date, m.created_at) DESC, m.id DESC`,
    [...teamIds, ...teamIds]
  );

  if (!rawMatches || rawMatches.length === 0) {
    return { matches: [], tournaments: [] };
  }

  const matchIds = rawMatches.map((m) => Number(m.internal_id));
  const mPlaceholders = matchIds.map(() => '?').join(',');
  const involvedTeamIds = [
    ...new Set(
      rawMatches.flatMap((m) => [Number(m.team_a_id), Number(m.team_b_id)]).filter(Boolean)
    )
  ];
  const tPlaceholders = involvedTeamIds.map(() => '?').join(',');

  // 3. Batch fetch squads for teammates & opponents
  const allSquadRows = involvedTeamIds.length > 0
    ? await db.query(
        `SELECT tm.team_id, tm.user_id, COALESCE(u.full_name, tm.player_name) as name, u.status as user_status
         FROM team_members tm
         LEFT JOIN users u ON tm.user_id = u.id
         WHERE tm.team_id IN (${tPlaceholders}) AND tm.deleted_at IS NULL`,
        involvedTeamIds
      )
    : [];

  const squadByTeam = new Map();
  for (const r of allSquadRows || []) {
    const tid = Number(r.team_id);
    if (!squadByTeam.has(tid)) squadByTeam.set(tid, []);
    const isDeleted = String(r.user_status || '').toUpperCase() === 'DELETED';
    squadByTeam.get(tid).push({
      userId: isDeleted ? null : r.user_id,
      name: isDeleted ? 'Former player' : (r.name || 'Player')
    });
  }

  // 4. Batch fetch Pickleball/Racket player-level points
  const pbMap = new Map();
  if (memberIds.length > 0 && matchIds.length > 0) {
    const memPlaceholders = memberIds.map(() => '?').join(',');
    try {
      const pbRows = await db.query(
        `SELECT match_id, COUNT(*) as pts
         FROM pickleball_score_logs
         WHERE match_id IN (${mPlaceholders})
           AND scored_by_player_id IN (${memPlaceholders})
           AND event_type = 'POINT'
         GROUP BY match_id`,
        [...matchIds, ...memberIds]
      );
      for (const r of pbRows || []) {
        pbMap.set(Number(r.match_id), Number(r.pts || 0));
      }
    } catch (e) {}
  }

  // 5. Batch fetch Cricket ball-by-ball player stats if deliveries table exists
  const cricketBatMap = new Map();
  const cricketBowlMap = new Map();
  try {
    const batRows = await db.query(
      `SELECT match_id,
              SUM(runs_scored) as runs,
              COUNT(*) as balls,
              SUM(CASE WHEN runs_scored = 4 THEN 1 ELSE 0 END) as fours,
              SUM(CASE WHEN runs_scored = 6 THEN 1 ELSE 0 END) as sixes
       FROM deliveries
       WHERE match_id IN (${mPlaceholders}) AND batsman_id = ?
       GROUP BY match_id`,
      [...matchIds, playerId]
    );
    for (const r of batRows || []) {
      cricketBatMap.set(Number(r.match_id), {
        runs: Number(r.runs || 0),
        balls: Number(r.balls || 0),
        fours: Number(r.fours || 0),
        sixes: Number(r.sixes || 0)
      });
    }

    const bowlRows = await db.query(
      `SELECT match_id,
              COUNT(*) as balls_bowled,
              SUM(runs_scored + COALESCE(extra_runs, 0)) as runs_conceded,
              SUM(CASE WHEN is_wicket = 1 THEN 1 ELSE 0 END) as wickets
       FROM deliveries
       WHERE match_id IN (${mPlaceholders}) AND bowler_id = ?
       GROUP BY match_id`,
      [...matchIds, playerId]
    );
    for (const r of bowlRows || []) {
      cricketBowlMap.set(Number(r.match_id), {
        ballsBowled: Number(r.balls_bowled || 0),
        runsConceded: Number(r.runs_conceded || 0),
        wickets: Number(r.wickets || 0)
      });
    }
  } catch (e) {}

  // 6. Map matches
  const tournamentAcc = new Map();
  const matches = rawMatches.map((m) => {
    const onA = teamIds.includes(Number(m.team_a_id));
    const playerTeamId = onA ? Number(m.team_a_id) : Number(m.team_b_id);
    const opponentTeamId = onA ? Number(m.team_b_id) : Number(m.team_a_id);
    const playerTeamName = onA ? (m.team_a_name || 'Team A') : (m.team_b_name || 'Team B');
    const opponentTeamName = onA ? (m.team_b_name || 'Team B') : (m.team_a_name || 'Team A');

    const sportSlug = String(m.sport_slug || '').toLowerCase();
    let contribution = { tracked: false };

    if (sportSlug.includes('cricket')) {
      const bat = cricketBatMap.get(Number(m.internal_id));
      const bowl = cricketBowlMap.get(Number(m.internal_id));
      if (bat || bowl) {
        const balls = bat?.balls || 0;
        const runs = bat?.runs || 0;
        const bBowled = bowl?.ballsBowled || 0;
        const overs = `${Math.floor(bBowled / 6)}.${bBowled % 6}`;
        const econ = bBowled > 0 ? Number(((bowl.runsConceded / bBowled) * 6).toFixed(2)) : 0;
        contribution = {
          tracked: true,
          runs,
          balls,
          fours: bat?.fours || 0,
          sixes: bat?.sixes || 0,
          strikeRate: balls > 0 ? Number(((runs / balls) * 100).toFixed(1)) : 0,
          oversBowled: bBowled > 0 ? overs : '0.0',
          wickets: bowl?.wickets || 0,
          runsConceded: bowl?.runsConceded || 0,
          economy: econ
        };
      }
    } else if (pbMap.has(Number(m.internal_id))) {
      contribution = {
        tracked: true,
        pointsScored: pbMap.get(Number(m.internal_id))
      };
    }

    const stage = getStageLabelFromCategory(m.category);
    const isChampionTeam =
      String(m.tournament_status || '').toUpperCase() === 'COMPLETED' &&
      m.tournament_winner_team_id &&
      Number(m.tournament_winner_team_id) === playerTeamId;

    const teammates = (squadByTeam.get(playerTeamId) || []).filter(
      (p) => Number(p.userId) !== Number(playerId)
    );
    const opponents = squadByTeam.get(opponentTeamId) || [];

    const matchObj = {
      id: m.internal_id,
      matchId: m.match_id || String(m.internal_id),
      matchNumber: m.match_number,
      matchDate: m.match_date || m.created_at,
      startTime: m.start_time,
      sport: m.sport_name,
      sportSlug,
      tournamentId: m.tournament_id || String(m.tournament_internal_id),
      tournamentName: m.tournament_name,
      tournamentStatus: m.tournament_status,
      stage,
      venue: m.venue_name || 'Main Court',
      status: m.status,
      playerTeam: { id: playerTeamId, name: playerTeamName },
      opponentTeam: { id: opponentTeamId, name: opponentTeamName },
      teamA: { id: Number(m.team_a_id), name: m.team_a_name || 'Team A' },
      teamB: { id: Number(m.team_b_id), name: m.team_b_name || 'Team B' },
      scoreA: Number(m.team_a_score ?? 0),
      scoreB: Number(m.team_b_score ?? 0),
      liveScoreSummary: m.live_score_summary || `${m.team_a_score ?? 0} - ${m.team_b_score ?? 0}`,
      resultSummary: m.result_summary || '',
      winnerTeamId: m.winner_team_id ? Number(m.winner_team_id) : null,
      teammates,
      opponents,
      contribution,
      awards: isChampionTeam && stage === 'Final' ? ['Champion team'] : [],
      isChampionTeam
    };

    const outcome = deriveMatchOutcome(matchObj, playerTeamId);
    matchObj.result = outcome.result;
    matchObj.isCompleted = outcome.isCompleted;
    matchObj.isLive = outcome.isLive;

    // Accumulate tournament summary
    const tKey = String(matchObj.tournamentId);
    if (!tournamentAcc.has(tKey)) {
      tournamentAcc.set(tKey, {
        id: matchObj.tournamentId,
        name: matchObj.tournamentName,
        sport: matchObj.sport,
        teamName: playerTeamName,
        status: m.tournament_status,
        date: m.match_date || m.created_at,
        matchesPlayed: 0,
        wins: 0,
        losses: 0,
        pointsScored: 0,
        runs: 0,
        wickets: 0,
        isChampion: isChampionTeam,
        isRunnerUp: false,
        highestStage: stage
      });
    }
    const ta = tournamentAcc.get(tKey);
    if (outcome.isCompleted) {
      ta.matchesPlayed += 1;
      if (outcome.won === true) ta.wins += 1;
      else if (outcome.won === false) ta.losses += 1;
      if (contribution.tracked) {
        ta.pointsScored += Number(contribution.pointsScored || 0);
        ta.runs += Number(contribution.runs || 0);
        ta.wickets += Number(contribution.wickets || 0);
      }
    }
    if (stage === 'Final') {
      ta.highestStage = 'Final';
      if (outcome.isCompleted && outcome.won === false) ta.isRunnerUp = true;
    } else if (stage === 'Semi final' && ta.highestStage !== 'Final') {
      ta.highestStage = 'Semi final';
    } else if (stage === 'Quarter final' && !['Final', 'Semi final'].includes(ta.highestStage)) {
      ta.highestStage = 'Quarter final';
    }

    return matchObj;
  });

  const tournaments = Array.from(tournamentAcc.values()).map((t) => ({
    ...t,
    finalStatus: t.isChampion
      ? 'Champion'
      : t.isRunnerUp
      ? 'Runner-up'
      : t.highestStage === 'Semi final'
      ? 'Semi-finalist'
      : t.highestStage === 'Quarter final'
      ? 'Quarter-finalist'
      : String(t.status || '').toUpperCase() === 'COMPLETED'
      ? 'Eliminated in league'
      : 'In progress'
  }));

  const payload = { matches, tournaments };
  historyCache.set(cacheKey, { ts: Date.now(), data: payload });
  return payload;
}

async function getPlayerHistoryOverview(playerId, requestingUser = null, query = {}) {
  await ensurePrivacyColumn();
  const users = await db.query('SELECT * FROM users WHERE id = ? LIMIT 1', [playerId]);
  const targetUser = users?.[0] || null;
  if (!targetUser) {
    throw { statusCode: 404, message: 'Player not found.' };
  }

  const sharedTeams = requestingUser?.id
    ? await getSharedTeamIds(playerId, requestingUser.id)
    : [];

  const access = canViewPlayerHistory({
    targetUser,
    viewerUser: requestingUser,
    privacySetting: targetUser.history_privacy || 'EVERYONE',
    sharedTeamIds: sharedTeams
  });

  if (!access.allowed) {
    return {
      restricted: true,
      isDeleted: Boolean(access.isDeleted),
      maskedName: access.maskedName || null,
      reason: access.reason,
      privacySetting: targetUser.history_privacy || 'EVERYONE',
      stats: getPlayerStats([]),
      highlights: [],
      tournaments: [],
      matches: [],
      sportsPlayed: [],
      pagination: { page: 1, limit: 20, total: 0, totalPages: 1 }
    };
  }

  const { matches, tournaments } = await buildPlayerMatches(playerId, access.publicOnly);
  const sportsPlayed = [...new Set(matches.map((m) => m.sport).filter(Boolean))];
  const stats = getPlayerStats(matches, {
    sport: query.sport || null,
    tournamentId: query.tournamentId || null
  });
  const highlights = getPlayerHighlights(matches, tournaments);

  // Filter matches for list
  let filtered = [...matches];
  if (query.sport && query.sport !== 'ALL') {
    filtered = filtered.filter((m) => String(m.sport || '').toLowerCase() === String(query.sport).toLowerCase());
  }
  if (query.tournamentId && query.tournamentId !== 'ALL') {
    filtered = filtered.filter((m) => String(m.tournamentId) === String(query.tournamentId));
  }
  if (query.result && query.result !== 'ALL') {
    filtered = filtered.filter((m) => String(m.result || '').toLowerCase().includes(String(query.result).toLowerCase()));
  }
  if (query.year && query.year !== 'ALL') {
    filtered = filtered.filter((m) => new Date(m.matchDate).getFullYear() === Number(query.year));
  }
  if (query.search && String(query.search).trim()) {
    const q = String(query.search).trim().toLowerCase();
    filtered = filtered.filter(
      (m) =>
        String(m.opponentTeam?.name || '').toLowerCase().includes(q) ||
        String(m.tournamentName || '').toLowerCase().includes(q)
    );
  }

  if (query.sort === 'best') {
    filtered.sort((a, b) => getContributionNumericScore(b) - getContributionNumericScore(a));
  }

  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(query.limit, 10) || 20));
  const total = filtered.length;
  const start = (page - 1) * limit;
  const pagedMatches = filtered.slice(start, start + limit);

  return {
    restricted: false,
    privacySetting: access.isSelf ? (targetUser.history_privacy || 'EVERYONE') : undefined,
    stats,
    highlights,
    tournaments,
    sportsPlayed,
    matches: pagedMatches,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit))
    }
  };
}

async function updateHistoryPrivacy(playerId, privacySetting, requestingUser) {
  await ensurePrivacyColumn();
  const role = String(requestingUser?.role || '').toUpperCase();
  const isSelf = Number(requestingUser?.id) === Number(playerId);
  const isAdmin = role === 'ADMIN' || role === 'SUPER_ADMIN';
  if (!isSelf && !isAdmin) {
    throw { statusCode: 403, message: 'Not authorized to update this privacy setting.' };
  }

  const next = String(privacySetting || '').toUpperCase();
  if (!VALID_PRIVACY_SETTINGS.includes(next)) {
    throw { statusCode: 400, message: 'Invalid privacy setting. Use EVERYONE, TEAMMATES, or ONLY_ME.' };
  }

  await db.query('UPDATE users SET history_privacy = ?, updated_at = NOW() WHERE id = ?', [next, playerId]);
  historyCache.delete(`${playerId}:pub`);
  historyCache.delete(`${playerId}:priv`);
  return { privacySetting: next };
}

module.exports = {
  getPlayerHistoryOverview,
  updateHistoryPrivacy
};

