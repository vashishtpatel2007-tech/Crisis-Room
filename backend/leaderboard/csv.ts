import type { LeaderboardSnapshot, Standing } from '../../shared/leaderboard-contract';

export function formatDurationMs(ms: number | null): string {
  if (ms === null) return '';
  const totalSeconds = Math.floor(ms / 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(Math.floor(totalSeconds / 3600))}:${pad(Math.floor(totalSeconds / 60) % 60)}:${pad(totalSeconds % 60)}.${String(ms % 1000).padStart(3, '0')}`;
}

function escapeCsvCell(value: string | number | null): string {
  if (value === null) return '';
  let text = String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function buildLeaderboardCsv(snapshot: LeaderboardSnapshot): string {
  const header = [
    'Rank',
    'Team ID',
    'Team Name',
    'Status',
    'Clues Solved',
    'Total Clues',
    'Elapsed Time',
    'Elapsed Ms',
    'Started At',
    'Completed At',
  ];
  const rows: Standing[] = [
    ...snapshot.completed,
    ...snapshot.inProgress,
    ...snapshot.notStarted,
  ];
  const lines = [header.map(escapeCsvCell).join(',')];
  for (const row of rows) {
    lines.push(
      [
        row.rank,
        row.teamId,
        row.teamName,
        row.status,
        row.solvedClues,
        row.totalClues,
        formatDurationMs(row.elapsedMs),
        row.elapsedMs,
        row.startedAt,
        row.completedAt,
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  }
  return `${lines.join('\r\n')}\r\n`;
}
