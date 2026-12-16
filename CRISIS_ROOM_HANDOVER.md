# Crisis Room handover

Crisis Room is the BMSIT × IIC event app. It combines on-site registration, three competition rounds, one organizer dashboard, and a live projector leaderboard. This handover describes the integrated checkout as of 16 December 2026.

## Event at a glance

| Stage | Organizer | Teams and projector |
| --- | --- | --- |
| Registration | Create team accounts, check the live total, and manage the roster. | Each team receives its own sign-in name and password. |
| Round 1 · Operation Blackout | Enter questions, set the countdown, send hints, and choose who advances. | Teams solve questions in order. The published projector list updates as they solve them. |
| Round 2 · Business Crisis | Assign qualifying teams to domains, trigger crises, and monitor XP and scoring. | Selected teams sign in again, review their business material, and answer crisis questions. |
| Round 3 · Pitch Exchange | Allocate wallets from finalized XP, run one pitch at a time, and publish standings. | Teams invest Equity Coins in the current pitch. The pitch screen updates as bids are accepted. |

## Run a local rehearsal

Use Node.js 22.12 or newer, Python 3.11 or newer, and the PostgreSQL commands `initdb`, `pg_ctl`, and `psql` on your PATH. To create a project-local environment on a new machine, run this from the repository root.

```sh
npm ci
python3 -m venv .venv
.venv/bin/python -m pip install -r 3/requirements.txt
npm run start:open
```

On the current Mac, this command works from any directory once the dependencies are installed.

```sh
ROUND3_PYTHON="$HOME/Desktop/crisisroom/.venv/bin/python" EVENT_PORT=8010 \
  npm --prefix "$HOME/.codex/worktrees/crisis-integration/crisisroom" run start:open
```

