# Krikbuzz Live

A live cricket match centre. Every ball reaches every fan in well under a second, a fan who loses network gets back exactly the balls they missed, and the AI never states a number that is not in the scorecard.

The `demo` match is always live: a simulator bowls a ball every 2.5 seconds, forever.

## Run it

```sh
npm install
npm run dev        # http://localhost:3000
```

Nothing else is needed. Without `DATABASE_URL` the app uses an embedded Postgres stored in `.data/`. To turn on the language model, copy `.env.example` to `.env` and add a Groq, Gemini or OpenRouter key.

Two instances with Postgres and Redis (ports 3001 and 3002):

```sh
JWT_SECRET=$(openssl rand -hex 32) docker compose up --build
```

## Test it

```sh
npm run typecheck
npm test                                       # unit, contract, realtime and AI tests
npm run load-test -- http://localhost:3000     # 50 clients, delay, gaps, reconnect replay
```

The two-instance test needs `TEST_DATABASE_URL` (an empty database) and `TEST_REDIS_URL`, and is skipped without them. CI runs everything, including the load test on the production build.

## What is in it

| Area | How it works |
| --- | --- |
| Auth and roles | scrypt password hashes, 7-day bearer tokens. Sign-up always creates a fan. The role is read from the database on every request. |
| Live feed | Every delivery is stored with a contiguous `seq`. The scorecard is computed from those balls by one engine (`shared/engine.ts`) used by both server and client. |
| Realtime | Native WebSockets. A client is only ever sent ball `last + 1`; if it is behind, it is refilled from the database first. |
| Predictions | Locked by a database row lock, not a clock. A unique constraint prevents doubles. Scored in the same transaction as the last ball of the over. |
| Chat | 5 messages per 10 seconds, then a word filter (English and Hinglish), then AI moderation. Blocked messages return 422. |
| Commentary | Every ball is stored with a plain line at once. The AI line replaces it afterwards if it passes the fact check. |
| Ask the match | The model only picks which query to run. The server writes the answer from stored balls. |
| Innings summary | Two sentences and 3 highlights when an innings ends, fact-checked the same way. |
| Scale out | Redis pub/sub between instances, and a lease so only one of them bowls. |
| Bonus | Push alerts for wickets, installable PWA with an offline scorecard, voice questions and spoken answers. |

Design decisions and the walkthrough questions are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). The API is in [docs/API.md](docs/API.md).

## Deploy

`render.yaml` is a [Render Blueprint](https://dashboard.render.com/blueprints) that creates the web service and Postgres. It asks for `ADMIN_EMAIL`, `ADMIN_PASSWORD` and an AI key. Any host that runs a Docker container with WebSockets works too. It needs a process that stays up, so serverless functions will not do.

On Render's free plan the service sleeps when nobody visits, which also pauses the demo match, and the free database expires. Use a paid instance or an uptime pinger while the app is being reviewed.

## Known limits

- Without an AI key, commentary and summaries use templates, Ask uses keyword matching, and chat uses the word filter alone.
- The demo keeps its last 12 games (about an hour). `since` older than that returns what is left with `truncated: true`, and the client reloads.
- Each innings in the demo is 10 overs, so an innings summary comes round every few minutes. Set `DEMO_OVERS=20` for full T20s.
- Teams and players are invented.
