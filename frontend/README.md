# Pitch Exchange · Round 3 Live Investment UI

The stage-day frontend for Round 3. Teams invest in whoever is pitching, and the room watches the leaderboard move.
It's built with React, Vite and TypeScript and talks to the **Round 3 Investment API** described in the backend's `API.md`.

## Screens

| Route       | Who         | What                                                                                  |
|-------------|-------------|---------------------------------------------------------------------------------------|
| `#/`        | Everyone    | Landing page: what the round is and how it works                                      |
| `#/invest`  | Each team   | Log in with the team token, pick who's on stage, invest, see receipts + live board    |
| `#/board`   | Projector   | Now pitching + amount raised, live leaderboard, ticker of new investments             |
| `#/admin`   | Organizers  | Enter the organizer token, build the roster, start the round, download team tokens    |

## Run

```bash
npm install
npm run dev:mock   # demo: fake API in the browser, no backend needed
npm run dev        # real API: copy .env.example to .env first
npm run build
```

Against the real API, the server must allow this origin:
`ROUND3_FRONTEND_ORIGIN=http://localhost:5173` (or wherever this app is served).

## How it maps to the API

| UI action                    | API call                                                        |
|------------------------------|-----------------------------------------------------------------|
| Organizer starts the round   | `POST /api/round/start` with `Authorization: Bearer <admin token>` |
| Team logs in / budget panel  | `GET /api/budget` with the team's token (refreshed every 15s and after each bid) |
| Invest button                | `POST /api/bids` `{ targetTeamId, amount }` + `Idempotency-Key`  |
| Leaderboards, ticker         | `GET /api/results`, polled every `VITE_POLL_MS` (default 2s)     |

- **Cap errors:** the UI reads `422 { detail: { code: "BID_CAP_EXCEEDED", maxBid } }`, shows the new max and updates the panel.
- **Retries:** if the connection drops mid-bid, pressing Invest again reuses the same `Idempotency-Key`, so the bid is never charged twice.
- **The 30% cap:** the UI never enforces it. It only shows `maxBid` from the server and warns when an amount is above it.
- All API code lives in `src/api/client.ts`. The demo fake lives in `src/api/mockServer.ts`.

## Gaps in the API (to raise with the backend)

1. **No "now pitching" endpoint.** The API says "the event workflow supplies the current pitching team".
   For now each team taps the team on stage, and the projector operator marks it on `#/board`
   (that choice stays on that device). A `GET/PUT /api/pitch` endpoint would let the organizer set it once for everyone.
2. **Self-investment is allowed by the API.** The UI hides your own team from the target list,
   but a team could still call the API directly. The rule should be enforced on the server.
3. **No bid list or void endpoint.** The organizer can't see individual bids or void one from the UI.
4. **No push updates.** Screens refresh by polling every 2 seconds. That's fine for a room of teams; WebSockets would be optional.
