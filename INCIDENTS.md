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

Each service has one source-qualified active epoch, plus a separate queue of
resolved epochs whose GitHub delivery is unfinished. Epoch identity is derived
from service and the original qualifying bad streak. Recovery is terminal for
that epoch: two valid healthy observations move it to `pendingClosures` and
persist `notification: {state: "resolved", episodeId, at, reason}`. Unknown,
incomplete, stale or replayed data cannot undo this transition. A later server
activation requires a NEW source-qualified sustained bad streak after recovery,
with a different epoch ID, not the presence of an unclosed GitHub record.

If a different cause is already bad when the earlier epoch resolves, its next
fresh post-resolution observation starts a new qualification streak. The full
ten-minute sustain window must then be met again. This prevents an earlier
start time from suppressing that cause forever, without reviving the resolved
epoch; replays do not advance the new streak and unknown data interrupts it.

The active epoch's notification authorization and immutable old recovery records
are independent of issue delivery. A failed/ambiguous close leaves the old issue
queued, not the detector active. Its one recovery comment says Monitoring while
closure is pending. Closed GitHub issues show Resolved. If a genuinely new
failure qualifies before old closure succeeds, it gets its own new epoch and
issue; the old issue may temporarily remain open because delivery failed. This
is delivery lag for a resolved earlier episode, not two active detector epochs.
Old recovery comments and closes target only the old marker/issue number and
never change the newer epoch's notification authorization.

A human closure authorizes a resolved notification for that epoch and suppresses
reactivation until trusted recovery rearms the detector. Manually reopening the
GitHub issue does not itself constitute a new source-qualified notification
activation. Removing automation identity/labels or introducing duplicate markers
stops the affected reconciliation for operator review, rather than replacing
its canonical issue.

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
while mounted. Issue title/body/state and edited comments refresh without reload;
closure moves the incident to resolved history. Closed issues are Resolved.
Scheduled maintenance retains its labels, scheduled times and Completed phase.

### Phase authority and chronology

Home and detail use the same phase resolver and projected GitHub author metadata:

- Repository-controlled `monitoring`, `identified` and `investigating` labels
  override text (in that priority order if conflicting labels coexist).
- Valid GitHub `User` identities with `OWNER`, `MEMBER` or `COLLABORATOR`
  association may supply a phase directive. This explicit policy trusts members
  of this organization as incident maintainers; it is not a live calculation of
  fine-grained repository write permissions. Owners must approve this membership
  boundary during review, or narrow it before publishing the feature.
- The only explicitly trusted automation is `github-actions[bot]`, GitHub user
  ID `41898282`, type `Bot`. It is trusted only in `nwplus/status`, on an issue
  itself authored by that exact identity and labelled `incident-automation`.
  An arbitrary bot, a matching-looking login with a different ID/type, or a bot
  with a maintainer association is not enough. The canonical identity was checked
  using GitHub's public user API on December 8, 2026.
- Other associations, including contributors and `NONE`, cannot direct phase.
  Missing/unknown association or malformed identity is discussion-only. A
  community-authored issue body does not gain phase authority just because a
  maintainer later applies `status`. Maintainer-controlled labels or a trusted
  maintainer comment can still supply the phase.

Identity includes the API's numeric user ID, restricted canonical login, type
and association. Comment/body text cannot supply those fields. Discussion is
attributed by login (or Unknown author) and marked Discussion; trusted records
are marked Maintainer update or Automation update. The first nonempty line must
be exactly `Status: Investigating`, `Status: Identified` or `Status: Monitoring`.
Quotes and directive-looking text later in a discussion are not commands.

Phase is a pure function of the current canonical records, with this precedence:

1. Repository-controlled explicit phase labels (as ordered above).
2. The eligible trusted `Status:` comment with greatest canonical `updated_at`;
   equal timestamps use greater numeric comment ID. Body activity timestamps
   never compete with comments.
3. A trusted issue body's directive, ONLY when no eligible trusted phase comment
   exists. Otherwise the fallback is Investigating.

Editing the body always refreshes displayed text, but it cannot change phase
once an eligible trusted comment exists. To change phase then, use a phase label
or create/edit an authorized `Status:` comment. Deleting the last eligible phase
comment restores the current trusted body baseline. Ordinary discussion and
unknown authors do not become phase authority when trusted comments disappear.

