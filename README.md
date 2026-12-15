# Crisis Rooms · Round 02

Responsive business crisis simulation with participant and organizer portals, a NestJS API, Supabase persistence, authenticated live updates, and integrated AI question generation and scoring.

## Implemented

- Team dashboard with Business Context and Business Growth tabs, a business overview, live crisis questions, autosaved response drafts, decision history, progress, and finalized score/rank.
- Organizer console for live overview and leaderboard, team provisioning and history, business context editing, password resets, domain management, question delivery and scheduling, round control, scoring weights, and scoped AI prompts.
- NestJS API with validated requests, role checks, throttling, Supabase Auth, authenticated Socket.IO events, and server-side service credentials.
- `QuestionGenService` and `ScoringService` within the same backend app. LLM provider settings come from environment variables; editable global/domain/team prompts are stored in the database.
- Three scores out of 10 (creativity, accuracy, conciseness), configurable normalized weights, persistent team XP, and `round3_budget_export` after round finalization.
- Supabase RLS, audit log, persistent evaluation/generation queues, one-active-question enforcement, due-question scheduler, retry flows, and migrations.

## Setup

Requirements: Node.js 20+, npm 10+, and a Supabase project.

1. Copy `.env.example` to `.env`. Set Supabase URL, anon key, service role key, JWT secret, and an OpenAI-compatible LLM API key, endpoint, and model. Configure the frontend API URL if it differs from `http://localhost:3000/api`.
2. Install dependencies with `npm install`.
3. Apply both migrations in order: `supabase/migrations/202612160001_initial_schema.sql`, then `supabase/migrations/202612160002_live_workflows.sql`. Apply `supabase/seed.sql` for the default DRAFT round and scoring weights.
4. Create the first organizer account in Supabase Auth and add its matching `profiles` row with role `ORGANIZER`. Organizers can create team accounts from the console. Keep public signup disabled.
5. Run `npm run dev`. The API runs at `localhost:3000`; Vite runs at `localhost:5173`.

Never put the service role key or LLM credentials in frontend environment variables.

## Commands

- `npm run typecheck` — TypeScript checks for both workspaces.
- `npm test` — workspace test commands.
- `npm run build` — production builds for API and web app.
- `npm run dev` — run the API and web app together.

## API and live updates

API routes use the `/api` prefix. Participant endpoints include `POST /auth/session`, `POST /auth/refresh`, `GET /team/state`, and `POST /team/answers`. Organizer endpoints include `/admin/overview`, `/admin/teams`, `/admin/domains`, `/admin/questions`, `/admin/settings`, `/admin/scoring`, `/admin/prompts`, `/admin/scheduler`, and `/admin/round/{start,pause,resume,end}`. Organizer endpoints require an `ORGANIZER` profile; participant routes derive team identity from the authenticated profile. Answers require a UUID idempotency key.

Socket.IO authenticates with the Supabase access token. Rooms are assigned from server-verified identity; clients cannot choose another team's room. Dashboard data is reloaded from the API after events.

## AI and scoring

Set `LLM_API_KEY`, `LLM_API_BASE_URL`, `LLM_MODEL`, and optionally `LLM_TIMEOUT_MS`. The adapter expects an OpenAI-compatible chat-completions endpoint with JSON response support. The system stores editable prompts separately and selects global, domain, and team scopes. Scoring values are validated and XP is computed server-side using the configured weights. Worker queues and scheduled releases persist in PostgreSQL and recover after backend restarts.

## Deployment notes

Deploy the backend and frontend behind TLS, set `FRONTEND_URL` to the deployed web origin, and apply migrations before starting workers. The organizer profile must be provisioned through a trusted Supabase admin process. Confirm the Supabase project has the expected Auth/JWT configuration. No live Supabase credentials or LLM account were available in this workspace, so external integration and deployed behavior have not been exercised here.
