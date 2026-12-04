# nwPlus status

Public availability history for nwPlus services, powered by [Upptime](https://github.com/upptime/upptime). The club-owned repository is [nwplus/status](https://github.com/nwplus/status).

## Current state

GitHub Actions, the locked site build and the two public monitors are active.
The first real checks returned HTTP 200 for the nwHacks website and hacker portal,
and the validated freshness record is public. GitHub Pages is deployed and the
DNS-only custom-domain record is published. The custom-domain binding was
reset on 2026-12-03 UTC; the certificate is now approved through 2027-03-03,
HTTPS enforcement is enabled, and HTTP redirects to HTTPS. The final live check
on 2026-12-03 UTC returned 200 over normal TLS for the page, `/global.css` and
`/nwplus-logo.svg`, and returned HTTP 301 to HTTPS from the plain-HTTP URL.
Grafana handles private Slack alerts; this repository has no Slack credentials
and must not send duplicate alerts.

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
The monitoring job uses repository variable `UPTIME_ENABLED=true` and a five-minute
schedule at minutes 3, 8, 13, and so on, avoiding the top-of-hour load window.
That cron expression is kept in `.upptimerc.yml` and the generated workflow; a
matching schedule-change commit is now on `main` to reactivate GitHub's scheduler
after a stopped-schedule condition. No `schedule` event has appeared in the live
run history yet, so activation remains pending verification. Linux export and
Chrome tests pass in both default Pages and custom-domain modes.
Legacy template, dependency-update, graph-image and unlocked site jobs are
disabled. Upstream regeneration must not replace these controls.

Each monitor run refreshes every target, regenerates the Upptime summary, and
validates timestamps and status consistency before publishing a hash-bound
freshness record. The page refreshes every minute and shows unknown availability
after twenty minutes without matching, validated data. Incident comments are
escaped text. The public page never accepts GitHub credentials. Each live-status
card shows a compact availability history bar linked to its full history, and the
navigation toggle switches between light and black dark themes. The locked site
build also runs when monitoring history changes, keeping those bars current.

Template provenance: `upptime/upptime@c1e8c45b3559ad332a16ecf1789e67bd811e9d3e` (2026-11-23). Application code and status-page source remain separate deployments.

## Organization setup

See [TRANSFER.md](TRANSFER.md) for organization access and activation tasks. The initial personal bootstrap was copied into the club's new repository; no GitHub ownership transfer is required.
