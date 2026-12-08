# Incident automation

Implemented, disabled. No issue, comment, Slack delivery, rule, secret or live
publisher setting was changed by this feature. Public issues with the `status`
label are canonical; Pages is a read-only view. This does not establish that the
current production API or publisher supplies trusted application-error history.

## Detection and recovery

`incident-automation.json` proposes, but does not activate, these defaults:

- Public synthetic probe `down` continuously observed for ten minutes.
- Trusted server 5xx ratio at least 5%, at least 20 requests in each complete
  15-minute rolling window, sustained over ten minutes of new observations.
- At most 7.5 minutes between observations and 7.5 minutes source age. Server
  traffic itself must have been observed within five minutes of its snapshot.
- Two distinct consecutive healthy observations recover each triggered cause.
  A current healthy probe is also required for server-incident recovery.

Only the reviewed Grafana publisher's coherent, hash/topology-validated Git
publications are admitted. Raw probe status is used when application impact is
present; the effective public card status is not mistaken for a probe failure.
Server targets are independently approved through `serverSiteSlugs`, initially
empty, and must match the validated history scope. Browser reports never trigger
incidents. Expected authentication/validation/CTF/404 responses are not 5xx;
429-only pressure is diagnostic/unknown for recovery, not an outage. No traffic,
partial/restarted windows, missing, malformed, future or stale data is unknown.
The rolling windows are evaluated independently, never summed or differenced.

The reconciler reads up to the latest 48 monitoring publications within 24 hours.
It uses original source timestamps, not Actions receipt time. Replays cannot
advance detection/recovery. Gaps reset qualification and recovery streaks. A
persisted watermark survives runner restarts. This is not historical backfill or
an exact real-time monitor: delayed/skipped Actions and publisher failures delay
incidents. It adds no requests or code to the Cloudflare publisher.

One service has one ongoing episode, coalescing sustained probe and server
causes. New issues say Investigating. Recovery posts one fixed, timestamped
comment and closes the issue only after the healthy-observation requirement.
A human closure suppresses reopening the same episode until trusted recovery
rearms it. Removing automation identity/labels or introducing duplicate markers
stops reconciliation for operator review, rather than creating a replacement.

## Durable writes and ambiguous outcomes

A separate `incident-state` branch contains only `state.json`. It does not
compete with the publisher's main/history commits or trigger Pages publication.
Workflow concurrency serializes normal runs; every state write also uses a
non-force Git-ref update with the exact prior commit as parent. A losing writer
stops before its next external side effect. Protect this branch from deletion,
force pushes and other writers. Content/issue write permissions apply only to
the gated reconciliation job, never the site build.

Before issue/comment creation, persist an attempted intent. POSTs are never
blindly retried. Later runs paginate the repository's issue/comment collections
and reconcile exact episode markers, automation identity and labels. If the
outcome is still absent, stop with an uncertain-intent error. Do not erase the
intent because a request timed out. An operator must inspect the complete
GitHub record and state branch before resolving an absent outcome. Closing an
already recovered issue is an idempotent PATCH, preceded by current issue reads.
Pagination limits, unreadable state and the 512 KB state cap fail closed. Retain
state recovery evidence; do not reset the branch to clear an error.

## Public status updates

Active incidents, resolved history and incident details poll GitHub directly
every five minutes while mounted. Issue title/body/state and edited comments
refresh without reload; closure moves the incident to resolved history.
`identified`, `monitoring` or `investigating` labels override text status.
Otherwise the most recently edited body/comment `Status:` directive supplies
Investigating, Identified or Monitoring. Closed issues are Resolved. The initial
automated issue has no phase label, so later comment updates are not hidden by
an unchanged initial label. Scheduled maintenance retains its separate labels,
scheduled times and Completed phase.

