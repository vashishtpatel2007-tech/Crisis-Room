const env = import.meta.env;
const pollMs = Number(env.VITE_POLL_MS ?? 2000);

export const config = {
  apiUrl: ((env.VITE_API_URL as string | undefined) ?? '').replace(/\/$/, ''),
  pollMs: Number.isFinite(pollMs) && pollMs >= 500 ? pollMs : 2000,
  /** Unit label for virtual credits. */
  unit: (env.VITE_UNIT as string | undefined) ?? 'EC',
  /** true = run against an in-browser fake of the API (no backend needed). */
  mock: env.VITE_MOCK === 'true',
};

export const fmt = (n: number | null | undefined) => (n == null || Number.isNaN(n) ? '—' : n.toLocaleString('en-IN'));
