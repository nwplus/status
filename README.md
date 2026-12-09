# nwPlus status

Public availability history for nwPlus services, powered by [Upptime](https://github.com/upptime/upptime). The club-owned repository is [nwplus/status](https://github.com/nwplus/status).

## Current state

The locked site build and the two public monitors are active. Grafana handles
the synthetic checks and private Slack alerts; this repository has no Slack
credentials and must not send duplicate alerts. A Cloudflare Worker publisher
publishes Grafana's Prometheus samples using the existing Upptime history
contract. Recurring `grafana-cloud-status-publisher/v1` publications were
verified in public Git history and the served status snapshot on 2026-12-07 UTC.
Current availability still requires the matching, validated publication to be
less than twenty minutes old; a past successful publication is not proof that
monitoring remains current.
GitHub Pages is deployed and the DNS-only custom-domain record is published.
The custom-domain binding was reset on 2026-12-03 UTC; the certificate is now
approved through 2027-03-03, HTTPS enforcement is enabled, and HTTP redirects to
HTTPS. The final live check on 2026-12-03 UTC returned 200 over normal TLS for
the page, `/global.css` and `/nwplus-logo.svg`, and returned HTTP 301 to HTTPS
from the plain-HTTP URL.

The website uses the official Upptime source at a fixed commit and a reviewed
311-package lockfile. `Locked Site CI` installs with lifecycle hooks disabled,
builds with read-only access, tests the page in Chrome, and publishes from a
separate job. See [locked-build/README.md](locked-build/README.md) for local commands
and [WORKFLOW-AUDIT.md](WORKFLOW-AUDIT.md) for the review boundary.

Configuration lives in `.upptimerc.yml` (JSON is valid YAML). The custom domain is
`status.nwplus.io` at the root path. A successful HTTP check proves reachability,
not portal sign-in or application functionality.

## Operation

`Locked Site CI` runs on relevant `main` changes, daily and by manual dispatch.
The default Pages HTML, CSS and logo were verified over HTTPS before custom DNS;
the custom domain now serves the same page over enforced HTTPS.
The external publisher is intended to run every five minutes from Cloudflare
Cron, avoiding GitHub's unreliable scheduled-event path. It fails closed when
Grafana data is missing or stale and writes one atomic Git commit containing the
summary, history, response-time points, structured availability history and
freshness record. Deployment requires a scoped GitHub App, a Grafana metrics
token and two Cloudflare Worker secrets; no credentials belong in this
repository. Before the first Worker publication, set the `UPTIME_ENABLED`
Actions repository variable to `false`, cancel every queued or in-progress
`Uptime CI` run, and verify the Actions run list is drained before enabling the
Worker. A skipped future run is not drain evidence. The legacy workflow also
has a job-level fence and is fail-closed unless that variable is exactly `true`;
the drain is still required because a variable change cannot cancel an
already-running process. To record the drain, list queued and in-progress runs
with `gh run list --repo nwplus/status --workflow "Uptime CI" --status queued`
and the same command with `--status in_progress`, cancel each returned run with
`gh run cancel <run-id> --repo nwplus/status`, then repeat both lists until
empty. The workflow remains as a rollback copy that writes the same validated,
hash-bound history contract when enabled. Do not remove the old GitHub
writer until two real Cloudflare Cron publications and Pages builds have been
verified. For rollback, disable the Worker, confirm its last invocation has
finished in Cloudflare logs, wait for the five-minute publication window to
clear, then set `UPTIME_ENABLED=true` and dispatch the legacy workflow. When
integrating this branch, preserve the Worker-generated history
files and rerun the locked build. Linux export and Chrome tests pass in both
default Pages and custom-domain modes. The one-time `Status Cutover Gate` is the
guarded `Uptime CI` workflow's manual dispatch with `verify_cutover=true`;
ordinary locked Pages builds do not call that API verifier.
Legacy template, dependency-update, graph-image and unlocked site jobs are
disabled. Upstream regeneration must not replace these controls.

Each publisher run refreshes every target, regenerates the Upptime summary, and
validates timestamps, the configured Grafana job/probe topology and status
consistency before publishing a hash-bound freshness record. The record also
hashes the exact response-time and availability JSON used by the locked Pages
build; the build publishes those hashes in `monitoring.json`, and the page only
marks data fresh when the static histories match the same Worker publication.
The home page and every open service-detail page poll the coherent status snapshot every minute;
the external publisher is intended to publish a new snapshot every five minutes. Detail charts use
an explicit selected-window time domain and leave unsampled gaps
empty rather than implying historical checks. Axis labels use Today/Yesterday plus time,
or a short date for older samples, in `America/Vancouver` regardless of the visitor’s timezone.
Visible colour-history details, colour-bar hover labels and chart coverage labels also use the compact format. Accessible history labels and latency tooltips retain the full date and seconds. Latency colours use only exact timestamp
matches to recorded availability; unmatched samples stay neutral. Graphs and card borders
follow status in both themes, including when the theme changes on an open page.
Detail charts retain all available recorded Git publications within the last 365 days, not just the recent 28 checks or 96 samples. The history starts when monitoring records began; selecting a year does not invent a year of measurements. Historical latency pairs each value with the same summary row’s oldest contributing probe timestamp. The page shows unknown availability after twenty
minutes without matching, validated data. Incident comments are escaped text. The public page never
accepts GitHub credentials. Each live-status card shows a status badge and a range-aware availability history bar linked to its full history. Home offers 24h, 7d, 30d and 365d once each; its left label is the selected window’s start date only, and its right label is the latest recorded check’s age (now, 5m ago, 2h ago). Ages refresh with status polling and never imply an old sample is current. Detailed coverage and exact times remain on the service page. Its graph spans the selected window, marks use their recorded timestamps with overlapping marks prioritizing down, degraded, unknown, then up, and the check count identifies blank time as unmeasured. Home and detail views use the same validated full-history snapshot, without a last-28-check truncation; the navigation toggle switches between light
and black dark themes. The locked site build also runs when monitoring history
changes, keeping both graphs current.

Template provenance: `upptime/upptime@c1e8c45b3559ad332a16ecf1789e67bd811e9d3e` (2026-11-23). Application code and status-page source remain separate deployments.

## Application error history

Collection is not activated. The detail page supports an
independently configured read-only 24h/7d history: server 5xx rate and request
volume, separate 429 throttles, and a distinct untrusted browser reporting-interval count chart.
Server rolling-window and browser resettable-interval definitions, actual coverage, warm-up/restart, stale values,
no traffic and unknown gaps remain explicit. Exact source clocks are accessible
by keyboard. Optional-data failure never changes independently valid availability.

[CONTRACT.md](CONTRACT.md) defines the version-1 schema, matching publisher paths,
fixture, hashes and limits. The active file is capped at seven days, 2,016 samples
and 700 KiB; Git history may retain older public aggregates. There is no backfill.
Both display and status-impact targeting remain unconfigured by default.

Run `node --test scripts/error-history.test.mjs scripts/error-data.test.mjs` after
preparing the locked source, then `node scripts/test-error-history.mjs` after
export. Existing export validators and browser checks remain required. No new
dependencies or workflow/configuration changes are part of this increment.
Desktop and mobile chart rendering has been checked in both themes.
Enabling production history collection remains a separate operational step.

## Organization setup

See [TRANSFER.md](TRANSFER.md) for organization access and activation tasks. The initial personal bootstrap was copied into the club's new repository; no GitHub ownership transfer is required.

History collection failure preserves the prior blob and its digest, with explicit
unavailable collection state; it is not corruption or fresh collection. The next
successful read verifies and resumes it. Browser counts cover an interval of up
to one hour anchored by reported.startedAt, not a rolling hour. Resets may remove
recent events, break only the browser line, and are disclosed in keyboard details.
No API behavior, rate limit or live configuration changed.

A valid display-target set change creates a visibly marked fresh timeline after
verifying the old blob/digest, never relabelling old samples. Reordering the same
set preserves history. Empty/unavailable new scopes resume automatically; an
unreadable old scope remains untouched until verification succeeds. Older public
snapshots remain in Git history. CONTRACT.md documents targetTransition and its
prior-scope sample watermark. This does not change live target configuration.

### Chart readability

Application-error charts inherit the rendered page text color and use the existing
contrast-safe red/amber availability roles plus neutral browser gray. Axis labels,
legend text and opaque tooltips explicitly follow the current surface in both
themes; quiet grid lines are separate from informative axis/series colors. No
changes to ranges, data, typography, gaps or target/source-window semantics.

The mounted browser regression measures actual Canvas2D draw styles, including
Chart.js cached Path2D series paths, real hovered tooltips and live theme switches
without navigation. At 1280 and 390 pixels, small chart text must reach 4.5:1 and
informative series/markers 3:1 against their actual rendered surface. CSS opacity
and filters are checked, rather than inferring readability from data-theme alone.
See scripts/chart-contrast-browser.mjs, invoked by the existing browser suite.

## Incident automation (disabled)

The optional external reconciler can open public Investigating issues for sustained
trusted probe failures and server-error spikes, then reconcile healthy recovery.
Live issue/body/comment edits and resolved history poll GitHub without a reload;
failed or rate-limited incident reads remain explicitly unavailable and do not
replace independent availability data. Maintenance and existing compact date
labels are preserved.

No live side effect is enabled. [INCIDENTS.md](INCIDENTS.md) documents the proposed
thresholds, durable intent/CAS handling, paused Grafana rule and metrics bridge,
existing Slack ownership, tests and exact separate activation approvals. It adds
no workload to the current Cloudflare publisher and does not certify Free CPU
readiness, production error coverage or live Slack delivery.

Readiness tooling is available at `scripts/preflight-incidents.mjs`: offline
sanitized-evidence checks or bounded GET-only Grafana inspection, with a paused
rule proposal and explicit remaining approvals. It cannot deploy, activate,
post alerts or save secrets. See INCIDENTS.md for inputs, limits and exit codes.
The platform source prerequisites are merged; live deployment/CPU/history and
notification acceptance remain separate gates, not implicit activation.