All Home incident/maintenance sections share one all-state issue-list request,
including closed incidents. A detail uses one issue and one comments request per
poll. Each endpoint follows at most ten 100-item pages, uses ETag/304 where
available, and stops on incomplete pagination instead of showing an empty list.
The API is anonymous: GitHub's usual 60 requests/hour/IP budget is shared with
other visitors/tools behind that IP; 304 is not promised free for anonymous
requests. One-page Home costs about 12 requests/hour; a one-page detail about
24, before navigation and other callers. Large histories can exhaust this.
403/429 honors Retry-After/reset and never asks for a visitor token. Failed
updates retain clearly marked last-known content, never a healthy/zero fallback.
The GitHub link remains available. No issue-event-triggered rebuild is required:
GITHUB_TOKEN-generated issue/comment events normally do not trigger workflows,
but this direct polling path still observes them.

Public automated text is fixed copy, configured service identity and exact
observation times. No paths, raw logs, stacks, headers, report text, private URLs
or user data are projected. Manual public issue/comment text is rendered only
as escaped, wrapping text, not HTML/Markdown. Links are built from fixed GitHub
repository/issue/comment identifiers, not author-supplied URLs.

## Slack remains owned by Grafana

Probe incidents do not send another Slack notification. Existing Grafana
synthetic rules remain the sole outage-notification owner. Their existing timing
(two-minute pending, latest probe in ten minutes per the current runbook) differs
from these proposed public-incident thresholds; alignment is a separate approval.

A newly observed server episode does not emit while the same service has a
current failed HTTP probe: the existing synthetic rule owns that outage. If a
server alert was already firing before a later probe failure, it is not falsely
resolved to silence it. Review mixed-cause grouping in the actual Grafana route
before activation; this code cannot retrospectively deduplicate notifications
from two independent pre-existing rules.

Server episodes can publish the fixed gauge
`nwplus_status_server_incident_active{environment="production",service="…"}`
to the existing Grafana Cloud Prometheus remote-write endpoint. Only approved
service labels and 0/1 values are encoded. The bridge uses standard remote-write
v1 protobuf/raw Snappy, no new dependency or service. A metric outbox is persisted
before sending. Ambiguous sends retry the exact timestamp/value, which represents
the same Prometheus sample; no changing event IDs or per-run labels are used.
Unknown telemetry never sends a recovery zero. Known active server incidents
remain active through missing data. Human closure may explicitly end the alert.
A failed bridge fails the Actions run and retains its outbox. Very old rejected
samples require operator reconciliation, not automatic deletion of the outbox.

`scripts/incident-grafana-rule.mjs` constructs a real **paused** provisioning rule
body from verified folder, datasource and organization IDs. It queries this
gauge, retains state on query/no-data errors, and uses the existing
`nwplus-slack` contact point, which the operational runbook maps to nwSentinel in
`#team-dev-alerts`. The proposed grouping is per service/environment, with a
30-second group wait, five-minute group interval and 24-hour intentional reminder.
Retries refresh a stable Grafana alert identity rather than posting Slack
webhooks. Grafana/Slack notification delivery is not an exactly-once transport:
intentional reminders, notification-log loss or provider retries remain possible.
No live rule, delivery, tenant permission or quota is certified here.

