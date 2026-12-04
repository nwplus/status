import assert from "node:assert/strict";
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
