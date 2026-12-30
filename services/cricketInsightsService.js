const db = require('../config/database');
const { resolveTournamentStrict } = require('./tournamentService');

function formatOversFromBalls(balls) {
  const b = Number(balls) || 0;
  return `${Math.floor(b / 6)}.${b % 6}`;
}

/**
 * Computes CricHeroes-style Overall Stats, Boundaries Tracker & Leaderboard (BAT, BOWL, FIELD, MVP)
 * strictly for Cricket tournaments using relational cricket_innings, cricket_overs, and cricket_balls.
 */
async function getCricketTournamentInsights(tournamentPublicId) {
  const tournament = await resolveTournamentStrict(tournamentPublicId);

  const matchRows = await db.query(
    `SELECT id, uuid, match_date, status, sport_state, team_a_id, team_b_id
     FROM tournament_matches
     WHERE tournament_id = ?`,
    [tournament.id]
  );

  const matchMetaMap = new Map();
  const formatMatchDate = (d) => {
    if (!d) return '';
    try {
      return new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: '2-digit' });
    } catch {
      return String(d).slice(0, 10);
    }
  };
  for (const mr of matchRows || []) {
    matchMetaMap.set(Number(mr.id), {
      uuid: mr.uuid,
      date: formatMatchDate(mr.match_date)
    });
  }

  const matchIds = (matchRows || []).map((m) => m.id);
  const completedOrLiveCount = (matchRows || []).filter((m) =>
    ['COMPLETED', 'LIVE', 'INNINGS_BREAK'].includes(String(m.status || '').toUpperCase())
  ).length;

  if (matchIds.length === 0) {
    return {
      tournamentId: tournament.uuid,
      overall: {
        matches: 0, innings: 0, runs: 0, wickets: 0, balls: 0, extras: 0,
        fours: 0, sixes: 0, fifties: 0, hundreds: 0, fiftyPartnerships: 0, hundredPartnerships: 0,
        maidens: 0, dotBalls: 0, catches: 0, stumpings: 0,
        bdryPct: '0.00', bdryFreq: '0.00', dbFreq: '0.00', dbPct: '0.00'
      },
      boundaries: {
        totalFours: 0, totalSixes: 0, lastFour: null, lastSix: null,
        foursLeaderboard: [], sixesLeaderboard: []
      },
      leaderboard: { bat: [], bowl: [], field: [], mvp: [] }
    };
  }

  const matchPlaceholders = matchIds.map(() => '?').join(',');

  const inningsRows = await db.query(
    `SELECT ci.id, ci.match_id, ci.batting_team_id, ci.bowling_team_id,
            ci.total_runs, ci.total_wickets, ci.total_overs_bowled,
            tBat.name AS batting_team_name, tBowl.name AS bowling_team_name
     FROM cricket_innings ci
     LEFT JOIN teams tBat ON ci.batting_team_id = tBat.id
     LEFT JOIN teams tBowl ON ci.bowling_team_id = tBowl.id
     WHERE ci.match_id IN (${matchPlaceholders})`,
    matchIds
  );

  const overRows = await db.query(
    `SELECT co.id, co.innings_id, co.bowler_id, co.total_runs, co.wickets_in_over
     FROM cricket_overs co
     JOIN cricket_innings ci ON co.innings_id = ci.id
     WHERE ci.match_id IN (${matchPlaceholders})`,
    matchIds
  );

  let ballRows;
  try {
    ballRows = await db.query(
      `SELECT cb.id, cb.match_id, cb.innings_id, cb.over_id,
              cb.striker_id, cb.non_striker_id, cb.bowler_id,
              cb.runs_scored, cb.is_wide, cb.is_no_ball, cb.is_bye, cb.is_leg_bye,
              cb.is_wicket, cb.wicket_type, cb.dismissed_player_id, cb.extra_runs,
              COALESCE(cb.bonus_runs, 0) AS bonus_runs, COALESCE(cb.penalty_runs, 0) AS penalty_runs,
              uBat.full_name AS batter_name, uBat.profile_photo AS batter_photo,
              uBowl.full_name AS bowler_name, uBowl.profile_photo AS bowler_photo,
              tBat.name AS batting_team_name, tBowl.name AS bowling_team_name
       FROM cricket_balls cb
       LEFT JOIN users uBat ON cb.striker_id = uBat.id
       LEFT JOIN users uBowl ON cb.bowler_id = uBowl.id
       LEFT JOIN cricket_innings ci ON cb.innings_id = ci.id
       LEFT JOIN teams tBat ON ci.batting_team_id = tBat.id
       LEFT JOIN teams tBowl ON ci.bowling_team_id = tBowl.id
       WHERE cb.match_id IN (${matchPlaceholders})
       ORDER BY cb.id ASC`,
      matchIds
    );
  } catch (qErr) {
    if (qErr && (qErr.code === 'ER_BAD_FIELD_ERROR' || String(qErr.message || '').includes('Unknown column'))) {
      ballRows = await db.query(
        `SELECT cb.id, cb.match_id, cb.innings_id, cb.over_id,
                cb.striker_id, cb.non_striker_id, cb.bowler_id,
                cb.runs_scored, cb.is_wide, cb.is_no_ball, cb.is_bye, cb.is_leg_bye,
                cb.is_wicket, cb.wicket_type, cb.dismissed_player_id, cb.extra_runs,
                0 AS bonus_runs, 0 AS penalty_runs,
                uBat.full_name AS batter_name, uBat.profile_photo AS batter_photo,
                uBowl.full_name AS bowler_name, uBowl.profile_photo AS bowler_photo,
                tBat.name AS batting_team_name, tBowl.name AS bowling_team_name
         FROM cricket_balls cb
         LEFT JOIN users uBat ON cb.striker_id = uBat.id
         LEFT JOIN users uBowl ON cb.bowler_id = uBowl.id
         LEFT JOIN cricket_innings ci ON cb.innings_id = ci.id
         LEFT JOIN teams tBat ON ci.batting_team_id = tBat.id
         LEFT JOIN teams tBowl ON ci.bowling_team_id = tBowl.id
         WHERE cb.match_id IN (${matchPlaceholders})
         ORDER BY cb.id ASC`,
        matchIds
      );
    } else {
      throw qErr;
    }
  }

  let totalRuns = 0;
  let totalWickets = 0;
  let totalBalls = 0;
  let totalExtras = 0;
  let totalFours = 0;
  let totalSixes = 0;
  let dotBalls = 0;
  let catches = 0;
  let stumpings = 0;
  let lastFour = null;
  let lastSix = null;

  const overLegalBallCounts = new Map();
  const batMap = new Map();
  const bowlMap = new Map();
  const fieldMap = new Map();
  const batInningsRuns = new Map(); // `${inningsId}:${playerId}` -> runs
  const currentPartnershipByInnings = new Map(); // inningsId -> current partnership runs
  const allPartnerships = [];

  const ensurePlayer = (map, id, name, teamName, photo, defaults) => {
    const key = Number(id);
    if (!key) return null;
    if (!map.has(key)) {
      map.set(key, {
        playerId: key,
        name: name || `Player #${key}`,
        teamName: teamName || '',
        photo: photo || null,
        ...defaults
      });
    }
    return map.get(key);
  };

  for (const b of ballRows || []) {
    const runsScored = Number(b.runs_scored) || 0;
    const extraRuns = Number(b.extra_runs) || 0;
    const bonusRuns = Number(b.bonus_runs) || 0;
    const penaltyRuns = Number(b.penalty_runs) || 0;
    const isWide = Boolean(b.is_wide);
    const isNoBall = Boolean(b.is_no_ball);
    const isBye = Boolean(b.is_bye);
    const isLegBye = Boolean(b.is_leg_bye);
    const isLegal = !isWide && !isNoBall;
    const isWicket = Boolean(b.is_wicket);

    const ballNetTeamRuns = runsScored + extraRuns + bonusRuns - penaltyRuns;
    totalRuns = Math.max(0, totalRuns + ballNetTeamRuns);
    totalExtras += extraRuns;

    // Track partnership runs per innings
    const nextPartnership = Math.max(0, (currentPartnershipByInnings.get(b.innings_id) || 0) + ballNetTeamRuns);
    if (isWicket) {
      allPartnerships.push(nextPartnership);
      currentPartnershipByInnings.set(b.innings_id, 0);
    } else {
      currentPartnershipByInnings.set(b.innings_id, nextPartnership);
    }
    if (isLegal) {
      totalBalls += 1;
      if (b.over_id) {
        overLegalBallCounts.set(b.over_id, (overLegalBallCounts.get(b.over_id) || 0) + 1);
      }
    }
    if (isLegal && runsScored === 0 && !isBye && !isLegBye) {
      dotBalls += 1;
    }
    if (runsScored === 4) {
      totalFours += 1;
      lastFour = { playerId: b.striker_id, name: b.batter_name || 'Batter', playerName: b.batter_name || 'Batter', teamName: b.batting_team_name || '' };
    }
    if (runsScored === 6) {
      totalSixes += 1;
      lastSix = { playerId: b.striker_id, name: b.batter_name || 'Batter', playerName: b.batter_name || 'Batter', teamName: b.batting_team_name || '' };
    }
    if (isWicket) {
      totalWickets += 1;
      const wType = String(b.wicket_type || '').toUpperCase();
      if (wType === 'CAUGHT' || wType.includes('CAUGHT')) catches += 1;
      if (wType === 'STUMPED' || wType.includes('STUMP')) stumpings += 1;
    }

    // Batter aggregation
    const batEntry = ensurePlayer(batMap, b.striker_id, b.batter_name, b.batting_team_name, b.batter_photo, {
      inningsSet: new Set(),
      dismissedSet: new Set(),
      matchInnings: new Map(),
      runs: 0,
      balls: 0,
      fours: 0,
      sixes: 0
    });
    if (batEntry) {
      batEntry.inningsSet.add(b.innings_id);
      batEntry.runs += runsScored;
      if (isLegal) batEntry.balls += 1;
      if (runsScored === 4) batEntry.fours += 1;
      if (runsScored === 6) batEntry.sixes += 1;
      const innKey = `${b.innings_id}:${b.striker_id}`;
      batInningsRuns.set(innKey, (batInningsRuns.get(innKey) || 0) + runsScored);

      if (!batEntry.matchInnings.has(b.innings_id)) {
        const mm = matchMetaMap.get(Number(b.match_id)) || {};
        batEntry.matchInnings.set(b.innings_id, {
          inningsId: b.innings_id,
          matchUuid: mm.uuid || '',
          date: mm.date || '',
          opponent: b.bowling_team_name || 'Opponent',
          runs: 0,
          balls: 0,
          fours: 0,
          sixes: 0,
          notOut: true
        });
      }
      const bm = batEntry.matchInnings.get(b.innings_id);
      bm.runs += runsScored;
      if (isLegal) bm.balls += 1;
      if (runsScored === 4) bm.fours += 1;
      if (runsScored === 6) bm.sixes += 1;
    }

    if (isWicket) {
      const disId = Number(b.dismissed_player_id || b.striker_id);
      const disEntry = disId ? batMap.get(disId) : null;
      if (disEntry) {
        disEntry.dismissedSet.add(b.innings_id);
        const disInn = disEntry.matchInnings.get(b.innings_id);
        if (disInn) disInn.notOut = false;
      }
    }

    // Bowler aggregation
    const bowlEntry = ensurePlayer(bowlMap, b.bowler_id, b.bowler_name, b.bowling_team_name, b.bowler_photo, {
      inningsSet: new Set(),
      matchInnings: new Map(),
      balls: 0,
      runs: 0,
      wickets: 0,
      maidens: 0
    });
    if (bowlEntry) {
      bowlEntry.inningsSet.add(b.innings_id);
      if (!bowlEntry.matchInnings.has(b.innings_id)) {
        const mm = matchMetaMap.get(Number(b.match_id)) || {};
        bowlEntry.matchInnings.set(b.innings_id, {
          inningsId: b.innings_id,
          matchUuid: mm.uuid || '',
          date: mm.date || '',
          opponent: b.batting_team_name || 'Opponent',
          balls: 0,
          runs: 0,
          wickets: 0
        });
      }
      const bwm = bowlEntry.matchInnings.get(b.innings_id);
      if (!isBye && !isLegBye) {
        const conceded = isNoBall ? (runsScored + 1) : (runsScored + extraRuns);
        bowlEntry.runs += conceded;
        bwm.runs += conceded;
      }
      if (isLegal) {
        bowlEntry.balls += 1;
        bwm.balls += 1;
      }
      const wType = String(b.wicket_type || '').toUpperCase();
      if (isWicket && !['RUN_OUT', 'RUN OUT', 'RETIRED_HURT', 'RETIRED_OUT', 'OBSTRUCTING_FIELD'].includes(wType)) {
        bowlEntry.wickets += 1;
        bwm.wickets += 1;
      }
    }

    // Fielding credit (bowler/keeper fallback if fielder_id not stored separately)
    if (isWicket) {
      const wType = String(b.wicket_type || '').toUpperCase();
      if (wType.includes('CAUGHT') || wType.includes('STUMP') || wType.includes('RUN')) {
        const fEntry = ensurePlayer(fieldMap, b.bowler_id, b.bowler_name, b.bowling_team_name, b.bowler_photo, {
          matchInnings: new Map(),
          catches: 0,
          stumpings: 0,
          runOuts: 0
        });
        if (fEntry) {
          if (!fEntry.matchInnings.has(b.match_id)) {
            const mm = matchMetaMap.get(Number(b.match_id)) || {};
            fEntry.matchInnings.set(b.match_id, {
              matchUuid: mm.uuid || '',
              date: mm.date || '',
              opponent: b.batting_team_name || 'Opponent',
              catches: 0,
              stumpings: 0,
              runOuts: 0
            });
          }
          const fm = fEntry.matchInnings.get(b.match_id);
          if (wType.includes('CAUGHT')) { fEntry.catches += 1; fm.catches += 1; }
          else if (wType.includes('STUMP')) { fEntry.stumpings += 1; fm.stumpings += 1; }
          else { fEntry.runOuts += 1; fm.runOuts += 1; }
        }
      }
    }
  }

  // Maidens from cricket_overs (6 legal balls & 0 runs)
  let maidens = 0;
  for (const ov of overRows || []) {
    const legalInOver = overLegalBallCounts.get(ov.id) || 0;
    if (legalInOver >= 6 && Number(ov.total_runs) === 0) {
      maidens += 1;
      const bEntry = bowlMap.get(Number(ov.bowler_id));
      if (bEntry) bEntry.maidens += 1;
    }
  }

  // Count 50s & 100s per innings
  let fifties = 0;
  let hundreds = 0;
  for (const r of batInningsRuns.values()) {
    if (r >= 100) hundreds += 1;
    else if (r >= 50) fifties += 1;
  }

  // Include any active/unbeaten partnerships at end of innings
  for (const pRuns of currentPartnershipByInnings.values()) {
    if (pRuns > 0) allPartnerships.push(pRuns);
  }
  let fiftyPartnerships = 0;
  let hundredPartnerships = 0;
  for (const pRuns of allPartnerships) {
    if (pRuns >= 100) hundredPartnerships += 1;
    else if (pRuns >= 50) fiftyPartnerships += 1;
  }

  // Fallback to inningsRows if no ball-by-ball rows exist yet, or reconcile authoritative innings total_runs
  if ((ballRows || []).length === 0 && (inningsRows || []).length > 0) {
    for (const inn of inningsRows) {
      totalRuns += Number(inn.total_runs) || 0;
      totalWickets += Number(inn.total_wickets) || 0;
      const parts = String(inn.total_overs_bowled || '0').split('.');
      totalBalls += ((parseInt(parts[0], 10) || 0) * 6) + (parseInt(parts[1], 10) || 0);
    }
  } else if ((inningsRows || []).length > 0) {
    const inningsSumRuns = inningsRows.reduce((sum, inn) => sum + (Number(inn.total_runs) || 0), 0);
    if (inningsSumRuns > 0) {
      totalRuns = inningsSumRuns;
    }
  }

  const boundaryRuns = (totalFours * 4) + (totalSixes * 6);
  const totalBoundaries = totalFours + totalSixes;
  const bdryPct = totalRuns > 0 ? ((boundaryRuns / totalRuns) * 100).toFixed(2) : '0.00';
  const bdryFreq = totalBoundaries > 0 ? (totalBalls / totalBoundaries).toFixed(2) : '0.00';
  const dbFreq = dotBalls > 0 ? (totalBalls / dotBalls).toFixed(2) : '0.00';
  const dbPct = totalBalls > 0 ? ((dotBalls / totalBalls) * 100).toFixed(2) : '0.00';

  const batLeaderboard = Array.from(batMap.values())
    .map((p) => {
      const outs = p.dismissedSet.size;
      const avg = outs > 0 ? (p.runs / outs).toFixed(2) : p.runs.toFixed(2);
      const sr = p.balls > 0 ? ((p.runs / p.balls) * 100).toFixed(2) : '0.00';
      const innList = Array.from(p.matchInnings.values());
      const hs = innList.reduce((max, m) => Math.max(max, m.runs), 0);
      const notOuts = innList.filter((m) => m.notOut).length;
      const fifties = innList.filter((m) => m.runs >= 50 && m.runs < 100).length;
      const hundreds = innList.filter((m) => m.runs >= 100).length;
      const matchHistory = innList.map((m) => ({
        matchUuid: m.matchUuid,
        date: m.date,
        opponent: m.opponent,
        runs: m.runs,
        balls: m.balls,
        notOut: m.notOut,
        display: `${m.runs}(${m.balls})${m.notOut ? '*' : ''}`
      }));
      return {
        playerId: p.playerId,
        name: p.name,
        teamName: p.teamName,
        photo: p.photo,
        innings: p.inningsSet.size,
        runs: p.runs,
        balls: p.balls,
        avg,
        sr,
        fours: p.fours,
        sixes: p.sixes,
        hs,
        notOuts,
        fifties,
        hundreds,
        matchHistory
      };
    })
    .sort((a, b) => b.runs - a.runs || parseFloat(b.sr) - parseFloat(a.sr));

  const bowlLeaderboard = Array.from(bowlMap.values())
    .map((p) => {
      const econ = p.balls > 0 ? ((p.runs / p.balls) * 6).toFixed(2) : '0.00';
      const avg = p.wickets > 0 ? (p.runs / p.wickets).toFixed(2) : '0.00';
      const innList = Array.from(p.matchInnings.values());
      const best = innList.reduce(
        (acc, m) => (m.wickets > acc.wickets || (m.wickets === acc.wickets && m.runs < acc.runs) ? m : acc),
        { wickets: 0, runs: 999 }
      );
      const bestBowling = innList.length > 0 ? `${best.wickets}/${best.runs}` : '0/0';
      const matchHistory = innList.map((m) => ({
        matchUuid: m.matchUuid,
        date: m.date,
        opponent: m.opponent,
        overs: formatOversFromBalls(m.balls),
        runs: m.runs,
        wickets: m.wickets,
        display: `${m.wickets}/${m.runs} (${formatOversFromBalls(m.balls)})`
      }));
      return {
        playerId: p.playerId,
        name: p.name,
        teamName: p.teamName,
        photo: p.photo,
        innings: p.inningsSet.size,
        overs: formatOversFromBalls(p.balls),
        wickets: p.wickets,
        runs: p.runs,
        maidens: p.maidens,
        econ,
        avg,
        bestBowling,
        matchHistory
      };
    })
    .sort((a, b) => b.wickets - a.wickets || parseFloat(a.econ) - parseFloat(b.econ));

  const fieldLeaderboard = Array.from(fieldMap.values())
    .map((p) => ({
      playerId: p.playerId,
      name: p.name,
      teamName: p.teamName,
      photo: p.photo,
      catches: p.catches,
      stumpings: p.stumpings,
      runOuts: p.runOuts,
      total: p.catches + p.stumpings + p.runOuts,
      matchHistory: Array.from(p.matchInnings.values()).map((m) => ({
        matchUuid: m.matchUuid,
        date: m.date,
        opponent: m.opponent,
        display: `${m.catches + m.stumpings + m.runOuts} (${[
          m.catches ? `${m.catches}c` : '',
          m.stumpings ? `${m.stumpings}st` : '',
          m.runOuts ? `${m.runOuts}ro` : ''
        ].filter(Boolean).join(', ')})`
      }))
    }))
    .sort((a, b) => b.total - a.total || b.catches - a.catches);

  // MVP points: Runs*0.1 + Fours*0.2 + Sixes*0.4 + Wickets*2.5 + Catches*1.0
  const mvpMap = new Map();
  for (const b of batLeaderboard) {
    const batPts = Number((b.runs * 0.1 + b.fours * 0.2 + b.sixes * 0.4).toFixed(2));
    mvpMap.set(b.playerId, {
      playerId: b.playerId,
      name: b.name,
      teamName: b.teamName,
      photo: b.photo,
      runs: b.runs,
      wickets: 0,
      catches: 0,
      batPoints: batPts,
      bowlPoints: 0,
      fieldPoints: 0,
      points: batPts,
      matchHistory: [...(b.matchHistory || []).map((m) => ({ ...m, display: `Bat: ${m.display}` }))]
    });
  }
  for (const w of bowlLeaderboard) {
    const cur = mvpMap.get(w.playerId) || {
      playerId: w.playerId,
      name: w.name,
      teamName: w.teamName,
      photo: w.photo,
      runs: 0,
      wickets: 0,
      catches: 0,
      batPoints: 0,
      bowlPoints: 0,
      fieldPoints: 0,
      points: 0,
      matchHistory: []
    };
    const bowlPts = Number((w.wickets * 2.5).toFixed(2));
    cur.wickets = w.wickets;
    cur.bowlPoints = bowlPts;
    cur.points = Number((cur.points + bowlPts).toFixed(2));
    cur.matchHistory.push(...(w.matchHistory || []).map((m) => ({ ...m, display: `Bowl: ${m.display}` })));
    mvpMap.set(w.playerId, cur);
  }
  for (const f of fieldLeaderboard) {
    const cur = mvpMap.get(f.playerId);
    if (cur) {
      const fldPts = Number((f.total * 1.0).toFixed(2));
      cur.catches = f.total;
      cur.fieldPoints = fldPts;
      cur.points = Number((cur.points + fldPts).toFixed(2));
    }
  }
  const mvpLeaderboard = Array.from(mvpMap.values()).sort((a, b) => b.points - a.points);

  const foursLeaderboard = [...batLeaderboard]
    .filter((p) => p.fours > 0)
    .sort((a, b) => b.fours - a.fours || b.runs - a.runs)
    .map((p) => ({ ...p, count: p.fours }));
  const sixesLeaderboard = [...batLeaderboard]
    .filter((p) => p.sixes > 0)
    .sort((a, b) => b.sixes - a.sixes || b.runs - a.runs)
    .map((p) => ({ ...p, count: p.sixes }));

  return {
    tournamentId: tournament.uuid,
    overall: {
      matches: completedOrLiveCount || matchRows.length,
      innings: (inningsRows || []).length,
      runs: totalRuns,
      wickets: totalWickets,
      balls: totalBalls,
      extras: totalExtras,
      fours: totalFours,
      sixes: totalSixes,
      fifties,
      hundreds,
      fiftyPartnerships,
      hundredPartnerships,
      maidens,
      dotBalls,
      catches,
      stumpings,
      bdryPct,
      bdryFreq,
      dbFreq,
      dbPct
    },
    boundaries: {
      totalFours,
      totalSixes,
      lastFour,
      lastSix,
      foursLeaderboard,
      sixesLeaderboard
    },
    leaderboard: {
      bat: batLeaderboard,
      bowl: bowlLeaderboard,
      field: fieldLeaderboard,
      mvp: mvpLeaderboard
    }
  };
}

