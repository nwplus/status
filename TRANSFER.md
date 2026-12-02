# Transfer to nwPlus

Current repository: `nwplus/status`, public. The organization created a new empty repository (initially named `nwStatus`), so the bootstrap is being copied into it rather than transferred from the personal repository. The personal `jasperjjhe/status` bootstrap remains inactive.

- [x] Use the club-owned public repository `nwplus/status` (authorized 2026-12-02).
- [x] Destination verified empty before publication; no incident issues, history, secrets or Pages configuration needed migration.
- [x] No ownership transfer needed: the club created the destination repository.
- [x] Change `.upptimerc.yml` owner and user-agent from `jasperjjhe` to `nwplus`.
- [ ] Update local remotes and documentation links to `https://github.com/nwplus/status`.
- [ ] Grant the club's maintainer team appropriate repository access. Team slug: pending owner confirmation.
- [ ] Verify Actions policy, workflow token permissions, protected branches and Pages eligibility under the organization.
- [ ] Carry the reviewed workflow pins and `WORKFLOW-AUDIT.md` into the new organization; rerun `node scripts/check-workflows.mjs` after transfer and after any upstream template regeneration.
- [ ] Keep setup/template-update/updates workflows manual-only until the Node 12 update action and the full dependency audit are resolved.
- [ ] Configure the intended custom domain `status.nwplus.io` only after Pages is ready: add `status-website.cname`, remove `status-website.baseUrl`, inspect DNS and point its CNAME to the active Pages owner's hostname (`nwplus.github.io` after transfer).
- [ ] Verify domain ownership, HTTPS, certificate provisioning and incident history at the custom domain. GitHub Pages URLs do not receive repository-transfer redirects.
- [ ] Recheck monitor results and incident creation. Keep duplicate Slack alerts disabled while Grafana owns notifications.

Use `nwplus.github.io` as the Pages DNS target once the site is ready. Never leave a dangling custom-domain record. No DNS change is performed by this checklist.
