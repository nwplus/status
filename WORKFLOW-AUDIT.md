# Workflow activation gate

GitHub Actions is enabled for the locked site build only. Grafana owns synthetic
checks and the external Cloudflare publisher owns monitor-history refresh. This
file records the site-build review boundary and the disabled imported workflows.

## Reviewed action refs

Before activation, every `uses:` reference must remain pinned to the exact
40-character commit SHA recorded here (or be re-reviewed and replaced with a
newer, dated SHA):

| Action | Reviewed ref | Runtime / note | Commit date |
| --- | --- | --- | --- |
| `actions/checkout` | `d23441a48e516b6c34aea4fa41551a30e30af803` | official checkout action | 2026-07-16 |
| `actions/create-github-app-token` | `f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc` | official token action, v3.4.0 | 2026-11-18 |
| `actions/setup-node` | `249970729cb0ef3589644e2896645e5dc5ba9c38` | official setup action | 2026-07-14 |
| `upptime/uptime-monitor` | `74f0683383384927e064d76a5f21f340d6af36fc` | Upptime v1.46.5, Node 24 action | 2026-10-25 |
| `upptime/updates` | `b040558e532ff5cce1b7c0153620f2902ea67929` | Upptime updates, Node 12 action; manual review required | 2026-10-29 |
| `benc-uk/workflow-dispatch` | `78e99d70d9acaa4e2c98fe781b3cabda5df0228e` | workflow dispatch v1.3.3 | 2026-09-02 |
| `peaceiris/actions-gh-pages` | `84c30a85c19949d7eee79c4ff27748b70285e453` | Pages deploy v4.1.0, Node 24 action | 2026-05-12 |
| `actions/upload-artifact` | `b7c566a772e6b6bfb58ed0dc250532a479d7789f` | official v6, Node 24 | 2025-12-12 |
| `actions/download-artifact` | `37930b1c2abaa49bbe596cd826c3c89aef350131` | official v7, Node 24 | 2025-12-12 |

The refs and dates were resolved from the public repositories on 2026-12-02.
The action source and package metadata were inspected without installing
dependencies. This is provenance evidence, not a complete transitive audit.

## Activation checklist

Runtime review on 2026-12-02 found that the pinned Upptime action's site command
uses two unlocked npm installs, and its graphs command uses unpinned npx
packages. The upstream lockfile advisory query also reported high and critical
findings; reachability in the bundled action has not been established. Do not
run these commands. Their legacy jobs are disabled. `Locked Site CI` instead
checks out the fixed official source and runs the reviewed lockfile-based build.
All imported workflow secret contexts are empty objects, and stored credential
fallbacks are removed. The locked site build receives no injected credentials;
only its separate deployment job gets the repository-scoped Pages token. Monitor
refresh credentials belong to the external publisher and never enter GitHub
Actions or the public status repository. The publisher binds the summary and
the exact response/availability history payloads by SHA-256; the locked build
publishes a matching static manifest, and the page checks those hashes and the
configured job/probe topology before showing fresh data.

- [x] Run `node scripts/check-workflows.mjs` and review its output locally and in Linux CI.
- [ ] Recheck each pinned commit, action source, runtime, dependencies,
      lifecycle scripts, and GitHub advisory state.
- [x] Keep the Node 12 `upptime/updates` job disabled; it has no role in the locked build.
- [ ] Confirm the repository's Actions policy and the minimum token permissions
      under the eventual `nwplus` organization.
- [x] Verify the initial real HTTP checks, validated history commit and Pages deployment.
- [x] Verify default Pages HTTPS and custom-domain build/browser tests before DNS.
- [x] Verify custom-domain certificate and enforce HTTPS after propagation. The
      2026-12-03 live check read `approved` and `https_enforced=true` from the
      Pages API (expiry 2027-03-03); the page, stylesheet and logo returned 200
      over normal TLS, and HTTP returned 301 to HTTPS.
- [ ] Verify incident creation/recovery in an isolated controlled test; do not induce a real outage.
- [ ] Deploy and verify the Grafana-backed Cloudflare publisher, including two consecutive Cron publications.

The `setup`, `update-template`, `updates`, `graphs`, `summary`, `response-time`
and old `site` jobs are disabled. The `uptime` workflow remains only as a
guarded rollback copy: its release job runs on `main` only when
`UPTIME_ENABLED` is exactly `true`, and the cutover procedure sets that variable
to `false`, cancels queued/in-progress legacy runs and records an empty run list
before the first Worker publication. The workflow rechecks the fence before
monitoring and before its commit, but this does not replace draining an active
job. When enabled for rollback, its validator writes matching
response/availability hashes and topology. The locked workflow only builds
and publishes the static site when repository history changes. The one-time
`Status Cutover Gate` performs the publication and deployed-artifact check only
for the cleanup PR or manual dispatch; it is not part of the recurring Pages
build. The external
publisher must have a current result for every target before it writes a
freshness record; the record binds the exact summary, response-history and
availability-history bytes plus the configured job/probe topology. The page
rechecks this record every minute. Summary generation preserves incident issues.

Remaining dependency advisories require a reachability assessment. The fixed site
lockfile has no high/critical advisory findings as of this review; Svelte's SSR
advisories are bounded by the source conditions documented in locked-build/README.
The pinned monitor action bundles optional notification code that is unused here;
its advisory report is not evidence of equivalent reachable flaws in HTTP checks.
Linux CI passes export, regressions and browser checks. The first real monitor run
and public freshness record are verified. Live incident creation/recovery remains
unverified; the locked browser tests use fixtures and do not claim that coverage.
