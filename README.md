# Crisis Room — Round 1 (Decode Room) Technical Handover

Single-server NestJS + Socket.IO + React + SQLite application implementing **IIC-78** (Round 1 clue portal, team authentication, clue engine, and protected mixed-media/ZIP downloads) and **IIC-82** (server-side timing, scoring/ranking, live leaderboard, organizer admin console, and CSV export).

## Architecture & Module Map

- **Entry & Wiring**: `backend/main.ts`, `backend/app.module.ts`, `backend/health.controller.ts`
  - Serves built React SPA assets from `dist/web/` (`/`, `/waiting`, `/hunt`, `/completed`, `/admin`, `/leaderboard`, plus `/demo` in `--demo` mode only).
  - Exposes REST API (`/api/round1/*`, `/api/leaderboard*`, `/api/health`) and Socket.IO namespace `/leaderboard`.
  - Disables `/api/demo/*` and `/demo` whenever `--demo` is absent or `NODE_ENV=production`.
- **Single SQLite Store**: `backend/demo/run-store.ts` (`RunStore`)
  - `runs` table: `team_id`, `team_name`, `solved_clues`, `total_clues`, `started_at`, `completed_at` with SQLite `CHECK` constraints enforcing monotonic progression and completion invariants.
  - `round_state` table: `is_open`, `updated_at` controlling organizer open/close gating across restarts.
- **Clue Engine (`backend/round1/`)**:
  - `round1.config.ts`, `round1.types.ts`, `sample-round1-config.ts`: Server-side config validation (`ROUND1_CONFIG_PATH`, `ROUND1_CONFIG_JSON`, `ROUND1_TEAMS_JSON`, `ROUND1_CLUES_JSON`, `ROUND1_RESOURCES_DIR`), production credential enforcement, and 5 sample clues for local testing.
  - `round1.auth.ts`, `round1.rate-limit.ts`: Constant-time team-code lookup, HMAC-SHA256 session tokens (`Bearer` + `HttpOnly; SameSite=Lax` cookie, `Secure` in production), and sliding-window rate limiters (failed logins per IP; answer attempts per `teamId` so teams sharing campus Wi-Fi NAT do not block one another).
  - `round1.service.ts`, `round1.controller.ts`, `round1.module.ts`, `zip.ts`: Sequential clue unlocking, `startedAt` stamped on first clue/resource access, normalized answer validation (`trim`, collapsed whitespace, case-insensitive) with penalty-free retries, atomic `RunStore.advance()`, stale/duplicate `409` rejection, post-commit `LeaderboardGateway.publish()`, zero-dependency PKZIP archive builder (`resources.zip`), and byte-range (`206`) media streaming.
- **Timing, Ranking & Leaderboard (`backend/leaderboard/`)**:
  - `rank.ts`: `buildLeaderboard()` validates runs, partitions `completed`, `inProgress`, and `notStarted`, computes server-derived `elapsedMs`, and ranks finishers by completion duration (exact millisecond ties share rank). Live rankings update continuously as teams finish.
  - `csv.ts`, `leaderboard.controller.ts`, `leaderboard.gateway.ts`: `GET /api/leaderboard`, `GET /api/leaderboard/export` (RFC 4180 CSV with formula-injection neutralization), and Socket.IO `/leaderboard` (`leaderboard:update`).
- **Frontend (`frontend/`)**:
  - Participant portal (`frontend/participant/ParticipantApp.tsx`): `/` (login & rules), `/waiting` (lobby with auto-transition), `/hunt` (top `Download Resources` ZIP button, clue prompt, individual artifact previews/downloads including `<video>`, answer form directly underneath the clue, live timer, `HttpOnly` cookie session restore), `/completed` (completion summary & duration).
  - Organizer views: `/admin` (`frontend/admin/AdminDashboard.tsx` — live telemetry, search/status filters, confirmed Open/Close Round controls, CSV export, `/leaderboard` link; no demo or reset controls) and `/leaderboard` (`frontend/leaderboard/Leaderboard.tsx` — editorial projector view with Fullscreen toggle).
  - Shared public contracts (`shared/leaderboard-contract.ts`, `shared/round1-contract.ts`): Never contain team codes or accepted answers.

## API & WebSocket Reference

