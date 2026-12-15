# Crisis Room

The shared homepage, sign-in, navigation, and leaderboard live at the repository root.

| Folder | Contents |
| --- | --- |
| [1](1/) | Treasure Hunt, clue setup and speed standings. |
| [2](2/) | Business Crisis dashboards, NestJS API, and Supabase migrations. |
| [3](3/) | Pitch Exchange, investment screens and FastAPI. |

## Run the shared event

Install dependencies and build from the repository root.

```sh
npm ci
python3 -m venv .venv
.venv/bin/python -m pip install -r 3/requirements.txt
npm run build
```

Configure Supabase and the AI provider using the [Round 2 guide](2/README.md). Start NestJS in one terminal.

```sh
npm run dev -w 2/backend
```

Start the event server in another terminal. Use a stable, secret `ROUND3_ADMIN_TOKEN` for a persistent event. The token also derives linked Round 3 team access.

```sh
export ROUND3_ADMIN_TOKEN="${ROUND3_ADMIN_TOKEN:-$(.venv/bin/python -c 'import secrets; print(secrets.token_urlsafe(32))')}"
.venv/bin/python -m uvicorn 3.round3.api:create_app --factory --port 8000
```

Open [Crisis Room](http://127.0.0.1:8000/#/) and sign in from Round 1 or Round 2. The event server forwards the shared dashboard to NestJS and serves Round 3 directly. It expects NestJS at `http://127.0.0.1:3000`; set `ROUND2_API_ORIGIN` if hosted elsewhere.

For the hosted event, set `ROUND3_DATABASE_URL` to the private Supabase PostgreSQL connection string after applying the migrations. Round 3 stores bids and budgets in the private `crisis_round3` schema. Leaving the variable unset uses SQLite for local rehearsals. Round 2 shares finalized XP through NestJS. See the [Round 3 guide](3/README.md) for standalone rehearsal and manual roster import.
