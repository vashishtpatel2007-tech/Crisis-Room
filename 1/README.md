# Round 1 · Treasure Hunt

Open `/#/round-1` with an event team or organizer account. The organizer can upload clue definitions as JSON, start or end the hunt, and publish standings.

Upload private clue resources to the `crisis-round1-resources` bucket in the event's Supabase project. A resource can be a document, image, audio file, video, or an archive of several files. Use the object's path as `resourceKey` in the clue. An existing public `resourceUrl` also works for a clue intended to be public.

```json
[
  {
    "question": "What word completes the sequence?",
    "answer": "example",
    "resourceKey": "clues/first-challenge.zip"
  }
]
```

The download button issues a one-minute signed URL only for the team’s current clue. The final event clues and resources are still pending. The hunt starts an individual clock when the first clue is served. Answers allow unlimited retries, with whitespace and case normalization. Ending the hunt opens Round 2 in the same database transaction.
