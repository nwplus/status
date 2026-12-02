# Transfer to nwPlus

Current repository: `jasperjjhe/status`. Intended repository: `nwplus/status`.

- [ ] An nwPlus organization owner authorizes the transfer; the target name must be available.
- [ ] Record the current head and export repository settings. Preserve incident issues, history, secrets and Pages configuration; verify their state after transfer rather than assuming all settings carry over.
- [ ] Transfer ownership through GitHub, retaining the repository name `status`.
- [ ] Change `.upptimerc.yml` owner and user-agent from `jasperjjhe` to `nwplus`.
- [ ] Update local remotes and documentation links to `https://github.com/nwplus/status`.
- [ ] Grant the club's maintainer team appropriate repository access. Team slug: pending owner confirmation.
- [ ] Verify Actions policy, workflow token permissions, protected branches and Pages eligibility under the organization.
- [ ] Carry the reviewed workflow pins and `WORKFLOW-AUDIT.md` into the new organization; rerun `node scripts/check-workflows.mjs` after transfer and after any upstream template regeneration.
- [ ] Keep setup/template-update/updates workflows manual-only until the Node 12 update action and the full dependency audit are resolved.
- [ ] Configure the intended custom domain `status.nwplus.io` only after Pages is ready: add `status-website.cname`, remove `status-website.baseUrl`, inspect DNS and point its CNAME to the active Pages owner's hostname (`nwplus.github.io` after transfer).
- [ ] Verify domain ownership, HTTPS, certificate provisioning and incident history at the custom domain. GitHub Pages URLs do not receive repository-transfer redirects.
- [ ] Recheck monitor results and incident creation. Keep duplicate Slack alerts disabled while Grafana owns notifications.

If the custom domain is activated before transfer, use the current owner's Pages target `jasperjjhe.github.io`, then coordinate the DNS change during transfer. Never leave a dangling custom-domain record. No DNS change is performed by this checklist.
