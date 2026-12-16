# Crisis Room

The shared homepage, sign-in, navigation, and leaderboard live at the repository root.

| Folder | Contents |
| --- | --- |
| [1](1/) | Operation Blackout clue portal, original sample resources, and speed standings. |
| [2](2/) | Business Crisis dashboards, NestJS API, and Supabase migrations. |
| [3](3/) | Pitch Exchange, investment screens and FastAPI. |

## Run the local test event

After installing dependencies and PostgreSQL command-line tools, run `npm run start:open`. The [local event](http://127.0.0.1:8010/) starts with one local admin and an empty roster. Open the **Registration** tab to create each team’s sign-in on arrival. Use the [organizer dashboard](http://127.0.0.1:8010/#/admin) to enter questions, set the Round 1 countdown, and control the rounds. When Round 1 closes, select the advancing teams in the admin leaderboard and click **Proceed to Round 2**. Those teams sign in again with their existing credentials. Local scoring uses sample values.

The admin can delete the participant accounts and all round data from **Reset event**. The admin account stays active. Starting a new local rehearsal creates a fresh database with an empty roster. The local server uses its own disposable PostgreSQL database.

Run `EVENT_PORT=8010 node 3/tests/open-preview.mjs` to check login on a fresh preview. For the destructive reset test, start a separate instance on port 8020 and run `node 3/tests/open-preview.mjs --run`.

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
.venv/bin/python -m uvicorn 3.round3.api:create_app --factory --timeout-graceful-shutdown 5 --port 8000
```

After building, `npm run start:event` can also launch both services together with `ROUND3_ADMIN_TOKEN` in the environment.

Open [Crisis Room](http://127.0.0.1:8000/#/). Organizers sign in at [Event administration](http://127.0.0.1:8000/#/admin) and use its three round tabs. The admin page opens on the current round and advances when the organizer closes a round. Use the earlier tabs to review or publish their standings. Teams use their event sign-in from the homepage. The event server forwards the shared dashboard to NestJS and serves Round 3 directly. It expects NestJS at `http://127.0.0.1:3000`; set `ROUND2_API_ORIGIN` if hosted elsewhere.

For the hosted event, set `ROUND3_DATABASE_URL` to the private Supabase PostgreSQL connection string after applying the migrations. Round 3 stores bids and budgets in the private `crisis_round3` schema. Leaving the variable unset uses SQLite for local rehearsals. Round 2 shares finalized XP through NestJS. See the [Round 3 guide](3/README.md) for standalone rehearsal and manual roster import.

## Check event setup

With the event server running, use a second terminal with the same backend environment and `EVENT_PORT`. Run `npm run check:event` from the repository root. This reads the local server and configured Supabase project without changing event data. It checks public routes, sign-in boundaries, the projector connection, organizer and team profiles, domain content, clue distribution and private Storage. A missing prerequisite prints `CHECK` and exits nonzero. Verify external clue downloads manually. A configured AI key still needs a real scoring rehearsal.

The browser and standalone Python tests ignore the hosted database URL. The PostgreSQL integration script passes its own temporary socket to the two database exercises. Keep real credentials out of test fixtures.

## Rehearse the organizer workflow

1. In Round 2 administration, set up the domains, business content, rubric, and question schedule. Create the team accounts before starting Round 1 because starting the hunt locks the roster.
2. Enter the questions and resource links using the [Round 1 editor guide](1/README.md). Start Round 1 and sign in as two teams in separate browser contexts. Have one team finish. Publish Round 1 standings and check the common leaderboard in a third context.
3. End Round 1, select advancing teams and click **Proceed to Round 2**. Trigger a crisis for one domain and verify that only its teams receive it. Submit and score an answer, then check the scheduled reveal and the organizer's XP view. Publish Round 2 standings when desired.
4. Set the base amount and bonus pool in the Round 3 tab before ending Round 2. End Round 2 once evaluations have cleared. Check that the wallets reflect the saved base plus the bonus scaled to the highest finalized XP.
5. Open a pitch in Round 3. Submit an accepted bid and check the shared live total. Verify that the API rejects a bid above 30% of the sender's remaining wallet. Close bidding, end Round 3, and publish the final totals.

Run the automated checks from the repository root after setup.

```sh
npm test
sh 2/supabase/tests/run-local.sh
.venv/bin/python -m unittest discover -s 3/tests -v
npx playwright install chromium --only-shell
npm run test:event
npm run test:live
```

The PostgreSQL script requires local PostgreSQL executables and starts a disposable database. The browser suite uses test fixtures for Round 1 and 2 service responses. The organizer rehearsal uses the event project's configured Auth, private Storage, and AI provider.


The live test starts both servers with a disposable SQLite database, verifies the 30% limit over HTTP and checks that 15 team screens receive the new pitch total via WebSocket within two seconds. It leaves shared standings unpublished. For a live event, use the same `EVENT_PORT` in both services so Nest can subscribe to committed bid updates.
