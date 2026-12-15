import { config, fmt } from '../config';
import { mockFetch } from './mockServer';
import type { BidReceipt, BudgetInfo, CapDetail, ResultRow, RosterEntry, StartedTeam } from './types';

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string,
    public detail?: unknown,
  ) {
    super(message);
  }
  get cap(): CapDetail | null {
    return this.code === 'BID_CAP_EXCEEDED' ? (this.detail as CapDetail) : null;
  }
}

/** Turn a FastAPI error body into a readable message (see "Errors" in API.md). */
function toError(status: number, body: any): ApiError {
  const d = body?.detail;
  if (d && typeof d === 'object' && !Array.isArray(d) && d.code === 'BID_CAP_EXCEEDED')
    return new ApiError(`Over the 30% cap. The most you can bid right now is ${fmt(d.maxBid)} ${config.unit}.`, status, d.code, d);
  if (Array.isArray(d)) {
    const msg = d
      .map((e: any) => {
        const field = (e.loc ?? []).filter((p: unknown) => p !== 'body').join('.');
        return field ? `${field}: ${e.msg}` : e.msg;
      })
      .join(' · ');
    return new ApiError(msg || 'Request was rejected.', status, 'VALIDATION', d);
  }
  if (typeof d === 'string') return new ApiError(d, status, undefined, d);
  if (status === 401) return new ApiError('Token not recognised.', status);
  return new ApiError(`Server error (${status}).`, status);
}

interface Req {
  method?: 'GET' | 'POST';
  token?: string;
  body?: unknown;
  headers?: Record<string, string>;
}

async function request<T>(path: string, { method = 'GET', token, body, headers = {} }: Req = {}): Promise<T> {
  const h: Record<string, string> = { ...headers };
  if (body !== undefined) h['Content-Type'] = 'application/json';
  if (token) h['Authorization'] = `Bearer ${token}`;

  const doFetch = config.mock ? mockFetch : fetch;
  let res: Response;
  try {
    res = await doFetch(config.apiUrl + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError("Can't reach the server. Check the connection and try again.", 0, 'NETWORK');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw toError(res.status, data);
  return data as T;
}

export const api = {
  /** Organizer: create teams and allocate starting budgets. 409 if a round already exists. */
  startRound: (adminToken: string, teams: RosterEntry[]) =>
    request<{ teams: StartedTeam[] }>('/api/round/start', { method: 'POST', token: adminToken, body: { teams } }),

  /** Team: balance + current max bid for the team that owns the token. */
  budget: (teamToken: string) => request<BudgetInfo>('/api/budget', { token: teamToken }),

  /** Team: place a bid. Reuse idempotencyKey only when retrying the *same* bid. */
  placeBid: (teamToken: string, targetTeamId: string, amount: number, idempotencyKey: string) =>
    request<BidReceipt>('/api/bids', {
      method: 'POST',
      token: teamToken,
      body: { targetTeamId, amount },
      headers: { 'Idempotency-Key': idempotencyKey },
    }),

  /** Public: totals per team, sorted by totalInvestment desc. */
  results: () => request<{ teams: ResultRow[] }>('/api/results').then((r) => r.teams),
};
