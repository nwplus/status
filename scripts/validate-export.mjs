import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

const dir = ".build/status-page/__sapper__/export";
const html = await readFile(join(dir, "index.html"), "utf8");
assert.match(html, /nwPlus service status/);
assert.doesNotMatch(html, /Error response|File not found/);
await readFile(join(dir, "404.html"));
await readFile(join(dir, "theme-toggle.css"));
const config = JSON.parse(await readFile(".upptimerc.yml", "utf8"));
const statusHistory = JSON.parse(await readFile(join(dir, "status-history.json"), "utf8"));
assert.deepEqual(Object.keys(statusHistory).sort(), config.sites.map((site) => site.slug).sort());
assert.ok(config.sites.every((site) => Array.isArray(statusHistory[site.slug])));
assert.ok(Object.values(statusHistory).flat().every((check) => check && ["up", "degraded", "down", "unknown"].includes(check.status) && Number.isFinite(Date.parse(check.checkedAt))));
const responseHistory = JSON.parse(await readFile(join(dir, "response-times.json"), "utf8"));
assert.deepEqual(Object.keys(responseHistory).sort(), config.sites.map((site) => site.slug).sort());
assert.ok(config.sites.every((site) => Array.isArray(responseHistory[site.slug])));
assert.ok(Object.values(responseHistory).flat().every((value) => Number.isFinite(value) && value >= 0));
const monitoringRecord = JSON.parse(await readFile("history/monitoring.json", "utf8"));
const exportedManifest = JSON.parse(await readFile(join(dir, "monitoring.json"), "utf8"));
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const validHash = (value) => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const trustedPublisher = ["grafana-cloud-status-publisher/v1", "upptime-legacy-fallback/v1"].includes(monitoringRecord.publisher);
if (trustedPublisher && monitoringRecord.publisherVersion === 1 && Number.isInteger(monitoringRecord.publisherWindowKey) &&
    validHash(monitoringRecord.summarySha256) && validHash(monitoringRecord.responseHistorySha256) && validHash(monitoringRecord.availabilityHistorySha256)) {
  const summaryText = await readFile("history/summary.json", "utf8");
  assert.equal(sha256(summaryText), monitoringRecord.summarySha256);
  assert.equal(sha256(JSON.stringify(responseHistory)), monitoringRecord.responseHistorySha256);
  assert.equal(sha256(JSON.stringify(statusHistory)), monitoringRecord.availabilityHistorySha256);
  assert.deepEqual(exportedManifest, {
    publisher: monitoringRecord.publisher,
    publisherVersion: monitoringRecord.publisherVersion,
    publisherWindowKey: monitoringRecord.publisherWindowKey,
    summarySha256: monitoringRecord.summarySha256,
    responseHistorySha256: monitoringRecord.responseHistorySha256,
    availabilityHistorySha256: monitoringRecord.availabilityHistorySha256,
    ...(monitoringRecord.errorHistorySha256 === undefined ? {} : {errorHistorySha256: monitoringRecord.errorHistorySha256}),
    ...(monitoringRecord.errorHistoryCollectionState === undefined ? {} : {errorHistoryCollectionState: monitoringRecord.errorHistoryCollectionState}),
  });
} else {
  assert.deepEqual(exportedManifest, {});
}
if (config["status-website"].cname) {
  assert.equal((await readFile(join(dir, "CNAME"), "utf8")).trim(), config["status-website"].cname);
}
let bundles = 0;
async function inspect(path) {
  for (const entry of await readdir(path, { withFileTypes: true })) {
    const file = join(path, entry.name);
    if (entry.isDirectory()) await inspect(file);
    else if (entry.name.endsWith(".js")) {
      const source = await readFile(file, "utf8");
      assert.doesNotMatch(source, /localStorage\.(?:getItem|setItem)\(["']personal-access-token["']/);
      assert.doesNotMatch(source, /\/nwplus\/status\/master\//);
      bundles++;
    }
  }
}
await inspect(dir);
assert.ok(bundles > 0);
assert.match(html, /theme-toggle/);
console.log(`Validated Upptime HTML, fallback and ${bundles} browser bundles.`);

const snapshot = JSON.parse(await readFile(join(dir, "status-snapshot.json"), "utf8"));
const heartbeat = JSON.parse(await readFile("history/monitoring.json", "utf8"));
assert.equal(snapshot.summaryText, await readFile("history/summary.json", "utf8"));
assert.equal(snapshot.availabilityHistoryText, await readFile(join(dir, "status-history.json"), "utf8"));
assert.equal(snapshot.responseHistoryText, await readFile(join(dir, "response-times.json"), "utf8"));
assert.deepEqual(snapshot.datedResponseTimes, JSON.parse(await readFile(join(dir, "dated-response-times.json"), "utf8")));
assert.equal(snapshot.manifest.datedResponseTimesSha256, sha256(JSON.stringify(snapshot.datedResponseTimes)));
assert.equal(JSON.stringify(snapshot.datedResponseTimes), await readFile(join(dir, "dated-response-times.json"), "utf8"));
assert.deepEqual(snapshot.heartbeat, { ...exportedManifest, checkedAt: heartbeat.checkedAt, sites: heartbeat.sites });
assert.deepEqual(snapshot.manifest, { ...exportedManifest, datedResponseTimesSha256: sha256(JSON.stringify(snapshot.datedResponseTimes)), datedAvailabilitySha256: sha256(JSON.stringify(snapshot.datedAvailability)) });
assert.equal(JSON.stringify(snapshot.datedAvailability), await readFile(join(dir, "dated-availability.json"), "utf8"));
assert.equal(snapshot.manifest.datedAvailabilitySha256, sha256(JSON.stringify(snapshot.datedAvailability)));
// Real publication history, not only fabricated browser fixtures, must survive the export.
const summaryRevisions = execFileSync("git", ["log", "--since=" + new Date(Date.parse(heartbeat.checkedAt) - 365 * 86400000).toISOString(), "--format=%H", "--", "history/summary.json"], {encoding: "utf8", maxBuffer: 16 * 1024 * 1024}).trim().split(/\s+/).filter(Boolean);
function* sourceRecords(path, revisions) {
  for (let start = 0; start < revisions.length; start += 64) {
    const specs = revisions.slice(start, start + 64).map((revision) => revision + ":" + path);
    const buffer = execFileSync("git", ["cat-file", "--batch"], {input: specs.join("\n") + "\n", maxBuffer: 8 * 1024 * 1024});
    let offset = 0;
    for (const spec of specs) {
      const end = buffer.indexOf(10, offset);
      const header = buffer.subarray(offset, end).toString("utf8").split(" ");
      assert.equal(header[1], "blob", spec);
      const length = Number(header[2]);
      assert.ok(Number.isSafeInteger(length) && length >= 0 && end + length + 1 < buffer.length);
      yield JSON.parse(buffer.subarray(end + 1, end + length + 1).toString("utf8"));
      offset = end + length + 2;
    }
  }
}
const expectedLatency = new Map(config.sites.map(({slug}) => [slug, new Map()]));
const expectedChecks = new Map(config.sites.map(({slug}) => [slug, new Map()]));
const historyEnd = Date.parse(heartbeat.checkedAt);
const eligible = (time) => Number.isFinite(time) && time <= historyEnd && time >= historyEnd - 365 * 86400000;
for (const rows of sourceRecords("history/summary.json", summaryRevisions)) {
  if (!Array.isArray(rows)) continue;
  for (const row of rows) {
    const site = config.sites.find(({slug}) => slug === row?.slug);
    const time = Date.parse(row?.lastUpdated);
    if (site && row.url === site.url && eligible(time) && Number.isFinite(row.responseTime) && row.responseTime >= 0 && !expectedLatency.get(site.slug).has(time)) expectedLatency.get(site.slug).set(time, row.responseTime);
  }
}
const monitorRevisions = execFileSync("git", ["log", "--since=" + new Date(historyEnd - 365 * 86400000).toISOString(), "--format=%H", "--", "history/monitoring.json"], {encoding: "utf8", maxBuffer: 16 * 1024 * 1024}).trim().split(/\s+/).filter(Boolean);
for (const record of sourceRecords("history/monitoring.json", monitorRevisions)) {
  for (const {slug} of config.sites) {
    const points = record?.availabilityHistory?.[slug];
    if (!Array.isArray(points)) continue;
    for (const point of points) {
      const time = Date.parse(point?.checkedAt);
      if (eligible(time) && ["up", "down", "degraded", "unknown"].includes(point?.status) && !expectedChecks.get(slug).has(time)) expectedChecks.get(slug).set(time, point.status);
    }
  }
}
for (const {slug} of config.sites) {
  const actualLatency = snapshot.datedResponseTimes[slug].map((point) => [Date.parse(point.checkedAt), point.ms]);
  const actualChecks = snapshot.datedAvailability[slug].map((point) => [Date.parse(point.checkedAt), point.status]);
  assert.deepEqual(actualLatency, [...expectedLatency.get(slug)].sort(([a], [b]) => a - b), "Latency history differs from recorded publications: " + slug);
  assert.deepEqual(actualChecks, [...expectedChecks.get(slug)].sort(([a], [b]) => a - b), "Availability history differs from recorded publications: " + slug);
}
console.log("Validated complete available history within the 365-day export window.");
const { isSummaryFresh, loadStatus } = await import("./monitor-data.mjs");
const publishedAt = Date.parse(heartbeat.checkedAt);
assert.ok(await isSummaryFresh(config, snapshot.summaryText, snapshot.heartbeat, snapshot, publishedAt));
assert.equal(await isSummaryFresh(config, snapshot.summaryText, snapshot.heartbeat, snapshot, publishedAt + 20 * 60_000), false);
console.log("Validated exported status snapshot and stale cutoff.");

// A bad optional chart must not turn valid service-status checks into an outage.
const originalFetch = globalThis.fetch;
try {
  const changed = structuredClone(snapshot);
  const rows = JSON.parse(changed.summaryText);
  Object.assign(rows[0], { uptimeDay: "101%", uptimeWeek: "bad", timeDay: -5, timeWeek: "12" });
  changed.summaryText = JSON.stringify(rows);
  changed.manifest.summarySha256 = changed.heartbeat.summarySha256 = sha256(changed.summaryText);
  changed.manifest.datedResponseTimesSha256 = "0".repeat(64);
  globalThis.fetch = async () => Response.json(changed);
  const result = await loadStatus(config);
  const first = result.sites.find(({slug}) => slug === rows[0].slug);
  assert.equal(first.uptimeDay, "unknown");
  assert.equal(first.uptimeWeek, "unknown");
  assert.equal(first.timeDay, null);
  assert.equal(first.timeWeek, null);
  assert.deepEqual(result.chartData.latency[rows[0].slug], []);
  assert.ok(result.chartData.availability[rows[0].slug].length > 0);
  changed.manifest.datedAvailabilitySha256 = "0".repeat(64);
  const invalidAvailability = await loadStatus(config);
  assert.deepEqual(invalidAvailability.chartData.availability[rows[0].slug], []);
} finally {
  globalThis.fetch = originalFetch;
}
console.log("Validated malformed metrics and rejected an invalid latency checksum.");

const exportedErrors = JSON.parse(await readFile(join(dir, "error-history.json"), "utf8"));
assert.deepEqual(exportedErrors, snapshot.errorHistory);
const {readErrorHistory} = await import("./error-data.mjs");
const errorResult = await readErrorHistory(snapshot.errorHistory, snapshot.heartbeat, snapshot.manifest, config.sites.map((s) => s.slug), publishedAt);
assert.ok(["ready", "not-configured", "unavailable", "stale", "malformed", "invalid-config", "invalid-history", "out-of-order"].includes(errorResult.state));
if (exportedErrors !== null) {
  assert.ok(errorResult.history);
  assert.equal(snapshot.heartbeat.errorHistorySha256, sha256(JSON.stringify(exportedErrors)));
}
console.log("Validated independently bounded optional error-history export.");
