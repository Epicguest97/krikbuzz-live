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

### AWS

`infra/` is a CDK stack: a small Caddy server for HTTPS and WebSockets, a private load balancer, two Fargate tasks, and private RDS Postgres and Valkey. The region is Mumbai (`ap-south-1`).

```sh
aws login                     # Docker must be running, and OPENROUTER_API_KEY set in .env
cd infra && npm install
./deploy.sh                   # prints the live URL
./deploy.sh -c instances=1    # cheaper: one instance, no Valkey
```

The admin password is generated in Secrets Manager; the `AdminPasswordSecret` output names the secret. The stack costs money for as long as it is up. `npx cdk destroy KrikbuzzLive` in `infra/` removes it and keeps a final database snapshot, which you can delete by hand.

### Web app on Vercel, backend on AWS

Import the repository in Vercel and set one environment variable, `VITE_API_URL`, to the AWS URL. `vercel.json` does the rest. The browser then talks to AWS directly for the API and WebSockets.

Pushing to `main` publishes the web app. AWS only needs `./deploy.sh` when the server changes. Opening the AWS URL in a browser redirects to the web app (`WEB_URL` in `infra/stack.ts`), but `/api` and `/ws` live there, so it is the address to give to API and WebSocket tests.

### Render

`render.yaml` creates the web service and Postgres. On the free plan the service sleeps when nobody visits, which pauses the demo match.

## Known limits

- OpenRouter allows 50 free model calls a day without credits. On AWS, commentary and summaries stop after 15 calls per instance a day so Ask and chat moderation keep the rest. After that, commentary uses templates. A `GROQ_API_KEY` or OpenRouter credits raise the limit; then raise `LLM_BACKGROUND_CALLS_PER_DAY`.
- On AWS, the link is an `sslip.io` name for the server's fixed IP, so HTTPS works without a domain. All traffic passes through that one small Caddy server. CloudFront or an internet-facing load balancer with a certificate would replace it in a real launch.
- Without an AI key, commentary and summaries use templates, Ask uses keyword matching, and chat uses the word filter alone.
- The demo keeps its last 12 games (about an hour). `since` older than that returns what is left with `truncated: true`, and the client reloads.
- Each innings in the demo is 10 overs, so an innings summary comes round every few minutes. Set `DEMO_OVERS=20` for full T20s.
- Teams and players are invented.
