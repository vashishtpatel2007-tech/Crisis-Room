# Crisis Room · Round 3

Run the Round 3 investment screens and FastAPI backend from this checkout. The app uses SQLite for local rehearsals. The hosted event can store budgets, pitches, publication state, and bids in the private Supabase PostgreSQL schema.

## Run a local rehearsal

Use Python 3.11 or newer and Node.js 22.12 or newer. From this repository:

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r 3/requirements.txt
npm ci
npm run build:event

export ROUND3_ADMIN_TOKEN="$(.venv/bin/python -c 'import secrets; print(secrets.token_urlsafe(32))')"
export ROUND3_DB_PATH="$(mktemp -d)/round3.sqlite3"
printf 'Organizer token: %s\n' "$ROUND3_ADMIN_TOKEN"
.venv/bin/python -m uvicorn 3.round3.api:create_app --factory
```

Open [the organizer console](http://127.0.0.1:8000/#/admin). The temporary database gives each rehearsal a fresh roster. For an event, point `ROUND3_DB_PATH` to a persistent file and keep the organizer token private. For other devices, bind to the appropriate host address and serve over HTTPS.

## Test it by hand

1. In **Organizer**, paste your organizer token. Choose **Import**, paste the CSV below, and click **Replace roster**. Click **Start Round 3** and confirm. Download the team tokens.
2. Open [the team desk](http://127.0.0.1:8000/#/invest) in a separate tab. Log in with Atlas’s token. Atlas starts with 200 Equity Coins and Beacon starts with 100 at the sample rate.
3. In **Pitch controls**, select **Beacon** and click **Open Pitch**. The Atlas screen should show Beacon within about two seconds. Try investing **61**. It should be rejected, and the balance should stay at 200. Invest **60**. The balance should drop to **140**, the next cap should be **42**, and Beacon’s received total should rise to **60**.
4. Keep [a projector tab](http://127.0.0.1:8000/#/board) open. Standings are hidden by default. From the organizer tab, click **Open big screen**, then **Display Leaderboard**. The projector should update automatically. **Hide Leaderboard** removes the public standings again.
5. Return to **Organizer**. Void the bid under **Investment history**. Atlas should return to 200 and Beacon to zero. Open a different pitch or click **Close Bidding** and verify that the team desk follows the new state.

```csv
name,xp
Atlas,500
Beacon,250
```

## Automated tests

```sh
.venv/bin/python -m unittest discover -s 3/tests -v
npx playwright install chromium
npm run test:event
```

The API suite makes real HTTP requests against temporary databases. The browser suite builds the frontend, starts FastAPI with a temporary database, and exercises independent admin, participant, and projector sessions. Set `ROUND3_PYTHON` to an alternate Python interpreter or `ROUND3_BROWSER` to an existing Chromium executable if needed.

## Configuration

- `budget.toml` contains `coinsPerXp`. The sample rate is **2 coins per carried XP**. Starting budget is `floor(final Round 2 XP × 20% × coinsPerXp)`. Existing allocated balances stay in their database. Legacy settings files with `baseAmount` and `bonusPool` still use the older allocation formula.
- The event dashboard starts Round 3 from finalized Round 2 XP. Team sessions carry into Round 3. Manual CSV or JSON import remains available for a standalone rehearsal.
- Set `ROUND3_DATABASE_URL` to a private PostgreSQL direct or session-pooler connection after applying the Supabase migrations. Use a stable `ROUND3_ADMIN_TOKEN` across restarts so linked team access remains valid.
- See the [API reference](API.md) for routes and [frontend development](frontend/README.md) for hot reload and mock mode.
