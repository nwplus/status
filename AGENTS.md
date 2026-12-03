# Working on nwPlus status

Purpose: independent public HTTP availability and incident history, outside the platform application server. Upptime workflows generate history, graphs and the Pages site from `.upptimerc.yml`.

Keep only public targets here. Never commit credentials, authenticated journey scripts or private telemetry. Grafana owns Slack notifications; do not introduce duplicate webhook delivery.

Actions is enabled only for the reviewed locked site build and guarded monitoring workflow. Do not enable legacy jobs merely because configuration parses. Pin reviewed actions, scope workflow permissions, and review automatic workflow regeneration before any change. Run no package installs until dependency and lifecycle-script review.

Validate configuration with `node -e "JSON.parse(require('fs').readFileSync('.upptimerc.yml','utf8'))"`, inspect workflow diffs and check `git diff --check`. The workflow checker parses YAML using the locked build dependencies, so prepare the source and run the frozen install first (locked-build/README.md). Run the monitor-data tests, export validator and browser checks. Once activation is authorized and reviewed, verify actual check runs, incident history, Pages rendering and HTTPS. No database or shared-server changes are needed.

Keep legacy site, graphs, setup, updates, template-update, summary and response-time jobs disabled. The locked site workflow owns publication; the guarded uptime workflow owns checks, summary generation and validated freshness. Do not substitute the upstream unlocked commands. Document any upstream source or lockfile change and refresh its release-age/integrity record. Generated source and build artifacts stay in `.build`; never commit them.

README.md records activation state; TRANSFER.md records organization migration. Keep both current. Preserve upstream license and attribution.
