# Workflow activation gate

GitHub Actions remains disabled for this repository. This file records the
review boundary for the imported Upptime workflows; it is not an approval to
enable Actions, Pages, or the custom domain.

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

The refs and dates were resolved from the public repositories on 2026-12-02.
The action source and package metadata were inspected without installing
dependencies. This is provenance evidence, not a complete transitive audit.

## Activation checklist

Runtime review on 2026-12-02 found that the pinned Upptime action's site command
uses two unlocked npm installs, and its graphs command uses unpinned npx
packages. The upstream lockfile advisory query also reported high and critical
findings; reachability in the bundled action has not been established. Do not
run these commands until a locked build and dependency review are complete.
All imported workflow secret contexts are now empty objects; the status
repository must not pass inherited notification credentials to Upptime.

- [ ] Run `node scripts/check-workflows.mjs` and review its output.
- [ ] Recheck each pinned commit, action source, runtime, dependencies,
      lifecycle scripts, and GitHub advisory state.
- [ ] Decide whether the Node 12 `upptime/updates` action should remain in the
      repository. Do not enable its scheduled workflow without that decision.
- [ ] Confirm the repository's Actions policy and the minimum token permissions
      under the eventual `nwplus` organization.
- [ ] Confirm issue creation, history commits, and Pages deployment in a
      disposable test repository before enabling production monitoring.
- [ ] Verify the generated site and custom-domain HTTPS before changing DNS.

The `setup`, `update-template`, and `updates` workflows are deliberately
manual-only in this bootstrap so automatic template regeneration cannot silently
undo action pinning or permissions hardening. If the upstream generator is used,
run the checker and review the diff again before committing its output.
