/**
 * In-browser fake of the Round 3 Investment API, for demos only.
 * It answers the same paths with the same JSON and status codes described in API.md,
 * so the real client code path (auth, errors, idempotency) is exercised.
 * State lives in localStorage, so every tab in this browser shares it.
 */
import { config } from '../config';
import type { RosterEntry } from './types';

const KEY = 'r3.mock.v2';
const BASE = 1000; // budget.toml sample values
const POOL = 1000;

export const MOCK_ADMIN_TOKEN = 'demo-admin-token-0123456789abcdefghij';

export const DEMO_ROSTER: RosterEntry[] = [
  ['atlas', 'Atlas', 40], ['beacon', 'Beacon', 20], ['catalyst', 'Catalyst', 55], ['delta', 'Delta', 31],
  ['ember', 'Ember', 47], ['flux', 'Flux', 26], ['grid', 'Grid', 12], ['helix', 'Helix', 50],
].map(([teamId, name, xp]) => ({
  teamId: teamId as string,
  name: name as string,
  round2Xp: xp as number,
  token: `${teamId}-sample-token-1234567890abcdef`,
}));

interface Team extends RosterEntry {
  startingBudget: number;
  remainingBudget: number;
  received: number;
}
interface Db {
  teams: Team[] | null;
  nextBidId: number;
  keys: Record<string, { targetTeamId: string; amount: number; receipt: unknown }>;
}

const load = (): Db => JSON.parse(localStorage.getItem(KEY) ?? 'null') ?? { teams: null, nextBidId: 1, keys: {} };
const save = (db: Db) => localStorage.setItem(KEY, JSON.stringify(db));

function allocate(roster: RosterEntry[]): Team[] {
  const max = Math.max(...roster.map((r) => r.round2Xp));
  return roster.map((r) => {
    const start = max === 0 ? BASE : BASE + Math.floor((r.round2Xp * POOL) / max);
    return { ...r, startingBudget: start, remainingBudget: start, received: 0 };
  });
}

/** started=true seeds the demo roster; false leaves it empty so the organizer setup can be shown. */
export function resetMock(started: boolean) {
  save({ teams: started ? allocate(DEMO_ROSTER) : null, nextBidId: 1, keys: {} });
}
if (config.mock && !localStorage.getItem(KEY)) resetMock(true);

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const pub = (t: Team) => ({
  teamId: t.teamId,
  name: t.name,
  round2Xp: t.round2Xp,
  startingBudget: t.startingBudget,
  remainingBudget: t.remainingBudget,
});

export async function mockFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  await new Promise((r) => setTimeout(r, 120));
  const path = new URL(String(input)).pathname;
  const method = (init.method ?? 'GET').toUpperCase();
  const headers = new Headers(init.headers);
  const token = headers.get('Authorization')?.replace(/^Bearer\s+/i, '') ?? '';
  const body = init.body ? JSON.parse(String(init.body)) : null;
  const db = load();

  if (method === 'GET' && path === '/api/results') {
    const teams = (db.teams ?? [])
      .map((t) => ({ teamId: t.teamId, name: t.name, totalInvestment: t.received }))
      .sort((a, b) => b.totalInvestment - a.totalInvestment || a.teamId.localeCompare(b.teamId));
    return json(200, { teams });
  }

  if (method === 'POST' && path === '/api/round/start') {
    if (token !== MOCK_ADMIN_TOKEN) return json(401, { detail: 'Invalid organizer token' });
    if (db.teams) return json(409, { detail: 'Round already started' });
    const roster: RosterEntry[] = body?.teams ?? [];
    if (!roster.length) return json(422, [{ loc: ['body', 'teams'], msg: 'List should have at least 1 item' }]);
    if (new Set(roster.map((r) => r.teamId)).size !== roster.length) return json(422, { detail: 'Duplicate teamId in roster' });
    if (new Set(roster.map((r) => r.token)).size !== roster.length) return json(422, { detail: 'Duplicate token in roster' });
    db.teams = allocate(roster);
    save(db);
    return json(201, { teams: db.teams.map(pub) });
  }

  const me = db.teams?.find((t) => t.token === token);

  if (method === 'GET' && path === '/api/budget') {
    if (!me) return json(401, { detail: 'Invalid team token' });
    return json(200, { ...pub(me), maxBid: Math.floor((me.remainingBudget * 30) / 100) });
  }

  if (method === 'POST' && path === '/api/bids') {
    if (!me) return json(401, { detail: 'Invalid team token' });
    const { targetTeamId, amount } = body ?? {};
    if (!Number.isInteger(amount) || amount <= 0 || amount > 2_000_000_000_000)
      return json(422, { detail: [{ loc: ['body', 'amount'], msg: 'Input should be a positive whole number' }] });
    const target = db.teams!.find((t) => t.teamId === targetTeamId);
    if (!target) return json(404, { detail: 'Target team not found' });

    const idem = headers.get('Idempotency-Key');
    const k = idem ? `${me.teamId}|${idem}` : null;
    if (k && db.keys[k]) {
      const prev = db.keys[k];
      if (prev.targetTeamId === targetTeamId && prev.amount === amount) return json(201, prev.receipt);
      return json(409, { detail: 'Idempotency-Key reused with a different bid' });
    }

    const maxBid = Math.floor((me.remainingBudget * 30) / 100);
    if (amount > maxBid)
      return json(422, { detail: { code: 'BID_CAP_EXCEEDED', remainingBudget: me.remainingBudget, maxBid } });

    me.remainingBudget -= amount;
    target.received += amount;
    const receipt = { bidId: db.nextBidId++, bidderTeamId: me.teamId, targetTeamId, amount, remainingBudget: me.remainingBudget };
    if (k) db.keys[k] = { targetTeamId, amount, receipt };
    save(db);
    return json(201, receipt);
  }

  return json(404, { detail: 'Not Found' });
}
