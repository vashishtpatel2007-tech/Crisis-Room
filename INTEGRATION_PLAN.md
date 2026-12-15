# Crisis Room integration plan

Use one Supabase project for the live event, one shared team roster, and one event ID that identifies the run. Keep the current React event shell, NestJS API, and FastAPI investment service. Each service owns its round’s writes. PostgreSQL is the authority for progress, opening and closing rounds, scores, balances, and published standings.

## 1. Data that connects the rounds

Names below identify the intended records. Reuse current tables where they already carry the same information.

| Owner | Store | Relationship and acceptance rule |
| --- | --- | --- |
| Shared | Event, event roster, event roles, round state, publication state, audit records | Every event record belongs to one event. Use the same immutable team UUID across the hunt, XP, and investment. Separate Supabase Auth user IDs from team IDs, and check a user's event membership for every protected read and write. Freeze the roster before play. Show role, active round, and service health in one shared dashboard. |
| Round 1 | Ordered clues and resource references, team progress, answer attempts, first-serve and completion timestamps | Team progress belongs to the event roster. Store correct answers separately from the participant response. A correct answer advances only its recorded clue. Rank finishers by elapsed milliseconds and show unfinished teams separately. Preserve the chosen retry and start policy for that event. |
| Round 2 | Domains and team assignments, business context and growth, crises, questions and reveal times, answers and evaluation jobs, rubric/prompt versions, score records and running XP | Every question belongs to a team in the selected domain and links to its parent question and answer when generated. Save each score once. Derive running XP from recorded awards, and keep hidden questions out of participant API responses and direct database reads. Preserve the settings used for each awarded score. |
| Round 2 handoff | Final XP snapshot with one row per roster team, snapshot ID, finalization time and organizer | Freeze all team totals in the same transaction that closes Round 2. Include teams with zero XP. The leaderboard and Round 3 both read that snapshot. If an evaluation is pending or failed, the organizer sees the reason and can retry it before finalization. |
| Round 3 | Budget configuration and initial allocations, pitch windows, bids, voids or approved corrections, final result records | Each wallet references the canonical team UUID, event ID and final XP snapshot. Open a unique pitch window for each appearance. Each accepted bid references that window, the bidder, the recipient and a retry key. Keep a ledger of corrections and recompute received totals from accepted bids minus voids. |

Keep clues, unreleased questions, evaluation details, organizers’ controls, and Round 3 financial records behind the authorized service or scoped database policies. Use a private Storage bucket for resources that need restricted access and issue a download URL only for the team's current clue. Public standings read a published view or a deliberately limited API response. Store service credentials only in server configuration.

## 2. Event workflow and handoffs

1. **Prepare.** Create the event, assign organizer and team accounts, and load the roster and round content. Open the common dashboard with an organizer, two teams in one domain, one team in another domain, and a projector. Check that every account resolves to the expected event role and team UUID.
2. **Open Round 1.** After the organizer starts it, the participant dashboard opens the hunt. The server starts each team's clock on its first clue. A wrong answer leaves the pointer unchanged. The final correct answer records the finish. Publishing the standings is a separate action.
3. **Close Round 1 and open Round 2.** Apply the transition in one transaction and record the organizer. Signed-in participants go to their own business dashboards. Preserve Round 1 results for the projector even after Round 2 opens. Keep any rehearsal-only independent round starts separate from live event controls.
4. **Run Round 2.** Open a crisis for one domain. Score responses and generate personalized follow-ups with the configured provider. Store them before reveal. A new question follows the configured two-to-twenty-minute delay, or an organizer push if that policy is enabled. Deliver a scoped notification and have clients reload their authorized state. The organizer can monitor scored, pending, and failed responses and choose whether to show live XP.
5. **Close Round 2 and open Round 3.** Freeze the final XP snapshot. Allocate wallets once with `floor(final XP × 0.20 × coinsPerXp)`, saving the rate and the result. Use a single PostgreSQL transaction for the snapshot, wallet initialization, and round transition if both writes can share a database role. If the services require separate writes, record a durable transition with a unique snapshot ID and retry the allocation until it completes. In either case, participants see a waiting state until all wallets exist, and retrying cannot reset spent coins.
6. **Run Round 3.** The organizer sets the pitcher and opens bidding. The server verifies the current window, eligible bidder, positive whole amount, and the **30% cap on the latest remaining balance** in one transaction. A stale window cannot accept a bid. The organizer can close bidding, void an eligible bid, and reconcile the resulting balance and total.
7. **Finish and publish.** Close the final pitch and Round 3 independently of whether the final results have been published. Publish the chosen round on the one projector page without changing which round teams are playing. Store or export the final results with the ranking rule used.

