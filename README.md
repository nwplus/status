# nwPlus status

Public availability history for nwPlus services, powered by [Upptime](https://github.com/upptime/upptime). The club-owned repository is [nwplus/status](https://github.com/nwplus/status).

## Current state

GitHub Actions is disabled. GitHub Pages and the custom domain are not activated. The configured targets are the nwHacks website and hacker portal. No imported demo history is included. Grafana handles private Slack alerts; this repository has no Slack credentials and must not send duplicate alerts.

The local activation pass pins imported actions to reviewed commit SHAs, scopes
the workflow token permissions, and makes template/update workflows manual-only.
See [WORKFLOW-AUDIT.md](WORKFLOW-AUDIT.md) and run
`node scripts/check-workflows.mjs` before any activation or upstream template
regeneration.

Configuration lives in `.upptimerc.yml` (JSON is valid YAML). Until custom-domain activation, the planned Pages path is `/status`. A successful HTTP check proves reachability, not portal sign-in or application functionality.

## Activation

Review all imported workflows and their action implementations, recheck the
reviewed pins and audit runtime dependencies before enabling Actions. Review
the setup and template-update workflows especially: upstream regeneration can
overwrite workflow hardening. Confirm free usage, token permissions, incident
issue creation and Pages deployment, then verify the generated site before
changing DNS. No activation is implied by repository creation.

Upstream snapshot: `upptime/upptime@c1e8c45b3559ad332a16ecf1789e67bd811e9d3e` (2026-11-23). Imported workflows are inactive and have not passed an execution audit.

## Organization setup

See [TRANSFER.md](TRANSFER.md) for organization access and activation tasks. The initial personal bootstrap was copied into the club's new repository; no GitHub ownership transfer is required.
