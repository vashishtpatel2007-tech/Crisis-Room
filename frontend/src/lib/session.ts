// Small wrappers around browser storage for tokens and UI choices.
export const store = {
  get: (k: string, s: Storage = localStorage) => s.getItem(k),
  set: (k: string, v: string | null, s: Storage = localStorage) => (v == null ? s.removeItem(k) : s.setItem(k, v)),
};

export const TEAM_TOKEN = 'r3.teamToken';
export const ADMIN_TOKEN = 'r3.adminToken';
export const STAGE = 'r3.onStage';

export function newKey() {
  return crypto.randomUUID();
}

/** 48 hex chars: satisfies the API's 32–128 [A-Za-z0-9_-] token rule. */
export function newToken() {
  const a = new Uint8Array(24);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}
