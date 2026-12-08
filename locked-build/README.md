# Locked Upptime build

The website uses the official `upptime/status-page` source at
`7a5549f935bf73be827fe42b9bfe3bd61101ebbb` (2026-10-28).
`site/package.json` and its lockfile replace upstream's build manifest before
installation. Release tooling, Cypress and upstream test tooling are excluded
from the production build. Installation must use `npm ci --ignore-scripts`.

Dependency selection is limited to releases published before 2026-11-25 UTC.
The lockfile and lifecycle-script report must be reviewed before installation.
The upstream site/graphs commands are not used because they run unlocked installs.

The manifest upgrades Octokit and Svelte, replaces the obsolete HTML minifier
with a fixed `html-minifier-next` release, and pins the serializer fix. Sapper
predates Svelte 4: `.npmrc` records its peer-range compatibility override, and
the preparation script adjusts compiler options and browser export conditions.
The minifier adapter awaits the maintained ES-module API at both Sapper call sites.
Upstream security-sensitive comment rendering and visitor token storage are patched.

The remaining Svelte advisory conditions (DOM element attribute spreads, dynamic
elements, contenteditable bindings or untrusted form attributes) are absent from
the reviewed application source. Generated Sapper component-prop spreads do not
establish these conditions. This is a scoped assessment, not a zero-advisory claim.

## Local verification

Check out the fixed upstream commit into `.build/status-page`, then run from the
repository root:

```sh
node scripts/prepare-site.mjs
cd .build/status-page
npm ci --ignore-scripts --no-audit --no-fund
PORT=43182 npm run export
cd ../..
node scripts/check-workflows.mjs
node --test scripts/monitor-data.test.mjs
node scripts/validate-export.mjs
node scripts/test-site.mjs
```

In PowerShell use `$env:PORT='43182'` before `npm run export`. The browser test
uses an installed Google Chrome in headless mode; it makes no production writes.
Its GitHub responses are fixtures. Screenshots are local `.build` artifacts.
The pinned JavaScript Playwright runner uses mocked public GitHub responses;
service workers are blocked only in that harness because its request routing
cannot intercept worker fetches to the mocked Pages hostname.

For dependency changes, resolve with the documented cutoff and run
`node scripts/verify-lockfile.mjs`. Review the manifest, lockfile and generated
release-date/lifecycle evidence together. CI verifies that the review record
matches the exact lockfile and installs without dependency resolution.

Local and CI builds use a disposable `.build/status-page` checkout. Configuration
and public history are staged in `.build`, one directory above that checkout,
as required by Upptime's preprocessing and static export scripts.

The existing browser entry point also runs application-error chart contrast checks
through scripts/chart-contrast-browser.mjs. These observe real Canvas2D text,
series/marker strokes (including cached Path2D geometry) and hovered tooltip
painting against computed light/dark surfaces, at desktop and phone widths and
after a live theme switch. Text requires 4.5:1; informative series/markers 3:1.
Grid lines may remain quiet. Reports and uniquely named screenshots are local
.local-work/error-history/contrast-* artifacts, not published build contents.