There is no visitor body-version cache, observed-edit timestamp or inferred
body-edit clock. Home, detail, fresh clients and reloaded pages use exactly the
same current labels/body/comment records and resolver. `issue.updated_at` remains
an activity timestamp for display, not an authoritative body-phase clock.

### Anonymous requests and failure states

All Home incident/maintenance sections share one all-state list stream, including
closed history, plus fully paginated comments only for open status incidents
with comments and no explicit phase label. Closed history, maintenance and
phase-labelled issues need no Home comment reads. Missing comment counts trigger
a read, not an assumed zero. Detail reads its issue and comments. Shared streams
reuse ETags, in-flight requests, cache and a request budget.
Each endpoint follows at most ten 100-item pages; incomplete pagination fails
closed. If any required comment read fails, the phase view is unavailable rather
than silently presenting the old body phase as current.

Polling has a five-minute minimum. With one list page and N open incidents each
having one comments page, a Home refresh costs 1+N requests: about 12/hour with
no comments, 24 with one active comment history, 36 with two. A one-page detail
costs about 24/hour. Higher per-refresh cost lengthens the polling interval to
target at most 36 requests/hour for that stream. A shared client also caps its
rolling-hour requests at 48, including conditional 304s, leaving some headroom.
GitHub's anonymous 60/hour/IP quota is still shared with other tabs, visitors,
navigation and tools behind that IP; these local controls cannot guarantee
account/IP-wide capacity. 304 is not promised free for anonymous requests.
403/429 respects Retry-After/reset. No visitor token or credential is requested.

Failed updates retain explicitly marked last-known content, not a healthy/zero
fallback. A fixed GitHub link remains available. No issue-event-triggered rebuild
is required: GITHUB_TOKEN-generated issue/comment events normally do not trigger
workflows, but direct issue/comment polling still observes them.

Public automated text is fixed copy, configured service identity and exact
observation times. No paths, raw logs, stacks, headers, private URLs or user data
are projected. Manual public issue/comment text is escaped, wrapping text, never
HTML/Markdown. Links are built from fixed repository/issue/comment identifiers,
not author-supplied URLs. Public author metadata is retained for attribution and
phase provenance, not expanded into private user profiles.

## Slack remains owned by Grafana

Probe incidents do not send another Slack notification. Existing Grafana
synthetic rules remain the sole outage-notification owner. Their existing timing
(two-minute pending, latest probe in ten minutes per the current runbook) differs
from these proposed public-incident thresholds; alignment is a separate approval.

A new server alert is suppressed while the same service already has a current
failed HTTP probe, because the existing synthetic rule owns that outage. This
suppression applies only before a server series has potentially been published.
An already-published **or ambiguously-published** active server series keeps
refreshing `1` through later failed/unknown probes and missing/error telemetry.
Never silence it by dropping the series or sending an unearned recovery `0`.
Mixed-cause routing still requires review: this cannot retrospectively deduplicate
messages from two independent existing Grafana rules.

Server episodes publish the fixed gauge
`nwplus_status_server_incident_active{environment="production",service="…"}`
to the existing Grafana Cloud Prometheus remote-write endpoint. Only approved
service labels and 0/1 values are encoded with standard remote-write v1
protobuf/raw Snappy, without another dependency or service.

The source evaluator owns `notification` (active/resolved epoch authorization)
and `lastResolution` (the previous authorized resolution). GitHub delivery owns
`pendingClosures`; the metric transport owns `notificationSeries` and
`metricOutbox`. These are distinct states: an unclosed issue cannot reactivate
a resolved notification, and a late old close cannot resolve a newer epoch.
Source transitions are saved BEFORE metric delivery or issue reconciliation.

Transport intent records service, epoch ID, value and timestamp. The epoch ID is
local outbox metadata, NOT another Prometheus label; wire cardinality stays fixed.
A potentially sent active `1` is latched before delivery and continues refreshing
through bad/unknown probes and missing/error telemetry. Source/issue API failures
do not block refresh after state was safely saved. A lost CAS fences the whole
invocation before another side effect; this is not a promise that Actions or a
GitHub state-store outage can be survived without execution/persistence.

Before replaying an outbox, the publisher compares its value AND epoch with the
current durable authorization. An obsolete active `1` for recovered A is retired
before sending `0`; an obsolete `0` for A cannot be sent after newer B activates.
A still-authorized ambiguous sample retries its exact timestamp/value, then may
be refreshed with a newly saved current timestamp. Rejected old samples therefore
cannot permanently block a live heartbeat. A malformed or ambiguous legacy
intent spanning multiple epochs requires operator reconciliation, not guessing.
Delivery failure keeps the latest authorized outbox for restart.

