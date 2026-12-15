export interface TeamRun {
  teamId: string;
  teamName: string;
  solvedClues: number;
  totalClues: number;
  startedAt: string | null;
  completedAt: string | null;
}

export interface Standing {
  teamId: string;
  teamName: string;
  solvedClues: number;
  totalClues: number;
  status: 'completed' | 'in_progress' | 'not_started';
  elapsedMs: number | null;
  rank: number | null;
  startedAt: string | null;
  completedAt: string | null;
}

export interface LeaderboardSnapshot {
  serverNowMs: number;
  completed: Standing[];
  inProgress: Standing[];
  notStarted: Standing[];
}

export const LEADERBOARD_EVENT = 'leaderboard:update';
