/**
 * Shared Player Match History, Stats Summary, Highlights & Privacy Helpers
 * Reused across Backend, Mobile (React Native/Expo), and Web (Next.js).
 */

const VALID_PRIVACY_SETTINGS = ['EVERYONE', 'TEAMMATES', 'ONLY_ME'];

function deriveMatchOutcome(match, playerTeamId = null) {
  const status = String(match?.status || '').toUpperCase();
  const teamId = playerTeamId || match?.playerTeam?.id || match?.playerTeamId;

  if (status === 'LIVE' || status === 'INNINGS_BREAK' || status === 'PAUSED') {
    return { result: 'Live', isCompleted: false, isLive: true };
  }
  if (status === 'ABANDONED' || status === 'CANCELLED') {
    return { result: 'No result', isCompleted: false, isLive: false };
  }
  if (status !== 'COMPLETED' && status !== 'FINISHED') {
    return { result: 'Scheduled', isCompleted: false, isLive: false };
  }

  const isWalkover = Boolean(
    match?.isWalkover || String(match?.resultType || '').toUpperCase() === 'WALKOVER'
  );

  const winId = match?.winnerId ?? match?.winnerTeamId ?? match?.winner?.id;
  if (winId && teamId) {
    if (Number(winId) === Number(teamId)) {
      return { result: isWalkover ? 'Won (Walkover)' : 'Won', isCompleted: true, isWalkover, won: true };
    }
    return { result: isWalkover ? 'Lost (Walkover)' : 'Lost', isCompleted: true, isWalkover, won: false };
  }

  const aId = match?.teamA?.id ?? match?.teamAId;
  const bId = match?.teamB?.id ?? match?.teamBId;
  const sA = Number(match?.scoreA ?? match?.teamAScore ?? match?.runsA ?? 0);
  const sB = Number(match?.scoreB ?? match?.teamBScore ?? match?.runsB ?? 0);

  if (sA === sB) {
    return { result: 'Tied', isCompleted: true, isWalkover: false, tied: true };
  }
  const playerOnA = teamId && aId && Number(teamId) === Number(aId);
  const playerOnB = teamId && bId && Number(teamId) === Number(bId);
  if (playerOnA) {
    const won = sA > sB;
    return { result: won ? (isWalkover ? 'Won (Walkover)' : 'Won') : (isWalkover ? 'Lost (Walkover)' : 'Lost'), isCompleted: true, isWalkover, won };
  }
  if (playerOnB) {
    const won = sB > sA;
    return { result: won ? (isWalkover ? 'Won (Walkover)' : 'Won') : (isWalkover ? 'Lost (Walkover)' : 'Lost'), isCompleted: true, isWalkover, won };
  }

  return { result: 'No result', isCompleted: false, isLive: false };
}

function getContributionNumericScore(match) {
  const c = match?.contribution;
  if (!c || !c.tracked) return 0;
  const sport = String(match?.sport || '').toLowerCase();
  if (sport.includes('cricket')) {
    return Number(c.runs || 0) + Number(c.wickets || 0) * 20;
  }
  return Number(c.pointsScored ?? c.goals ?? c.points ?? 0);
}

