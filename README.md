# Krikbuzz Live

A live cricket match centre. Every ball reaches every fan in well under a second, a fan who loses network gets back exactly the balls they missed, and the AI never states a number that is not in the scorecard.

The `demo` match is always live: a simulator bowls a ball every 2.5 seconds, forever. It is a simulated match with invented teams and players, not real cricket data.

- **App:** https://krikbuzz-live-xi-azure.vercel.app
- **API and WebSocket:** the same address, under `/api/...` and `/ws`. They run on AWS and can also be reached directly at https://13-204-226-12.sslip.io, which is the faster path.
- **Docs:** [ARCHITECTURE.md](ARCHITECTURE.md) (diagram, data model, trade-offs) and [docs/API.md](docs/API.md)

## Run it

```sh
npm install
npm run dev        # http://localhost:3000
```

Nothing else is needed. Without `DATABASE_URL` the app uses an embedded Postgres stored in `.data/`. To turn on the language model, copy `.env.example` to `.env` and add a Groq, Gemini or OpenRouter key.

All the settings, with comments, are in [.env.example](.env.example). None of them are needed to run locally.

Two instances with Postgres and Redis (ports 3001 and 3002):

```sh
JWT_SECRET=$(openssl rand -hex 32) docker compose up --build
```

## Test logins

| Role | How to log in |
| --- | --- |
| Fan | [Sign up](https://krikbuzz-live-xi-azure.vercel.app/signup) with any email and a password. There is no email verification. |
| Admin, live site | `admin@krikbuzz.example.com`. The password is not in this public repository; it is given to reviewers separately. |
| Admin, local | Set `ADMIN_EMAIL` and `ADMIN_PASSWORD` in `.env` and restart. The account is created at boot. |

Scores, the feed, the leaderboard and chat can be read without logging in. An admin can start the match that has not begun, or call `POST /api/matches/:id/simulate`.

## Test it

```sh
npm run typecheck
npm test                                       # unit, contract, realtime and AI tests
npm run load-test -- http://localhost:3000     # 50 clients, delay, gaps, reconnect replay
```

The **Live load test** workflow in GitHub Actions runs the same check against the live site.

The two-instance test needs `TEST_DATABASE_URL` (an empty database) and `TEST_REDIS_URL`, and is skipped without them. CI runs everything, including the load test on the production build.

## Feature status

| | Requirement | Status |
| --- | --- | --- |
| M1 | Auth and roles | Done |
| M2 | Live feed and scorecard | Done |
| M3 | Realtime and reconnect replay | Done. With 50 clients on the live site, run from GitHub's servers, every ball reached every client: 227 ms at worst on the Vercel address and 208 ms on AWS directly. An uneven home connection can still push single deliveries over 1 second. |
| M4 | Predictions and leaderboard | Done |
| M5 | Fan chat, rate limit, moderation | Done |
| M6 | AI commentary and Ask the match | Ask is done. Commentary is partial on the live site: every ball gets a line, but the free AI quota covers only some of them and the rest use templates. See [Known limits](#known-limits). |
| M7 | Product quality | Done: phone and desktop layouts, loading, empty and error states, keyboard and screen-reader basics |
| G1 | Two instances with Redis pub/sub | Done, and running on AWS |
| G2 | Innings summary with 3 highlights | Done. Uses a template when the AI quota is spent. |
| Bonus | Offline scorecard (PWA) | Done |
| Bonus | Wicket push alerts | Done. Checked by hand in Chrome, with a real alert from Google's push service. |
| Bonus | Voice questions and spoken answers | Built, but not covered by the automated tests |

## How it works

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

Design decisions and the walkthrough questions are in [ARCHITECTURE.md](ARCHITECTURE.md). The API is in [docs/API.md](docs/API.md).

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

Pushing to `main` publishes the web app. AWS only needs `./deploy.sh` when the server changes. Opening the AWS URL in a browser redirects to the web app (`WEB_URL` in `infra/stack.ts`), but `/api` and `/ws` live there. The Vercel address passes both on to AWS: `/api` with a rewrite in `vercel.json`, and `/ws` through a small function (`api/ws.ts`), because rewrites do not carry WebSockets. Vercel closes a WebSocket after 5 minutes, and a client that reconnects with `since` misses nothing. The web app itself connects straight to AWS.

### Render

`render.yaml` creates the web service and Postgres. On the free plan the service sleeps when nobody visits, which pauses the demo match.

## Known limits

- OpenRouter allows 50 free model calls a day without credits. On AWS, commentary and summaries stop after 15 calls per instance a day so Ask and chat moderation keep the rest. After that, commentary uses templates. A free `GROQ_API_KEY` or `GEMINI_API_KEY` in `.env` adds its own quota: `./deploy.sh` picks it up and raises the budget.
- On AWS, the link is an `sslip.io` name for the server's fixed IP, so HTTPS works without a domain. All traffic passes through that one small Caddy server. CloudFront or an internet-facing load balancer with a certificate would replace it in a real launch.
- Without an AI key, commentary and summaries use templates, Ask uses keyword matching, and chat uses the word filter alone.
- The demo keeps its last 12 games (about an hour). `since` older than that returns what is left with `truncated: true`, and the client reloads.
- Each innings in the demo is 10 overs, so an innings summary comes round every few minutes. Set `DEMO_OVERS=20` for full T20s.
- Teams and players are invented.

## AI usage log

- **Development:** built with Claude Code (Claude Opus 5.6), which wrote the code, tests and docs from my instructions. I set the requirements, chose the hosting and gave feedback on the design.
- **In the app:** a language model writes commentary and innings summaries, moderates chat, and picks the query for Ask. [ARCHITECTURE.md](ARCHITECTURE.md#how-the-ai-is-stopped-from-inventing-stats) explains how it is kept from inventing stats.