### Participant Endpoints (`/api/round1`)
- `POST /api/round1/login` — `{ teamCode }` → sets `HttpOnly` cookie `cr_participant_session` (`Max-Age=43200`, `SameSite=Lax`, `Secure` in production) and returns `{ token, team, roundOpen }`.
- `GET /api/round1/status` — Authenticated participant status (`teamId`, `teamName`, `roundOpen`, `solvedClues`, `totalClues`, `startedAt`, `completedAt`).
- `GET /api/round1/clue` — Requires open round; stamps `startedAt` on first serve; returns only the active clue (`resourcesZipUrl` + individual `resources`) or `completed` status.
- `POST /api/round1/answer` — Requires open round; validates `{ answer, expectedSolved, clueId }`; returns `{ correct: false }` on wrong answers or atomically advances and broadcasts `/leaderboard` on match (`409` on stale/duplicate).
- `GET /api/round1/clues/:clueId/resources.zip` — Authenticated, open-round, active-clue-only ZIP download (`application/zip`). Returns `403` for closed rounds, future clues, past clues, or completed runs.
- `GET /api/round1/clues/:clueId/resources/:resourceId` — Authenticated mixed-media resource endpoint supporting `?download=1` (`attachment`) and HTTP `Range` (`206 Partial Content`) for video/audio playback; blocks future clues (`403`).

### Organizer, Leaderboard & Health Endpoints
- `GET /api/round1/admin/round` & `POST /api/round1/admin/round` (`{ open: boolean }`) — Organizer-authorized round open/close toggle persisted in SQLite.
- `GET /api/leaderboard` & `GET /api/leaderboard/export` — Organizer-authorized standings JSON and downloadable CSV (`crisis-room-standings.csv`).
- Socket.IO namespace `/leaderboard` — Organizer-authorized (`handshake.auth.token`); emits `leaderboard:update` (`LeaderboardSnapshot`).
- `GET /api/health` — Unauthenticated health check verifying SQLite connectivity (`200 { status: 'ok', timestamp }` or `503`).
- `GET /api/demo/runs` & `POST /api/demo/event` — Local QA simulator enabled only with `--demo` when `NODE_ENV !== 'production'`.

## Production Deployment

1. Copy `.env.example` to `.env` (never commit `.env`) and configure:
   - `ORGANIZER_KEY`: Strong secret (`local-demo-only` is rejected in production).
   - `SESSION_SECRET`: At least 16 characters (32+ random characters recommended).
   - `RUN_DB`: Persistent SQLite file path (e.g. `/data/runs.sqlite` or `data/runs.sqlite`).
   - `ROUND1_CONFIG_PATH`: Path to private JSON config modeled on `config/round1.example.json` (real configs in `config/round1.json` and `config/resources/` are gitignored).
   - `PORT`: Server port (default `3000`).
   - `TRUST_PROXY=1`: Set when behind a TLS-terminating reverse proxy.

2. **Build & Run directly with Node (Windows PowerShell)**:

```powershell
npm.cmd ci
npm.cmd run build
$env:NODE_ENV = "production"
$env:PORT = "3000"
$env:RUN_DB = "data/runs.sqlite"
$env:ORGANIZER_KEY = "replace-with-strong-organizer-secret"
$env:SESSION_SECRET = "replace-with-at-least-32-character-random-secret"
$env:ROUND1_CONFIG_PATH = "config/round1.json"
$env:TRUST_PROXY = "1"
npm.cmd run start:prod
```

3. **Docker with persistent SQLite volume & read-only config mount**:

```bash
docker build -t crisis-room-r1 .
docker run -d \
  --name crisis-room-r1 \
  -p 3000:3000 \
  -v crisis_room_data:/data \
  -v "$(pwd)/config:/app/config:ro" \
  -e NODE_ENV=production \
  -e PORT=3000 \
  -e RUN_DB=/data/runs.sqlite \
  -e ORGANIZER_KEY="replace-with-strong-organizer-secret" \
  -e SESSION_SECRET="replace-with-at-least-32-character-random-secret" \
  -e ROUND1_CONFIG_PATH=/app/config/round1.json \
  -e TRUST_PROXY=1 \
  crisis-room-r1
```

## Verification & Local Development

```powershell
npm.cmd install
npm.cmd test
npm.cmd run build
npm.cmd run test:integration
```

Local `--demo` mode (two terminals):

```powershell
npm.cmd run dev:api
npm.cmd run dev:web
```
- Participant UI: `http://localhost:5173/` (sample codes in `backend/round1/sample-round1-config.ts`)
- Admin console: `http://localhost:5173/admin` (demo key: `local-demo-only`)
- Live leaderboard: `http://localhost:5173/leaderboard`
- Demo simulator: `http://localhost:5173/demo`