/**
 * Computes CricHeroes-style Cricket Match Summary:
 * Best performances (top 3 batters & bowlers), Match notes, Player Of Match, Match Officials, and Match details.
 */
async function getCricketMatchSummary(matchPublicId) {
  const rows = await db.query(
    `SELECT tm.id, tm.uuid, tm.tournament_id, tm.match_number, tm.match_date, tm.start_time, tm.end_time,
            tm.status, tm.stage, tm.team_a_id, tm.team_b_id, tm.team_a_score, tm.team_b_score,
            tm.winner_team_id, tm.result_summary, tm.scorer_id, tm.player_of_match_id, tm.updated_at,
            t.uuid AS tournament_uuid, t.name AS series_name, t.points_config,
            tA.name AS team_a_name, tB.name AS team_b_name,
            v.name AS venue_name, v.city AS venue_city,
            uSc.full_name AS scorer_name,
            uPom.full_name AS pom_name,
            cm.total_overs, cm.toss_winner_team_id, cm.toss_decision
     FROM tournament_matches tm
     LEFT JOIN tournaments t ON tm.tournament_id = t.id
     LEFT JOIN teams tA ON tm.team_a_id = tA.id
     LEFT JOIN teams tB ON tm.team_b_id = tB.id
     LEFT JOIN venues v ON tm.venue_id = v.id
     LEFT JOIN users uSc ON tm.scorer_id = uSc.id
     LEFT JOIN users uPom ON tm.player_of_match_id = uPom.id
     LEFT JOIN cricket_matches cm ON tm.id = cm.match_id
     WHERE tm.uuid = ? OR tm.id = ?
     LIMIT 1`,
    [matchPublicId, isNaN(Number(matchPublicId)) ? -1 : Number(matchPublicId)]
  );

  const m = rows?.[0];
  if (!m) return null;

  const inningsRows = await db.query(
    `SELECT ci.id, ci.innings_number, ci.batting_team_id, ci.bowling_team_id,
            ci.total_runs, ci.total_wickets, ci.total_overs_bowled, ci.is_completed,
            tBat.name AS batting_team_name, tBowl.name AS bowling_team_name
     FROM cricket_innings ci
     LEFT JOIN teams tBat ON ci.batting_team_id = tBat.id
     LEFT JOIN teams tBowl ON ci.bowling_team_id = tBowl.id
     WHERE ci.match_id = ?
     ORDER BY ci.innings_number ASC`,
    [m.id]
  );

  const overRows = await db.query(
    `SELECT co.id, co.innings_id, co.bowler_id, co.total_runs
     FROM cricket_overs co
     JOIN cricket_innings ci ON co.innings_id = ci.id
     WHERE ci.match_id = ?`,
    [m.id]
  );

  const ballRows = await db.query(
    `SELECT cb.id, cb.innings_id, cb.over_id, cb.striker_id, cb.bowler_id,
            cb.runs_scored, cb.is_wide, cb.is_no_ball, cb.is_bye, cb.is_leg_bye,
            cb.is_wicket, cb.wicket_type, cb.extra_runs, cb.commentary, cb.created_at,
            uBat.full_name AS batter_name, uBowl.full_name AS bowler_name,
            tBat.name AS batting_team_name, tBowl.name AS bowling_team_name
     FROM cricket_balls cb
     LEFT JOIN users uBat ON cb.striker_id = uBat.id
     LEFT JOIN users uBowl ON cb.bowler_id = uBowl.id
     LEFT JOIN cricket_innings ci ON cb.innings_id = ci.id
     LEFT JOIN teams tBat ON ci.batting_team_id = tBat.id
     LEFT JOIN teams tBowl ON ci.bowling_team_id = tBowl.id
     WHERE cb.match_id = ?
     ORDER BY cb.id ASC`,
    [m.id]
  );

  const batMap = new Map();
  const bowlMap = new Map();
  const overLegalCount = new Map();
  const matchNotes = [];

  if (m.match_date) {
    const dt = new Date(m.match_date);
    const dateLabel = dt.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
    const timeLabel = m.start_time ? String(m.start_time).slice(0, 5) : dt.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
    matchNotes.push(`Match started at ${dateLabel}, ${timeLabel}.`);
  }

  for (const b of ballRows || []) {
    const runs = Number(b.runs_scored) || 0;
    const extra = Number(b.extra_runs) || 0;
    const isLegal = !b.is_wide && !b.is_no_ball;
    const isWicket = Boolean(b.is_wicket);

    if (isLegal && b.over_id) {
      overLegalCount.set(b.over_id, (overLegalCount.get(b.over_id) || 0) + 1);
    }

    if (b.striker_id) {
      const k = Number(b.striker_id);
      if (!batMap.has(k)) {
        batMap.set(k, { playerId: k, name: b.batter_name || `Player #${k}`, teamName: b.batting_team_name || '', runs: 0, balls: 0, fours: 0, sixes: 0 });
      }
      const p = batMap.get(k);
      p.runs += runs;
      if (isLegal) p.balls += 1;
      if (runs === 4) p.fours += 1;
      if (runs === 6) p.sixes += 1;
    }

    if (b.bowler_id) {
      const k = Number(b.bowler_id);
      if (!bowlMap.has(k)) {
        bowlMap.set(k, { playerId: k, name: b.bowler_name || `Bowler #${k}`, teamName: b.bowling_team_name || '', balls: 0, maidens: 0, runs: 0, wickets: 0 });
      }
      const bw = bowlMap.get(k);
      if (!b.is_bye && !b.is_leg_bye) bw.runs += runs + extra;
      if (isLegal) bw.balls += 1;
      const wType = String(b.wicket_type || '').toUpperCase();
      if (isWicket && !['RUN_OUT', 'RUN OUT', 'RETIRED_HURT', 'RETIRED_OUT'].includes(wType)) {
        bw.wickets += 1;
      }
    }

    if (b.commentary && /penalty|bonus|deduct|super over/i.test(b.commentary)) {
      matchNotes.push(b.commentary);
    }
  }

  for (const ov of overRows || []) {
    if ((overLegalCount.get(ov.id) || 0) >= 6 && Number(ov.total_runs) === 0 && ov.bowler_id) {
      const bw = bowlMap.get(Number(ov.bowler_id));
      if (bw) bw.maidens += 1;
    }
  }

  if (m.result_summary) {
    matchNotes.push(m.result_summary);
  }

  const batters = Array.from(batMap.values())
    .map((p) => ({
      ...p,
      sr: p.balls > 0 ? ((p.runs / p.balls) * 100).toFixed(2) : '0.00'
    }))
    .sort((a, b) => b.runs - a.runs || parseFloat(b.sr) - parseFloat(a.sr))
    .slice(0, 3);

  const bowlers = Array.from(bowlMap.values())
    .map((bw) => ({
      playerId: bw.playerId,
      name: bw.name,
      teamName: bw.teamName,
      overs: formatOversFromBalls(bw.balls),
      maidens: bw.maidens,
      runs: bw.runs,
      wickets: bw.wickets,
      econ: bw.balls > 0 ? ((bw.runs / bw.balls) * 6).toFixed(2) : '0.00'
    }))
    .sort((a, b) => b.wickets - a.wickets || parseFloat(a.econ) - parseFloat(b.econ))
    .slice(0, 3);

  // Toss summary
  let tossSummary = '';
  if (m.toss_winner_team_id) {
    const tossTeam = Number(m.toss_winner_team_id) === Number(m.team_a_id) ? m.team_a_name : m.team_b_name;
    const dec = String(m.toss_decision || 'bat').toLowerCase();
    tossSummary = `Toss: ${tossTeam || 'Team'} opt to ${dec === 'bowl' || dec === 'field' ? 'field' : 'bat'}`;
  }

  // Match points calculation from tournament config
  let ptsCfg = { win: 2, draw: 1, loss: 0 };
  try {
    if (m.points_config) {
      ptsCfg = typeof m.points_config === 'string' ? JSON.parse(m.points_config) : m.points_config;
    }
  } catch (e) {}
  const winPts = Number(ptsCfg.win ?? 2);
  const drawPts = Number(ptsCfg.draw ?? 1);
  const lossPts = Number(ptsCfg.loss ?? 0);
  let ptsA = 0;
  let ptsB = 0;
  if (String(m.status || '').toUpperCase() === 'COMPLETED') {
    if (m.winner_team_id) {
      if (Number(m.winner_team_id) === Number(m.team_a_id)) { ptsA = winPts; ptsB = lossPts; }
      else { ptsB = winPts; ptsA = lossPts; }
    } else {
      ptsA = drawPts;
      ptsB = drawPts;
    }
  }

  // Player of the match (explicit or top performer)
  let playerOfMatch = null;
  if (m.player_of_match_id && m.pom_name) {
    playerOfMatch = { playerId: m.player_of_match_id, name: m.pom_name, teamName: '' };
  } else if (batters.length > 0 || bowlers.length > 0) {
    const topBat = batters[0];
    const topBowl = bowlers[0];
    if (topBowl && (!topBat || topBowl.wickets * 25 >= topBat.runs)) {
      playerOfMatch = { playerId: topBowl.playerId, name: topBowl.name, teamName: topBowl.teamName };
    } else if (topBat) {
      playerOfMatch = { playerId: topBat.playerId, name: topBat.name, teamName: topBat.teamName };
    }
  }

  let inningsScorecards = [];
  let teamsPayload = {
    teamA: { name: m.team_a_name || 'Team A', players: [] },
    teamB: { name: m.team_b_name || 'Team B', players: [] }
  };
  try {
    const cricketScorerService = require('./cricketScorerService');
    const scorerState = await cricketScorerService.getScorerState(matchPublicId);
    inningsScorecards = scorerState?.inningsScorecards || [];
    if (scorerState?.match?.teamA?.players) {
      teamsPayload.teamA.players = scorerState.match.teamA.players;
    }
    if (scorerState?.match?.teamB?.players) {
      teamsPayload.teamB.players = scorerState.match.teamB.players;
    }
  } catch (e) {
    // Non-fatal fallback if scorer state is not initialized yet
  }

  // Build Analysis (Manhattan, Worm, Run Rate, Run Breakdown Pie) & Commentary
  const innById = new Map();
  for (const inn of inningsRows || []) {
    innById.set(Number(inn.id), inn);
  }
  const overNumById = new Map();
  const overRowsAll = await db.query(
    `SELECT co.id, co.over_number FROM cricket_overs co
     JOIN cricket_innings ci ON co.innings_id = ci.id
     WHERE ci.match_id = ?`,
    [m.id]
  );
  for (const ov of overRowsAll || []) {
    overNumById.set(Number(ov.id), Number(ov.over_number) || 1);
  }

  const innOverStats = new Map(); // inningsNumber -> Map(overNum -> { runs, wickets })
  const innBreakdown = new Map(); // inningsNumber -> { inningsNumber, teamName, dots, ones, twos, threes, fours, sixes, extras }
  const commentaryList = [];
  const innLegalRunningCount = new Map();

  for (const b of ballRows || []) {
    const inn = innById.get(Number(b.innings_id));
    const innNum = Number(inn?.innings_number || 1);
    const overNum = overNumById.get(Number(b.over_id)) || 1;
    const runs = Number(b.runs_scored) || 0;
    const extra = Number(b.extra_runs) || 0;
    const isLegal = !b.is_wide && !b.is_no_ball;
    const isWicket = Boolean(b.is_wicket);

    if (!innOverStats.has(innNum)) innOverStats.set(innNum, new Map());
    const om = innOverStats.get(innNum);
    if (!om.has(overNum)) om.set(overNum, { runs: 0, wickets: 0 });
    const oEntry = om.get(overNum);
    oEntry.runs += runs + extra;
    if (isWicket) oEntry.wickets += 1;

    if (!innBreakdown.has(innNum)) {
      innBreakdown.set(innNum, {
        inningsNumber: innNum,
        teamName: inn?.batting_team_name || `Innings ${innNum}`,
        dots: 0,
        ones: 0,
        twos: 0,
        threes: 0,
        fours: 0,
        sixes: 0,
        extras: 0
      });
    }
    const brk = innBreakdown.get(innNum);
    if (extra > 0) brk.extras += extra;
    if (runs === 0 && extra === 0) brk.dots += 1;
    else if (runs === 1) brk.ones += 1;
    else if (runs === 2) brk.twos += 1;
    else if (runs === 3) brk.threes += 1;
    else if (runs === 4) brk.fours += 1;
    else if (runs === 6) brk.sixes += 1;

    const prevLeg = innLegalRunningCount.get(innNum) || 0;
    const curLeg = prevLeg + (isLegal ? 1 : 0);
    innLegalRunningCount.set(innNum, curLeg);
    const ballInOv = isLegal ? ((curLeg - 1) % 6) + 1 : (prevLeg % 6) + 1;
    const ovDisplay = `${Math.max(0, overNum - 1)}.${ballInOv}`;
    const badge = isWicket
      ? 'W'
      : b.is_wide
      ? 'WD'
      : b.is_no_ball
      ? 'NB'
      : b.is_bye
      ? `${extra}B`
      : b.is_leg_bye
      ? `${extra}LB`
      : String(runs);

    commentaryList.push({
      id: b.id,
      inningsNumber: innNum,
      teamName: inn?.batting_team_name || `Innings ${innNum}`,
      overBall: ovDisplay,
      badge,
      runs: runs + extra,
      isWicket,
      isWide: Boolean(b.is_wide),
      isNoBall: Boolean(b.is_no_ball),
      text: b.commentary || `${b.bowler_name || 'Bowler'} to ${b.batter_name || 'Batter'}: ${runs + extra} run(s)`
    });
  }

  let maxOverNum = 0;
  for (const om of innOverStats.values()) {
    for (const ov of om.keys()) {
      if (ov > maxOverNum) maxOverNum = ov;
    }
  }
  const analysisOvers = [];
  let cum1 = 0;
  let cum2 = 0;
  const om1 = innOverStats.get(1) || new Map();
  const om2 = innOverStats.get(2) || new Map();
  for (let ov = 1; ov <= maxOverNum; ov++) {
    const d1 = om1.get(ov);
    const d2 = om2.get(ov);
    if (d1) cum1 += d1.runs;
    if (d2) cum2 += d2.runs;
    analysisOvers.push({
      over: ov,
      team1Runs: d1 ? d1.runs : null,
      team1Wickets: d1 ? d1.wickets : 0,
      team1CumRuns: d1 ? cum1 : null,
      team1RunRate: d1 ? Number((cum1 / ov).toFixed(2)) : null,
      team2Runs: d2 ? d2.runs : null,
      team2Wickets: d2 ? d2.wickets : 0,
      team2CumRuns: d2 ? cum2 : null,
      team2RunRate: d2 ? Number((cum2 / ov).toFixed(2)) : null
    });
  }

  // Match MVP ranking
  const matchMvpMap = new Map();
  for (const b of batMap.values()) {
    const batPts = Number((b.runs * 0.1 + b.fours * 0.2 + b.sixes * 0.4).toFixed(3));
    matchMvpMap.set(b.playerId, {
      playerId: b.playerId,
      name: b.name,
      teamName: b.teamName,
      batPoints: batPts,
      bowlPoints: 0,
      fieldPoints: 0,
      points: batPts
    });
  }
  for (const bw of bowlMap.values()) {
    const cur = matchMvpMap.get(bw.playerId) || {
      playerId: bw.playerId,
      name: bw.name,
      teamName: bw.teamName,
      batPoints: 0,
      bowlPoints: 0,
      fieldPoints: 0,
      points: 0
    };
    const bowlPts = Number((bw.wickets * 1.2 + Math.max(0, 6 - (bw.balls > 0 ? (bw.runs / bw.balls) * 6 : 6)) * 0.15).toFixed(3));
    cur.bowlPoints = bowlPts;
    cur.points = Number((cur.points + bowlPts).toFixed(3));
    matchMvpMap.set(bw.playerId, cur);
  }
  const matchMvp = Array.from(matchMvpMap.values()).sort((a, b) => b.points - a.points);

  const heroes = {
    playerOfMatch,
    bestBatter: batters[0] || null,
    bestBowler: bowlers[0] || null
  };

  return {
    match: {
      uuid: m.uuid,
      matchNumber: m.match_number,
      status: m.status,
      stage: m.stage || 'LEAGUE',
      seriesName: m.series_name || 'Cricket Tournament',
      tournamentUuid: m.tournament_uuid,
      venueName: m.venue_name || '',
      city: m.venue_city || '',
      matchDate: m.match_date,
      startTime: m.start_time,
      endTime: m.end_time,
      totalOvers: m.total_overs || 20,
      tossSummary,
      resultSummary: m.result_summary || '',
      teamA: { id: m.team_a_id, name: m.team_a_name || 'Team A', score: m.team_a_score ?? 0 },
      teamB: { id: m.team_b_id, name: m.team_b_name || 'Team B', score: m.team_b_score ?? 0 },
      innings: (inningsRows || []).map((inn) => ({
        inningsNumber: inn.innings_number,
        battingTeamId: inn.batting_team_id,
        battingTeamName: inn.batting_team_name,
        runs: inn.total_runs ?? 0,
        wickets: inn.total_wickets ?? 0,
        overs: inn.total_overs_bowled || '0.0'
      })),
      points: {
        teamA: { name: m.team_a_name || 'Team A', pts: ptsA },
        teamB: { name: m.team_b_name || 'Team B', pts: ptsB }
      },
      scorerName: m.scorer_name || 'Official Scorer',
      lastUpdated: m.updated_at,
      playerOfMatch
    },
    bestPerformances: {
      batters,
      bowlers
    },
    inningsScorecards,
    analysis: {
      team1Name: inningsRows?.[0]?.batting_team_name || m.team_a_name || 'Team 1',
      team2Name: inningsRows?.[1]?.batting_team_name || m.team_b_name || 'Team 2',
      overs: analysisOvers,
      runBreakdown: Array.from(innBreakdown.values())
    },
    heroes,
    mvp: matchMvp,
    teams: teamsPayload,
    commentary: commentaryList.reverse(),
    matchNotes
  };
}

