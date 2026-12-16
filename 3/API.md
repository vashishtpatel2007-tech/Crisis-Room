# Round 3 Investment API

FastAPI serves the built frontend and the API at the same origin. Browse [the local OpenAPI UI](http://127.0.0.1:8000/docs) for request schemas.

## Routes

| Request | Access | Behavior |
| --- | --- | --- |
| `POST /api/round/start` | Organizer | Accepts a `teams` list with `teamId`, `name`, `round2Xp`, and `token`. Allocates starting budgets once per database. |
| `POST /api/round/start-from-round2` | Event organizer | Loads the final Round 2 roster and fractional XP from the Round 2 API. Allocates budgets once. Repeating the same final XP snapshot returns the existing wallets and balances. |
| `POST /api/round/team-from-round2` | Event team | Exchanges an active team session for access to that team's Round 3 budget. |
| `GET /api/round/state` | Public, team, or organizer | Returns `started`, `published`, `isOrganizer`, `pitch`, and `teams`. Authorized teams can see the active pitch and its total before publication. Organizers can also see private standings. |
| `POST /api/admin/budget-settings` | Organizer | Save `{"baseAmount":100,"bonusPool":100}` before wallet allocation. Locked afterward with HTTP 409. |
| `POST /api/admin/pitch` | Organizer | Pass `{"teamId":"beacon"}` to open that pitch or `{"teamId":null}` to close bidding. Switching teams closes the previous window. |
| `GET /api/budget` | Team | Returns the authenticated team’s budget, current cap, and bid history. |
| `POST /api/bids` | Team | Accepts `{"targetTeamId":"beacon","pitchVersion":1,"amount":60}` and returns a receipt. |
| `GET /api/admin/bids` | Organizer | Lists all bid records, including voided bids. |
| `POST /api/admin/bids/{bidId}/void` | Organizer | Voids an accepted bid and refunds its amount once. |
| `POST /api/admin/close` | Organizer | Ends Round 3, closes bidding, and freezes investment totals. Retrying returns the original close time. |
| `POST /api/admin/leaderboard` | Organizer | Pass `{"published":true}` to display standings or `{"published":false}` to hide them. |
| `GET /api/results` | Public or organizer | Returns `{"teams":[...]}` sorted by accepted investment descending. Before publication, public and team requests receive an empty list. |

For protected requests, send `Authorization: Bearer <token>`. The organizer uses the server’s `ROUND3_ADMIN_TOKEN`. Each team uses the unique 32–128-character token supplied in the start roster. Team IDs allow 1–64 letters, digits, underscores, or hyphens. Bid amounts are whole numbers. Round 2 XP supports up to two decimal places.

## Bid lifecycle

Use the active pitch’s `teamId` and `version` from `GET /api/round/state`. The server rejects a closed or changed pitch with HTTP 409 and `detail.code = PITCH_CHANGED`. Bidding on your own pitch returns HTTP 422.

Each bid is limited to 30% of the current balance, rounded down. The exact limit is accepted. An over-cap response returns HTTP 422 with `detail.code = BID_CAP_EXCEEDED`, `detail.remainingBudget`, and `detail.maxBid`. The active pitch, balance, and debit are checked in one transaction.

Send a new `Idempotency-Key` for each new bid. If you lose the response, retry with the same key, target, pitch version, and amount. A successful retry returns the original receipt without charging again, including after a pitch changes. An attempt to reuse a key for different bid details returns HTTP 409. Use `GET /api/budget` for the latest balance.

See the [rehearsal guide](README.md#test-it-by-hand) for a browser walkthrough.
