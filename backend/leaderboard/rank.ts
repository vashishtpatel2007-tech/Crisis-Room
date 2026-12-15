import type { LeaderboardSnapshot, Standing, TeamRun } from '../../shared/leaderboard-contract';

export function buildLeaderboard(runs: readonly TeamRun[], nowMs = Date.now()): LeaderboardSnapshot {
  const completed: Standing[] = [];
  const inProgress: Standing[] = [];
  const notStarted: Standing[] = [];
  const seen = new Set<string>();

  for (const run of runs) {
    if (seen.has(run.teamId)) throw new Error(`Duplicate team: ${run.teamId}`);
    seen.add(run.teamId);
    const start = run.startedAt === null ? null : Date.parse(run.startedAt);
    const end = run.completedAt === null ? null : Date.parse(run.completedAt);
    if ((start !== null && !Number.isFinite(start)) || (end !== null && !Number.isFinite(end))) {
      throw new Error(`Invalid timestamp for team ${run.teamId}`);
    }
    if (!Number.isInteger(run.totalClues) || run.totalClues < 1 || !Number.isInteger(run.solvedClues) || run.solvedClues < 0 || run.solvedClues > run.totalClues || (start === null && run.solvedClues !== 0) || (end !== null && (start === null || end < start || run.solvedClues !== run.totalClues)) || (end === null && run.solvedClues === run.totalClues)) {
      throw new Error(`Inconsistent run state for team ${run.teamId}`);
    }
    const status = end !== null ? 'completed' : start !== null ? 'in_progress' : 'not_started';
    const standing: Standing = {
      teamId: run.teamId, teamName: run.teamName,
      solvedClues: run.solvedClues, totalClues: run.totalClues,
      status, rank: null, elapsedMs: start === null ? null : Math.max(0, (end ?? nowMs) - start),
      startedAt: run.startedAt, completedAt: run.completedAt,
    };
    if (status === 'completed') completed.push(standing);
    else if (status === 'in_progress') inProgress.push(standing);
    else notStarted.push(standing);
  }
  const alphabetical = (a: Standing, b: Standing) => a.teamName.localeCompare(b.teamName) || a.teamId.localeCompare(b.teamId);
  completed.sort((a, b) => a.elapsedMs! - b.elapsedMs! || alphabetical(a, b));
  for (let i = 0; i < completed.length; i++) {
    // Equal millisecond durations share a rank. Name only determines display order.
    completed[i].rank = i > 0 && completed[i].elapsedMs === completed[i - 1].elapsedMs ? completed[i - 1].rank : i + 1;
  }
  inProgress.sort(alphabetical);
  notStarted.sort(alphabetical);
  return { serverNowMs: nowMs, completed, inProgress, notStarted };
}
