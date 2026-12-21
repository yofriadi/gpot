# Uptime monitoring

The app exposes an unauthenticated health endpoint for external uptime
monitors:

```
GET https://gpot.web.id/api/health
```

- **200** `{"ok":true,"checks":{"db":"ok","kv":"ok"},...}` — all dependencies healthy.
- **503** with per-check status (`timeout` or `error: <detail>`) when D1 or KV
  fails or hangs (>3s). Alert on any non-200.

Each check verifies one dependency:

| Check | Probes |
| ----- | ------ |
| `db`  | D1 binding + connection + deployed schema (`SELECT 1` against a migrated database) |
| `kv`  | KV namespace binding + read path (same namespace the session middleware uses) |

The response also carries `version` (the deployed Workers version id from the
version-metadata binding) and `latency_ms`, so an incident timeline shows which
release was live and when latency started drifting.

## Setup (external monitor)

Cloudflare does not monitor Worker availability, so use an external probe —
e.g. [Better Stack](https://betterstack.com) or [UptimeRobot](https://uptimerobot.com)
(both have free tiers):

1. Create a monitor: URL `https://gpot.web.id/api/health`, method `GET`,
   interval 60s, expected status `200`.
2. (Optional, keyword check) require the body to contain `"ok":true` — guards
   against a proxy answering 200 when the Worker never ran.
3. Point alerts at a channel you actually see (email + the Slack/Discord/
   Telegram webhook already used for audit alerts, `ALERT_WEBHOOK_URL`).

The route is mounted before `sessionMiddleware` and the Analytics Engine
telemetry middleware in `src/index.ts` — probes never touch session state and
do not count toward API metrics. It exposes only pass/fail per dependency, no
data, so being unauthenticated is safe.

## Local verification

```sh
curl -i http://localhost:5173/api/health
```

Covered by `test/health.test.ts` (happy path + stale-cookie immunity).
