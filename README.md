# Crisis Rooms · Round 02

Responsive participant and organizer interfaces with a NestJS API and Supabase PostgreSQL foundation. The project is on the repository's `Round2` branch (the remote branch uses a capital R).

## Current implementation

- React, TypeScript, Vite participant and organizer portals with responsive layouts.
- Team context and question history, draft persistence, response capture, progress, organizer leaderboard, team filtering, question composer, interval controls, prompt/scoring settings, domains, round controls.
- NestJS API with request validation, security headers, Supabase Auth identity verification, role checks and RPC-backed question/round operations.
- Supabase schema and RLS policies for profiles, teams, domains, contexts, rounds, crises, questions, answers, scoring, XP, prompts, schedules, notifications, and audit logs. Database functions provide team-scoped state, idempotent answer rows and a one-active-question constraint.
- `.env.example` for project configuration.

## Setup

Requirements: Node.js 20+, npm 10+, a Supabase project.

1. Copy `.env.example` to `.env` and fill in Supabase project URL, anon key, service role key, JWT secret and an OpenAI-compatible LLM key/base URL/model.
2. Install dependencies: `npm install`.
3. Apply `supabase/migrations/202612160001_initial_schema.sql` with the Supabase CLI (`supabase db push`) or SQL editor.
4. Provision organizer and team users through Supabase Auth's authorized admin process. Insert matching `profiles`, `teams`, `team_members`, and one `business_contexts` record per team. Do not enable public signup.
5. Start development: `npm run dev` (frontend `localhost:5173`, backend `localhost:3000`).

## Commands

- `npm run typecheck` — both TypeScript projects.
- `npm run build` — backend then frontend production build.
- `npm test` — workspace test commands.
- `npm run dev` — run API and Vite together.

## API routes

All routes are prefixed `/api`.

| Method | Route | Purpose |
|---|---|---|
| GET | `/health` | API health |
| POST | `/auth/session` | Supabase password sign-in for provisioned account |
| GET | `/team/state` | Authenticated team's context, round, question history, and final results |
| POST | `/team/answers` | Submit active answer, requires UUID idempotency key |
| GET | `/admin/overview` | Organizer metrics and leaderboard data |
| POST | `/admin/questions` | Create a question for a team/domain/all teams |
| POST | `/admin/round/{start,pause,resume,end}` | Organizer round state transition |

Authenticated requests use `Authorization: Bearer <Supabase access token>`. Socket.IO client dependency is present, but authenticated gateway integration is still outstanding.

## Configuration

`SUPABASE_SERVICE_ROLE_KEY` is backend-only. `LLM_API_KEY`, `LLM_API_BASE_URL`, `LLM_MODEL`, and `LLM_TIMEOUT_MS` are reserved for the OpenAI-compatible AI adapter. The current UI displays an explicit preview/demo flow and does not claim that its illustrative screens are live event data. Connect UI API calls to the backend after project credentials and event seed data are configured.

## Deployment

Build with `npm run build`. Deploy the backend and frontend as separate app processes or behind one reverse proxy; set `FRONTEND_URL`, backend environment values and TLS at the host. Apply SQL migrations before deploying. Provision accounts from a trusted admin procedure and verify RLS policies against the project's Supabase Auth/JWT settings. Never put service-role or LLM credentials in Vite variables.

## Remaining work before a live event

This branch is a starting implementation, not yet a complete production event platform. The core screen flows are present, but organizer and participant controls currently use local preview state; wiring these to the API remains. AI scoring/question-generation workers, persistent restart-safe scheduler, authenticated Socket.IO gateway/events, organizer team/context/credential CRUD, complete migration-backed evaluation/XP transaction pipeline, audit coverage, and backend integration tests still need implementation. The SQL's base schema and RPCs are provided, but scoring execution and end-of-round finalization need completion and validation in a configured Supabase project. No live credentials were supplied, so no real sign-in, migration execution, LLM calls or deployment can be verified here.
