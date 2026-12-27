# Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI[React app] --- Engine1[Scoring engine]
    SW[Service worker]
  end
  subgraph Instance [Node instance, one or more]
    API[REST API]
    Hub[WebSocket hub]
    Sim[Simulator with lease] --- Engine2[Same scoring engine]
    AI[Commentary, Ask, moderation, summaries]
  end
  UI -->|"HTTP"| API
  Hub -->|"balls"| UI
  Sim -->|"1: store ball"| DB[(Postgres)]
  Sim -->|"2: publish"| Hub
  Hub <-->|"pub/sub"| Redis[(Redis)]
  API --> DB
  Hub -->|"replay"| DB
  Sim -.->|"3: after sending"| AI
  AI --> LLM[Groq, Gemini or OpenRouter]
  AI -.->|"wicket alerts"| SW
```

The browser part is hosted on Vercel. Everything else runs on AWS: two Node instances behind a load balancer, RDS Postgres, and Valkey as the Redis. A push to `main` publishes the web app; the backend is deployed with `infra/deploy.sh`. The web app talks to AWS directly. The Vercel address also passes `/api` and `/ws` on to AWS, so one link works for both people and tests.

## Data model

```mermaid
erDiagram
  users ||--o{ predictions : makes
  users ||--o{ chat_messages : writes
  users ||--o{ push_subscriptions : has
  matches ||--o{ balls : contains
  matches ||--o{ predictions : receives
  matches ||--o{ chat_messages : has
  matches ||--o{ innings_summaries : has
  matches ||--o{ push_subscriptions : alerts
  users {
    uuid id PK
    text email UK
    text password_hash
    text role "fan or admin"
  }
  matches {
    text id PK
    jsonb config "teams and overs"
    int latest_seq
    int game "position: game, innings, over"
    int innings
    int over_no
    text lease_holder "who is bowling"
    timestamptz lease_expires
  }
  balls {
    text match_id PK, FK
    int seq PK "no gaps"
    int game
    int innings
    int over_no
    int bat_runs
    int extras
    boolean legal
    jsonb wicket
    jsonb score "after this ball"
    text commentary_source "template or ai"
  }
  predictions {
    uuid id PK
    uuid user_id FK
    text match_id FK
    int game
    int innings
    int over_no
    text bucket "0-5, 6-10 or 11+"
    text status "open, scored or void"
    int points
  }
  chat_messages {
    int id PK
    text match_id FK
    uuid user_id FK
    text body
  }
  innings_summaries {
    text match_id PK, FK
    int game PK
    int innings PK
    text summary
    jsonb highlights
  }
  push_subscriptions {
    text endpoint PK
    text match_id FK
    uuid user_id FK
    jsonb keys
  }
```

The diagram leaves out minor columns; `server/db.ts` has the full schema.

- **`balls` is the source of truth.** Its key is `(match_id, seq)`, so the replay after `since` is one index range read and a ball can never be stored twice.
- **`matches` holds the current position.** Predictions check it under a lock, and the lease columns decide which instance bowls.
- **One prediction per fan per over** is a unique constraint on `(match_id, game, innings, over_no, user_id)`, not a check in code.
- **The leaderboard is not a table.** It is summed from `predictions`.
- **Old demo games are pruned.** Balls and summaries are kept for the last 12 games. Predictions stay, so points are not lost.

## One ball

1. The simulator opens a transaction and locks the match row.
2. It rebuilds or reuses the state, bowls, and scores the delivery.
3. It inserts the ball with `seq = last + 1`, moves the match position forward, and settles predictions if the over ended.
4. It commits, and only then publishes. A fan never sees a ball that could be rolled back.
5. AI commentary, summaries and push alerts start after that. They can be slow or fail without touching the feed.

## How a reconnecting fan gets missed balls

The client remembers the last `seq` it applied and reconnects with `since=<seq>`. The hub adds it to the match room marked as *syncing*, then reads stored balls after `seq` and sends them in order.

The risk is a ball bowled during that read. While a client is syncing, live balls are not sent to it, only noted. When a read finishes and a newer ball has been noted, the hub reads again. Balls are published after commit, so whatever a read missed is always noted. The client goes live only when it has everything.

The hub's single rule is that a client may only be sent ball `last + 1`. Anything later means it is behind, and it is refilled. That one path handles a first visit, a reconnect and a message lost by Redis.

On the client, a silence of 14 seconds counts as a dead link, retries back off with jitter, and coming back online or returning to the tab retries at once.

## How the AI is stopped from inventing stats

**Ask the match.** The model does not write answers. It gets the question and a list of queries, and returns something like `{"intent": "top_scorer"}`. The server checks that against a fixed list, runs it on the stored balls, and writes the sentence itself. A prompt injection can at worst pick a different true fact. Anything outside the list is refused.

**Commentary and summaries.** Here the model does write, so its text is checked. It sees only the facts for that ball or innings. If the reply has a number (digits or words such as "fifty") or a player that is not in those facts, it is thrown away and the template stays. Commentary is also rejected if it describes the wrong event, such as a wicket on a dot ball.

This check has a limit: it would not catch a sentence that pairs a real number with the wrong real player in an innings summary. That is why answers to direct questions do not rely on it.

**Moderation.** The word filter decides first and the model cannot overrule it. If the model is down, the filter decides alone.

## Prediction locking

A prediction takes a shared lock on the match row. Storing a ball takes an exclusive one. So a prediction commits either before the first ball of the over or after it, and in the second case it sees that the over has started and is rejected. There is no clock to disagree about.

If an innings ends partway through an over, that over is scored on the runs it had. Predictions for overs that are never bowled are void and worth 0.

## Two instances

- **Balls and chat** go through Redis pub/sub. Each instance also serves its own fans directly, so Redis being down does not silence them, and gaps on other instances are refilled from Postgres at the next ball.
- **The simulator** holds a 5-second lease on the match row. On a clean shutdown it gives the lease up at once. After a crash, another instance takes over when it expires, so the demo can pause for a few seconds.
- **Rate limits** use a Redis script, so 5 messages means 5 across all instances.

`tests/cluster.test.ts` checks all three, including stopping the instance that is bowling.

## What breaks first at 100,000 fans

1. **Reconnect storms.** The steady state is cheap: a ball is serialised once and written to each socket. The danger is a deploy or network blip that brings everyone back together, because each client then runs its own replay query on Postgres. Jitter spreads this out, but the real fix is to keep the last few hundred balls in memory in each hub, since almost every reconnect needs only a handful.
2. **Sockets per process.** One Node process writing to all 100,000 sockets would take too long to finish a ball within a second. Run more instances behind a load balancer, perhaps 10,000 fans each. That figure is a planning guess, to be replaced by a load test.
3. **Chat fan-out.** It grows with the square of the crowd: 1,000 messages a second to 100,000 fans is 100 million sends a second. It needs sampling or rooms, and batching.
4. **The leaderboard query.** It sums every prediction each over. A running total per fan would replace it.
5. **AI quotas.** Commentary and summaries cost the same for one fan or a million, but moderation and Ask grow with the crowd. Ask could cache answers per ball.

## Trade-offs

| Choice | What it gives | What it costs |
| --- | --- | --- |
| Commit the ball, then publish it | Fans never see a ball that is later rolled back | Every ball waits for one database write |
| Compute the scorecard from balls | No stored totals that could drift | Rebuilding a match means reading its balls |
| Lock predictions with a database row lock | No race between a fan and the first ball | Predictions and balls for a match briefly wait for each other |
| The model picks a query, the server writes the answer | Ask cannot invent a number | It answers only the questions on the list |
| Template commentary first, AI line later | A slow or failed model never delays a ball | The text can change a moment after it appears |
| Redis pub/sub, not a durable queue | Simple and fast | Messages can be lost, so gaps are refilled from Postgres |
| Web app on Vercel, backend on AWS | Design changes go live without touching the backend | Two hosts, and the API must allow other origins |
| One small Caddy server for HTTPS | Works without a domain name | It is a single point of failure |

Other choices:

- **Embedded Postgres (PGlite)** for local work and tests runs the same SQL as production, with no setup. Production uses real Postgres.
- **The score is folded from balls**, not stored as separate totals that could drift. Tests play 300 random games and check that batters, bowlers, extras and overs always add up.
- **Commentary is batched** and skipped when nobody is watching, because free AI tiers have small quotas.
- **Push endpoints are limited to known push services**, since the server sends requests to them.
