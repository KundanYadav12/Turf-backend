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

  return {
    stages: stageProgress,
    overallStatus,
    bannerText,
    podium: { champion, runnerUp, thirdPlace },
    flatStandings,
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

module.exports = {
  STAGE_LABELS,
  STAGE_TEMPLATES,
  getStageLabel,
  getDefaultStagesForFormat,
  formatStageSummary,
  validateStages,
  computeTournamentProgress,
  isoToDisplayDate,
  displayDateToIso
};
