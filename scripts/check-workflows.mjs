import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
const require = createRequire(new URL("../.build/status-page/package.json", import.meta.url));
const { load } = require("js-yaml");
const lockBytes = await readFile("locked-build/site/package-lock.json");
const review = JSON.parse(await readFile("locked-build/site/dependency-review.json", "utf8"));
assert.equal(createHash("sha256").update(lockBytes.toString().replaceAll("\r\n", "\n")).digest("hex"), review.lockSha256, "Dependency review must cover the current lockfile");

const workflowsDir = join(process.cwd(), ".github", "workflows");
const files = (await readdir(workflowsDir)).filter((file) => file.endsWith(".yml") || file.endsWith(".yaml"));
const mutableRefs = [];
const unreviewedRefs = [];
const missingPermissions = [];
const invalidPermissions = [];
const manualOnlyWorkflows = new Set(["setup.yml", "update-template.yml", "updates.yml"]);
const readOnlyWorkflows = new Set(["locked-site.yml", "incidents.yml"]);
const reviewedRefs = new Map([
  ["actions/checkout", "d23441a48e516b6c34aea4fa41551a30e30af803"],
  ["actions/create-github-app-token", "f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc"],
  ["actions/setup-node", "249970729cb0ef3589644e2896645e5dc5ba9c38"],
  ["upptime/uptime-monitor", "74f0683383384927e064d76a5f21f340d6af36fc"],
  ["upptime/updates", "b040558e532ff5cce1b7c0153620f2902ea67929"],
  ["benc-uk/workflow-dispatch", "78e99d70d9acaa4e2c98fe781b3cabda5df0228e"],
  ["peaceiris/actions-gh-pages", "84c30a85c19949d7eee79c4ff27748b70285e453"],
  ["actions/upload-artifact", "b7c566a772e6b6bfb58ed0dc250532a479d7789f"],
  ["actions/download-artifact", "37930b1c2abaa49bbe596cd826c3c89aef350131"],
]);

for (const file of files) {
  const source = await readFile(join(workflowsDir, file), "utf8");
  const usesRefs = [...source.matchAll(/^\s*(?:-\s*)?uses:\s*([^\s#]+)@([^\s#]+)\s*$/gm)];
  for (const [, action, ref] of usesRefs) {
    if (!/^[0-9a-f]{40}$/.test(ref)) mutableRefs.push(`${file}: ${action}@${ref}`);
    if (reviewedRefs.get(action) !== ref) unreviewedRefs.push(`${file}: ${action}@${ref}`);
  }

  const permissions = source.match(/^permissions:\r?\n((?:  .*\r?\n?)*)/m)?.[1] ?? "";
  if (!readOnlyWorkflows.has(file) && !permissions.includes("  contents: write")) missingPermissions.push(`${file}: contents: write`);
  if (file === "setup.yml" && !permissions.includes("  actions: write")) {
    missingPermissions.push(`${file}: actions: write`);
  }
  if (manualOnlyWorkflows.has(file)) {
    if (/^\s+schedule:/m.test(source) || /^\s+repository_dispatch:/m.test(source)) {
      invalidPermissions.push(`${file}: automatic trigger`);
    }
    if (!/^\s+workflow_dispatch:/m.test(source)) invalidPermissions.push(`${file}: workflow_dispatch`);
  }
  if (/^\s*permissions:\s*write-all/m.test(source) || /^\s+(?:packages|id-token|deployments|security-events):\s*write/m.test(source)) {
    invalidPermissions.push(file);
  }
  const workflow = load(source);
  if (file === "uptime.yml" && workflow.jobs.release?.if !== "vars.UPTIME_ENABLED == 'true' && github.ref == 'refs/heads/main'") {
    invalidPermissions.push("uptime.yml: legacy writer must be explicitly fenced by UPTIME_ENABLED");
  }
  const legacy = new Set(["site.yml", "graphs.yml", "setup.yml", "updates.yml", "update-template.yml", "response-time.yml", "summary.yml"]);
  if (legacy.has(file) && workflow.jobs.release.if !== "${{ false }}") {
    invalidPermissions.push(`${file}: unsafe upstream job must remain disabled`);
  }
  if ((file === "incidents.yml" ? source.replace("secrets.INCIDENT_GRAFANA_METRICS_WRITE_TOKEN", "") : source).includes("secrets.")) invalidPermissions.push(`${file}: unexpected stored credential reference`);
  for (const [name, job] of Object.entries(workflow.jobs)) {
    const effective = job.permissions || workflow.permissions;
    if (!effective || typeof effective !== "object") invalidPermissions.push(`${file}/${name}: explicit permissions required`);
    for (const [scope, access] of Object.entries(effective || {})) {
      if (scope === "pages" && access === "write" && file === "locked-site.yml" && name === "deploy") continue;
      if (access === "write" && !["contents", "issues", "actions"].includes(scope)) invalidPermissions.push(`${file}/${name}: ${scope}:write`);
    }
  }
  if (file === "incidents.yml") {
    if (workflow.permissions.contents !== "read" || workflow.jobs.reconcile.permissions.contents !== "write" || workflow.jobs.reconcile.permissions.issues !== "write") invalidPermissions.push("incidents.yml: scoped state/issue permissions required");
    if (workflow.jobs.reconcile.if !== "vars.INCIDENT_AUTOMATION_ENABLED == 'true' && github.ref == 'refs/heads/main'") invalidPermissions.push("incidents.yml: explicit activation fence required");
    if (workflow.concurrency.group !== "status-incidents" || workflow.concurrency["cancel-in-progress"] !== false) invalidPermissions.push("incidents.yml: serialized non-cancelling runs required");
  }
  if (file === "locked-site.yml") {
    if (!source.includes("history/**")) invalidPermissions.push("locked-site.yml must rebuild when history changes");
    const triggers = workflow.on ?? workflow[true] ?? {};
    const pushPaths = Array.isArray(triggers.push?.paths) ? triggers.push.paths : [];
    if (!pushPaths.includes(".github/workflows/uptime.yml") && !pushPaths.includes(".github/workflows/**")) {
      invalidPermissions.push("locked-site.yml must run when the rollback writer changes");
    }
    if (workflow.permissions.contents !== "read" || workflow.jobs.build.permissions) invalidPermissions.push("Site build must inherit contents:read only");
    if (workflow.jobs.deploy.permissions.contents !== "write") invalidPermissions.push("Site deployment needs contents:write");
    const build = JSON.stringify(workflow.jobs.build);
    if (/github\.token|secrets\./.test(build)) invalidPermissions.push("Site build must not receive credentials");
  }
}

if (mutableRefs.length || unreviewedRefs.length || missingPermissions.length || invalidPermissions.length) {
  if (mutableRefs.length) console.error("Mutable action refs:\n- " + mutableRefs.join("\n- "));
  if (unreviewedRefs.length) console.error("Action refs are not in the reviewed allowlist:\n- " + unreviewedRefs.join("\n- "));
  if (missingPermissions.length) console.error("Missing required permissions:\n- " + missingPermissions.join("\n- "));
  if (invalidPermissions.length) console.error("Unexpected broad permissions:\n- " + invalidPermissions.join("\n- "));
  process.exitCode = 1;
} else {
  console.log(`Checked ${files.length} workflow files: action refs are pinned and permissions are scoped.`);
}
