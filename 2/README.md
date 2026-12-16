# Round 2 · Business Crisis

The participant and organizer dashboards are part of the shared site at `/#/round-2`. The standalone Vite app is the original design preview.

## Configure a live event

1. Apply the migrations in `supabase/migrations` to the approved Supabase project, in filename order.
2. Copy `.env.example` to `.env` in this directory. Set the project URL, publishable or anon key, server-side service-role key, and the OpenAI-compatible provider key, base URL, and model. Keep the service-role and provider keys in the backend environment.
3. Create the organizer account through Supabase Auth. Create a matching `profiles` row with role `ORGANIZER`. Use the event dashboard to configure domains, teams, and business content. Under **Team sign-in accounts**, select each team and create its login email or team code and initial password. Supabase creates the profile and team membership in the same transaction as the account. Give each team its own credentials.
4. Follow the [shared start commands](../README.md). After Round 1 ends, the organizer selects advancing teams and clicks **Proceed to Round 2**. Both the database and organizer dashboard enforce that order.

## Workflow

- Each domain has its own opening question form. Trigger its crisis immediately or schedule the opening. The organizer can cancel scheduled questions from the queue. The form changes to **Push Next Question** for that domain. Only teams in that domain receive the question.
- Each team submits the active question. The worker scores creativity, accuracy and conciseness and generates a personalized follow-up from its answer and updated XP. The score and follow-up are committed together.
- The reveal delay is measured from the previous submission. The organizer can push the next generated question for a domain early. The scheduler and dashboard recover from a reload using stored state.
- The organizer can configure global, domain and team prompts, rubric weights, a two-to-twenty-minute delay, question count and live XP visibility. The organizer dashboard lists each answer’s evaluation status and shows the three sub-scores and awarded XP after scoring. Retry failed evaluations from that list.
- Ending Round 2 with pending evaluations is blocked to preserve the final totals. Closing Round 2 freezes the final XP and queues the Round 3 start. The Round 3 server completes the handoff in PostgreSQL mode even if the browser disconnects. **Start Round 3 from final XP** can retry the same snapshot without resetting wallets.

The browser receives authenticated Socket.IO notifications and falls back to polling. Only notifications are broadcast; current question content is fetched through the team-scoped API.

## Verify

- `npm run typecheck` and `npm test` from the root.
- `sh 2/supabase/tests/run-local.sh` from the root with local PostgreSQL tools. The test creates a disposable cluster and exercises accounts, event transitions, clue progression, domain isolation, idempotency, delayed and forced reveals, and XP persistence. It also starts the Round 3 service against the snapshot created by that same run. The test checks that the saved base and bonus pool are applied, every team receives one wallet, and both wallets survive a restart with the Round 2 API unavailable.