Do not use Grafana's proposed direct alert producer POST API: upstream PR
[131572](https://github.com/grafana/grafana/pull/131572) was closed **unmerged**
(checked December 8, 2026). The supported path here is Prometheus ingestion plus
Grafana-managed alerting. Rule-level receiver settings are documented in merged
[81011](https://github.com/grafana/grafana/pull/81011). Remote write reference:
[Grafana Cloud Prometheus push](https://grafana.com/docs/grafana-cloud/send-data/metrics/metrics-prometheus/).

## Activation, separately authorized

1. Independently review this feature and merge through the repository PR process,
   preserving the publisher's latest main/history. Run all checks below. Keep
   `UPTIME_ENABLED=false` and do not redeploy or add load to the live publisher.
2. Separately finish the platform publisher/error-history readiness gates.
   PR45 CPU work and PR46 error-history work are still separate. The measured
   22 ms median publisher is not proven safe under Workers Free's 10 ms CPU
   budget. Do not activate error-history bindings on that evidence. Verify
   production trusted API history, freshness, complete windows and matching scope
   before enabling server incidents. No browser-only or staging source may drive
   production issues.
3. Approve thresholds, exact service scope, public copy, automatic recovery and
   human-closure semantics. Verify existing `status`, service-slug and
   `incident-automation` labels exist (phase labels are optional operator controls).
   Provision missing labels only through a separately approved repository action.
4. Approve the GITHUB_TOKEN job's repository `contents:write` and `issues:write`
   scope, the isolated state branch and its protection. Set JSON `enabled:true`
   in a reviewed PR, but keep Actions variable `INCIDENT_AUTOMATION_ENABLED`
   false until initialization is ready. Then enable the variable and manually
   dispatch **Incident reconciliation** with `initialize_state:true`. That path
   creates only the empty state branch, never issues. Do not schedule concurrent
   normal runs during initialization; confirm the branch before normal dispatch.
   An existing branch is refused, never reset. Both configuration and variable
   must be true for normal writes; notifications have their own double fence.
5. For server notifications, verify the existing Grafana Cloud metrics tenant's
   official remote-write URL, exact host, metrics instance ID and quota headroom.
   Use a scoped `metrics:write` access-policy token for that existing tenant,
   stored as Actions secret `INCIDENT_GRAFANA_METRICS_WRITE_TOKEN`. Do not reuse
   the publisher's read token, copy its GitHub App key, or supply any Slack token.
   Variables: `INCIDENT_GRAFANA_REMOTE_WRITE_URL` (exact `/api/prom/push` path),
   `INCIDENT_GRAFANA_REMOTE_WRITE_HOST`, `INCIDENT_GRAFANA_METRICS_USER`.
6. Inspect the actual Grafana folder, Prometheus datasource UID, org ID, existing
   receiver and routing. Use the builder to prepare a paused rule for those
   verified IDs; owner-authorized provisioning needs scoped alert-rule write and
   folder/data-source access, not a new contact point or global routing rewrite.
   Confirm `nwplus-slack` still targets the intended channel, resolved messages
   are enabled, grouping/reminder settings are approved, and no second rule
   pages on the same server metric. Apply/unpause only after explicit approval.
   This feature does not contain a provider-writing rule installer.
7. Run an approved isolated synthetic firing/refresh/resolved test through that
   existing Grafana route, with no real outage or private data, and verify one
   firing and one resolved message plus repeat-delivery suppression. Then approve
   JSON `notifications.enabled:true` and variable `INCIDENT_METRICS_ENABLED=true`.
   A transport fixture pass is not live Slack acceptance. Probe notifications
   remain unchanged; if the existing path is unavailable, keep this fence off
   and report the specific permission/routing decision instead of adding a webhook.
8. Verify actual Actions runs and state updates, canonical issues, direct status
   polling and Grafana delivery. Actions schedules are best effort. The publisher
   GitHub App history pushes can start this workflow, but writes made with the
   workflow's GITHUB_TOKEN cannot be relied upon to trigger another run; the
   schedule/manual path and direct issue polling are intentional fallbacks.

Pause by switching `INCIDENT_AUTOMATION_ENABLED=false`; this stops future issue
writes and metric refreshes, not in-flight requests. Drain in-flight runs before
changing state or credentials. Do not close issues or declare recovery as part
of a pause. Coordinate Grafana's KeepLast alerts explicitly; disabling the
emitter is not recovery. Re-enabling uses the same state branch and intents.

## Local verification

No install or provider credentials needed. Prepare the locked source as described
in locked-build/README.md. Preparation requires the inspected pristine pinned
upstream inputs, not an already patched tree. Export on isolated `PORT=43287`.

```
node --test scripts/*.test.mjs
node scripts/check-workflows.mjs
node scripts/validate-export.mjs
node scripts/test-site.mjs
node scripts/test-incidents.mjs
node scripts/run-incidents.mjs
```

The final command is a read-only dry run unless both activation fences are true.
The tests use mocked GitHub/Grafana transports only. Mounted fixtures exercise
issue/body/comment edits, phases, closure/history, failed updates, conditional
requests, keyboard controls, escaping, phone/desktop and light/dark. Screenshots
and reports stay in ignored `.local-work/incident-automation`, never Pages export.
No database migration or paid resource is required. Account-wide free-tier
headroom and production integration still require their own evidence.
