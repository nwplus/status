# nwPlus status

Public availability history for nwPlus services, powered by [Upptime](https://github.com/upptime/upptime). The club-owned repository is [nwplus/status](https://github.com/nwplus/status).

## Current state

GitHub Actions is disabled. GitHub Pages and the custom domain are not activated. The configured targets are the nwHacks website and hacker portal. No imported demo history is included. Grafana handles private Slack alerts; this repository has no Slack credentials and must not send duplicate alerts.

The website uses the official Upptime source at a fixed commit and a reviewed
311-package lockfile. `Locked Site CI` installs with lifecycle hooks disabled,
builds with read-only access, tests the page in Chrome, and publishes from a
separate job. See [locked-build/README.md](locked-build/README.md) for local commands
and [WORKFLOW-AUDIT.md](WORKFLOW-AUDIT.md) for the review boundary.

Configuration lives in `.upptimerc.yml` (JSON is valid YAML). Until custom-domain activation, the planned Pages path is `/status`. A successful HTTP check proves reachability, not portal sign-in or application functionality.

## Activation

Actions remains disabled until the locked workflow is reviewed. After enabling,
run `Locked Site CI` on `main` and verify the Pages hostname before custom DNS.
The monitoring job additionally requires repository variable `UPTIME_ENABLED=true`.
Legacy template, dependency-update, graph-image and unlocked site jobs are
disabled. Upstream regeneration must not replace these controls.

Each monitor run refreshes every target, regenerates the Upptime summary, and
validates timestamps and status consistency before publishing a hash-bound
freshness record. The page refreshes every minute and shows unknown availability
after twenty minutes without matching, validated data. Incident comments are
escaped text. The public page never accepts GitHub credentials.

Template provenance: `upptime/upptime@c1e8c45b3559ad332a16ecf1789e67bd811e9d3e` (2026-11-23). Application code and status-page source remain separate deployments.

## Organization setup

See [TRANSFER.md](TRANSFER.md) for organization access and activation tasks. The initial personal bootstrap was copied into the club's new repository; no GitHub ownership transfer is required.