Only trusted recovery/hysteresis or an allowed human closure authorizes `0`.
Once authorized, resolution remains terminal across unknown telemetry, source
replay, incomplete windows, restart, ambiguous metric delivery and GitHub closure
failure. NEW activation requires the evaluator's new sustained-failure epoch.
A previously authorized resolution may keep refreshing `0`; that describes
incident state, not a claim that unavailable service telemetry is healthy.

Grafana's `KeepLast` for whole-query NoData does **not** cover a missing series
when another service still returns data: `last_over_time(...[20m])` eventually
expires, and Grafana may resolve/evict that one instance as MissingSeries. The
persisted active heartbeat prevents this while the runner/state store and
Grafana ingestion remain operational. Tests model two services, a probe outage
longer than 25 minutes, continuing zeros for the other service, ambiguous sends,
restart, and eventual explicit recovery. A stopped runner, unavailable credentials,
state store or ingestion service can still interrupt refreshes; keep those
operational failures visible rather than promise fail-proof alert delivery.

`scripts/incident-grafana-rule.mjs` constructs a real **paused** provisioning rule
body from verified folder, datasource and organization IDs. It queries this
gauge, retains state on query/no-data errors, and uses the existing
contact point with UID `nwplus-slack` and name `nwPlus dev alerts`. Grafana
receiver references use that exact name, not its UID. The operational runbook maps it to nwSentinel in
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
2. Verify deployment/runtime evidence separately from source integration.
   The platform controller confirmed PR45 merged at `e636a2f` and PR46 merged at
   `8fb2d40953778eaeeafc5af72cef40de2cfabf77`, with reviewed raw-byte/BOM fix
   `cf3f30e` (December 9, 2026). Those source dependencies are no longer open.
   This is not live publisher deployment, CPU acceptance or history activation.
   The earlier 22 ms median was not acceptance against the 10 ms Free budget;
   use measurements bound to the actual proposed/deployed Worker version rather
   than treating the historical result as current. Verify production trusted API
   history, freshness, complete windows and matching scope before enabling server
   incidents. No browser-only or staging source may drive production issues.
   This optional status activation must not block the separately authorized
   platform promotion when the platform's own release gates permit it.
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

## Readiness tooling, no provider writes

The reviewed incident engine and metric bridge already exist. The remaining
implementation addition is `scripts/incident-preflight.mjs`, with command-line
entry point `scripts/preflight-incidents.mjs`. Neither has an apply, deploy,
activate, test-alert or secret-saving operation. They do not change local flags,
create GitHub resources, provision rules, ingest metrics or contact Slack.

Two modes share the same report and paused-rule contract:

- `node scripts/preflight-incidents.mjs --offline` followed by the path to an
  existing **sanitized snapshot** evaluates saved read evidence without network
  access. It accepts the snapshot alone or a prior collector output envelope.
  It never echoes arbitrary input fields. Fixtures are offline planning evidence,
  not proof of the live tenant.
- `node scripts/preflight-incidents.mjs --read-only` consumes an already-authorized
  local Grafana read grant from `GRAFANA_API_TOKEN`, `GRAFANA_URL`, and verified
  non-secret `INCIDENT_GRAFANA_ORG_ID`, `INCIDENT_GRAFANA_FOLDER_UID` and
  `INCIDENT_GRAFANA_DATASOURCE_UID`. Bind existing credentials through the local
  secure mechanism; do not paste a token into chat, source or a new repo env file.
  This command does not discover credentials, create a key, request more scopes,
  or reuse a Slack/Dinubot token.

Read-only mode permits only the exact HTTPS origins `nwplus.grafana.net` and
`grafana.nwplus.io`. It first verifies the expected organization, then performs
at most five GETs total: organization, the exact datasource UID, the exact folder
UID, contact-point definitions, and alert-rule definitions. Scope mismatch stops
further reads. Redirects and retries are disabled. Each request/header/body read
is bounded by five seconds, the shared invocation by twenty seconds, and each
response by 512 KiB; inventories over 200 receivers/rules are incomplete for
this bounded audit. No polling or background process is started. Unauthorized,
missing, malformed, oversized or incomplete data remains unknown, never an
inferred safe default. Read permissions needed are organization/datasource/folder
read and alerting-provisioning read; their availability is not inferred from a
working metrics token or model connection.

