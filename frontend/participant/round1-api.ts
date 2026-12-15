import type { PublicClue } from '../../shared/round1-contract';

export class Round1ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message);
  }
}

export interface Round1StatusDto {
  teamId: string;
  teamName: string;
  roundOpen: boolean;
  solvedClues: number;
  totalClues: number;
  startedAt: string | null;
  completedAt: string | null;
}

export interface DemoTeamOption {
  teamId: string;
  teamName: string;
}

export interface Round1ModeDto {
  demo: boolean;
  teams: DemoTeamOption[];
}

export interface Round1LoginDto {
  token: string;
  team: { teamId: string; teamName: string };
  roundOpen: boolean;
}

export interface Round1ClueDto {
  status: 'in_progress' | 'completed';
  solvedClues: number;
  totalClues: number;
  startedAt: string | null;
  completedAt: string | null;
  clue: PublicClue | null;
  serverNowMs: number;
}

export interface Round1AnswerDto {
  correct: boolean;
  canonicalAnswer?: string;
  solvedClues: number;
  totalClues: number;
  completed: boolean;
  message?: string;
  startedAt?: string | null;
  completedAt?: string | null;
}

async function parseError(res: Response): Promise<Round1ApiError> {
  let message = `Request failed (${res.status})`;
  try {
    const body = (await res.json()) as { message?: string | string[] };
    if (Array.isArray(body?.message)) message = body.message.join(', ');
    else if (typeof body?.message === 'string' && body.message) message = body.message;
  } catch {}
  return new Round1ApiError(res.status, message);
}

export async function fetchRound1Mode(): Promise<Round1ModeDto> {
  const res = await fetch('/api/round1/mode', {
    cache: 'no-store',
  });
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as Round1ModeDto;
}

export async function loginTeam(teamCode: string): Promise<Round1LoginDto> {
  const res = await fetch('/api/round1/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ teamCode }),
  });
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as Round1LoginDto;
}

export async function loginDemoTeam(teamId: string): Promise<Round1LoginDto> {
  const res = await fetch('/api/round1/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ teamId }),
  });
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as Round1LoginDto;
}

export async function logoutTeam(): Promise<void> {
  await fetch('/api/round1/logout', {
    method: 'POST',
    credentials: 'include',
  });
}

export async function fetchRound1Status(): Promise<Round1StatusDto> {
  const res = await fetch('/api/round1/status', {
    credentials: 'include',
    cache: 'no-store',
  });
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as Round1StatusDto;
}

export async function fetchCurrentClue(): Promise<Round1ClueDto> {
  const res = await fetch('/api/round1/clue', {
    credentials: 'include',
    cache: 'no-store',
  });
  if (!res.ok) throw await parseError(res);
  const serverDate = res.headers.get('date');
  const parsedDate = serverDate ? Date.parse(serverDate) : NaN;
  const serverNowMs = Number.isFinite(parsedDate) ? parsedDate : Date.now();
  const body = (await res.json()) as Omit<Round1ClueDto, 'serverNowMs'>;
  return { ...body, serverNowMs };
}

export async function submitClueAnswer(payload: {
  answer: string;
  expectedSolved: number;
  clueId: string;
}): Promise<Round1AnswerDto> {
  const res = await fetch('/api/round1/answer', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as Round1AnswerDto;
}
