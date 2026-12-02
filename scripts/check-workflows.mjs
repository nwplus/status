import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const workflowsDir = join(process.cwd(), ".github", "workflows");
const files = (await readdir(workflowsDir)).filter((file) => file.endsWith(".yml") || file.endsWith(".yaml"));
const mutableRefs = [];
const unreviewedRefs = [];
const missingPermissions = [];
const invalidPermissions = [];
const manualOnlyWorkflows = new Set(["setup.yml", "update-template.yml", "updates.yml"]);
const reviewedRefs = new Map([
  ["actions/checkout", "d23441a48e516b6c34aea4fa41551a30e30af803"],
  ["actions/create-github-app-token", "f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc"],
  ["actions/setup-node", "249970729cb0ef3589644e2896645e5dc5ba9c38"],
  ["upptime/uptime-monitor", "74f0683383384927e064d76a5f21f340d6af36fc"],
  ["upptime/updates", "b040558e532ff5cce1b7c0153620f2902ea67929"],
  ["benc-uk/workflow-dispatch", "78e99d70d9acaa4e2c98fe781b3cabda5df0228e"],
  ["peaceiris/actions-gh-pages", "84c30a85c19949d7eee79c4ff27748b70285e453"],
]);

for (const file of files) {
  const source = await readFile(join(workflowsDir, file), "utf8");
  const usesRefs = [...source.matchAll(/^\s*(?:-\s*)?uses:\s*([^\s#]+)@([^\s#]+)\s*$/gm)];
  for (const [, action, ref] of usesRefs) {
    if (!/^[0-9a-f]{40}$/.test(ref)) mutableRefs.push(`${file}: ${action}@${ref}`);
    if (reviewedRefs.get(action) !== ref) unreviewedRefs.push(`${file}: ${action}@${ref}`);
  }

  const permissions = source.match(/^permissions:\r?\n((?:  .*\r?\n?)*)/m)?.[1] ?? "";
  if (!permissions.includes("  contents: write")) missingPermissions.push(`${file}: contents: write`);
  if (file === "setup.yml" && !permissions.includes("  actions: write")) {
    missingPermissions.push(`${file}: actions: write`);
  }
  if (file === "uptime.yml" && !permissions.includes("  issues: write")) {
    missingPermissions.push(`${file}: issues: write`);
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
