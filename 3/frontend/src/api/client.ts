import { sessionAccessToken } from '../../../../EventSession';
import { config, fmt } from '../config';
import { mockFetch } from './mockServer';
import type { BidReceipt, BidRecord, BudgetInfo, CapDetail, RosterEntry, RoundState, StartedTeam } from './types';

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
  if (d?.code === 'PITCH_CHANGED') return new ApiError(d.message, status, d.code);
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
  if (token) h['Authorization'] = `Bearer ${token.startsWith('r2.') ? `r2.${await sessionAccessToken(token.slice(3))}` : token}`;

  const doFetch = config.mock ? mockFetch : fetch;
  let res: Response;
  try {
    res = await doFetch(config.apiUrl + path, {
      method, headers: h, cache: 'no-store', signal: AbortSignal.timeout(8000),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError("Can't reach the server. Check the connection and try again.", 0, 'NETWORK');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw toError(res.status, data);
  if (data === null) throw new ApiError('The server returned an unreadable response. Try again.', 0, 'NETWORK');
  return data as T;
}

export const api = {
  /** Organizer: create teams and allocate starting budgets. 409 if a round already exists. */
  startRound: (adminToken: string, teams: RosterEntry[]) =>
    request<{ teams: StartedTeam[] }>('/api/round/start', { method: 'POST', token: adminToken, body: { teams } }),

  /** Team: balance + current max bid for the team that owns the token. */
  budget: (teamToken: string) => request<BudgetInfo>('/api/budget', { token: teamToken }),

  /** Team: place a bid. Reuse idempotencyKey only when retrying the *same* bid. */
  placeBid: (teamToken: string, targetTeamId: string, pitchVersion: number, amount: number, idempotencyKey: string) =>
    request<BidReceipt>('/api/bids', {
      method: 'POST',
      token: teamToken,
      body: { targetTeamId, pitchVersion, amount },
      headers: { 'Idempotency-Key': idempotencyKey },
    }),

  state: (token?: string) => request<RoundState>('/api/round/state', { token }),
  setPitch: (token: string, teamId: string | null) =>
    request('/api/admin/pitch', { method: 'POST', token, body: { teamId } }),
  setBudget: (token: string, baseAmount: number, bonusPool: number) => request('/api/admin/budget-settings', { method: 'POST', token, body: { baseAmount, bonusPool } }),
  closeRound: (token: string) => request<{ closedAt: string }>('/api/admin/close', { method: 'POST', token, body: {} }),
  setPublished: (token: string, published: boolean) =>
    request('/api/admin/leaderboard', { method: 'POST', token, body: { published } }),
  adminBids: (token: string) => request<{ bids: BidRecord[] }>('/api/admin/bids', { token }).then((r) => r.bids),
  voidBid: (token: string, bidId: number) => request(`/api/admin/bids/${bidId}/void`, { method: 'POST', token }),
};