The launcher builds and starts the integrated site at [127.0.0.1:8010](http://127.0.0.1:8010/). Each launch creates a fresh disposable PostgreSQL event, with a local organizer account, an empty roster, and sample Round 2 scoring. To keep working in a running rehearsal, open its existing URL. If port 8010 is busy, run `lsof -nP -iTCP:8010 -sTCP:LISTEN` to identify the listener. To run a separate empty rehearsal alongside it, change `EVENT_PORT` to 8011. The `--prefix` in the Mac command selects the checkout that contains the `start:open` script.

| Screen | Local URL |
| --- | --- |
| Event homepage and team sign-in | [Home](http://127.0.0.1:8010/) |
| Organizer tabs | [Organizer](http://127.0.0.1:8010/#/admin) |
| Participant question portal | [Round 1](http://127.0.0.1:8010/#/round-1) |
| Participant business dashboard | [Round 2](http://127.0.0.1:8010/#/round-2) |
| Participant investment desk | [Round 3](http://127.0.0.1:8010/#/round-3) |
| Shared projector view | [Leaderboard](http://127.0.0.1:8010/leaderboard) |

Use separate browser profiles or browser contexts to test different team accounts. In the local rehearsal, **Reset event** deletes participant accounts and data across all three rounds after confirmation and preserves the organizer account.

## Registration and accounts

- The organizer enters each team's name and initial password in **Registration**, then gives those credentials to that team. The live count and roster reflect saved registrations in registration order.
- Before Round 1 starts, the organizer can add a team, rename it, reset its password, or delete it from the same page. These actions update stored accounts and the event roster. A rename also updates the team's sign-in name. Passwords are stored as hashes, and the roster provides a password reset action.
- Starting Round 1 locks registration. Organizer and participant accounts have different permissions. Participants see their own team name in Round 1 and their team and business details in Round 2.

## Round 1 · Operation Blackout

1. Open the Round 1 organizer tab and use **Question editor** to enter questions in play order, including the accepted answer, any alternate answers, and a resource link for each question. Click **Save questions**. The editor is manual.
2. Enter the time limit in minutes and seconds and click **Start Round 1**. The server stores the deadline. The organizer and team pages show the countdown. The round closes when the timer expires, or the organizer can end it early. The server stops accepting answers when the round closes.
3. Teams open question 1 and unlock each subsequent question by answering the current one correctly. Answers support unlimited retries, with case and whitespace normalization. The server validates question progression and only delivers the team's current question and associated material.
4. During play, the organizer can send a one-way hint for a specific question. A team on that question receives a pop-up and can review its hint history. Teams arriving at the question later can see the same hints. The organizer also sees waiting-room presence and each team's solved questions and times.
5. Use the display control and open the projector leaderboard. It shows all registered teams in a single list. More solved questions rank first. Ties are ordered by elapsed time from when the team first received question 1 to its latest correct answer. Teams with zero solves are visible without a rank. The organizer can download the private standings as a CSV.
6. After the round ends, use the named checkboxes on the organizer's leaderboard and click **Proceed to Round 2**. That confirmation opens Round 2. Selected teams sign in again on the Round 2 page with their existing credentials. Access is restricted to selected teams, and the Round 1 results retain the full roster.

External clue links follow their provider's sharing rules. For existing private Storage bundles, a participant can request a short-lived signed download URL for their current question. Verify resource access in a participant browser session. The repository includes original sample material under [Operation Blackout](1/operation-blackout/).

## Round 2 · Business Crisis

### Organizer flow

1. Open **Round 2 · Business Crisis**. The domain board starts with three editable boxes. Existing saved domains are retained. The side list shows the teams selected to advance. Drag teams onto their boxes or use the assignment dropdown to assign, reassign, or unassign them before crisis delivery begins.
2. Open a domain card to view its assigned teams and crisis controls, edit its name, and prepare a crisis title and opening question. Configure each team's business context, current updates, case studies, and growth material in the organizer dashboard.
3. Set the question limit, reveal delay, global prompts, rubric weights, and XP visibility. Domain and team prompts can add generation, scoring, and difficulty instructions for future submissions. Trigger each domain’s opening crisis immediately or schedule it for later. The organizer can review and cancel scheduled questions. The questions are delivered to that domain's teams.
4. Review submissions and their evaluation status. A scored response shows creativity, accuracy, conciseness, awarded XP, and the evaluator’s reasoning. The organizer can also read the full response and its time to submission. Failed evaluations can be retried. The organizer can pause or resume the round, publish public XP standings, and use **Push Next Question** to release ready follow-ups ahead of schedule for a domain.
5. Set the Round 3 budget parameters before ending Round 2. Let evaluations finish and retry failures before closing. Closing freezes final XP and queues the Round 3 wallet handoff. The organizer can retry the same snapshot through **Start Round 3 from final XP** if necessary. A retry preserves wallets already allocated.

### Participant flow

- Selected teams sign in again and see **Business Crisis** with raised **Business Context** and **Business Growth** cards styled to match Pitch Exchange.
- A red crisis alert with an exclamation mark appears when a question becomes available. **Open crisis** scrolls to the question and focuses its inline response area. Dismissal leaves the question accessible. Submitted responses remain available in the team's history.
- The worker evaluates the response and prepares a personalized follow-up from the answer, business context, previous questions, and updated XP. The rubric grades each dimension on a 0–10 scale and combines them according to the configured weights.
- The configured delay is two to twenty minutes from the previous submission. A follow-up appears after scoring and when the delay expires or the organizer releases it early. Already queued questions still respect the current question limit. Each team receives its own questions and responses.

The integrated local launcher uses sample evaluation and generated follow-up behavior for rehearsal. A hosted event uses the NestJS worker with the configured OpenAI-compatible provider. Publication for the projector and XP visibility on participant screens are controlled separately.

## Round 3 · Pitch Exchange

1. Finalized Round 2 XP creates one wallet per finalist. The default settings are 100 base Equity Coins and a 100-coin bonus pool. The formula is `base + floor(team XP × bonus pool / highest finalist XP)`. When all XP is zero, each team receives the base. Saved legacy events can retain the previous XP conversion rule until new settings are saved before allocation. Wallets persist after allocation.
2. The organizer selects a team and opens its pitch. There is one active pitch at a time. Other teams see the active team, their own wallet and maximum bid, and the live investment total. Teams use their linked event identity to access their wallets.
3. A bid must be a positive whole number of coins. The server enforces a cap of 30% of the sending team's **current remaining balance**, rounded down, on every bid. Self-investment and submissions against a stale or closed pitch are rejected. Repeated delivery of the same bid request is handled without spending twice.
4. The organizer can close bidding, open the next pitch, inspect investment history, and void an accepted bid while Round 3 is open. A void restores the sender's balance once and removes the accepted bid from the recipient's total.
5. End Round 3 to freeze bidding. The display control publishes or hides the Round 3 standings independently. Rankings use total investment received after voids. Each round has its own metric.

The separate Round 3 rehearsal supports a manually imported roster and standalone tokens. The shared event uses the finalized Round 2 snapshot. [Round 3 guide](3/README.md) · [Round 3 API reference](3/API.md)

## Projector and live updates

- The shared projector presents one active round at a time. It starts with Round 1's solve count and timing, switches to Round 2's XP once that round opens, and switches to investment standings when Round 3 is ready. The organizer controls whether the standings for each round are public.
- The projector can stay open throughout the event. The Round 1 team-selection controls are on the organizer's page. Team credentials, private question content, and answer drafts stay in authenticated views.
- Hosted Round 1 and Round 2 use Socket.IO refresh signals with scoped API reads and polling fallback. Round 3 sends refresh signals on committed bid and pitch updates through server-sent events, with a bridge to the shared event and a polling fallback. The local preview uses short, bounded polling for the shared event pages.

## Repository map

| Area | Responsibility |
| --- | --- |
| [App.tsx](App.tsx), [Event.tsx](Event.tsx), [EventSession.tsx](EventSession.tsx), [EventProgress.ts](EventProgress.ts) | Shared routing, landing page, public leaderboard, authentication, and active-round state. |
| [EventAdmin.tsx](EventAdmin.tsx), [Registration.tsx](Registration.tsx) | Unified organizer dashboard and live registration. |
| [styles.css](styles.css), [design-tokens.css](design-tokens.css), [ui.tsx](ui.tsx) | Shared styling and UI components. |
| [1/](1/) | Participant and organizer hunt views, question configuration, and original sample material. |
| [2/frontend/](2/frontend/), [2/backend/](2/backend/) | Business Crisis interface and shared NestJS API, including the authenticated event flow, scoring worker, and realtime gateway. |
| [2/supabase/migrations/](2/supabase/migrations/) | Ordered database, auth, Storage policy, event transition, and domain board migrations. The latest file in this checkout is [202612160024_round2_release_question_limit.sql](2/supabase/migrations/202612160024_round2_release_question_limit.sql). |
| [3/frontend/](3/frontend/), [3/round3/](3/round3/) | Pitch controls, investment UI, and FastAPI backend for wallets, bids, and results. |
| [open_preview.py](open_preview.py), [event.vite.config.ts](event.vite.config.ts), [event-check.mjs](event-check.mjs) | Local rehearsal launcher, integrated frontend build, and hosted setup check. |

The integrated Vite build writes to `3/frontend/dist`. FastAPI serves that build and forwards the shared event routes to NestJS in hosted mode. The [root README](README.md), [Round 1 guide](1/README.md), and [Round 2 guide](2/README.md) give additional setup detail. For Round 1 qualification, use the **Proceed to Round 2** workflow documented here.

## Hosted event setup

1. Apply the ordered migrations to the event's Supabase project and provision the organizer Auth account with its organizer profile. Use the environment template to configure the server. [Environment template](2/.env.example)
2. Configure `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY`. Supply `LLM_API_BASE_URL`, `LLM_API_KEY`, and `LLM_MODEL` for generic live scoring. Set `LLM_PROVIDER=grok` with one or more `GROK_API_KEY_1` through `GROK_API_KEY_4` for ordered Grok failover. Keep the service-role and provider settings on the server.
3. Set `ROUND3_DATABASE_URL` to the private PostgreSQL connection for the Round 3 runtime role and configure a stable secret `ROUND3_ADMIN_TOKEN`. Round 3 uses the private `crisis_round3` schema in PostgreSQL mode. It uses SQLite when configured for standalone rehearsal without a database URL.
4. Run `npm run build`, then `npm run start:event` from the repository root with the runtime environment loaded. The default NestJS and event web ports are 3000 and 8000. Both processes need the same `EVENT_PORT` for live bid updates. Set `ROUND2_API_ORIGIN` if NestJS runs at a different origin.
5. Run `npm run check:event` in another terminal with the same settings. Complete a browser rehearsal through registration, public standings, qualification, one real AI evaluation, final XP handoff, and one accepted live bid.

## Verification

Run these commands from the repository root. Set `ROUND3_PYTHON` to a different virtual-environment interpreter if needed for the event scripts.

| Command | Coverage |
| --- | --- |
| `npm run typecheck` | Shared frontend and Round 2 workspace types. |
| `npm test` | Round 2 backend and frontend test scripts. |
| `sh 2/supabase/tests/run-local.sh` | Registration, round transitions, question progression, domain scoping, and final XP handoff using a disposable PostgreSQL cluster. |
| `.venv/bin/python -m unittest discover -s 3/tests -v` | FastAPI wallet, pitch, bid, refund, and leaderboard behavior. |
| `npx playwright install chromium --only-shell` and `npm run test:event` | Browser checks covering isolated organizer, participant, and projector sessions. |
| `npm run test:live` | Starts both services with isolated storage and checks bid limits and live updates reaching 15 connected clients. |
| `npm run check:event` | Read-only checks for the configured shared site, Auth, public routes, projector connection, and resource setup. |

The hosted migration state and the complete production Auth, Storage, and scoring path still need verification against the event deployment. The organizer also needs to enter and verify the final Round 1 questions and links, Round 2 business and crisis content, and event-day timing and budget settings. An AI provider key in the environment must be followed by a real scoring run to validate the response and XP.