## 3. Build order and owners

| Order | Owner | Work and evidence required |
| --- | --- | --- |
| 1 | Shared integration | Add event identity, canonical roster linkage, a durable round transition record, and a shared dashboard status response. Cover organizer versus participant access, session renewal and reconnection. A refreshed or newly signed-in team lands on the correct open round. |
| 2 | Round 1 | Load the final clues and resources, check resource delivery and answers, and keep the existing start and finish transaction behavior. Verify persistence, resume, no skipping, ordering, and publication. |
| 3 | Round 2 | Load final domains, roster assignments, crisis content and provider settings. Verify domain isolation, active-question enforcement, recorded rubric/prompt versions, restart-safe evaluation and reveal jobs, and final snapshot creation. |
| 4 | Round 3 | Add event and snapshot references to wallets, use a shared-session authorization path, and expose Round 3 close/finalization. Test idempotent budget creation, concurrent bids, pitch switches, refunds and final reconciliation on PostgreSQL. |
| 5 | Shared integration and all round owners | Add the integrated rehearsal to the release checks. Deploy to staging with isolated data, confirm the entire flow on multiple devices, and promote the same migration and app versions to the live project. |

## 4. Findings from the current code review

- Supabase Auth and the Round 2 roster already provide UUIDs. Round 1 uses those directly. The Round 3 handoff reuses those IDs but stores a separate text roster in its private schema. Linked PostgreSQL wallets now reference the frozen roster and numeric XP through a foreign key. Standalone imports and preexisting wallets retain their independent records. Full event scoping is still open.
- Closing Round 1 already opens Round 2 in the same database transaction. Today, Round 2 closes first and the browser then sends a separate Round 3 start request. The database now freezes XP and records the handoff request at close. In PostgreSQL mode, the Round 3 server completes pending allocations, records readiness, and can resume after a restart. Retrying from the dashboard returns the existing wallets. The homepage Start button and signed-in team screens now follow this persisted progress as each round opens.
- The existing projector page supports the three boards. Per-round publication remains independent. The shared event progress endpoint drives the homepage entry and the two automatic participant handoffs. Round 3 now has irreversible round closure that freezes accepted investment totals. Publishing those totals is independent. The organizer still needs to set any combined event ranking formula.
- Rehearsal currently has one set of event state and a fresh database per run. Add event scoping before hosting a rehearsal and a live event in the same database. Use the existing team data as a backfill source if the target database already contains event records.
- Organizer team-account setup now provisions Supabase Auth and the canonical team membership together. Round 1 can serve private clue files through short-lived authorized downloads. Cloud deployment, real account provisioning and downloads, final content, and a live AI-provider run still need verification. The current connector denied access to the approved Crisis Room project during this review.

## 5. Three checks before release

1. **Database and permissions.** Apply migrations to a clean staging database and an upgrade copy. Verify keys, foreign keys, idempotency, server timestamps, permissions, no cross-team data leakage, and leaderboard publication. Repeat the handoff and confirm one wallet per eligible team, including zero-XP teams. Reconcile every remaining wallet and received total from bid and correction records. Confirm the live database is the intended project and the app can restore a backup.
2. **Workflow and failure recovery.** Run real organizer and team sessions through all three rounds against staging Supabase and the chosen AI provider. Simulate a duplicate answer, wrong clue, retry, dropped network connection, worker restart, provider failure, a lost round-start response, a stale pitch request, concurrent bids, an over-cap bid, and a void. Check that the server confirms the correct outcome and the dashboard catches up without a reset.
3. **Event rehearsal.** Use the final roster and assets with organizer, team, and projector devices. Confirm the actual event timing, the published and hidden boards, the R1 → R2 and R2 → R3 transitions, and final exported results. Have a second operator reconcile sample scores and coins and sign off on the transition and rollback procedure. Keep staged data and the live roster separate.

## Organizer inputs to settle

- Final roster, credentials, domain assignments, and people authorized to start, close, publish, or correct an event.
- Round 1 clue count, accepted answers, downloadable assets, simultaneous or staggered start, and retry policy.
- Round 2 business materials, opening crises, question count, timing and early-push policy, rubric and XP visibility. Supply the production AI endpoint and credentials.
- Round 3 coin conversion rate and rounding, any minimum or per-target bid rule, pitch order and duration, and rules for final rankings, ties, and corrections.