function getPlayerStats(matches = [], { sport = null, tournamentId = null } = {}) {
  const filtered = (matches || []).filter((m) => {
    if (sport && sport !== 'ALL') {
      const s = String(m.sport || '').toLowerCase();
      if (s !== String(sport).toLowerCase()) return false;
    }
    if (tournamentId && String(m.tournamentId) !== String(tournamentId)) {
      return false;
    }
    return true;
  });

  // Sort chronologically (oldest -> newest) for accurate streak calculation
  const chrono = [...filtered].sort(
    (a, b) => new Date(a.matchDate || a.createdAt || 0).getTime() - new Date(b.matchDate || b.createdAt || 0).getTime()
  );

  let matchesPlayed = 0;
  let wins = 0;
  let losses = 0;
  let ties = 0;
  let totalRuns = 0;
  let totalWickets = 0;
  let totalPoints = 0;
  let trackedMatches = 0;
  let bestPerformance = null;

  let curStreakType = null;
  let curStreakCount = 0;
  let longestWinStreak = 0;
  let runningWinStreak = 0;

  const tournamentIds = new Set();
  const wonTournamentIds = new Set();
  const sportMap = new Map();

  for (const m of chrono) {
    if (m.tournamentId) tournamentIds.add(String(m.tournamentId));
    if (m.isChampionTeam && m.tournamentId) wonTournamentIds.add(String(m.tournamentId));

    const outcome = deriveMatchOutcome(m);
    if (!outcome.isCompleted) continue;

    matchesPlayed += 1;
    const sportKey = String(m.sport || 'other').toLowerCase();
    if (!sportMap.has(sportKey)) {
      sportMap.set(sportKey, { sport: m.sport || 'Other', matches: 0, wins: 0, losses: 0, runs: 0, wickets: 0, points: 0 });
    }
    const sb = sportMap.get(sportKey);
    sb.matches += 1;

    if (outcome.won === true) {
      wins += 1;
      sb.wins += 1;
      runningWinStreak += 1;
      if (runningWinStreak > longestWinStreak) longestWinStreak = runningWinStreak;
      curStreakType = curStreakType === 'W' ? 'W' : 'W';
      curStreakCount = curStreakType === 'W' && runningWinStreak > 0 ? runningWinStreak : 1;
    } else if (outcome.won === false) {
      losses += 1;
      sb.losses += 1;
      runningWinStreak = 0;
      curStreakCount = curStreakType === 'L' ? curStreakCount + 1 : 1;
      curStreakType = 'L';
    } else if (outcome.tied) {
      ties += 1;
      runningWinStreak = 0;
      curStreakCount = 0;
      curStreakType = null;
    }

    const c = m.contribution;
    if (c && c.tracked) {
      trackedMatches += 1;
      const runs = Number(c.runs || 0);
      const wickets = Number(c.wickets || 0);
      const pts = Number(c.pointsScored ?? c.goals ?? c.points ?? 0);

      totalRuns += runs;
      totalWickets += wickets;
      totalPoints += pts;

      sb.runs += runs;
      sb.wickets += wickets;
      sb.points += pts;

      const perfScore = getContributionNumericScore(m);
      if (!bestPerformance || perfScore > bestPerformance.score) {
        const opp = m.opponentTeam?.name || 'Opponent';
        const label = sportKey.includes('cricket')
          ? (wickets > 0 && runs === 0 ? `${wickets} wkts vs ${opp}` : `${runs} runs vs ${opp}`)
          : `${pts} pts vs ${opp}`;
        bestPerformance = {
          score: perfScore,
          runs,
          wickets,
          points: pts,
          label,
          matchId: m.matchId || m.id,
          sport: m.sport,
          date: m.matchDate
        };
      }
    }
  }

  const winRate = matchesPlayed > 0 ? Math.round((wins / matchesPlayed) * 100) : 0;
  const average = trackedMatches > 0
    ? Number(((totalRuns + totalPoints) / trackedMatches).toFixed(1))
    : 0;

  return {
    matchesPlayed,
    wins,
    losses,
    ties,
    winRate,
    totalRuns,
    totalWickets,
    totalPoints,
    average,
    bestPerformance,
    currentStreak: curStreakType ? { type: curStreakType, count: curStreakCount } : null,
    longestWinStreak,
    tournamentsPlayed: tournamentIds.size,
    titlesWon: wonTournamentIds.size,
    sportBreakdown: Array.from(sportMap.values())
  };
}