/**
 * Computes CricHeroes-style 8-tab Cricket Player Profile:
 * Summary (Matches, Runs, Wickets), Matches, Stats, Awards, Badges, Teams, Photos, Connections, Profile.
 */
async function getCricketPlayerProfile(playerIdParam) {
  const uid = Number(playerIdParam);
  if (!uid || Number.isNaN(uid)) return null;

  const [u] = await db.query(
    `SELECT id, full_name, username, profile_photo, city, state, country,
            primary_sport_slug, batting_style, bowling_style, preferred_hand_foot,
            experience_level, skill_category, jersey_number, primary_position, created_at
     FROM users
     WHERE id = ?
     LIMIT 1`,
    [uid]
  );
  if (!u) return null;

  const ballRows = await db.query(
    `SELECT cb.match_id, cb.innings_id, cb.over_id, cb.striker_id, cb.bowler_id,
            cb.runs_scored, cb.is_wide, cb.is_no_ball, cb.is_bye, cb.is_leg_bye,
            cb.is_wicket, cb.wicket_type, cb.dismissed_player_id, cb.extra_runs
     FROM cricket_balls cb
     WHERE cb.striker_id = ? OR cb.bowler_id = ? OR cb.dismissed_player_id = ?
     ORDER BY cb.id ASC`,
    [uid, uid, uid]
  );

  const matchIdSet = new Set();
  const batInningsSet = new Set();
  const batDismissedSet = new Set();
  const batInningsRuns = new Map();
  let runs = 0;
  let ballsFaced = 0;
  let fours = 0;
  let sixes = 0;

  const bowlInningsSet = new Set();
  let bowlBalls = 0;
  let runsConceded = 0;
  let wickets = 0;
  let catches = 0;
  let stumpings = 0;
  let runOuts = 0;

  for (const b of ballRows || []) {
    matchIdSet.add(Number(b.match_id));
    const r = Number(b.runs_scored) || 0;
    const ex = Number(b.extra_runs) || 0;
    const isLegal = !b.is_wide && !b.is_no_ball;
    const isWicket = Boolean(b.is_wicket);
    const wType = String(b.wicket_type || '').toUpperCase();

    if (Number(b.striker_id) === uid) {
      batInningsSet.add(b.innings_id);
      runs += r;
      if (isLegal) ballsFaced += 1;
      if (r === 4) fours += 1;
      if (r === 6) sixes += 1;
      batInningsRuns.set(b.innings_id, (batInningsRuns.get(b.innings_id) || 0) + r);
    }

    if (isWicket && Number(b.dismissed_player_id) === uid) {
      batDismissedSet.add(b.innings_id);
    }

    if (Number(b.bowler_id) === uid) {
      bowlInningsSet.add(b.innings_id);
      if (!b.is_bye && !b.is_leg_bye) runsConceded += r + ex;
      if (isLegal) bowlBalls += 1;
      if (isWicket) {
        if (!['RUN_OUT', 'RUN OUT', 'RETIRED_HURT', 'RETIRED_OUT', 'OBSTRUCTING_FIELD'].includes(wType)) {
          wickets += 1;
        }
        if (wType.includes('CAUGHT')) catches += 1;
        else if (wType.includes('STUMP')) stumpings += 1;
        else if (wType.includes('RUN')) runOuts += 1;
      }
    }
  }

  let highScore = 0;
  let fifties = 0;
  let hundreds = 0;
  for (const innR of batInningsRuns.values()) {
    if (innR > highScore) highScore = innR;
    if (innR >= 100) hundreds += 1;
    else if (innR >= 50) fifties += 1;
  }

  const outs = batDismissedSet.size;
  const batAvg = outs > 0 ? (runs / outs).toFixed(2) : runs.toFixed(2);
  const sr = ballsFaced > 0 ? ((runs / ballsFaced) * 100).toFixed(2) : '0.00';
  const econ = bowlBalls > 0 ? ((runsConceded / bowlBalls) * 6).toFixed(2) : '0.00';
  const bowlAvg = wickets > 0 ? (runsConceded / wickets).toFixed(2) : '0.00';

  // Fetch teams where player is a member
  const teamRows = await db.query(
    `SELECT t.id, t.uuid, t.name, t.logo_url, tm.joined_at, t.created_at
     FROM team_members tm
     JOIN teams t ON tm.team_id = t.id
     WHERE tm.user_id = ? AND (tm.deleted_at IS NULL)
     ORDER BY tm.joined_at DESC, t.id DESC`,
    [uid]
  );

  const teamIds = (teamRows || []).map((t) => Number(t.id));
  const teamRecordMap = new Map();
  for (const tid of teamIds) {
    teamRecordMap.set(tid, { played: 0, won: 0, lost: 0 });
  }

  // Matches from ball involvement + team membership
  let matchRows = [];
  if (matchIdSet.size > 0 || teamIds.length > 0) {
    const conds = [];
    const params = [];
    if (matchIdSet.size > 0) {
      const mArr = Array.from(matchIdSet);
      conds.push(`tm.id IN (${mArr.map(() => '?').join(',')})`);
      params.push(...mArr);
    }
    if (teamIds.length > 0) {
      const tPh = teamIds.map(() => '?').join(',');
      conds.push(`tm.team_a_id IN (${tPh}) OR tm.team_b_id IN (${tPh})`);
      params.push(...teamIds, ...teamIds);
    }
    matchRows = await db.query(
      `SELECT tm.id, tm.uuid, tm.match_number, tm.match_date, tm.status, tm.stage,
              tm.team_a_id, tm.team_b_id, tm.team_a_score, tm.team_b_score,
              tm.winner_team_id, tm.result_summary,
              t.name AS series_name, v.name AS venue_name, v.city AS venue_city,
              tA.name AS team_a_name, tB.name AS team_b_name,
              cm.total_overs,
              s.slug AS sport_slug
       FROM tournament_matches tm
       LEFT JOIN tournaments t ON tm.tournament_id = t.id
       LEFT JOIN sports s ON t.sport_id = s.id
       LEFT JOIN teams tA ON tm.team_a_id = tA.id
       LEFT JOIN teams tB ON tm.team_b_id = tB.id
       LEFT JOIN venues v ON tm.venue_id = v.id
       LEFT JOIN cricket_matches cm ON tm.id = cm.match_id
       WHERE (${conds.join(' OR ')}) AND (s.slug IS NULL OR LOWER(s.slug) = 'cricket')
       ORDER BY tm.match_date DESC, tm.id DESC
       LIMIT 40`,
      params
    );
  }

  const mIds = (matchRows || []).map((m) => Number(m.id));
  const innByMatch = new Map();
  if (mIds.length > 0) {
    const innRows = await db.query(
      `SELECT ci.match_id, ci.innings_number, ci.batting_team_id, ci.total_runs, ci.total_wickets, ci.total_overs_bowled,
              tBat.name AS batting_team_name
       FROM cricket_innings ci
       LEFT JOIN teams tBat ON ci.batting_team_id = tBat.id
       WHERE ci.match_id IN (${mIds.map(() => '?').join(',')})
       ORDER BY ci.innings_number ASC`,
      mIds
    );
    for (const inn of innRows || []) {
      const mid = Number(inn.match_id);
      if (!innByMatch.has(mid)) innByMatch.set(mid, []);
      innByMatch.get(mid).push(inn);
    }
  }

  for (const m of matchRows || []) {
    if (String(m.status || '').toUpperCase() === 'COMPLETED') {
      const aId = Number(m.team_a_id);
      const bId = Number(m.team_b_id);
      const wId = m.winner_team_id ? Number(m.winner_team_id) : null;
      if (teamRecordMap.has(aId)) {
        const rec = teamRecordMap.get(aId);
        rec.played += 1;
        if (wId === aId) rec.won += 1;
        else if (wId === bId) rec.lost += 1;
      }
      if (teamRecordMap.has(bId)) {
        const rec = teamRecordMap.get(bId);
        rec.played += 1;
        if (wId === bId) rec.won += 1;
        else if (wId === aId) rec.lost += 1;
      }
    }
  }

  const matches = (matchRows || []).map((m) => {
    const inns = innByMatch.get(Number(m.id)) || [];
    const inn1 = inns[0];
    const inn2 = inns[1];
    return {
      matchUuid: m.uuid,
      seriesName: m.series_name || 'Cricket Match',
      venueName: m.venue_name || '',
      city: m.venue_city || '',
      matchDate: m.match_date,
      totalOvers: m.total_overs || 20,
      stage: m.stage || 'League Matches',
      status: m.status,
      teamA: {
        name: inn1?.batting_team_name || m.team_a_name || 'Team A',
        runs: inn1 ? inn1.total_runs : (m.team_a_score ?? 0),
        wickets: inn1 ? inn1.total_wickets : 0,
        overs: inn1 ? inn1.total_overs_bowled : '0.0'
      },
      teamB: {
        name: inn2?.batting_team_name || m.team_b_name || 'Team B',
        runs: inn2 ? inn2.total_runs : (m.team_b_score ?? 0),
        wickets: inn2 ? inn2.total_wickets : 0,
        overs: inn2 ? inn2.total_overs_bowled : '0.0'
      },
      resultSummary: m.result_summary || ''
    };
  });

  const teams = (teamRows || []).map((t) => {
    const rec = teamRecordMap.get(Number(t.id)) || { played: 0, won: 0, lost: 0 };
    return {
      teamId: t.id,
      teamUuid: t.uuid,
      name: t.name,
      logoUrl: t.logo_url || null,
      sinceDate: t.joined_at || t.created_at,
      played: rec.played,
      won: rec.won,
      lost: rec.lost
    };
  });

  // Awards
  let awards = [];
  try {
    awards = await db.query(
      `SELECT ta.id, ta.award_name AS awardName, ta.stat_value AS statValue, t.name AS tournamentName, ta.created_at AS awardedAt
       FROM tournament_awards ta
       LEFT JOIN tournaments t ON ta.tournament_id = t.id
       WHERE ta.recipient_id = ? AND ta.recipient_type = 'PLAYER'
       ORDER BY ta.created_at DESC`,
      [uid]
    );
  } catch (e) {}

  // Connections (teammates)
  let connections = [];
  if (teamIds.length > 0) {
    try {
      connections = await db.query(
        `SELECT DISTINCT u2.id, u2.full_name AS fullName, u2.profile_photo AS profilePhoto, u2.city,
                MIN(t.name) AS teamName
         FROM team_members tm2
         JOIN users u2 ON tm2.user_id = u2.id
         JOIN teams t ON tm2.team_id = t.id
         WHERE tm2.team_id IN (${teamIds.map(() => '?').join(',')})
           AND tm2.user_id != ?
           AND tm2.deleted_at IS NULL
         GROUP BY u2.id, u2.full_name, u2.profile_photo, u2.city
         LIMIT 30`,
        [...teamIds, uid]
      );
    } catch (e) {}
  }

  // Earned Badges
  const totalMatchesCount = Math.max(matchIdSet.size, matches.length);
  const badges = [];
  if (totalMatchesCount >= 1) badges.push({ key: 'debut', title: 'Debutant', desc: 'Played first recorded Cricket match' });
  if (fours + sixes >= 5) badges.push({ key: 'boundary', title: 'Boundary Hitter', desc: `${fours + sixes} career boundaries hit` });
  if (sixes >= 5) badges.push({ key: 'sixer', title: 'Six Machine', desc: `${sixes} career sixes hit` });
  if (fifties >= 1) badges.push({ key: 'fifty', title: 'Half-Centurion', desc: `${fifties} half-century scored` });
  if (hundreds >= 1) badges.push({ key: 'hundred', title: 'Centurion', desc: `${hundreds} century scored` });
  if (wickets >= 3) badges.push({ key: 'strike', title: 'Strike Bowler', desc: `${wickets} career wickets taken` });
  if (catches >= 2) badges.push({ key: 'hands', title: 'Safe Hands', desc: `${catches} catches taken` });

  const photos = [];
  if (u.profile_photo) photos.push({ url: u.profile_photo, caption: u.full_name });
  for (const t of teams) {
    if (t.logoUrl) photos.push({ url: t.logoUrl, caption: t.name });
  }

  return {
    player: {
      id: u.id,
      fullName: u.full_name,
      username: u.username,
      profilePhoto: u.profile_photo,
      city: u.city,
      state: u.state,
      country: u.country || 'India',
      battingStyle: u.batting_style || 'RHB',
      bowlingStyle: u.bowling_style || 'Right-arm Medium',
      preferredHandFoot: u.preferred_hand_foot || 'Right',
      experienceLevel: u.experience_level || 'Club',
      primaryPosition: u.primary_position || 'All-Rounder',
      jerseyNumber: u.jersey_number || ''
    },
    summary: {
      matches: totalMatchesCount,
      runs,
      wickets
    },
    stats: {
      matches: totalMatchesCount,
      innings: batInningsSet.size,
      runs,
      balls: ballsFaced,
      fours,
      sixes,
      fifties,
      hundreds,
      highScore,
      avg: batAvg,
      sr,
      bowlInnings: bowlInningsSet.size,
      overs: formatOversFromBalls(bowlBalls),
      runsConceded,
      wickets,
      econ,
      bowlAvg,
      catches,
      stumpings,
      runOuts
    },
    matches,
    awards: awards || [],
    badges,
    teams,
    photos,
    connections: connections || []
  };
}

module.exports = {
  getCricketTournamentInsights,
  getCricketMatchSummary,
  getCricketPlayerProfile
};

