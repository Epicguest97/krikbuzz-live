# API

JSON in and out. Errors are `{ "error": "message", "code": "machine_code" }`. Send `Authorization: Bearer <token>` where a role is listed.

| Method and path | Role | Notes |
| --- | --- | --- |
| `GET /api/health` | | `{ "status": "ok" }` |
| `POST /api/auth/signup` | | `{ email, password, name }` gives `201 { token, user }`. 409 if the email is taken. |
| `POST /api/auth/login` | | `{ email, password }` gives `{ token, user }`. 401 if wrong. |
| `GET /api/auth/me` | fan | `{ user }` |
| `GET /api/matches` | | `{ matches }` |
| `POST /api/matches` | admin | `{ id, title, venue, oversPerInnings, teams }`, two teams of 11 |
| `GET /api/matches/:id` | | `{ match, state, summaries, viewers }`; `state` is the full scorecard |
| `GET /api/matches/:id/balls?since=<seq>` | | `{ balls, oldestSeq, truncated }`, every ball after `seq` |
| `POST /api/matches/:id/predictions` | fan | `{ innings, over, bucket, game? }` gives 201. 409 if locked or already made. |
| `GET /api/matches/:id/predictions` | fan | Your own predictions |
| `GET /api/matches/:id/leaderboard` | | `{ leaderboard: [{ rank, userId, name, points, predictions, correct }] }` |
| `GET /api/matches/:id/chat` | | Last 50 messages |
| `POST /api/matches/:id/chat` | fan | `{ text }` gives 201. 422 if abusive, 429 after 5 in 10 seconds. |
| `POST /api/matches/:id/ask` | fan | `{ question }` gives `{ answer, answered }`. `answered` is false for a refusal. |
| `POST /api/matches/:id/simulate` | admin | `{ action?: "start" \| "stop" \| "ball", balls?: 1-6, intervalMs?: 500-3000 }`. The demo cannot be stopped. |
| `GET /api/push/key`, `POST /api/matches/:id/push`, `DELETE /api/push` | fan | Web Push subscription |

Overs are numbered from 1, in balls and in predictions: the first over is `over: 1`, and `score.overs` is the usual `"0.4"` notation. `bucket` is `0-5`, `6-10` or `11+`.

`game` counts the games of a looping match. Leave it out and predictions are for the current game.

## WebSocket

`/ws?matchId=<id>&since=<seq>`. No token needed. With `since` you get every later ball, then live ones. Without it you get live balls only.

| `type` | When |
| --- | --- |
| `hello` | First: `latestSeq`, `oldestSeq`, and `truncated` if `since` is older than what is kept |
| `ball` | One per delivery. `seq` goes up by exactly 1 each time. |
| `live` | The replay is finished |
| `commentary` | The AI line for a ball already sent: `seq`, `text` |
| `chat`, `leaderboard`, `summary`, `viewers` | As they happen |

Close codes: 4404 for an unknown match, 4400 for a bad `since`.