function getPlayerHighlights(matches = [], tournaments = []) {
  const highlights = [];
  const stats = getPlayerStats(matches);

  // 1. Champion / Runner-up tournament titles
  const seenTourn = new Set();
  for (const t of tournaments || []) {
    if (!t?.id || seenTourn.has(String(t.id))) continue;
    if (t.isChampion || String(t.finalStatus || '').toLowerCase() === 'champion') {
      seenTourn.add(String(t.id));
      highlights.push({
        id: `champ-${t.id}`,
        type: 'CHAMPION',
        icon: 'trophy',
        title: `Champion of ${t.name}`,
        subtitle: t.teamName || 'Tournament Winner',
        date: t.date || null,
        tournamentId: t.id,
        isPersonalBest: false
      });
    } else if (t.isRunnerUp || String(t.finalStatus || '').toLowerCase() === 'runner-up') {
      seenTourn.add(String(t.id));
      highlights.push({
        id: `runner-${t.id}`,
        type: 'RUNNER_UP',
        icon: 'medal',
        title: `Runner-up in ${t.name}`,
        subtitle: t.teamName || 'Finalist',
        date: t.date || null,
        tournamentId: t.id,
        isPersonalBest: false
      });
    }
  }

  // 2. Career-best score / performance
  if (stats.bestPerformance && stats.bestPerformance.score > 0) {
    highlights.push({
      id: `best-${stats.bestPerformance.matchId}`,
      type: 'HIGHEST_SCORE',
      icon: 'flame',
      title: stats.bestPerformance.label,
      subtitle: `${stats.bestPerformance.sport || 'Match'} career best`,
      date: stats.bestPerformance.date || null,
      matchId: stats.bestPerformance.matchId,
      isPersonalBest: true
    });
  }

  // 3. Best bowling figures / 5-wicket haul / hat-trick (Cricket)
  let bestBowlingMatch = null;
  for (const m of matches || []) {
    const c = m.contribution;
    if (!c?.tracked) continue;
    const w = Number(c.wickets || 0);
    const rc = Number(c.runsConceded || 0);
    if (w > 0) {
      if (
        !bestBowlingMatch ||
        w > bestBowlingMatch.wickets ||
        (w === bestBowlingMatch.wickets && rc < bestBowlingMatch.runsConceded)
      ) {
        bestBowlingMatch = { match: m, wickets: w, runsConceded: rc };
      }
    }
    if (w >= 5) {
      highlights.push({
        id: `5w-${m.matchId || m.id}`,
        type: 'FIVE_WICKET_HAUL',
        icon: 'star',
        title: `${w}/${rc} 5-wicket haul vs ${m.opponentTeam?.name || 'Opponent'}`,
        subtitle: m.tournamentName || 'Cricket',
        date: m.matchDate || null,
        matchId: m.matchId || m.id,
        isPersonalBest: true
      });
    }
    if (c.hatTrick) {
      highlights.push({
        id: `hat-${m.matchId || m.id}`,
        type: 'HAT_TRICK',
        icon: 'flash',
        title: `Hat-trick vs ${m.opponentTeam?.name || 'Opponent'}`,
        subtitle: m.tournamentName || 'Cricket',
        date: m.matchDate || null,
        matchId: m.matchId || m.id,
        isPersonalBest: true
      });
    }
    if (Array.isArray(m.awards) && m.awards.includes('Player of the Match')) {
      highlights.push({
        id: `potm-${m.matchId || m.id}`,
        type: 'POTM',
        icon: 'award',
        title: `Player of the Match vs ${m.opponentTeam?.name || 'Opponent'}`,
        subtitle: m.tournamentName || m.sport || '',
        date: m.matchDate || null,
        matchId: m.matchId || m.id,
        isPersonalBest: false
      });
    }
  }

  if (bestBowlingMatch && bestBowlingMatch.wickets >= 2) {
    const bm = bestBowlingMatch.match;
    highlights.push({
      id: `bowl-${bm.matchId || bm.id}`,
      type: 'BEST_BOWLING',
      icon: 'ribbon',
      title: `Best bowling ${bestBowlingMatch.wickets}/${bestBowlingMatch.runsConceded} vs ${bm.opponentTeam?.name || 'Opponent'}`,
      subtitle: bm.tournamentName || 'Cricket',
      date: bm.matchDate || null,
      matchId: bm.matchId || bm.id,
      isPersonalBest: true
    });
  }

  // 4. Longest winning streak (>= 2)
  if (stats.longestWinStreak >= 2) {
    highlights.push({
      id: 'streak-win',
      type: 'WIN_STREAK',
      icon: 'trending-up',
      title: `${stats.longestWinStreak}-match winning streak`,
      subtitle: 'Career best streak',
      date: null,
      isPersonalBest: true
    });
  }

  // 5. Unbeaten in a tournament (>= 2 matches, 0 losses)
  for (const t of tournaments || []) {
    if (Number(t.matchesPlayed || 0) >= 2 && Number(t.losses || 0) === 0 && Number(t.wins || 0) > 0) {
      highlights.push({
        id: `unbeaten-${t.id}`,
        type: 'UNBEATEN',
        icon: 'shield-checkmark',
        title: `Unbeaten in ${t.name}`,
        subtitle: `${t.wins} wins, 0 losses`,
        date: t.date || null,
        tournamentId: t.id,
        isPersonalBest: false
      });
    }
  }

  return highlights;
}

