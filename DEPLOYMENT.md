# Crisis Room: Round 1 (Decode Room - Operation Blackout) Deployment & Integration Guide

Single-server NestJS + React + SQLite (`node:sqlite`) + Socket.IO application for Crisis Room Round 1.

---

## 1. Environment Variables

| Variable | Required | Default | Description |
|---|---|---|---|
| `NODE_ENV` | Production | — | Set to `production` to disable `--demo`, sample teams/clues, and passwordless endpoints. |
| `PORT` | No | `3000` | HTTP / Socket.IO listen port. |
| `RUN_DB` | Recommended | `data/runs.sqlite` | Persistent SQLite file path (WAL mode). Use a dedicated file for Round 1. |
| `ORGANIZER_KEY` | Yes (prod) | `local-demo-only` (demo only) | Bearer/WebSocket secret for organizer routes. `local-demo-only` is rejected in production. |
| `SESSION_SECRET` | Yes (prod) | Demo-only fallback | HMAC-SHA256 signing secret for participant session tokens (`>= 16` chars required in production). |
| `ROUND1_CONFIG_PATH` | Yes (prod)* | — | Path to private Round 1 JSON config (`teams`, `clues`). Sets default `resourcesBaseDir` to its parent directory. |
| `ROUND1_CONFIG_JSON` | Alt* | — | Inline JSON alternative to `ROUND1_CONFIG_PATH`. |
| `ROUND1_TEAMS_JSON` | Alt* | — | Inline JSON `TeamConfig[]` override. |
| `ROUND1_CLUES_JSON` | Alt* | — | Inline JSON `ClueConfig[]` override. |
| `ROUND1_RESOURCES_DIR` | When needed | `dirname(ROUND1_CONFIG_PATH)` | Base directory for `archiveFilePath` and `filePath` containment checks. Required if using file paths with inline JSON config. |
| `TRUST_PROXY` | Behind TLS proxy | — | Set `1` or `true` behind a TLS-terminating reverse proxy so `X-Forwarded-Proto` and client IP are honored. |

\* Production requires explicit team and clue configuration via `ROUND1_CONFIG_PATH`, `ROUND1_CONFIG_JSON`, or `ROUND1_TEAMS_JSON` + `ROUND1_CLUES_JSON`.

---

## 2. Private Configuration & Resource Setup

Keep real configs, answers, team codes, and `.zip` archives outside Git (`.gitignore` excludes `config/*.json` except `config/round1.example.json`, `config/resources/`, `config/archives/`, `config/private/`, and `config/**/*.zip`).

1. Keep real configs, answers, team codes, and `.zip` archives outside the public Git repository (for example, in the private sibling pack directory `../crisis-room-round1-blackout-private/` containing `config/round1.json` and `config/resources/archives/clue-01.zip`..`clue-09.zip`, or gitignored local paths `config/*.json`, `config/resources/`, `config/archives/`, `config/private/`).
2. Schema per clue in JSON config (seeded into SQLite `clues` table at startup, supporting dynamic N-clue competitions such as the 9-stage Operation Blackout hunt):
   ```json
   {
     "index": 0,
     "id": "clue-1",
     "title": "Clue title",
     "prompt": "Clue instructions shown to participants.",
     "acceptedAnswers": ["canonical-answer"],
     "archiveFilePath": "resources/archives/clue-01.zip",
     "resources": []
   }
   ```
   - `index` must be contiguous `0`-based (`0`..`8` for the 9-stage Operation Blackout pack).
   - Startup validation verifies all `archiveFilePath` and `filePath` targets exist as regular files inside `resourcesBaseDir` (with `realpathSync` symlink containment).
   - Use a fresh `RUN_DB` file whenever rotating to a new pack or resetting a live competition run (`ConfigConflict` rejects mismatched clue counts/order after any team starts).

---

## 3. Startup Commands

### Build & Verify
```powershell
npm.cmd ci
npm.cmd test
npm.cmd run build
npm.cmd run test:integration
```

### Local Demo Mode (Passwordless Team Selector & Demo Admin)
Binds `127.0.0.1` and enables `--demo` endpoints only when `NODE_ENV !== 'production'`:
```powershell
# Terminal 1 (API + SQLite + built SPA if present)
npm.cmd run dev:api

# Terminal 2 (Vite dev server with /api and /socket.io proxy on http://localhost:5173)
npm.cmd run dev:web
```

### Production Startup (Windows PowerShell)
```powershell
npm.cmd ci
npm.cmd run build
$env:NODE_ENV = "production"
$env:PORT = "3000"
$env:RUN_DB = "data/blackout-round1.sqlite"
$env:ORGANIZER_KEY = "replace-with-strong-organizer-secret"
$env:SESSION_SECRET = "replace-with-at-least-32-character-random-secret"
$env:ROUND1_CONFIG_PATH = "..\crisis-room-round1-blackout-private\config\round1.json"
$env:TRUST_PROXY = "1"
npm.cmd run start:prod
```

### Production Docker
```bash
docker build -t crisis-room-r1 .
docker run -d \
  --name crisis-room-r1 \
  -p 3000:3000 \
  -v crisis_room_data:/data \
  -v "/abs/path/to/private/config:/app/config:ro" \
  -e NODE_ENV=production \
  -e PORT=3000 \
  -e RUN_DB=/data/round1.sqlite \
  -e ORGANIZER_KEY="replace-with-strong-organizer-secret" \
  -e SESSION_SECRET="replace-with-at-least-32-character-random-secret" \
  -e ROUND1_CONFIG_PATH=/app/config/round1.json \
  -e TRUST_PROXY=1 \
  crisis-room-r1
```

---

## 4. Routes & API Contracts

