/**
 * Shared Tournament Stages, Validation, Progress & Standings Helper
 * Used across Backend, Web (Next.js), and Mobile (React Native / Expo).
 */

const STAGE_LABELS = {
  league: 'League',
  group: 'Group stage',
  round_of_16: 'Round of 16',
  quarter_final: 'Quarter final',
  semi_final: 'Semi final',
  third_place: 'Third place',
  final: 'Final'
};

const KNOCKOUT_STAGE_TYPES = new Set([
  'round_of_16',
  'quarter_final',
  'semi_final',
  'third_place',
  'final'
]);

const STAGE_TEMPLATES = {
  league_sf_final: {
    id: 'league_sf_final',
    label: 'League + Semi final + Final',
    build: (maxTeams = 8) => {
      const n = Math.max(4, Number(maxTeams) || 8);
      return [
        { type: 'league', teamsEntering: n, teamsAdvancing: 4, matchFormat: 1, seeding: 'rank' },
        { type: 'semi_final', teamsEntering: 4, teamsAdvancing: 2, matchFormat: 1, seeding: 'cross' },
        { type: 'final', teamsEntering: 2, teamsAdvancing: 1, matchFormat: 1, seeding: 'winners' }
      ];
    }
  },
  groups_qf_sf_final: {
    id: 'groups_qf_sf_final',
    label: 'Groups + Quarter final + Semi final + Final',
    build: (maxTeams = 16) => {
      const n = Math.max(8, Number(maxTeams) || 16);
      return [
        { type: 'group', teamsEntering: n, teamsAdvancing: 8, matchFormat: 1, seeding: 'snake' },
        { type: 'quarter_final', teamsEntering: 8, teamsAdvancing: 4, matchFormat: 1, seeding: 'cross' },
        { type: 'semi_final', teamsEntering: 4, teamsAdvancing: 2, matchFormat: 1, seeding: 'cross' },
        { type: 'final', teamsEntering: 2, teamsAdvancing: 1, matchFormat: 1, seeding: 'winners' }
      ];
    }
  },
  straight_knockout: {
    id: 'straight_knockout',
    label: 'Straight knockout',
    build: (maxTeams = 8) => {
      const n = Math.max(2, Number(maxTeams) || 8);
      const stages = [];
      if (n > 8) {
        stages.push({ type: 'round_of_16', teamsEntering: Math.min(n, 16), teamsAdvancing: 8, matchFormat: 1, seeding: 'bracket' });
      }
      if (n > 4) {
        stages.push({ type: 'quarter_final', teamsEntering: Math.min(n, 8), teamsAdvancing: 4, matchFormat: 1, seeding: 'bracket' });
      }
      if (n > 2) {
        stages.push({ type: 'semi_final', teamsEntering: Math.min(n, 4), teamsAdvancing: 2, matchFormat: 1, seeding: 'bracket' });
      }
      stages.push({ type: 'final', teamsEntering: 2, teamsAdvancing: 1, matchFormat: 1, seeding: 'winners' });
      return stages;
    }
  }
};

function getStageLabel(type) {
  return STAGE_LABELS[type] || String(type || 'Stage');
}

function isPowerOfTwo(n) {
  return Number.isInteger(n) && n >= 2 && (n & (n - 1)) === 0;
}

function nextPowerOfTwo(n) {
  let p = 2;
  while (p < n) p *= 2;
  return p;
}

/**
 * Backward-compatible default stage mapping for existing tournaments without saved stages.
 */
function getDefaultStagesForFormat(format, maxTeams = 16, numGroups = 2) {
  const fmt = String(format || 'LEAGUE').toUpperCase();
  const n = Math.max(2, Number(maxTeams) || 16);
  if (fmt === 'KNOCKOUT') {
    return STAGE_TEMPLATES.straight_knockout.build(n);
  }
  if (fmt === 'GROUP_KNOCKOUT' || fmt === 'LEAGUE_KNOCKOUT') {
    const advancing = n >= 8 ? 8 : Math.min(4, Math.max(2, numGroups * 2));
    const list = [{ type: 'group', teamsEntering: n, teamsAdvancing: advancing, matchFormat: 1, seeding: 'snake' }];
    if (advancing >= 8) {
      list.push({ type: 'quarter_final', teamsEntering: 8, teamsAdvancing: 4, matchFormat: 1, seeding: 'cross' });
    }
    if (advancing >= 4) {
      list.push({ type: 'semi_final', teamsEntering: 4, teamsAdvancing: 2, matchFormat: 1, seeding: 'cross' });
    }
    list.push({ type: 'final', teamsEntering: 2, teamsAdvancing: 1, matchFormat: 1, seeding: 'winners' });
    return list;
  }
  // LEAGUE
  if (n >= 4) {
    return STAGE_TEMPLATES.league_sf_final.build(n);
  }
  return [{ type: 'league', teamsEntering: n, teamsAdvancing: 1, matchFormat: 1, seeding: 'rank' }];
}

function formatStageSummary(stages = [], maxTeams = null) {
  if (!Array.isArray(stages) || stages.length === 0) return '';
  const lead = maxTeams ? `${maxTeams} teams → ` : '';
  return (
    lead +
    stages
      .map((s) => `${getStageLabel(s.type)} (${s.teamsEntering})`)
      .join(' → ')
  );
}

/**
 * Validates an ordered stage list against tournament capacity and group count.
 */
