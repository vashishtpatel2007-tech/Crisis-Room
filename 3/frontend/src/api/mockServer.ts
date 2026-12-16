/**
 * In-browser fake of the Round 3 Investment API, for demos only.
 * It answers the same paths with the same JSON and status codes described in API.md,
 * so the real client code path (auth, errors, idempotency) is exercised.
 * State lives in localStorage, so every tab in this browser shares it.
 */
import { config } from '../config';
import type { BidRecord, RosterEntry } from './types';

const KEY = 'r3.mock.v3';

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
  pitch: string | null;
  version: number;
  published: boolean;
  closedAt?: string;
  bids: BidRecord[];
  keys: Record<string, { bidId: number; version: number }>;
}

const load = (): Db => JSON.parse(localStorage.getItem(KEY) ?? 'null') ??
  { teams: null, nextBidId: 1, pitch: null, version: 0, published: false, bids: [], keys: {} };
const save = (db: Db) => localStorage.setItem(KEY, JSON.stringify(db));

function allocate(roster: RosterEntry[]): Team[] {
  const highest = Math.max(0, ...roster.map(r => r.round2Xp));
  return roster.map((r) => {
    const start = 100 + (highest ? Math.floor(r.round2Xp * 100 / highest) : 0);
    return { ...r, startingBudget: start, remainingBudget: start, received: 0 };
  });
}

/** started=true seeds the demo roster; false leaves it empty so the organizer setup can be shown. */
export function resetMock(started: boolean) {
  save({ teams: started ? allocate(DEMO_ROSTER) : null, nextBidId: 1, keys: {}, bids: [],
    pitch: started ? 'beacon' : null, published: started, version: started ? 1 : 0 });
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
  const path = new URL(String(input), location.origin).pathname;
  const method = (init.method ?? 'GET').toUpperCase();
  const headers = new Headers(init.headers);
  const token = headers.get('Authorization')?.replace(/^Bearer\s+/i, '') ?? '';
  const body = init.body ? JSON.parse(String(init.body)) : null;
  const db = load();
  const me = db.teams?.find((t) => t.token === token);
  const isOrganizer = token === MOCK_ADMIN_TOKEN;
  const visible = isOrganizer || db.published;
  const teams = visible ? (db.teams ?? [])
      .map((t) => ({ teamId: t.teamId, name: t.name, totalInvestment: t.received }))
      .sort((a, b) => b.totalInvestment - a.totalInvestment || a.teamId.localeCompare(b.teamId)) : [];

  if (method === 'GET' && path === '/api/results') return json(200, { teams });

  if (method === 'GET' && path === '/api/round/state') {
    const active = (visible || me) && db.teams?.find((t) => t.teamId === db.pitch);
    const pitch = active ? { teamId: active.teamId, name: active.name, totalInvestment: active.received, version: db.version } : null;
    return json(200, { teams, pitch, isOrganizer, closed: !!db.closedAt, published: db.published, started: !!db.teams });
  }

  if (path.startsWith('/api/admin/')) {
    if (!isOrganizer) return json(401, { detail: 'Invalid organizer token' });
    if (method === 'GET' && path === '/api/admin/bids') return json(200, { bids: db.bids });
    if (!db.teams) return json(409, { detail: 'Start Round 3 first' });
    if (method === 'POST' && path === '/api/admin/close') {
      if (!db.closedAt) {
        db.closedAt = new Date().toISOString();
        db.pitch = null;
        db.version++;
        save(db);
      }
      return json(200, { closedAt: db.closedAt });
    }
    if (method === 'POST' && path === '/api/admin/pitch') {
      if (db.closedAt) return json(409, { detail: 'Round 3 has ended' });
      if (body.teamId !== null && !db.teams.some((team) => team.teamId === body.teamId))
        return json(404, { detail: 'Pitching team not found' });
      if (db.pitch !== body.teamId) {
        db.pitch = body.teamId;
        db.version++;
      }
      save(db);
      return json(200, { teamId: db.pitch });
    }
    if (method === 'POST' && path === '/api/admin/leaderboard') {
      db.published = body.published;
      save(db);
      return json(200, { published: db.published });
    }
    const voidPath = path.match(/^\/api\/admin\/bids\/(\d+)\/void$/);
    if (method === 'POST' && voidPath) {
      if (db.closedAt) return json(409, { detail: 'Round 3 results are final' });
      const bid = db.bids.find((b) => b.bidId === Number(voidPath[1]));
      if (!bid) return json(404, { detail: 'Bid not found' });
      if (!bid.voided) {
        const bidder = db.teams.find((t) => t.teamId === bid.bidderTeamId)!;
        const target = db.teams.find((t) => t.teamId === bid.targetTeamId)!;
        bid.voided = true;
        bidder.remainingBudget += bid.amount;
        target.received -= bid.amount;
        save(db);
      }
      return json(200, { bidId: bid.bidId, voided: true });
    }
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

  if (method === 'GET' && path === '/api/budget') {
    if (!me) return json(401, { detail: 'Invalid team token' });
    return json(200, { ...pub(me), maxBid: db.closedAt ? 0 : Math.floor((me.remainingBudget * 30) / 100),
      bids: db.bids.filter((bid) => bid.bidderTeamId === me.teamId) });
  }

  if (method === 'POST' && path === '/api/bids') {
    if (!me) return json(401, { detail: 'Invalid team token' });
    const { targetTeamId, pitchVersion, amount } = body ?? {};
    if (!Number.isInteger(amount) || amount <= 0 || amount > 2_000_000_000_000)
      return json(422, { detail: [{ loc: ['body', 'amount'], msg: 'Input should be a positive whole number' }] });
    const idem = headers.get('Idempotency-Key');
    const k = idem ? `${me.teamId}|${idem}` : null;
    if (k && db.keys[k]) {
      const key = db.keys[k];
      const prev = db.bids.find((bid) => bid.bidId === key.bidId)!;
      if (prev.targetTeamId !== targetTeamId || prev.amount !== amount || key.version !== pitchVersion)
        return json(409, { detail: 'Idempotency-Key reused with a different bid' });
      if (prev.voided) return json(409, { detail: 'The organizer voided this bid' });
      return json(201, prev);
    }

    if (!db.pitch || db.pitch !== targetTeamId || db.version !== pitchVersion)
      return json(409, { detail: { code: 'PITCH_CHANGED', message: 'This pitch is no longer open for bids.' } });
    if (targetTeamId === me.teamId) return json(422, { detail: 'Teams cannot invest in their own pitch' });
    const target = db.teams!.find((t) => t.teamId === targetTeamId)!;
    const maxBid = Math.floor((me.remainingBudget * 30) / 100);
    if (amount > maxBid)
      return json(422, { detail: { code: 'BID_CAP_EXCEEDED', remainingBudget: me.remainingBudget, maxBid } });

    me.remainingBudget -= amount;
    target.received += amount;
    const receipt = { bidId: db.nextBidId++, bidderTeamId: me.teamId, targetTeamId, amount, remainingBudget: me.remainingBudget };
    db.bids.unshift({ ...receipt, voided: false });
    if (k) db.keys[k] = { bidId: receipt.bidId, version: pitchVersion };
    save(db);
    return json(201, receipt);
  }

  return json(404, { detail: 'Not Found' });
}
