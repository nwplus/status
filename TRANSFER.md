# Transfer to nwPlus

Current repository: `nwplus/status`, public. The organization created a new empty repository (initially named `nwStatus`), so the bootstrap is being copied into it rather than transferred from the personal repository. The personal `jasperjjhe/status` bootstrap remains inactive.

- [x] Use the club-owned public repository `nwplus/status` (authorized 2026-12-02).
- [x] Destination verified empty before publication; no incident issues, history, secrets or Pages configuration needed migration.
- [x] No ownership transfer needed: the club created the destination repository.
- [x] Change `.upptimerc.yml` owner and user-agent from `jasperjjhe` to `nwplus`.
- [x] Add the club remote and update documentation links to `https://github.com/nwplus/status`.
- [ ] Grant the club's maintainer team appropriate repository access. Team slug: pending owner confirmation.
- [ ] Verify Actions policy, workflow token permissions, protected branches and Pages eligibility under the organization.
- [x] Carry the reviewed workflow pins and `WORKFLOW-AUDIT.md` into the new organization.
- [x] Disable legacy installation/regeneration/update jobs; use the separate locked build.
- [x] Configure `status.nwplus.io` after Pages is ready: custom root-path mode is tested, CNAME is registered on Pages, and DNS points to `nwplus.github.io`.
- [x] Verify domain ownership, HTTPS and certificate provisioning at the custom domain. The 2026-12-03 Pages reset completed; the certificate is approved through 2027-03-03, HTTPS is enforced, the page/CSS/logo returned 200 over normal TLS, and HTTP redirects to HTTPS. GitHub Pages URLs do not receive repository-transfer redirects.
- [ ] Verify incident history at the custom domain. Keep this separate from certificate verification so a Pages redirect or cache issue cannot be mistaken for monitor-history validation.
- [ ] Create a GitHub App installed only on `nwplus/status`, with the minimum contents read/write permission needed for the publisher.
- [ ] Create a Grafana Cloud metrics-read token for the existing synthetic jobs; never reuse an application or Slack credential.
- [ ] Set the `UPTIME_ENABLED` Actions repository variable to `false`, list queued and in-progress runs with `gh run list --repo nwplus/status --workflow "Uptime CI" --status queued` and `--status in_progress`, cancel every returned run with `gh run cancel <run-id> --repo nwplus/status`, and record both lists empty before enabling the Worker. A skipped future run alone is not drain evidence because a variable change cannot cancel an already-running job. Its validator writes the same response/availability histories, hashes and configured job/probe topology as the Worker, using a distinct fallback publisher identity.
- [ ] Deploy `platform/infra/monitoring/status-publisher` to Cloudflare Workers with its two secret values and documented non-secret variables, then run one real publication and confirm the resulting commit, Pages build, freshness record, static history manifest, response-time graphs and availability bars. The configured job/probe topology must match every Grafana series before the first publication is accepted.
- [ ] Keep `.github/workflows/uptime.yml` as the fail-closed rollback copy while the guarded status branch is integrated. Confirm two consecutive Cloudflare Cron publications and their Pages builds before preparing a separate cleanup change that deletes the old GitHub monitor scheduler. Run `Uptime CI` manually with `verify_cutover=true` and retain the successful cutover-gate run as evidence for the cleanup change. Fetch the latest `main`, rebase the cleanup change onto it, and resolve generated-file conflicts in favor of the fetched `main` side for `history/monitoring.json` and `history/response-times.json`—never the stale branch copies—then rerun the locked build and browser checks before deleting the rollback workflow. For rollback, set the Worker disabled, confirm the last Worker invocation has finished in Cloudflare logs and the five-minute publication window has cleared, then set `UPTIME_ENABLED=true` and dispatch the legacy workflow.
- [ ] Verify incident history at the custom domain and recheck monitor results. Keep duplicate Slack alerts disabled while Grafana owns notifications.

Use `nwplus.github.io` as the Pages DNS target once the site is ready. Never leave a dangling custom-domain record. No DNS change is performed by this checklist.

## Error-history follow-up

Read-only timestamped charts and the version-1 optional history contract are
implemented locally, not published or activated. Existing production ownership,
credentials, cadence, impact settings and deployment are unchanged. Independent
review of both repositories and supported full-access pixel review are pending;
publication/configuration requires separate approval. See CONTRACT.md. This
follow-up makes no claim about Worker CPU headroom or account quota capacity.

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
