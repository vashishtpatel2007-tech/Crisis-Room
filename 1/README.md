# Round 1 · Treasure Hunt

Open `/#/round-1` with an event team or organizer account. In `/#/admin`, use **Registration** to create team accounts, then open the Round 1 tab.

Use **Question editor** to add each question, its correct answer and its Drive or resource link. Use **Add alternate answer** for each additional accepted answer. **Save questions** stores the order before the round starts. Starting Round 1 opens Q1 and closes registration. Each correct answer unlocks the next question for that team.

Use **Send a clue** during Round 1 to choose a question and send a one-way hint. Teams on that question see a pop-up and can review its clues below the answer box. Teams that reach it later can see the same clues then. The server restricts questions, hints and resource links to the signed-in team's current position. External files follow their own sharing permissions.

Each question needs a resource link. Use a separate link per question and verify access with a participant account. The editor preserves private resource bundles already attached to saved questions.

The download button issues a one-minute signed URL only for the team’s current clue. The final event clues and resources are still pending. The hunt starts an individual clock when the first clue is served. Answers allow unlimited retries, with whitespace and case normalization. After the hunt ends, select teams in the organizer leaderboard and click **Proceed to Round 2**. The organizer can download standings as a CSV. The projector receives a Socket.IO refresh signal when a team advances or the organizer changes the hunt state. The standings API controls publication, and the projector polls as a fallback.

Teams can use an organizer-issued email or team code with their password. Codes are case-insensitive, 3–32 characters, begin with a letter or digit and allow letters, digits, underscores and hyphens. Codes map to internal Auth aliases and do not receive email.

The shared server exposes `GET /clues/current` and `POST /clues/answer` with a bearer session. Send `answer` and optionally `teamId` (must match the session). For safe retries include the displayed `position` and a unique UUID `submissionKey` reused only for that attempt. The response includes correctness and current clue or completion state. Every clue requires a resource. The projector shortcut is `/leaderboard`.
