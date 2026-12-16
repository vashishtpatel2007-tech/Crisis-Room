# Crisis Rooms · Round 02

Responsive business crisis simulation with participant and organizer portals, a NestJS API, Supabase persistence, authenticated live updates, and integrated AI question generation and scoring.

## Implemented

- Team dashboard with Business Context and Business Growth tabs, a business overview, live crisis questions, autosaved response drafts, decision history, progress, and finalized score/rank.
- Organizer console for live overview and leaderboard, team provisioning and history, business context editing, password resets, domain management, question delivery and scheduling, round control, scoring weights, and scoped AI prompts.
- NestJS API with validated requests, role checks, throttling, Supabase Auth, authenticated Socket.IO events, and server-side service credentials.
- `QuestionGenService` and `ScoringService` within the same backend app. LLM provider settings come from environment variables; editable global/domain/team prompts are stored in the database.
- Three scores out of 10 (creativity, accuracy, conciseness), configurable normalized weights, persistent team XP, and `round3_budget_export` after round finalization.
- Supabase RLS, audit log, persistent evaluation/generation queues, one-active-question enforcement, due-question scheduler, retry flows, and migrations.
- Authentication is required everywhere; there is no demo or preview mode.
- Throttling is sized for event venues where many teams share one IP (global 1000 req/min, login 60 req/min).
- Setup script, end-to-end smoke test, event reset script, and unit tests (scoring, environment validation, LLM routing, and scoring request context).

## Setup

Requirements: Node.js 20+, npm 10+, and a Supabase project. Configure either the Grok failover pool or an OpenAI-compatible LLM provider for scoring.

1. Copy `.env.example` to `.env` in the repository root and fill in:

   | Variable | Purpose |
   |---|---|
   | `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | Supabase project (Settings → API) |
   | `SUPABASE_DB_URL` | Postgres connection string used by the setup script (use the Session pooler string) |
   | `GROK_API_KEY_1` through `GROK_API_KEY_4` | Optional xAI keys tried in order; the next configured key is attempted if a request fails |
   | `GROK_API_BASE_URL`, `GROK_MODEL` | Optional Grok settings; defaults are `https://api.x.ai/v1` and `grok-4.7` |
   | `GROK_TIMEOUT_MS` | Optional per-key timeout, defaults to 12000 ms |
   | `LLM_PROVIDER` | `auto` prefers a complete generic configuration; `grok` selects the Grok key pool; `generic` selects `LLM_API_KEY` |
   | `LLM_API_KEY`, `LLM_API_BASE_URL`, `LLM_MODEL` | Generic OpenAI-compatible provider. For a Groq key use `https://api.groq.com/openai/v1` and a model enabled for your account |
   | `LLM_TIMEOUT_MS` | Generic provider timeout, defaults to 30000 ms |
   | `SCORING_WORKER_POLL_MS`, `QUESTION_SCHEDULER_POLL_MS` | Optional background polling intervals; defaults are 10000 ms and 5000 ms |
   | `ORG_EMAIL`, `ORG_PASSWORD` | First organizer account (password at least 10 characters) |
   | `FRONTEND_URL`, `VITE_API_URL` | Only if they differ from `http://localhost:5173` and `http://localhost:3000/api` |

2. Install dependencies: `npm install`
3. Provision the database and first organizer: `npm run setup -w backend`
   - Applies all SQL migrations in filename order, then `supabase/seed.sql` (default DRAFT round and scoring weights).
   - Creates the organizer in Supabase Auth with a matching `profiles` row (role `ORGANIZER`).
   - Safe to re-run.
   - Alternatively, paste the SQL migrations into the Supabase SQL editor in filename order, then apply the seed and create the organizer manually.
4. Disable public signup in Supabase Auth settings. Organizers create team accounts from the console. Team users sign in at `/team/login` using the login ID and password their organizer provides.
5. Run `npm run dev`. The API runs at `localhost:3000`; Vite runs at `localhost:5173`.

Never put the service role key or LLM credentials in frontend environment variables. Never commit `.env`.

### Windows note

If Windows Application Control blocks the native Rollup binary, the root `package.json` already depends on `@rollup/wasm-node` aliased as `rollup`, so Vite runs without native binaries.

## Commands

- `npm run dev`: run the API and web app together.
- `npm run typecheck`: TypeScript checks for both workspaces.
- `npm test`: workspace tests.
- `npm run build`: production builds for API and web app.
- `npm run setup -w backend`: apply migrations/seed and create the first organizer.
- `npm run smoke -w backend`: end-to-end rehearsal against a running API (see below).