### Frontend SPA Routes (served from `dist/web/index.html`)
- Participant: `/`, `/waiting`, `/hunt`, `/completed`
- Organizer: `/admin`, `/leaderboard` (and `/demo` only when `--demo` is active outside production)

### Participant REST (`/api/round1/*`)
- `GET /api/round1/mode` → `{ demo: boolean, teams: Array<{ teamId, teamName }> }` (`demo: false, teams: []` in production)
- `POST /api/round1/login`
  - Prod request: `{ teamCode: string }` (demo also accepts `{ teamId: string }`)
  - Response `200`: sets `HttpOnly; SameSite=Lax; Path=/api/round1; Max-Age=43200` cookie `cr_participant_session` (`Secure` in prod/HTTPS) and returns `{ token, team: { teamId, teamName }, roundOpen }`. Errors: `401`, `429`.
- `POST /api/round1/logout` → clears `cr_participant_session` (`Max-Age=0`), returns `{ ok: true }`.
- `GET /api/round1/status` *(auth)* → `{ teamId, teamName, roundOpen, solvedClues, totalClues, startedAt, completedAt }`.
- `GET /api/round1/clue` *(auth + open round)* → stamps `startedAt` on first call; returns `{ status: 'in_progress', solvedClues, totalClues, startedAt, completedAt: null, clue }` or `{ status: 'completed', ..., clue: null }`. Returns `403` when closed.
- `POST /api/round1/answer` *(auth + open round + per-team rate limit)*
  - Request: `{ answer: string, clueId: string, expectedSolved: number }` (`400` if missing/invalid)
  - Response `200`: `{ correct: false, solvedClues, totalClues, completed: false, message }` or `{ correct: true, canonicalAnswer, solvedClues, totalClues, completed, startedAt, completedAt }` (broadcasts `/leaderboard` update). `409` on stale/duplicate/completed submissions.
- `GET /api/round1/clues/:clueId/resources.zip` *(auth + open round)* → streams active unlocked clue archive (`application/zip`). `403` for closed round, future/past clues, or completed runs; `404` if file missing.
- `GET /api/round1/clues/:clueId/resources/:resourceId` *(auth + open round)* → inline or `?download=1` attachment with `Accept-Ranges: bytes` (`206` partial content); blocks future clues (`403`).

### Organizer, Leaderboard & Health
- `GET /api/round1/admin/round` *(Bearer `ORGANIZER_KEY`)* → `{ open: boolean, updatedAt: string | null }`
- `POST /api/round1/admin/round` *(Bearer `ORGANIZER_KEY`)* → `{ open: boolean }` → `{ open, updatedAt }`
- `GET /api/leaderboard` *(Bearer `ORGANIZER_KEY`)* → `LeaderboardSnapshot` (`{ serverNowMs, completed, inProgress, notStarted }`)
- `GET /api/leaderboard/export` *(Bearer `ORGANIZER_KEY`)* → RFC 4180 CSV (`crisis-room-standings.csv`)
- `WS /leaderboard` *(Socket.IO `handshake.auth.token = ORGANIZER_KEY`)* → emits `leaderboard:update` (`LeaderboardSnapshot`)
- `GET /api/health` *(public)* → `200 { status: 'ok', timestamp }` or `503`

---

## 5. Multi-Round Integration Requirements (Round 2 & Round 3)

1. **Route & API Namespace Isolation**
   - Participant and round-control APIs are already scoped under `/api/round1/*`.
   - **Action required when merging rounds:** `/api/leaderboard`, `/api/leaderboard/export`, and SPA routes (`/`, `/waiting`, `/hunt`, `/completed`, `/admin`, `/leaderboard`) are currently unprefixed at root. Mount Round 1 SPA routes under `/round1/*` (or route by active round) and alias/prefix `/api/round1/leaderboard*` if Round 2/3 expose separate leaderboards.
2. **Consistent Team Identity**
   - Canonical team key is `teamId` (`runs.team_id`, e.g., `T01`..`T15`) with `teamName`. Round 2 and Round 3 must use the same `teamId` roster so handover records map 1:1.
3. **Authentication Compatibility**
   - Participant cookie `cr_participant_session` is scoped to `Path=/api/round1` and will not leak to `/api/round2/*` or `/api/round3/*`. Keep per-round auth isolated, or widen cookie `Path=/api` with a shared `SESSION_SECRET` (or `Authorization: Bearer`) if single sign-on across rounds is desired.
   - Organizer auth uses `ORGANIZER_KEY` (`Bearer` + Socket.IO `handshake.auth.token`) via `backend/organizer-auth.ts`.
4. **SQLite Database Isolation**
   - Round 1 uses unprefixed tables (`runs`, `clues`, `round_state`) in `RUN_DB`. Run Round 1 with its own SQLite file (`RUN_DB=/data/round1.sqlite`) or prefix future rounds' tables if sharing one database file.
5. **Socket.IO Namespace Isolation**
   - `LeaderboardGateway` binds `/leaderboard`. Future rounds in the same NestJS process must use distinct namespaces (e.g., `/round2/leaderboard`) or scope `/leaderboard` to `/round1/leaderboard`.
6. **Shared Frontend Design Tokens**
   - Global CSS tokens (`--cr-*`) live in `frontend/design-tokens.css` (`:root`), and `frontend/leaderboard/ClueProgress.tsx` consumes them cleanly. Round 2/3 views can import `design-tokens.css` directly for uniform charcoal styling.
7. **Round 1 Results Handover to Round 2**
   - Consume final standings from `GET /api/leaderboard` (`completed[]` ordered by `rank` / `elapsedMs`), `GET /api/leaderboard/export` (`crisis-room-standings.csv`), or directly from Round 1's `runs` SQLite table via `buildLeaderboard()` in `backend/leaderboard/rank.ts`.
