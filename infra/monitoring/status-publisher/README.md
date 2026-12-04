# Grafana-backed status publisher

This Worker is the external publication path for `nwplus/status`. Grafana Cloud
Synthetic Monitoring remains the monitor and alert owner; the Worker only reads
Prometheus samples and publishes the public history files. It does not send
Slack notifications and it never receives application or database credentials.

The scheduled handler runs every five minutes in UTC. Each invocation:

1. Reads `probe_success` and `probe_duration_seconds` from Grafana Cloud Mimir.
2. Rejects missing, future or older-than-15-minute samples instead of publishing
   a false healthy result.
3. Updates the existing Upptime summary/history contract and the compact
   response-time history used by the status cards.
4. Creates one Git commit through the GitHub App installation API. The status
   repository's locked Pages workflow rebuilds on `history/**` changes.

GitHub Actions is therefore not on the monitoring refresh path. It remains the
build and Pages publication mechanism, while Grafana owns checks, freshness
alerts and Slack delivery.

## One-time setup

Create a GitHub App installed only on `nwplus/status` with repository metadata
read and contents read/write permissions. Keep the App private key in the
Worker secret store; do not use a personal token or commit a key. Record the
App ID and installation ID as non-secret Worker variables.

Create a Grafana Cloud access policy token with `metrics:read` only. From the
Grafana Cloud Prometheus Details page, obtain the query endpoint and metrics
instance ID. Store the token as a Worker secret and the endpoint/user as Worker
variables. Grafana's Prometheus HTTP API uses HTTP Basic authentication with
the instance ID as the username and the access-policy token as the password.

From this directory, after authenticating Wrangler through its supported
Cloudflare login flow:

```text
wrangler secret put GITHUB_APP_PRIVATE_KEY
wrangler secret put GRAFANA_METRICS_TOKEN
wrangler secret put GRAFANA_QUERY_URL
wrangler secret put GRAFANA_METRICS_USER
wrangler secret put GITHUB_APP_ID
wrangler secret put GITHUB_INSTALLATION_ID
wrangler deploy
```

The first two values are the sensitive long-lived credentials. The last four
are listed as secrets in this bootstrap command to keep setup simple; they can
instead be non-secret `[vars]` values when the operator prefers. Never paste
any of these values into chat or a repository. Prefer expiring/rotated tokens
and document the rotation owner in the destination secret store.

Cloudflare Cron Triggers use UTC and can take several minutes to propagate.
For a safe smoke test, use the Worker dashboard or Wrangler's local scheduled
endpoint; do not induce a real public outage. Confirm a single GitHub history
commit, a successful locked Pages build, fresh `history/monitoring.json`, and
the two cards' response-time graphs. Duplicate delivery in one five-minute
window is ignored by `publisherWindowKey`; a GitHub ref conflict is retried by
the next scheduled invocation.

## Local checks

No package install is required for the Worker or its tests:

```text
node --test src/index.test.mjs
node --check src/index.js
```

The tests use fixtures only and never call Grafana, GitHub or Cloudflare.