The collector projects responses in memory before returning a small snapshot.
Raw contact-point settings can contain webhook URLs or other sensitive fields:
never save the full provider responses. The tool retains only validated IDs,
booleans/counts, fixed status enums and observation time. It does not retain
organization/folder names, datasource URLs/users, webhook URLs/tokens, private
annotations, arbitrary query text, raw error bodies or credential values.

The checks pin the contact-point UID `nwplus-slack` AND exact name
`nwPlus dev alerts`, require Slack type, destination `#team-dev-alerts` (channel
IDs require separate mapping verification), and an explicit enabled
resolved-message setting. Every inventory row must expose a valid UID and
nonempty name/type. Exactly one row may match either the pinned UID or name;
a renamed UID, replaced UID, duplicate UID or shared routing name blocks the
plan, even if the destination looks correct. Rename/replacement requires a new
independent identity/destination review, not automatic name discovery. The rule
uses the pinned name because Grafana routes by receiver name. Sanitized snapshots
now include `receiver.identityVerified`; older snapshots missing that evidence
remain unknown and must be recollected, not upgraded by hand.
They check returned rule definitions for other DIRECT references to the fixed
incident gauge; this does not establish the absence of transitive recording
rules or external routing duplicates. An existing active, drifted or ambiguous
rule produces no overwrite plan. A missing rule is an expected pre-provisioning
state; a matching paused rule can be reviewed without changing it.

The paused-rule matcher compares the full effective contract, including both
query `relativeTimeRange` objects, recovery settings and notification timing.
Only root provider metadata `id` (positive integer), `updated` (UTC timestamp)
and `provenance` (empty, `api` or `file`) is ignored, with type/value validation.
Known omitted defaults are deliberately limited to `record: null`, exactly
`"0s"` for `keepFiringFor` or the provider's `keep_firing_for` alias, empty
`mute_time_intervals`/`active_time_intervals`, and empty query `queryType`.
Conflicting recovery aliases are rejected. The notification reminder's observed
`repeat_interval: "1d"` is equivalent to `"24h"`; no other duration or field is
normalized. Non-null recording configuration, nonempty intervals, nonzero or
malformed recovery durations and all unexpected fields remain part of comparison
and therefore drift. No broad JSON-field dropping is used.
Query ranges must be explicit, even for expression queries; missing ranges are
not inferred as zero. Query order by refID and group-by set order are immaterial.

Inventory completeness requires each returned rule to have nonempty data,
unique nonempty query references, a datasource identity and an inspectable model.
Literal nonempty `expr` strings are inspected only for the independently verified
Prometheus datasource UID. Expression datasource IDs `__expr__` and legacy
`-100` require a nonempty string `expression` and known `math`, `reduce`,
`threshold` or `resample` type. Empty models/data, numeric query text, unsupported
query/datasource forms and missing expression text make coverage unknown, not
unrelated/no-duplicate. This remains a DIRECT literal-reference audit, not a
claim about expression execution, transitive recording rules or external routes.

Report observation times are re-emitted as canonical UTC ISO timestamps derived
from the parsed instant, never the original input string. Parseable RFC comments
or other discarded date text cannot escape via `observedAt`; stale, future and
invalid times still fail the freshness gate. Offline CLI output uses this same
projection rather than returning the source snapshot.

Output distinguishes `codePlanReady` from `activationReady`, which is ALWAYS
false in this tool. When fresh, complete evidence passes, `pausedRule` is the
real paused provisioning body from the existing builder. Even a successful
collector cannot verify metrics-write scope/ingestion, quota headroom, publisher
CPU/deployment, trusted production history, GitHub job/branch permissions or live
Slack firing/resolved acceptance. These remain explicit unverified gates along
with the exact publication/threshold/scope/trust/routing/secret-binding/activation
and synthetic-test approvals listed in the report. Input fields cannot grant
those approvals. The tool never pauses an existing live rule to manufacture a
passing result.

Exit codes: `0` means a paused CODE PLAN is ready for review, not activation;
`2` means a complete report has unknown/blocked prerequisites; `1` means invalid
arguments/input or unavailable preflight. Output may be captured into a NEW
ignored evidence directory beneath `.local-work/incident-automation`; preserve
prior runs, keep snapshot/report together, and do not treat offline results as
live acceptance. The report is intentionally short enough to review before an
operator separately approves any provider-writing step.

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
