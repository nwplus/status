// Read-only/offline tooling only. No provider mutation operation is implemented here.
import { readFile } from "node:fs/promises";
import { collectGrafanaReadiness, readinessReport } from "./incident-preflight.mjs";
const args = process.argv.slice(2);
try {
  const settings = JSON.parse(await readFile("incident-automation.json", "utf8"));
  let snapshot, mode;
  if (args.length === 2 && args[0] === "--offline") {
    let text = await readFile(args[1], "utf8"); if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    const parsed = JSON.parse(text); snapshot = parsed.snapshot || parsed; mode = "offline";
  } else if (args.length === 1 && args[0] === "--read-only") {
    snapshot = await collectGrafanaReadiness({origin: process.env.GRAFANA_URL, token: process.env.GRAFANA_API_TOKEN,
      orgID: Number(process.env.INCIDENT_GRAFANA_ORG_ID), folderUid: process.env.INCIDENT_GRAFANA_FOLDER_UID, datasourceUid: process.env.INCIDENT_GRAFANA_DATASOURCE_UID});
    mode = "read-only";
  } else throw new Error("usage");
  const report = readinessReport(snapshot, settings, {mode});
  console.log(JSON.stringify(mode === "read-only" ? {snapshot, report} : {report}, null, 2));
  if (!report.codePlanReady) process.exitCode = 2;
} catch {
  console.error("Incident preflight unavailable. Use --offline with a sanitized snapshot, or --read-only with existing authorized Grafana read access and verified non-secret identifiers. No provider changes were attempted.");
  process.exitCode = 1;
}
