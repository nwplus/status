import { grafanaIncidentRule } from "./incident-grafana-rule.mjs";
const METRIC = "nwplus_status_server_incident_active";
const ORIGINS = new Set(["https://nwplus.grafana.net", "https://grafana.nwplus.io"]);
const uid = (v) => typeof v === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(v);
const integer = (v) => Number.isSafeInteger(v) && v >= 0;
const sameSet = (a, b) => Array.isArray(a) && a.length === b.length && [...a].sort().join() === [...b].sort().join();
export function ruleContractMatches(actual, expected) {
  if (!actual || !Array.isArray(actual.data) || actual.data.length !== 2) return false;
  const a = actual.data.find((q) => q.refId === "A"), b = actual.data.find((q) => q.refId === "B"), n = actual.notification_settings;
  return actual.title === expected.title && actual.isPaused === true && actual.ruleGroup === expected.ruleGroup && actual.uid === expected.uid && actual.orgID === expected.orgID && actual.folderUID === expected.folderUID &&
    actual.condition === "B" && actual.for === "0s" && actual.noDataState === "KeepLast" && actual.execErrState === "KeepLast" &&
    a?.datasourceUid === expected.data[0].datasourceUid && a.model?.expr === expected.data[0].model.expr && a.model.instant === true && a.model.range === false &&
    b?.datasourceUid === "__expr__" && b.model?.type === "math" && b.model.expression === "$A > 0" &&
    n?.receiver === "nwplus-slack" && sameSet(n.group_by, expected.notification_settings.group_by) &&
    ["group_wait", "group_interval", "repeat_interval"].every((k) => n[k] === expected.notification_settings[k]) &&
    sameSet(Object.keys(actual.labels || {}), Object.keys(expected.labels)) && Object.entries(expected.labels).every(([key, value]) => actual.labels?.[key] === value) &&
    sameSet(Object.keys(actual.annotations || {}), Object.keys(expected.annotations)) && Object.entries(expected.annotations).every(([key, value]) => actual.annotations?.[key] === value);
}
function projectProvider(org, datasource, folder, receivers, rules, requested) {
  const orgID = Number.isSafeInteger(org?.id) && org.id > 0 && org.id === requested.orgID ? org.id : null;
  const validDatasource = datasource?.uid === requested.datasourceUid && datasource.type === "prometheus" &&
    (datasource.orgId === undefined || datasource.orgId === orgID);
  const validFolder = folder?.uid === requested.folderUid;
  const completeReceivers = Array.isArray(receivers) && receivers.length <= 200 && receivers.every((r) => r && typeof r === "object" && !Array.isArray(r) && typeof r.name === "string" && typeof r.type === "string");
  const matching = completeReceivers ? receivers.filter((r) => r?.name === "nwplus-slack") : null;
  const receiver = matching?.length === 1 ? matching[0] : null;
  const destination = receiver?.settings?.recipient;
  const destinationKnown = typeof destination === "string" && /^(#)?team-dev-alerts$/.test(destination);
  const expected = orgID && validDatasource && validFolder ? grafanaIncidentRule({folderUid: requested.folderUid, datasourceUid: requested.datasourceUid, orgID}) : null;
  const completeRules = Array.isArray(rules) && rules.length <= 200 && rules.every((r) => r && typeof r.uid === "string" && Array.isArray(r.data) && r.data.every((q) => q && q.model && typeof q.model === "object" && !Array.isArray(q.model)));
  const existing = completeRules ? rules.filter((r) => r.uid === "nwplus-server-incidents") : [];
  const otherReferences = completeRules ? rules.filter((r) => r.uid !== "nwplus-server-incidents" && r.data.some((q) => [q.model.expr, q.model.expression].some((s) => typeof s === "string" && s.includes(METRIC)))).length : null;
  return {
    orgID, folderUid: validFolder ? requested.folderUid : null, datasourceUid: validDatasource ? requested.datasourceUid : null,
    receiver: {count: matching?.length ?? null, slack: receiver ? receiver.type === "slack" : null,
      destinationVerified: typeof destination !== "string" ? null : destinationKnown ? true : /^C[A-Z0-9]+$/.test(destination) ? null : false,
      resolvedMessages: typeof receiver?.disableResolveMessage === "boolean" ? !receiver.disableResolveMessage : null},
    rules: {enumerationComplete: completeRules, otherDirectMetricReferences: otherReferences,
      existing: !completeRules ? "unknown" : existing.length === 0 ? "absent" : existing.length !== 1 ? "ambiguous" : existing[0].isPaused === false ? "active" : existing[0].isPaused !== true ? "unknown" : expected && ruleContractMatches(existing[0], expected) ? "paused-match" : "paused-drift"},
  };
}
export async function collectGrafanaReadiness({origin, token, orgID, folderUid, datasourceUid, fetchImpl = fetch, now = () => Date.now(), monotonic = () => performance.now(), timeoutMs = 20000}) {
  if (!ORIGINS.has(origin)) throw new Error("Grafana origin must be an approved exact HTTPS origin");
  if (token != null && typeof token !== "string") throw new Error("Invalid existing read credential");
  if (!Number.isSafeInteger(orgID) || orgID < 1) throw new Error("Verified Grafana organization ID required");
  if (!uid(folderUid) || !uid(datasourceUid)) throw new Error("Verified non-secret folder and datasource UIDs required");
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 20000) throw new Error("Invalid read-only preflight deadline");
  const started = monotonic(), readStates = {}, values = {}, paths = {
    org: "/api/org", datasource: "/api/datasources/uid/" + encodeURIComponent(datasourceUid), folder: "/api/folders/" + encodeURIComponent(folderUid),
    receivers: "/api/v1/provisioning/contact-points", rules: "/api/v1/provisioning/alert-rules",
  };
  let requests = 0;
  for (const [key, path] of Object.entries(paths)) {
    if (!token) {readStates[key] = {state: "credential-unavailable"}; continue;}
    if (key !== "org" && (readStates.org?.state !== "read" || values.org?.id !== orgID)) {readStates[key] = {state: "scope-unverified"}; continue;}
    const remaining = timeoutMs - (monotonic() - started);
    if (remaining <= 0) {readStates[key] = {state: "deadline-exceeded"}; continue;}
    const controller = new AbortController(); let timer;
    const deadline = new Promise((_, reject) => {timer = setTimeout(() => {controller.abort(); reject(new Error("deadline"));}, Math.min(5000, remaining));});
    try {
      requests++;
      const r = await Promise.race([fetchImpl(origin + path, {method: "GET", redirect: "error", signal: controller.signal,
        headers: {Authorization: "Bearer " + token, Accept: "application/json"}}), deadline]);
      if (!r.ok) {readStates[key] = {state: "http-unavailable", status: r.status}; r.body?.cancel().catch(() => {}); controller.abort(); continue;}
      if (Number(r.headers.get("content-length")) > 524288) {r.body?.cancel().catch(() => {}); throw new Error("bound");}
      const reader = r.body.getReader(), chunks = []; let size = 0;
      try {
        while (true) {
          const part = await Promise.race([reader.read(), deadline]); if (part.done) break;
          size += part.value.byteLength; if (size > 524288 || monotonic() - started > timeoutMs) throw new Error("bound");
          chunks.push(part.value);
        }
        const bytes = new Uint8Array(size); let offset = 0;
        for (const chunk of chunks) {bytes.set(chunk, offset); offset += chunk.byteLength;}
        values[key] = JSON.parse(new TextDecoder("utf-8", {fatal: true}).decode(bytes));
        readStates[key] = {state: "read"};
      } finally {reader.cancel().catch(() => {});}
    } catch {const expired = controller.signal.aborted; controller.abort(); readStates[key] = {state: expired ? "deadline-exceeded" : "invalid-or-unavailable"};}
    finally {clearTimeout(timer);}
  }
  return {version: 1, observedAt: new Date(now()).toISOString(), mode: "read-only", requests, readStates,
    ...projectProvider(values.org, values.datasource, values.folder, values.receivers, values.rules, {folderUid, datasourceUid, orgID})};
}
export function readinessReport(snapshot, settings, {now = Date.now(), mode = "offline"} = {}) {
  if (!snapshot || snapshot.version !== 1 || !["offline", "read-only"].includes(mode)) throw new Error("Invalid sanitized readiness snapshot");
  const checks = [], add = (id, state) => checks.push({id, state});
  const age = now - Date.parse(snapshot.observedAt);
  const fresh = Number.isFinite(age) && age >= 0 && age <= 3600000;
  add("evidence-fresh", fresh ? "pass" : "unknown");
  add("checked-in-activation-held", settings?.enabled === false && settings.notifications?.enabled === false && Array.isArray(settings.serverSiteSlugs) && settings.serverSiteSlugs.length === 0 ? "pass" : "blocked");
  const ids = Number.isSafeInteger(snapshot.orgID) && snapshot.orgID > 0 && uid(snapshot.folderUid) && uid(snapshot.datasourceUid);
  add("grafana-identifiers", ids ? "pass" : "unknown");
  const r = snapshot.receiver || {};
  add("one-existing-slack-receiver", r.count === 1 && r.slack === true ? "pass" : r.count === null || r.count === undefined ? "unknown" : "blocked");
  add("destination-team-dev-alerts", r.destinationVerified === true ? "pass" : r.destinationVerified === false ? "blocked" : "unknown");
  add("resolved-messages-enabled", r.resolvedMessages === true ? "pass" : r.resolvedMessages === false ? "blocked" : "unknown");
  const rules = snapshot.rules || {};
  add("direct-rule-duplicates", rules.enumerationComplete === true && rules.otherDirectMetricReferences === 0 ? "pass" : integer(rules.otherDirectMetricReferences) && rules.otherDirectMetricReferences > 0 ? "blocked" : "unknown");
  const safeExisting = ["absent", "paused-match"].includes(rules.existing);
  add("existing-rule-safe-for-review", safeExisting ? "pass" : ["active", "ambiguous", "paused-drift"].includes(rules.existing) ? "blocked" : "unknown");
  const planReady = checks.every((c) => c.state === "pass");
  return {version: 1, evidenceMode: mode, observedAt: fresh ? snapshot.observedAt : null,
    requests: integer(snapshot.requests) && snapshot.requests <= 5 ? snapshot.requests : null,
    checks, codePlanReady: planReady, activationReady: false,
    pausedRule: planReady ? grafanaIncidentRule({folderUid: snapshot.folderUid, datasourceUid: snapshot.datasourceUid, orgID: snapshot.orgID}) : null,
    unverified: ["production-publisher-deployment-and-CPU-acceptance", "trusted-production-error-history-and-target-scope", "GitHub-job-permissions-labels-state-branch-and-live-flags", "metrics-write-scope-and-ingestion", "account-quota-headroom", "transitive-recording-rules-and-external-alert-routing", "live-firing-refresh-resolved-Slack-acceptance"],
    approvalsRequired: ["status-publication", "thresholds-service-scope-recovery-and-membership-trust", "existing-receiver-route-and-reminders", "paused-rule-provisioning-and-unpause", "scoped-secret-binding-and-automation-activation", "isolated-test-alert-content-and-destination"],
  };
}