## End-to-end rehearsal

With the backend running and `.env` configured:

```
npm run smoke -w backend
```

Set `API_URL` to test a deployed API (default `http://localhost:3000/api`). The script runs the full event flow and prints PASS/FAIL per step: organizer login, domain and team creation, round start, question delivery, team sign-in, answer submission, LLM scoring, round end, finalization, and `round3_budget_export`.

Step 9 polls the organizer team detail for an evaluation score. If scoring fails, the test now reports the answer failure reason immediately instead of waiting for the full poll timeout. It waits up to four minutes to allow the configured scoring failover and retry flow. The smoke test uses the single round, so reset the data before the real event: paste `supabase/dev_reset.sql` into the Supabase SQL editor. It deletes all event data (teams, questions, answers, scores, XP, rounds), keeps organizer profiles and domains, and recreates one DRAFT "Round 02".

## API and live updates

API routes use the `/api` prefix. Participant endpoints include `POST /auth/session`, `POST /auth/refresh`, `GET /team/state`, and `POST /team/answers`. Organizer endpoints include `/admin/overview`, `/admin/teams`, `/admin/domains`, `/admin/questions`, `/admin/settings`, `/admin/scoring`, `/admin/prompts`, `/admin/scheduler`, and `/admin/round/{start,pause,resume,end}`. Organizer endpoints require an `ORGANIZER` profile; participant routes derive team identity from the authenticated profile. Answers require a UUID idempotency key. `GET /api/health` is available for uptime checks.

Socket.IO authenticates with the Supabase access token. Rooms are assigned from server-verified identity; clients cannot choose another team's room. Dashboard data is reloaded from the API after events.

## AI and scoring

Set one or more `GROK_API_KEY_1` through `GROK_API_KEY_4` values to enable ordered Grok failover. The backend attempts configured keys in slot order and tries the next key on timeout, provider error, or invalid JSON. The shared Grok endpoint and model default to `https://api.x.ai/v1` and `grok-4.7`; per-slot base URL and model overrides are supported. If no Grok key is configured, the adapter uses `LLM_API_KEY`, `LLM_API_BASE_URL`, and `LLM_MODEL` as a provider-neutral fallback. The system stores editable prompts separately and selects global, domain, and team scopes. Scoring values are validated and XP is computed server-side using the configured weights. Worker queues and scheduled releases persist in PostgreSQL and recover after backend restarts. Failed evaluations can be retried from the team detail view in the organizer console; a round only finalizes once every answer is evaluated.

## Round lifecycle

DRAFT → LIVE ⇄ PAUSED → ENDED. Ending a round expires unanswered questions, evaluates remaining answers, and then unlocks results and the Round 3 export. An ended round cannot be restarted; use `supabase/dev_reset.sql` to create a fresh DRAFT round.

## Deployment

The backend must run as an always-on Node server (WebSockets and background workers), so use a host such as Render or Railway, not a serverless platform. The frontend is a static Vite build (Vercel, Netlify).

**Backend (e.g. Render web service)**
- Build: `npm install && npm run build -w backend`
- Start: `npm run start -w backend`
- Environment: `NODE_ENV=production`, the three `SUPABASE_*` keys, either one `GROK_API_KEY_1` through `GROK_API_KEY_4` value or all three `LLM_*` values, and `FRONTEND_URL` set to the deployed web origin (no trailing slash). Production startup fails if any are missing.
- Run a single instance. Use an always-on plan, or ping `/api/health` regularly so the workers never sleep.
- Run `npm run setup -w backend` once against the production Supabase project before the event.

**Frontend (e.g. Vercel)**
- Root directory: `frontend`, framework: Vite.
- Environment: `VITE_API_URL=https://<api-host>/api`
- `frontend/vercel.json` rewrites all routes to `index.html` for client-side routing.

After deploying, set `FRONTEND_URL` on the backend to the frontend URL (required for CORS and WebSockets), then run `API_URL=<api>/api npm run smoke -w backend` and `supabase/dev_reset.sql` before the event.

## Status and known limitations

- Unit tests, typecheck, and build pass locally.
- The end-to-end smoke test and deployed behavior still need to be run against the live Supabase project and LLM provider. Update this section with the results.
- AI follow-up questions are released as soon as the previous question is answered. The organizer-controlled interval (2–20 min) applies to organizer questions scheduled through the scheduler.
- Frontend component tests are not included.