function validateStages(stages = [], { maxTeams = 16, numGroups = 2 } = {}) {
  const errors = [];
  if (!Array.isArray(stages) || stages.length === 0) {
    errors.push('Add at least one stage.');
    return { valid: false, errors };
  }

  const cap = Number(maxTeams) || 16;
  if (Number(stages[0].teamsEntering) > cap) {
    errors.push(
      `First stage (${getStageLabel(stages[0].type)}) cannot have more teams (${stages[0].teamsEntering}) than Maximum teams (${cap}).`
    );
  }

  for (let i = 0; i < stages.length; i++) {
    const st = stages[i];
    const label = getStageLabel(st.type);
    const entering = Number(st.teamsEntering);
    const advancing = Number(st.teamsAdvancing);

    if (st.type === 'final') {
      if (entering !== 2) {
        errors.push('Final stage must have exactly 2 teams.');
      }
      continue;
    }

    if (st.type === 'third_place') {
      if (entering !== 2) {
        errors.push('Third place match must have 2 teams.');
      }
      continue;
    }

    if (KNOCKOUT_STAGE_TYPES.has(st.type)) {
      if (!isPowerOfTwo(entering) || entering > 16) {
        const targetPow = nextPowerOfTwo(Math.max(2, entering));
        const byes = targetPow - entering;
        errors.push(
          `${label} requires 2, 4, 8 or 16 teams (got ${entering}; ${byes} bye${byes === 1 ? '' : 's'} would be needed).`
        );
      }
    }

    if (advancing >= entering) {
      errors.push(`${label}: advancing teams (${advancing}) must be fewer than entering teams (${entering}).`);
    }

    // Find next non-third_place stage to verify entering count continuity
    const nextMain = stages.slice(i + 1).find((n) => n.type !== 'third_place');
    if (nextMain && advancing !== Number(nextMain.teamsEntering)) {
      errors.push(
        `${label} advances ${advancing} teams, which must equal ${getStageLabel(nextMain.type)} entering count (${nextMain.teamsEntering}).`
      );
    }

    if (st.type === 'group' && Number(numGroups) > 1 && nextMain) {
      if (advancing % Number(numGroups) !== 0) {
        errors.push(
          `Group stage: advancing teams (${advancing}) must divide evenly across ${numGroups} groups.`
        );
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

function matchCategoryToStageType(match) {
  const cat = String(match?.category || match?.roundName || match?.stage || '').toLowerCase();
  if (cat.includes('third') || cat.includes('bronze') || cat.includes('3rd')) return 'third_place';
  if (cat.includes('final') && !cat.includes('semi') && !cat.includes('quarter')) return 'final';
  if (cat.includes('semi')) return 'semi_final';
  if (cat.includes('quarter')) return 'quarter_final';
  if (cat.includes('16') || cat.includes('r16')) return 'round_of_16';
  if (cat.includes('group')) return 'group';
  return 'league';
}

function resolveMatchWinnerAndLoser(match) {
  const status = String(match?.status || '').toUpperCase();
  const tA = match?.teamA || { id: match?.teamAId || match?.team_a_id, name: match?.teamAName || 'Team A' };
  const tB = match?.teamB || { id: match?.teamBId || match?.team_b_id, name: match?.teamBName || 'Team B' };

  if (status !== 'COMPLETED' && status !== 'FINISHED') {
    return { finished: false, isDraw: false, winner: null, loser: null };
  }

  const winId = match?.winnerId || match?.winner_id || match?.winner?.id;
  if (winId && tA?.id && Number(winId) === Number(tA.id)) {
    return { finished: true, isDraw: false, winner: tA, loser: tB };
  }
  if (winId && tB?.id && Number(winId) === Number(tB.id)) {
    return { finished: true, isDraw: false, winner: tB, loser: tA };
  }

  const sA = Number(match?.scoreA ?? match?.runsA ?? match?.score?.teamA ?? 0);
  const sB = Number(match?.scoreB ?? match?.runsB ?? match?.score?.teamB ?? 0);
  if (sA > sB) return { finished: true, isDraw: false, winner: tA, loser: tB };
  if (sB > sA) return { finished: true, isDraw: false, winner: tB, loser: tA };
  return { finished: true, isDraw: true, winner: null, loser: null };
}

/**
 * Computes full tournament progress, stage statuses, podium, final standings,
 * team badges, and per-team journeys from real tournament/stage/fixture data.
 */
function computeTournamentProgress({ tournament = {}, stages = null, teams = [], fixtures = [], standings = [] } = {}) {
  const effectiveStages =
    Array.isArray(stages) && stages.length > 0
      ? stages
      : Array.isArray(tournament?.stages) && tournament.stages.length > 0
      ? tournament.stages
      : getDefaultStagesForFormat(
          tournament?.format,
          tournament?.maxTeams || teams.length || 16,
          tournament?.numGroups || 2
        );

  // Flatten standings if grouped
  let flatStandings = [];
  if (Array.isArray(standings)) {
    flatStandings = standings;
  } else if (standings && (standings.groups || standings.standings)) {
    const map = standings.groups || standings.standings || {};
    flatStandings = Object.keys(map)
      .sort()
      .flatMap((g) => (Array.isArray(map[g]) ? map[g].map((r) => ({ ...r, groupName: g })) : []));
  }

  // Ensure any knockout stage present in fixtures is included even if tournament format was LEAGUE
  const STAGE_ORDER = ['league', 'group', 'round_of_16', 'quarter_final', 'semi_final', 'third_place', 'final'];
  const stageBuckets = new Map();
  for (const st of effectiveStages) {
    stageBuckets.set(st.type, []);
  }
  const extraStages = [];
  for (const m of fixtures) {
    let type = matchCategoryToStageType(m);
    if (!stageBuckets.has(type)) {
      if (type === 'group' && stageBuckets.has('league')) type = 'league';
      else if (type === 'league' && stageBuckets.has('group')) type = 'group';
      else if (KNOCKOUT_STAGE_TYPES.has(type)) {
        stageBuckets.set(type, []);
        extraStages.push({ type, teamsEntering: 0, teamsAdvancing: 0, matchFormat: 'bo1', seeding: 'standard' });
      } else if (stageBuckets.size > 0) {
        type = effectiveStages[0].type;
      }
    }
    if (stageBuckets.has(type)) {
      stageBuckets.get(type).push(m);
    }
  }
  const allStages = [...effectiveStages, ...extraStages].sort(
    (a, b) => STAGE_ORDER.indexOf(a.type) - STAGE_ORDER.indexOf(b.type)
  );

  const stageProgress = allStages.map((st, idx) => {
    const list = stageBuckets.get(st.type) || [];
    const total = list.length;
    const completed = list.filter((m) => ['COMPLETED', 'FINISHED'].includes(String(m.status || '').toUpperCase())).length;
    const live = list.filter((m) => String(m.status || '').toUpperCase() === 'LIVE').length;
    let state = 'upcoming';
    if (total > 0 && completed === total) {
      state = 'completed';
    } else if (live > 0 || completed > 0) {
      state = 'in_progress';
    }
    return {
      ...st,
      index: idx,
      label: getStageLabel(st.type),
      matches: list,
      totalMatches: total,
      completedMatches: completed,
      liveMatches: live,
      state
    };
  });

  const tournamentDone = String(tournament?.status || '').toUpperCase() === 'COMPLETED' ||
    (stageProgress.length > 0 && stageProgress[stageProgress.length - 1].state === 'completed');

  const activeStage =
    stageProgress.find((s) => s.state === 'in_progress') ||
    stageProgress.find((s) => s.state === 'upcoming') ||
    stageProgress[stageProgress.length - 1];

  let bannerText = 'Not started';
  let overallStatus = 'NOT_STARTED';
  if (tournamentDone) {
    bannerText = 'Completed';
    overallStatus = 'COMPLETED';
  } else if (fixtures.some((m) => ['LIVE', 'COMPLETED', 'FINISHED'].includes(String(m.status || '').toUpperCase()))) {
    overallStatus = 'IN_PROGRESS';
    bannerText = activeStage ? `${activeStage.label} in progress` : 'In progress';
  }

  // Derive podium from Final & Third-place / Semi-final matches
  let champion = tournament?.winner || null;
  let runnerUp = tournament?.runnerUp || null;
  let thirdPlace = [];

  const finalStage = stageProgress.find((s) => s.type === 'final');
  if (finalStage && finalStage.matches.length > 0) {
    const res = resolveMatchWinnerAndLoser(finalStage.matches[0]);
    if (res.finished && !res.isDraw) {
      champion = champion || res.winner;
      runnerUp = runnerUp || res.loser;
    }
  }

  const thirdStage = stageProgress.find((s) => s.type === 'third_place');
  if (thirdStage && thirdStage.matches.length > 0) {
    const res = resolveMatchWinnerAndLoser(thirdStage.matches[0]);
    if (res.finished && res.winner) thirdPlace = [res.winner];
  } else {
    const sfStage = stageProgress.find((s) => s.type === 'semi_final');
    if (sfStage) {
      thirdPlace = sfStage.matches
        .map((m) => resolveMatchWinnerAndLoser(m).loser)
        .filter(Boolean);
    }
  }

  // Build team status & eliminated stage map
  const teamStatusMap = new Map();
  const teamJourneyMap = new Map();
  for (const t of teams) {
    const tId = Number(t.id);
    if (String(t.status || '').toUpperCase() === 'WITHDRAWN') {
      teamStatusMap.set(tId, { badge: 'Withdrawn', tone: 'muted', stageReached: 'Withdrawn' });
    } else {
      teamStatusMap.set(tId, { badge: 'Awaiting match', tone: 'neutral', stageReached: activeStage?.label || 'League' });
    }
    teamJourneyMap.set(tId, []);
  }

  // Mark qualified teams from standings before overlaying knockout stages
  for (const row of flatStandings) {
    const tId = Number(row.teamId || row.internalTeamId || row.id);
    if (tId && row.isQualified && teamStatusMap.has(tId)) {
      const cur = teamStatusMap.get(tId);
      if (cur?.badge !== 'Withdrawn') {
        teamStatusMap.set(tId, { badge: 'Qualified', tone: 'qualified', stageReached: 'Qualified for Playoffs' });
      }
    }
  }

  for (const st of stageProgress) {
    for (const m of st.matches) {
      const aId = Number(m.teamA?.id || m.teamAId || m.team_a_id);
      const bId = Number(m.teamB?.id || m.teamBId || m.team_b_id);
      const mStatus = String(m.status || '').toUpperCase();
      const res = resolveMatchWinnerAndLoser(m);

      // Tag knockout stage participation even before the match finishes
      if (KNOCKOUT_STAGE_TYPES.has(st.type) && mStatus !== 'ABANDONED' && mStatus !== 'CANCELLED') {
        const stageTag =
          st.type === 'final'
            ? { badge: 'Finalist', tone: 'gold', stageReached: 'Final' }
            : st.type === 'semi_final'
            ? { badge: 'Semi-finalist', tone: 'bronze', stageReached: 'Semi final' }
            : st.type === 'quarter_final'
            ? { badge: 'Quarter-finalist', tone: 'blue', stageReached: 'Quarter final' }
            : { badge: st.label, tone: 'neutral', stageReached: st.label };
        if (aId && teamStatusMap.get(aId)?.badge !== 'Withdrawn') teamStatusMap.set(aId, stageTag);
        if (bId && teamStatusMap.get(bId)?.badge !== 'Withdrawn') teamStatusMap.set(bId, stageTag);
      }

      if (mStatus === 'LIVE') {
        if (aId) teamStatusMap.set(aId, { badge: 'Playing now', tone: 'live', stageReached: st.label });
        if (bId) teamStatusMap.set(bId, { badge: 'Playing now', tone: 'live', stageReached: st.label });
      }

      if (res.finished) {
        const sA = m.scoreA ?? m.runsA ?? m.score?.teamA ?? 0;
        const sB = m.scoreB ?? m.runsB ?? m.score?.teamB ?? 0;
        const isWalkover = Boolean(m.isWalkover || String(m.resultType || '').toUpperCase() === 'WALKOVER');
        if (aId && teamJourneyMap.has(aId)) {
          const won = res.winner && Number(res.winner.id) === aId;
          teamJourneyMap.get(aId).push({
            stage: st.label,
            outcome: res.isDraw ? 'Draw' : won ? (isWalkover ? 'Won (W/O)' : 'Won') : (isWalkover ? 'Lost (W/O)' : 'Lost'),
            score: `${sA}–${sB}`,
            opponent: m.teamB?.name || 'Opponent'
          });
        }
        if (bId && teamJourneyMap.has(bId)) {
          const won = res.winner && Number(res.winner.id) === bId;
          teamJourneyMap.get(bId).push({
            stage: st.label,
            outcome: res.isDraw ? 'Draw' : won ? (isWalkover ? 'Won (W/O)' : 'Won') : (isWalkover ? 'Lost (W/O)' : 'Lost'),
            score: `${sB}–${sA}`,
            opponent: m.teamA?.name || 'Opponent'
          });
        }

        if (KNOCKOUT_STAGE_TYPES.has(st.type) && res.loser?.id) {
          const loserId = Number(res.loser.id);
          if (String(teams.find((x) => Number(x.id) === loserId)?.status || '').toUpperCase() !== 'WITHDRAWN') {
            teamStatusMap.set(loserId, {
              badge: `Eliminated in ${st.label}`,
              tone: 'eliminated',
              stageReached: `Lost in ${st.label}`
            });
          }
        }
      }
    }
  }

  // Mark podium & qualified teams
  if (champion?.id) {
    teamStatusMap.set(Number(champion.id), { badge: 'Champion', tone: 'gold', stageReached: 'Champion' });
  }
  if (runnerUp?.id) {
    teamStatusMap.set(Number(runnerUp.id), { badge: 'Runner-up', tone: 'silver', stageReached: 'Runner-up' });
  }
  for (const tp of thirdPlace) {
    if (tp?.id) {
      teamStatusMap.set(Number(tp.id), { badge: 'Third place', tone: 'bronze', stageReached: 'Lost in Semi final' });
    }
  }

  const sportSlug = tournament?.sport?.slug || tournament?.sportSlug || tournament?.sport?.name || 'pickleball';
  const overallStatsMap = aggregateMatchesStats(fixtures, sportSlug);

  // Build rankedStandings for Final results (entire tournament matches in real time)
  const baseTeamsForFinal = flatStandings.length > 0 ? flatStandings : teams;
  const rankedStandings = baseTeamsForFinal
    .map((r) => {
      const k = resolveTeamKey(r);
      const stInfo = teamStatusMap.get(Number(r.internalTeamId || r.teamId || r.id)) || teamStatusMap.get(k);
      const mStat = k ? overallStatsMap.get(k) : null;
      const useMatchStats = overallStatsMap.size > 0;
      const played = useMatchStats ? (mStat?.played ?? 0) : Number(r.played ?? 0);
      const won = useMatchStats ? (mStat?.won ?? 0) : Number(r.won ?? r.wins ?? 0);
      const lost = useMatchStats ? (mStat?.lost ?? 0) : Number(r.lost ?? r.losses ?? 0);
      const pf = useMatchStats ? (mStat?.pf ?? 0) : Number(r.pointsScored ?? r.pointsFor ?? r.goalsFor ?? 0);
      const pa = useMatchStats ? (mStat?.pa ?? 0) : Number(r.pointsConceded ?? r.pointsAgainst ?? r.goalsAgainst ?? 0);
      const diff = useMatchStats ? (mStat?.diff ?? 0) : Number(r.pointDifference ?? r.goalDifference ?? (pf - pa));
      const pts = useMatchStats ? (mStat?.pts ?? 0) : Number(r.points ?? 0);
      const badge = stInfo?.badge || '';
      const tier =
        badge === 'Champion' ? 0 :
        badge === 'Runner-up' ? 1 :
        badge === 'Third place' || stInfo?.stageReached === 'Lost in Semi final' ? 2 :
        String(stInfo?.stageReached || '').includes('Quarter') ? 3 : 4;
      return {
        ...r,
        teamId: r.internalTeamId || r.teamId || r.id,
        teamName: r.teamName || r.name,
        played,
        won,
        lost,
        pointsScored: pf,
        pointsConceded: pa,
        pointDifference: diff,
        points: pts,
        stageReached: stInfo?.stageReached || 'League stage',
        statusInfo: stInfo,
        _tier: tier
      };
    })
    .sort((a, b) => {
      if (a._tier !== b._tier) return a._tier - b._tier;
      if (b.points !== a.points) return b.points - a.points;
      if (b.pointDifference !== a.pointDifference) return b.pointDifference - a.pointDifference;
      return b.pointsScored - a.pointsScored;
    })
    .map((item, idx) => ({ ...item, position: idx + 1 }));

  return {
    stages: stageProgress,
    overallStatus,
    bannerText,
    podium: { champion, runnerUp, thirdPlace },
    flatStandings,
    rankedStandings,
    teamStatusMap,
    teamJourneyMap
  };
}

/**
 * Date conversion helpers: DD-MM-YYYY (UI) <-> YYYY-MM-DD (API)
 */
function isoToDisplayDate(iso) {
  if (!iso || typeof iso !== 'string') return '';
  const m = iso.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return iso;
  return `${m[3]}-${m[2]}-${m[1]}`;
}

function displayDateToIso(ddmmyyyy) {
  if (!ddmmyyyy || typeof ddmmyyyy !== 'string') return '';
  const clean = ddmmyyyy.trim();
  const iso = clean.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) return clean;
  const dmy = clean.match(/^(\d{2})-(\d{2})-(\d{4})$/);
  if (!dmy) return '';
  return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
}

function extractMatchScores(match) {
  let rawA = match?.teamAScore ?? match?.team_a_score ?? match?.scoreA ?? match?.runsA ?? match?.score?.teamA;
  let rawB = match?.teamBScore ?? match?.team_b_score ?? match?.scoreB ?? match?.runsB ?? match?.score?.teamB;
  if ((rawA === undefined || rawA === null) && (rawB === undefined || rawB === null) && match?.liveScoreSummary) {
    const pair = String(match.liveScoreSummary).match(/(\d+)\s*[-:]\s*(\d+)/);
    if (pair) {
      rawA = parseInt(pair[1], 10);
      rawB = parseInt(pair[2], 10);
    }
  }
  return {
    sA: Number(rawA ?? 0),
    sB: Number(rawB ?? 0)
  };
}

function resolveTeamKey(obj) {
  if (!obj) return '';
  if (typeof obj === 'number' || typeof obj === 'string') return String(obj).trim();
  const numId = obj.internalId ?? obj.internalTeamId ?? obj.teamId;
  if (numId !== undefined && numId !== null && numId !== '') return String(numId);
  if (obj.id !== undefined && obj.id !== null && obj.id !== '') return String(obj.id);
  return String(obj.teamName || obj.name || '').trim().toLowerCase();
}

function aggregateMatchesStats(matches = [], sportSlug = 'pickleball') {
  const isFootball = String(sportSlug || '').toLowerCase().includes('football') || String(sportSlug || '').toLowerCase().includes('soccer');
  const pointsPerWin = isFootball ? 3 : 2;
  const stats = new Map();
  const ensure = (k) => {
    if (!stats.has(k)) {
      stats.set(k, { played: 0, won: 0, lost: 0, drawn: 0, pf: 0, pa: 0, diff: 0, hasScore: false, pts: 0 });
    }
    return stats.get(k);
  };

  for (const m of matches) {
    const st = String(m?.status || '').toUpperCase();
    if (st !== 'COMPLETED' && st !== 'FINISHED') continue;
    const tA = m?.teamA || { id: m?.teamAId || m?.team_a_id, internalId: m?.teamAInternalId, name: m?.teamAName };
    const tB = m?.teamB || { id: m?.teamBId || m?.team_b_id, internalId: m?.teamBInternalId, name: m?.teamBName };
    const kA = resolveTeamKey(tA);
    const kB = resolveTeamKey(tB);
    const isByeMatch = Boolean(m?.isBye || String(m?.resultType || '').toUpperCase() === 'BYE' || (tA && !tB));
    const isWalkover = Boolean(m?.isWalkover || String(m?.resultType || '').toUpperCase() === 'WALKOVER');
    const res = resolveMatchWinnerAndLoser(m);
    const rawA = m?.teamAScore ?? m?.team_a_score ?? m?.scoreA ?? m?.runsA ?? m?.score?.teamA;
    const rawB = m?.teamBScore ?? m?.team_b_score ?? m?.scoreB ?? m?.runsB ?? m?.score?.teamB;
    const hasExplicitScore = (rawA !== undefined && rawA !== null) || (rawB !== undefined && rawB !== null) || Boolean(m?.liveScoreSummary);
    const { sA, sB } = extractMatchScores(m);

    if (kA) {
      const sa = ensure(kA);
      if (!isByeMatch) sa.played += 1;
      if (isByeMatch || (res.winner && resolveTeamKey(res.winner) === kA)) {
        sa.won += 1;
        sa.pts += pointsPerWin;
      } else if (res.isDraw) {
        sa.drawn += 1;
        sa.pts += 1;
      } else if (res.loser && resolveTeamKey(res.loser) === kA) {
        sa.lost += 1;
      }
      if (!isByeMatch && !isWalkover && hasExplicitScore) {
        sa.pf += sA;
        sa.pa += sB;
        sa.diff = sa.pf - sa.pa;
        sa.hasScore = true;
      }
    }
    if (kB) {
      const sb = ensure(kB);
      sb.played += 1;
      if (res.winner && resolveTeamKey(res.winner) === kB) {
        sb.won += 1;
        sb.pts += pointsPerWin;
      } else if (res.isDraw) {
        sb.drawn += 1;
        sb.pts += 1;
      } else if (res.loser && resolveTeamKey(res.loser) === kB) {
        sb.lost += 1;
      }
      if (!isByeMatch && !isWalkover && hasExplicitScore) {
        sb.pf += sB;
        sb.pa += sA;
        sb.diff = sb.pf - sb.pa;
        sb.hasScore = true;
      }
    }
  }
  return stats;
}

function formatMatchDateTime(raw) {
  if (!raw) return '';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return String(raw);
  const str = String(raw);
  const hasTime = /T\d{2}:\d{2}|\s\d{2}:\d{2}/.test(str);
  try {
    const datePart = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
    if (!hasTime) return datePart;
    const timePart = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
    return `${datePart}, ${timePart}`;
  } catch {
    return str;
  }
}

function getStageTableColumns(sportSlug = 'pickleball') {
  const slug = String(sportSlug || '').toLowerCase();
  const isCricket = slug.includes('cricket');
  const isFootball = slug.includes('football') || slug.includes('soccer');

  const cols = [
    { key: 'rank', label: 'Rank', align: 'left', width: 48 },
    { key: 'team', label: 'Team', align: 'left', width: 156 }
  ];
  cols.push(
    { key: 'played', label: 'P', align: 'center', width: 40 },
    { key: 'won', label: 'W', align: 'center', width: 40 },
    { key: 'lost', label: 'L', align: 'center', width: 40 }
  );
  if (isCricket) {
    cols.push({ key: 'nrr', label: 'NRR', align: 'center', width: 64 });
  } else {
    cols.push(
      { key: 'pf', label: isFootball ? 'GF' : 'PF', align: 'center', width: 48 },
      { key: 'pa', label: isFootball ? 'GA' : 'PA', align: 'center', width: 48 },
      { key: 'diff', label: isFootball ? 'GD' : 'Diff', align: 'center', width: 56 }
    );
  }
  cols.push({ key: 'pts', label: 'Pts', align: 'center', width: 48 });
  return cols;
}

function isTeamWithdrawn(teamObj, teams = []) {
  if (String(teamObj?.status || '').toUpperCase() === 'WITHDRAWN') return true;
  const k = resolveTeamKey(teamObj);
  if (!k) return false;
  const found = teams.find((t) => resolveTeamKey(t) === k || String(t.id) === String(teamObj?.id));
  return String(found?.status || '').toUpperCase() === 'WITHDRAWN';
}

function detectDecidingMethod(match, isWalkover, isBye) {
  if (isWalkover) return 'Walkover';
  if (isBye) return 'Bye';
  const explicit = match?.decidingMethod || match?.winReason || match?.resultNote;
  if (explicit) return String(explicit);
  if (match?.isSuperOver || String(match?.resultType || '').toUpperCase() === 'SUPER_OVER') return 'Super Over';
  if (match?.isPenalties || String(match?.resultType || '').toUpperCase() === 'PENALTIES') return 'Penalties';
  if (match?.isTieBreak || String(match?.resultType || '').toUpperCase() === 'TIE_BREAK') return 'Tie-break';
  return null;
}

function resolveStageTies(matches = [], options = {}) {
  const { forceComplete = false } = options;
  const ties = new Map();
  let tieOrder = 0;

  for (const m of matches) {
    const status = String(m?.status || '').toUpperCase();
    if (status === 'CANCELLED' || status === 'ABANDONED') continue;
    const tA = m?.teamA || (m?.teamAId || m?.team_a_id || m?.teamAName ? { id: m?.teamAId || m?.team_a_id, internalId: m?.teamAInternalId, name: m?.teamAName || 'Team A' } : null);
    const tB = m?.teamB || (m?.teamBId || m?.team_b_id || m?.teamBName ? { id: m?.teamBId || m?.team_b_id, internalId: m?.teamBInternalId, name: m?.teamBName || 'Team B' } : null);
    const kA = resolveTeamKey(tA);
    const kB = resolveTeamKey(tB);
    const isByeMatch = Boolean(m?.isBye || String(m?.resultType || '').toUpperCase() === 'BYE' || (tA && !tB));
    const pairKey = (kA && kB) ? (kA < kB ? `${kA}::${kB}` : `${kB}::${kA}`) : `match::${m?.id || m?.matchNumber || tieOrder}`;
    if (!ties.has(pairKey)) {
      tieOrder += 1;
      const teamMap = new Map();
      if (kA) teamMap.set(kA, { team: tA, wins: 0, pts: 0 });
      if (kB) teamMap.set(kB, { team: tB, wins: 0, pts: 0 });
      ties.set(pairKey, {
        tieKey: pairKey,
        matchId: m?.id || null,
        matchNumber: m?.matchNumber || tieOrder,
        teamA: tA,
        teamB: tB,
        placeholderA: m?.placeholderA || null,
        placeholderB: m?.placeholderB || null,
        scheduledAt: m?.scheduledAt || m?.matchDate || m?.date || null,
        scheduledLabel: formatMatchDateTime(m?.scheduledAt || m?.matchDate || m?.date || null),
        venue: m?.venue || m?.courtName || m?.turfName || null,
        teams: teamMap,
        latestMatch: m,
        finishedCount: 0,
        liveCount: 0,
        pendingCount: 0,
        totalCount: 0,
        isWalkover: false,
        isBye: isByeMatch,
        decidingMethod: null
      });
    }
    const tie = ties.get(pairKey);
    tie.totalCount += 1;
    tie.latestMatch = m;
    if (m?.isWalkover || String(m?.resultType || '').toUpperCase() === 'WALKOVER') tie.isWalkover = true;
    if (isByeMatch) tie.isBye = true;

    const method = detectDecidingMethod(m, tie.isWalkover, tie.isBye);
    if (method) tie.decidingMethod = method;

    if (status === 'COMPLETED' || status === 'FINISHED' || isByeMatch) {
      tie.finishedCount += 1;
      if (isByeMatch && tA && !tB && kA) {
        tie.teams.get(kA).wins += 1;
      } else {
        const { sA, sB } = extractMatchScores(m);
        if (kA && tie.teams.has(kA)) tie.teams.get(kA).pts += sA;
        if (kB && tie.teams.has(kB)) tie.teams.get(kB).pts += sB;
        const res = resolveMatchWinnerAndLoser(m);
        if (res.winner) {
          const wKey = resolveTeamKey(res.winner);
          if (tie.teams.has(wKey)) tie.teams.get(wKey).wins += 1;
        }
      }
    } else if (status === 'LIVE') {
      tie.liveCount += 1;
      tie.pendingCount += 1;
    } else {
      tie.pendingCount += 1;
    }
  }

  const results = [];
  for (const tie of ties.values()) {
    const arr = Array.from(tie.teams.values()).sort((a, b) => {
      if (b.wins !== a.wins) return b.wins - a.wins;
      return b.pts - a.pts;
    });
    const clinched = arr.length > 0 && arr[0].wins > tie.totalCount / 2;
    const finished = tie.isBye || (tie.finishedCount > 0 && (tie.pendingCount === 0 || clinched || forceComplete));
    const isLive = !finished && tie.liveCount > 0;
    const isDraw = finished && !tie.isBye && arr.length >= 2 && arr[0].wins === arr[1].wins && arr[0].pts === arr[1].pts;
    const { sA, sB } = extractMatchScores(tie.latestMatch);

    results.push({
      tieKey: tie.tieKey,
      matchId: tie.matchId,
      matchNumber: tie.matchNumber,
      teamA: tie.teamA,
      teamB: tie.teamB,
      placeholderA: tie.placeholderA,
      placeholderB: tie.placeholderB,
      scoreA: tie.latestMatch && (finished || isLive) ? sA : null,
      scoreB: tie.latestMatch && (finished || isLive) ? sB : null,
      scheduledAt: tie.scheduledAt,
      scheduledLabel: tie.scheduledLabel,
      venue: tie.venue,
      status: tie.isBye ? 'BYE' : isLive ? 'LIVE' : finished ? 'COMPLETED' : 'SCHEDULED',
      statusLabel: tie.isBye
        ? 'Bye'
        : isLive
        ? 'Playing now'
        : finished
        ? tie.isWalkover
          ? 'Walkover'
          : 'Completed'
        : 'Awaiting match',
      isWalkover: tie.isWalkover,
      isBye: tie.isBye,
      decidingMethod: tie.decidingMethod,
      finished,
      isLive,
      isDraw,
      winner: finished && !isDraw && arr[0] ? arr[0].team : null,
      loser: finished && !isDraw && arr[1] ? arr[1].team : null
    });
  }
  return results;
}

function getBestThirdPlacedKeys(groupEntries = [], qualifyTopN = 0, bestThirdCount = 0) {
  const keys = new Set();
  if (!bestThirdCount || groupEntries.length <= 1 || qualifyTopN <= 0) return keys;
  const candidates = [];
  for (const [, rows] of groupEntries) {
    if (Array.isArray(rows) && rows[qualifyTopN]) {
      candidates.push(rows[qualifyTopN]);
    }
  }
  candidates.sort((a, b) => {
    const pts = Number(b.points ?? 0) - Number(a.points ?? 0);
    if (pts !== 0) return pts;
    const diff = Number(b.pointDifference ?? b.netRunRate ?? 0) - Number(a.pointDifference ?? a.netRunRate ?? 0);
    if (diff !== 0) return diff;
    const pf = Number(b.pointsScored ?? b.pointsFor ?? 0) - Number(a.pointsScored ?? a.pointsFor ?? 0);
    if (pf !== 0) return pf;
    return Number(b.won ?? 0) - Number(a.won ?? 0);
  });
  for (const c of candidates.slice(0, bestThirdCount)) {
    const k = resolveTeamKey(c);
    if (k) keys.add(k);
  }
  return keys;
}

function getConfirmedQualifiersFromStage(stageObj, groupEntries = [], tournament = {}) {
  if (!stageObj) return [];
  if (KNOCKOUT_STAGE_TYPES.has(stageObj.type)) {
    return resolveStageTies(stageObj.matches || [])
      .filter((t) => t.finished && t.winner)
      .map((t) => t.winner);
  }
  const numGroups = Math.max(1, groupEntries.length || Number(tournament?.numGroups) || 1);
  const totalAdvancing = Number(stageObj.teamsAdvancing) || 0;
  const explicitBestThird = stageObj.bestThirdCount ?? tournament?.bestThirdCount;
  const bestThirdCount = Number(
    explicitBestThird !== undefined && explicitBestThird !== null
      ? explicitBestThird
      : totalAdvancing > 0 && numGroups > 1
      ? totalAdvancing % numGroups
      : 0
  );
  const qualifyTopN = totalAdvancing > 0 ? Math.max(0, Math.floor((totalAdvancing - bestThirdCount) / numGroups)) : 0;
  const bestThirdKeys = getBestThirdPlacedKeys(groupEntries, qualifyTopN, bestThirdCount);
  const confirmed = [];
  for (const [, rows] of groupEntries) {
    if (!Array.isArray(rows)) continue;
    rows.forEach((r, idx) => {
      const k = resolveTeamKey(r);
      const isByRule = stageObj.state === 'completed' && (idx < qualifyTopN || (k && bestThirdKeys.has(k)));
      if (r.isQualified === true || isByRule) {
        confirmed.push(r);
      }
    });
  }
  return confirmed;
}

function detectScoreCorrectionConflict(stages = [], groupEntries = [], tournament = {}) {
  const mainStages = stages.filter((s) => s.type !== 'third_place');
  for (let i = 0; i < mainStages.length - 1; i++) {
    const earlier = mainStages[i];
    const downstream = mainStages[i + 1];
    if (earlier.state !== 'completed') continue;
    const downstreamStarted =
      downstream.state === 'in_progress' ||
      downstream.state === 'completed' ||
      (downstream.matches || []).some((m) => ['LIVE', 'COMPLETED', 'FINISHED'].includes(String(m?.status || '').toUpperCase()));
    if (!downstreamStarted) continue;

    const expectedQualifiers = getConfirmedQualifiersFromStage(earlier, groupEntries, tournament);
    if (expectedQualifiers.length === 0) continue;
    const expectedKeys = new Set(expectedQualifiers.map((q) => resolveTeamKey(q)).filter(Boolean));

    const downstreamKeys = new Set();
    for (const m of downstream.matches || []) {
      const kA = resolveTeamKey(m?.teamA || { id: m?.teamAId || m?.team_a_id, internalId: m?.teamAInternalId, name: m?.teamAName });
      const kB = resolveTeamKey(m?.teamB || { id: m?.teamBId || m?.team_b_id, internalId: m?.teamBInternalId, name: m?.teamBName });
      if (kA) downstreamKeys.add(kA);
      if (kB) downstreamKeys.add(kB);
    }
    if (downstreamKeys.size === 0) continue;

    const hasMismatch = Array.from(downstreamKeys).some((dk) => !expectedKeys.has(dk));
    if (hasMismatch) {
      return {
        hasConflict: true,
        earlierStageType: earlier.type,
        earlierStageLabel: earlier.label,
        downstreamStageType: downstream.type,
        downstreamStageLabel: downstream.label,
        message: `A score update in ${earlier.label} changed the qualifiers, but ${downstream.label} has already started. Admin confirmation is required before recalculating.`
      };
    }
  }
  return null;
}

/**
 * Shared Stage View selector for BOTH Web and Mobile.
 * Guarantees each stage tab tells only the story of THAT stage.
 */
function getStageView(params = {}, stageId) {
  const { tournament = {}, stages = null, teams = [], fixtures = [], standings = [] } = params;
  const progress = params.progress || computeTournamentProgress({ tournament, stages, teams, fixtures, standings });
  const stageProgress = progress.stages || [];
  const mainStages = stageProgress.filter((s) => s.type !== 'third_place');

  let stageObj = stageProgress.find((s) => s.type === stageId) ||
    (stageId === 'league' ? stageProgress.find((s) => s.type === 'group') : null) ||
    (stageId === 'group' ? stageProgress.find((s) => s.type === 'league') : null);
  if (!stageObj) {
    stageObj = {
      type: stageId,
      label: getStageLabel(stageId),
      matches: [],
      totalMatches: 0,
      completedMatches: 0,
      liveMatches: 0,
      state: 'upcoming',
      teamsEntering: stageId === 'final' ? 2 : stageId === 'semi_final' ? 4 : stageId === 'quarter_final' ? 8 : teams.length,
      teamsAdvancing: stageId === 'final' ? 1 : stageId === 'semi_final' ? 2 : stageId === 'quarter_final' ? 4 : 0
    };
  }

  let groupEntries = [];
  if (standings && (standings.groups || standings.standings)) {
    const map = standings.groups || standings.standings || {};
    groupEntries = Object.entries(map).sort(([a], [b]) => a.localeCompare(b));
  } else if (Array.isArray(standings) && standings.length > 0) {
    groupEntries = [['LEAGUE', standings]];
  }

  const mainIdx = mainStages.findIndex((s) => s.type === stageId);
  const prevStage =
    stageId === 'third_place'
      ? stageProgress.find((s) => s.type === 'semi_final') || null
      : mainIdx > 0
      ? mainStages[mainIdx - 1]
      : null;
  const nextStage =
    stageId === 'third_place'
      ? null
      : mainIdx >= 0 && mainIdx < mainStages.length - 1
      ? mainStages[mainIdx + 1]
      : null;

  const isKnockout = KNOCKOUT_STAGE_TYPES.has(stageId);
  const expectedCount =
    Number(stageObj.teamsEntering) ||
    (stageId === 'final' || stageId === 'third_place'
      ? 2
      : stageId === 'semi_final'
      ? 4
      : stageId === 'quarter_final'
      ? 8
      : stageId === 'round_of_16'
      ? 16
      : teams.length || 0);

  const prevConfirmed = prevStage ? getConfirmedQualifiersFromStage(prevStage, groupEntries, tournament) : [];
  const scoreCorrectionWarning = detectScoreCorrectionConflict(stageProgress, groupEntries, tournament);

  // Locking rule: non-first stages without matches and whose previous stage is not completed are locked
  const isLocked = Boolean(
    isKnockout &&
      prevStage &&
      (stageObj.matches || []).length === 0 &&
      prevStage.state !== 'completed'
  );

  if (isLocked) {
    const decidedCount = Math.min(expectedCount || prevConfirmed.length, prevConfirmed.length);
    return {
      stageId,
      stageLabel: stageObj.label,
      sectionTitle: stageId === 'final' ? 'Final match' : stageObj.label,
      isKnockout,
      isLocked: true,
      lockedReason: `Starts after ${prevStage.label}`,
      lockedMessage: `Teams will appear here once ${prevStage.label} is complete.`,
      decidedCount,
      expectedCount,
      prevStageLabel: prevStage.label,
      nextStageLabel: nextStage?.label || null,
      headerSummary: `${decidedCount} of ${expectedCount} teams decided so far`,
      advancingRuleText: '',
      ties: [],
      thirdPlaceTies: [],
      teams: [],
      tables: [],
      hasLiveMatches: false,
      scoreCorrectionWarning
    };
  }

  // LEAGUE / GROUP VIEW (strictly scoped to league/group story)
  if (!isKnockout) {
    const numGroups = Math.max(1, groupEntries.length || Number(tournament?.numGroups) || 1);
    const totalAdvancing = Number(stageObj.teamsAdvancing) || 0;
    const explicitBestThird = stageObj.bestThirdCount ?? tournament?.bestThirdCount;
    const bestThirdCount = Number(
      explicitBestThird !== undefined && explicitBestThird !== null
        ? explicitBestThird
        : totalAdvancing > 0 && numGroups > 1
        ? totalAdvancing % numGroups
        : 0
    );
    const qualifyTopN = totalAdvancing > 0 ? Math.max(0, Math.floor((totalAdvancing - bestThirdCount) / numGroups)) : 0;
    const bestThirdKeys = getBestThirdPlacedKeys(groupEntries, qualifyTopN, bestThirdCount);
    const nextLabel = nextStage?.label || 'the next stage';
    const stageHasStarted = stageObj.completedMatches > 0 || stageObj.liveMatches > 0;

    // Live teams in league/group matches
    const liveKeys = new Set();
    for (const m of stageObj.matches || []) {
      if (String(m?.status || '').toUpperCase() === 'LIVE') {
        const kA = resolveTeamKey(m?.teamA || { id: m?.teamAId || m?.team_a_id, internalId: m?.teamAInternalId, name: m?.teamAName });
        const kB = resolveTeamKey(m?.teamB || { id: m?.teamBId || m?.team_b_id, internalId: m?.teamBInternalId, name: m?.teamBName });
        if (kA) liveKeys.add(kA);
        if (kB) liveKeys.add(kB);
      }
    }

    const leagueMatches = (stageObj.matches || []).filter((m) => ['COMPLETED', 'FINISHED'].includes(String(m?.status || '').toUpperCase()));
    const leagueSportSlug = tournament?.sport?.slug || tournament?.sportSlug || tournament?.sport?.name || 'pickleball';
    const isCricketSport = String(leagueSportSlug).toLowerCase().includes('cricket');
    const leagueStatsMap = !isCricketSport && leagueMatches.length > 0 ? aggregateMatchesStats(leagueMatches, leagueSportSlug) : null;

    let totalTeamsInStage = 0;
    let confirmedQualCount = 0;

    const tables = groupEntries.map(([groupName, rows]) => {
      const safeRows = Array.isArray(rows) ? [...rows] : [];
      const allTeamsCovered =
        leagueStatsMap &&
        safeRows.every((r) => !Number(r.played) || leagueStatsMap.has(resolveTeamKey(r)));
      const adjustedRows = allTeamsCovered
        ? safeRows
            .map((r) => {
              const k = resolveTeamKey(r);
              const ls = k ? leagueStatsMap.get(k) : null;
              if (!ls) return r;
              return {
                ...r,
                played: ls.played,
                won: ls.won,
                lost: ls.lost,
                pointsScored: ls.hasScore ? ls.pf : (r.pointsScored ?? 0),
                pointsConceded: ls.hasScore ? ls.pa : (r.pointsConceded ?? 0),
                pointDifference: ls.hasScore ? ls.diff : (r.pointDifference ?? 0),
                points: ls.pts
              };
            })
            .sort((a, b) => {
              const ptsDiff = Number(b.points ?? 0) - Number(a.points ?? 0);
              if (ptsDiff !== 0) return ptsDiff;
              const diffDelta = Number(b.pointDifference ?? b.netRunRate ?? 0) - Number(a.pointDifference ?? a.netRunRate ?? 0);
              if (diffDelta !== 0) return diffDelta;
              const pfDelta = Number(b.pointsScored ?? b.pointsFor ?? 0) - Number(a.pointsScored ?? a.pointsFor ?? 0);
              if (pfDelta !== 0) return pfDelta;
              return Number(b.won ?? 0) - Number(a.won ?? 0);
            })
        : safeRows;

      totalTeamsInStage += adjustedRows.length;
      const mappedRows = adjustedRows.map((r, idx) => {
        const k = resolveTeamKey(r);
        let statusInfo;
        if (isTeamWithdrawn(r, teams)) {
          statusInfo = { badge: 'Withdrawn', tone: 'muted', icon: 'withdraw' };
        } else if (k && liveKeys.has(k)) {
          statusInfo = { badge: 'Playing now', tone: 'live', icon: 'live' };
        } else if (stageObj.state === 'completed' || r.isQualified === true || r.isEliminated === true) {
          const isQual = r.isQualified === true || (stageObj.state === 'completed' && (idx < qualifyTopN || (k && bestThirdKeys.has(k))));
          if (isQual) {
            confirmedQualCount += 1;
            statusInfo = { badge: `Qualified for ${nextLabel}`, tone: 'qualified', icon: 'check' };
          } else {
            statusInfo = { badge: `Eliminated in ${stageObj.label}`, tone: 'eliminated', icon: 'eliminated' };
          }
        } else if ((stageHasStarted || Number(r.played || 0) > 0) && (idx < qualifyTopN || (k && bestThirdKeys.has(k)))) {
          statusInfo = { badge: 'In qualifying position', tone: 'provisional', icon: 'provisional' };
        } else {
          statusInfo = { badge: 'Awaiting match', tone: 'neutral', icon: 'clock' };
        }
        return {
          ...r,
          rank: r.rank || idx + 1,
          statusInfo
        };
      });

      const title =
        groupName === 'LEAGUE'
          ? 'League Standings'
          : String(groupName).startsWith('Group')
          ? `${groupName} Standings`
          : `Group ${groupName} Standings`;

      return {
        key: groupName,
        title,
        rows: mappedRows,
        qualifyTopN,
        bestThirdCount,
        qualLabel:
          qualifyTopN > 0
            ? `Qualification line: top ${qualifyTopN}${bestThirdCount > 0 ? ` (+ ${bestThirdCount} best 3rd)` : ''} for ${nextLabel}`
            : null
      };
    });

    let advancingRuleText = '';
    if (totalAdvancing > 0) {
      if (numGroups > 1 && bestThirdCount > 0) {
        advancingRuleText = `Top ${qualifyTopN} from each group plus ${bestThirdCount} best third-placed team${bestThirdCount === 1 ? '' : 's'} advance to ${nextLabel}.`;
      } else if (numGroups > 1 && qualifyTopN > 0) {
        advancingRuleText = `Top ${qualifyTopN} from each group advance to ${nextLabel}.`;
      } else {
        advancingRuleText = `Top ${totalAdvancing} team${totalAdvancing === 1 ? '' : 's'} advance to ${nextLabel}.`;
      }
    }

    const headerSummary =
      stageObj.state === 'completed'
        ? `${confirmedQualCount} of ${totalTeamsInStage} teams qualified for ${nextLabel}`
        : stageObj.totalMatches > 0
        ? `${stageObj.completedMatches} of ${stageObj.totalMatches} matches completed`
        : `${totalTeamsInStage || expectedCount} teams competing`;

    return {
      stageId,
      stageLabel: stageObj.label,
      sectionTitle: stageObj.label,
      isKnockout: false,
      isLocked: false,
      lockedReason: null,
      lockedMessage: null,
      decidedCount: confirmedQualCount,
      expectedCount: totalTeamsInStage || expectedCount,
      prevStageLabel: null,
      nextStageLabel: nextStage?.label || null,
      headerSummary,
      advancingRuleText,
      ties: [],
      thirdPlaceTies: [],
      teams: [],
      tables,
      hasLiveMatches: stageObj.liveMatches > 0,
      scoreCorrectionWarning
    };
  }

  // KNOCKOUT STAGE VIEW (only teams in THIS stage + TBD placeholders)
  const ties = resolveStageTies(stageObj.matches || []);
  const thirdPlaceStage = stageId === 'final' ? stageProgress.find((s) => s.type === 'third_place') : null;
  const thirdPlaceTies = thirdPlaceStage ? resolveStageTies(thirdPlaceStage.matches || []) : [];

  const stageTeamsMap = new Map();
  const addStageTeam = (teamObj, statusInfo) => {
    if (!teamObj) return;
    const k = resolveTeamKey(teamObj);
    if (!k) return;
    if (!stageTeamsMap.has(k)) {
      stageTeamsMap.set(k, {
        id: teamObj.internalId || teamObj.teamId || teamObj.id || k,
        name: teamObj.teamName || teamObj.name || 'Team',
        isPlaceholder: false,
        statusInfo
      });
    } else if (statusInfo) {
      // Live or completed overrides scheduled
      const cur = stageTeamsMap.get(k);
      if (cur.statusInfo?.tone === 'neutral' || statusInfo.tone === 'live' || statusInfo.tone === 'qualified' || statusInfo.tone === 'eliminated' || statusInfo.tone === 'gold' || statusInfo.tone === 'silver') {
        cur.statusInfo = statusInfo;
      }
    }
  };

  for (const tie of ties) {
    const tAWithdrawn = isTeamWithdrawn(tie.teamA, teams);
    const tBWithdrawn = isTeamWithdrawn(tie.teamB, teams);

    if (tie.isLive) {
      if (tie.teamA) addStageTeam(tie.teamA, tAWithdrawn ? { badge: 'Withdrawn', tone: 'muted', icon: 'withdraw' } : { badge: 'Playing now', tone: 'live', icon: 'live' });
      if (tie.teamB) addStageTeam(tie.teamB, tBWithdrawn ? { badge: 'Withdrawn', tone: 'muted', icon: 'withdraw' } : { badge: 'Playing now', tone: 'live', icon: 'live' });
    } else if (tie.finished) {
      if (stageId === 'final') {
        if (tie.winner) addStageTeam(tie.winner, { badge: 'Winner', tone: 'gold', icon: 'trophy' });
        if (tie.loser) addStageTeam(tie.loser, { badge: 'Runner-up', tone: 'silver', icon: 'medal' });
      } else {
        if (tie.winner) {
          const winBadge = tie.isWalkover
            ? 'Qualified by walkover'
            : tie.isBye
            ? 'Bye'
            : `Qualified for ${nextStage?.label || 'next stage'}`;
          addStageTeam(tie.winner, { badge: winBadge, tone: 'qualified', icon: 'check' });
        }
        if (tie.loser) {
          addStageTeam(tie.loser, { badge: `Eliminated in ${stageObj.label}`, tone: 'eliminated', icon: 'eliminated' });
        }
      }
    } else {
      if (tie.teamA) addStageTeam(tie.teamA, tAWithdrawn ? { badge: 'Withdrawn', tone: 'muted', icon: 'withdraw' } : { badge: 'Awaiting match', tone: 'neutral', icon: 'clock' });
      if (tie.teamB) addStageTeam(tie.teamB, tBWithdrawn ? { badge: 'Withdrawn', tone: 'muted', icon: 'withdraw' } : { badge: 'Awaiting match', tone: 'neutral', icon: 'clock' });
    }
  }

  // If no ties exist yet for this unlocked stage, seed from confirmed qualifiers of previous stage
  if (ties.length === 0 && prevConfirmed.length > 0) {
    for (const qt of prevConfirmed) {
      addStageTeam(qt, { badge: 'Awaiting match', tone: 'neutral', icon: 'clock' });
    }
  }

  const stageTeams = Array.from(stageTeamsMap.values());
  const decidedCount = stageTeams.length;
  for (let slot = decidedCount + 1; slot <= expectedCount; slot++) {
    const tbdName =
      prevStage && KNOCKOUT_STAGE_TYPES.has(prevStage.type)
        ? `To be decided: winner of ${prevStage.label} ${slot}`
        : prevStage
        ? `To be decided: qualifier from ${prevStage.label}`
        : `To be decided`;
    stageTeams.push({
      id: `tbd-${stageId}-${slot}`,
      name: tbdName,
      isPlaceholder: true,
      statusInfo: { badge: 'Awaiting match', tone: 'neutral', icon: 'clock' }
    });
  }

  // Build per-stage stats table for knockout stage (ONLY teams in this stage)
  const sportSlug = tournament?.sport?.slug || tournament?.sportSlug || tournament?.sport?.name || 'pickleball';
  const isFootball = String(sportSlug).toLowerCase().includes('football') || String(sportSlug).toLowerCase().includes('soccer');
  const pointsPerWin = isFootball ? 3 : 2;

  const seedMap = new Map();
  (progress.flatStandings || []).forEach((r, idx) => {
    const rk = resolveTeamKey(r);
    if (rk && !seedMap.has(rk)) {
      seedMap.set(rk, Number(r.rank || r.position || idx + 1));
    }
  });

  const stageStatsMap = new Map();
  const ensureStat = (k) => {
    if (!stageStatsMap.has(k)) {
      stageStatsMap.set(k, { played: 0, won: 0, lost: 0, pf: 0, pa: 0, hasScore: false, pts: 0 });
    }
    return stageStatsMap.get(k);
  };

  for (const m of stageObj.matches || []) {
    const st = String(m?.status || '').toUpperCase();
    if (st !== 'COMPLETED' && st !== 'FINISHED') continue;
    const tA = m?.teamA || { id: m?.teamAId || m?.team_a_id, internalId: m?.teamAInternalId, name: m?.teamAName };
    const tB = m?.teamB || { id: m?.teamBId || m?.team_b_id, internalId: m?.teamBInternalId, name: m?.teamBName };
    const kA = resolveTeamKey(tA);
    const kB = resolveTeamKey(tB);
    const isByeMatch = Boolean(m?.isBye || String(m?.resultType || '').toUpperCase() === 'BYE' || (tA && !tB));
    const isWalkover = Boolean(m?.isWalkover || String(m?.resultType || '').toUpperCase() === 'WALKOVER');
    const res = resolveMatchWinnerAndLoser(m);
    const rawA = m?.teamAScore ?? m?.team_a_score ?? m?.scoreA ?? m?.runsA ?? m?.score?.teamA;
    const rawB = m?.teamBScore ?? m?.team_b_score ?? m?.scoreB ?? m?.runsB ?? m?.score?.teamB;
    const hasExplicitScore = (rawA !== undefined && rawA !== null) || (rawB !== undefined && rawB !== null) || Boolean(m?.liveScoreSummary);
    const { sA, sB } = extractMatchScores(m);

    if (kA) {
      const sa = ensureStat(kA);
      if (!isByeMatch) sa.played += 1;
      if (isByeMatch || (res.winner && resolveTeamKey(res.winner) === kA)) {
        sa.won += 1;
        sa.pts += pointsPerWin;
      } else if (res.isDraw) {
        sa.pts += 1;
      } else if (res.loser && resolveTeamKey(res.loser) === kA) {
        sa.lost += 1;
      }
      if (!isByeMatch && !isWalkover && hasExplicitScore) {
        sa.pf += sA;
        sa.pa += sB;
        sa.hasScore = true;
      }
    }
    if (kB) {
      const sb = ensureStat(kB);
      sb.played += 1;
      if (res.winner && resolveTeamKey(res.winner) === kB) {
        sb.won += 1;
        sb.pts += pointsPerWin;
      } else if (res.isDraw) {
        sb.pts += 1;
      } else if (res.loser && resolveTeamKey(res.loser) === kB) {
        sb.lost += 1;
      }
      if (!isByeMatch && !isWalkover && hasExplicitScore) {
        sb.pf += sB;
        sb.pa += sA;
        sb.hasScore = true;
      }
    }
  }

  const getTier = (t) => {
    if (t.isPlaceholder) return 3;
    const tone = t.statusInfo?.tone;
    if (tone === 'qualified' || tone === 'gold') return 0;
    if (tone === 'live' || tone === 'neutral') return 1;
    return 2;
  };

  const stageTableRows = stageTeams.map((t) => {
    if (t.isPlaceholder) {
      return {
        ...t,
        teamName: t.name,
        seed: null,
        played: '–',
        won: '–',
        lost: '–',
        pf: '–',
        pa: '–',
        diff: '–',
        nrr: '–',
        pts: '–',
        _tier: 3
      };
    }
    const k = resolveTeamKey(t);
    const st = stageStatsMap.get(k) || { played: 0, won: 0, lost: 0, pf: 0, pa: 0, hasScore: false, pts: 0 };
    const seed = seedMap.has(k) ? seedMap.get(k) : null;
    const diffNum = st.hasScore ? st.pf - st.pa : null;
    return {
      ...t,
      teamId: t.id,
      teamName: t.name,
      seed,
      played: st.played,
      won: st.won,
      lost: st.lost,
      pf: st.hasScore ? st.pf : '–',
      pa: st.hasScore ? st.pa : '–',
      diff: diffNum !== null ? diffNum : '–',
      nrr: diffNum !== null ? Number((diffNum / Math.max(1, st.played || 1)).toFixed(2)) : '–',
      pts: st.pts,
      _tier: getTier(t)
    };
  });

  stageTableRows.sort((a, b) => {
    if (a._tier !== b._tier) return a._tier - b._tier;
    if (a._tier === 3) return 0;
    const ptsDiff = (Number(b.pts) || 0) - (Number(a.pts) || 0);
    if (ptsDiff !== 0) return ptsDiff;
    const diffB = b.diff === '–' ? -999999 : Number(b.diff);
    const diffA = a.diff === '–' ? -999999 : Number(a.diff);
    if (diffB !== diffA) return diffB - diffA;
    const pfB = b.pf === '–' ? -999999 : Number(b.pf);
    const pfA = a.pf === '–' ? -999999 : Number(a.pf);
    if (pfB !== pfA) return pfB - pfA;
    return (a.seed ?? 999) - (b.seed ?? 999);
  });

  const rankedStageTableRows = stageTableRows.map((r, idx) => ({
    ...r,
    rank: r.isPlaceholder ? '–' : idx + 1
  }));

  const hasSeed = rankedStageTableRows.some((r) => r.seed !== null && r.seed !== undefined);
  const qualifiedRowCount = rankedStageTableRows.filter((r) => r._tier === 0).length;
  const qualificationLineIndex =
    qualifiedRowCount > 0 && qualifiedRowCount < rankedStageTableRows.length ? qualifiedRowCount : -1;
  const qualificationLineText =
    qualificationLineIndex > 0
      ? stageId === 'final'
        ? 'Winner'
        : `Qualified for ${nextStage?.label || 'next stage'}`
      : null;

  const stageTable = {
    title: 'Stage stats',
    columns: getStageTableColumns(sportSlug, hasSeed),
    hasSeed,
    rows: rankedStageTableRows,
    qualificationLineIndex,
    qualificationLineText
  };

  const advancingTarget = Number(stageObj.teamsAdvancing) || (stageId === 'final' ? 1 : Math.max(1, Math.floor(expectedCount / 2)));
  const qualifiedCount = ties.filter((t) => t.finished && t.winner).length;

  let headerSummary = '';
  if (stageId === 'final') {
    const finalTie = ties[0];
    if (finalTie?.finished && finalTie?.winner) {
      headerSummary = `Final completed • ${finalTie.winner.name || finalTie.winner.teamName || 'Winner'} won`;
    } else if (ties.some((t) => t.isLive)) {
      headerSummary = 'Final match in progress';
    } else {
      headerSummary = `${decidedCount} of 2 finalists decided`;
    }
  } else if (stageId === 'third_place') {
    const tpTie = ties[0];
    headerSummary = tpTie?.finished && tpTie?.winner
      ? `Third place decided • ${tpTie.winner.name || tpTie.winner.teamName}`
      : `${ties.length} third-place match`;
  } else {
    headerSummary = `${qualifiedCount} of ${advancingTarget} teams have qualified for the ${nextStage?.label || 'next stage'}`;
  }

  const advancingRuleText =
    stageId === 'final'
      ? 'Winner claims the tournament title.'
      : nextStage
      ? `Winners of each ${stageObj.label} tie advance to ${nextStage.label}.`
      : '';

  return {
    stageId,
    stageLabel: stageObj.label,
    sectionTitle: stageId === 'final' ? 'Final match' : stageObj.label,
    isKnockout: true,
    isLocked: false,
    lockedReason: null,
    lockedMessage: null,
    decidedCount,
    expectedCount,
    prevStageLabel: prevStage?.label || null,
    nextStageLabel: nextStage?.label || null,
    headerSummary,
    advancingRuleText,
    ties,
    thirdPlaceTies,
    teams: stageTeams,
    stageTable,
    tables: [],
    hasLiveMatches: ties.some((t) => t.isLive) || thirdPlaceTies.some((t) => t.isLive),
    scoreCorrectionWarning
  };
}

module.exports = {
  STAGE_LABELS,
  STAGE_TEMPLATES,
  getStageLabel,
  getDefaultStagesForFormat,
  formatStageSummary,
  validateStages,
  computeTournamentProgress,
  getStageView,
  getStageTableColumns,
  formatMatchDateTime,
  resolveStageTies,
  isoToDisplayDate,
  displayDateToIso
};
