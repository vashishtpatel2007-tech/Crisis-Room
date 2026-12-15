const env = import.meta.env;

export const config = {
  /** Base URL of the Round 3 Investment API (FastAPI). */
  apiUrl: ((env.VITE_API_URL as string | undefined) ?? 'http://127.0.0.1:8000').replace(/\/$/, ''),
  /** How often live screens re-read GET /api/results (the API has no push channel). */
  pollMs: Number(env.VITE_POLL_MS ?? 2000),
  /** Unit label for virtual credits. */
  unit: (env.VITE_UNIT as string | undefined) ?? 'CR',
  /** true = run against an in-browser fake of the API (no backend needed). */
  mock: env.VITE_MOCK === 'true',
};

export const fmt = (n: number | null | undefined) => (n == null || Number.isNaN(n) ? '—' : n.toLocaleString('en-IN'));