function canViewPlayerHistory({ targetUser, viewerUser = null, privacySetting = 'EVERYONE', sharedTeamIds = [] } = {}) {
  if (!targetUser) {
    return { allowed: false, reason: 'Player not found.' };
  }

  const targetStatus = String(targetUser.status || '').toUpperCase();
  const isDeleted = targetStatus === 'DELETED' || Boolean(targetUser.deleted_at) || String(targetUser.deletion_status || '').toUpperCase() === 'PERMANENTLY_DELETED';
  if (isDeleted) {
    return {
      allowed: false,
      isDeleted: true,
      maskedName: 'Former player',
      hidePersonalInfo: true,
      reason: 'This player account is no longer active.'
    };
  }

  const viewerRole = String(viewerUser?.role || '').toUpperCase();
  const isSelf = viewerUser?.id && Number(viewerUser.id) === Number(targetUser.id);
  const isAdmin = viewerRole === 'ADMIN' || viewerRole === 'SUPER_ADMIN';

  if (isSelf || isAdmin) {
    return { allowed: true, publicOnly: false, isSelf, hidePersonalInfo: false };
  }

  // Check minor protection if dob indicates < 18
  let isMinor = Boolean(targetUser.isMinor);
  if (!isMinor && targetUser.dob) {
    const dobDate = new Date(targetUser.dob);
    if (!isNaN(dobDate.getTime())) {
      const age = (Date.now() - dobDate.getTime()) / (365.25 * 24 * 60 * 60 * 1000);
      if (age < 18) isMinor = true;
    }
  }

  const setting = VALID_PRIVACY_SETTINGS.includes(String(privacySetting || '').toUpperCase())
    ? String(privacySetting).toUpperCase()
    : 'EVERYONE';

  if (setting === 'ONLY_ME') {
    return {
      allowed: false,
      publicOnly: true,
      hidePersonalInfo: true,
      reason: 'Match history is set to Only me.'
    };
  }

  if (setting === 'TEAMMATES') {
    const sharesTeam = Array.isArray(sharedTeamIds) && sharedTeamIds.length > 0;
    if (!sharesTeam) {
      return {
        allowed: false,
        publicOnly: true,
        hidePersonalInfo: true,
        reason: 'Match history is visible to teammates only.'
      };
    }
  }

  return {
    allowed: true,
    publicOnly: true,
    hidePersonalInfo: true,
    isMinor
  };
}

module.exports = {
  VALID_PRIVACY_SETTINGS,
  deriveMatchOutcome,
  getContributionNumericScore,
  getPlayerStats,
  getPlayerHighlights,
  canViewPlayerHistory
};
