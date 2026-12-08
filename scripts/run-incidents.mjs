import { readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { observation, evaluate, initialState, validateSettings } from "./incident-engine.mjs";
import { reconcile } from "./incident-reconcile.mjs";
import { publishMetrics, deliverMetrics } from "./incident-metrics.mjs";
import { GitHub, StateStore } from "./incident-github.mjs";
const read = async (path) => JSON.parse(await readFile(path, "utf8"));
const config = await read(".upptimerc.yml"), settings = await read("incident-automation.json");
const thresholds = validateSettings(settings, config);
const enabled = settings.enabled && process.env.INCIDENT_AUTOMATION_ENABLED === "true";
const notify = settings.notifications.enabled && process.env.INCIDENT_METRICS_ENABLED === "true";
if (notify && !enabled) throw new Error("Notifications require enabled incident reconciliation");
const now = Date.now();
let github, store, state = initialState();
if (enabled) {
  github = new GitHub({repository: process.env.GITHUB_REPOSITORY, token: process.env.GH_TOKEN});
  await github.requireLabels(config.sites.map((s) => s.slug));
  store = new StateStore(github, config.sites.map((s) => s.slug)); state = await store.load();
}
const save = async (value) => {if (enabled) await store.save(value);};
const deliveryOptions = {url: process.env.GRAFANA_REMOTE_WRITE_URL, allowedHost: process.env.GRAFANA_REMOTE_WRITE_HOST, user: process.env.GRAFANA_METRICS_USER, token: process.env.GRAFANA_METRICS_WRITE_TOKEN};
if (notify && Object.values(deliveryOptions).some((v) => !v)) throw new Error("Grafana bridge not configured");
const git = (...args) => execFileSync("git", args, {encoding: "utf8", maxBuffer: 4 * 1024 * 1024}).trim();
let latest = null, sourceError = null;
const unknown = () => Object.fromEntries(config.sites.map(({slug}) => [slug, {probe: {value: "unknown", at: null}, server: {value: "unknown", at: null}}]));
let current = unknown();
try {
  const revisions = git("log", "-48", "--format=%H", "--", "history/monitoring.json").split(/\s+/).filter(Boolean).reverse();
  for (const revision of revisions) {
    const parse = (path) => JSON.parse(git("show", `${revision}:${path}`));
    const h = parse("history/monitoring.json"), clock = Date.parse(h.checkedAt);
    if (!Number.isFinite(clock) || clock > now || clock < now - 24 * 3600000) continue;
    // Hash the exact committed text, not terminal line endings or an inferred newline.
    const exactSummary = execFileSync("git", ["show", `${revision}:history/summary.json`], {encoding: "utf8", maxBuffer: 1024 * 1024});
    let errorHistory = null;
    if (h.errorHistorySha256) {try {errorHistory = parse("history/error-history.json");} catch { /* Missing optional history is unknown. */ }}
    const p = {heartbeat: h, summaryText: exactSummary, responseHistoryText: JSON.stringify(parse("history/response-times.json")), availabilityHistoryText: JSON.stringify(h.availabilityHistory), manifest: h};
    latest = {p, errorHistory};
    if (state.lastPublicationAt && clock <= Date.parse(state.lastPublicationAt)) continue;
    const rows = await observation(config, p, errorHistory, clock, settings);
    state = evaluate(state, rows, clock, thresholds); state.lastPublicationAt = h.checkedAt;
  }
  if (!latest) throw new Error("No recent coherent publication available");
  current = await observation(config, latest.p, latest.errorHistory, now, settings);
} catch (error) {sourceError = error; current = unknown();}
state = evaluate(state, current, now, thresholds);
await save(state);
// Stale data must not create or resolve issues. Existing issue/comment views still refresh independently.
const currentAvailable = Object.values(current).some((r) => r.probe.value !== "unknown" || r.server.value !== "unknown");
let reconciliationError = null;
try {if (enabled) await reconcile(state, {github, save, config, enabled});}
catch (error) {if (error.incidentFenceLost) throw error; reconciliationError = error;}
if (notify) await publishMetrics(state, current, now, settings.serverSiteSlugs, {save,
  deliver: (rows) => deliverMetrics(rows, deliveryOptions, settings.serverSiteSlugs)});
if (sourceError) throw new Error(notify ? "Incident source unavailable; active notification series retained/refreshed" : "Incident source unavailable; no live notifications enabled");
if (reconciliationError) throw reconciliationError;
console.log(JSON.stringify({mode: enabled ? "enabled" : "dry-run", notifications: notify ? "grafana-metrics" : "disabled", currentAvailable,
  episodes: Object.entries(state.services).filter(([,s]) => s.episode).map(([service, s]) => ({service, causes: s.episode.causes, issue: s.episode.issue, recovered: !!s.episode.recoveredAt}))}));
