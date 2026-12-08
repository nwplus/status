import "./status-time.test.mjs";
import "./error-history.test.mjs";
import "./error-data.test.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isSummaryFresh } from "./monitor-data.mjs";

const now = Date.parse("2026-12-02T18:00:00Z");
const config = {
  sites: [{ slug: "site-a", url: "https://example.com" }, { slug: "site-b", url: "https://example.org" }],
  monitoring: {
    sites: [
      { slug: "site-a", job: "job-a", probes: ["montreal"] },
      { slug: "site-b", job: "job-b", probes: ["montreal"] },
    ],
  },
  owner: "nwplus",
  repo: "status",
  "status-website": { cname: "status.example.com" },
};
const raw = JSON.stringify(config.sites.map((site) => ({ ...site, status: "up" })));
const availabilityHistory = {
  "site-a": [{ status: "up", checkedAt: new Date(now).toISOString() }],
  "site-b": [{ status: "up", checkedAt: new Date(now).toISOString() }],
};
const responseHistory = { "site-a": [120], "site-b": [130] };
const hash = (value) => createHash("sha256").update(value).digest("hex");
const availabilityHistoryText = JSON.stringify(availabilityHistory);
const responseHistoryText = JSON.stringify(responseHistory);
const heartbeat = () => ({
  publisher: "grafana-cloud-status-publisher/v1",
  publisherVersion: 1,
  publisherWindowKey: 42,
  checkedAt: new Date(now).toISOString(),
  summarySha256: hash(raw),
  responseHistorySha256: hash(responseHistoryText),
  availabilityHistorySha256: hash(availabilityHistoryText),
  sites: config.sites.map((site) => ({
    ...site,
    ...config.monitoring.sites.find((entry) => entry.slug === site.slug),
    status: "up",
    checkedAt: new Date(now).toISOString(),
  })),
});
const artifacts = () => ({
  manifest: {
    publisher: "grafana-cloud-status-publisher/v1",
    publisherVersion: 1,
    publisherWindowKey: 42,
    summarySha256: hash(raw),
    responseHistorySha256: hash(responseHistoryText),
    availabilityHistorySha256: hash(availabilityHistoryText),
  },
  availabilityHistoryText,
  responseHistoryText,
});

test("freshness requires matching data, topology and static history for every target", async () => {
  assert.equal(await isSummaryFresh(config, raw, heartbeat(), artifacts(), now), true);
  const partial = heartbeat(); partial.sites.pop();
  assert.equal(await isSummaryFresh(config, raw, partial, artifacts(), now), false);
  const mismatched = heartbeat(); mismatched.sites[0].status = "down";
  assert.equal(await isSummaryFresh(config, raw, mismatched, artifacts(), now), false);
  const wrongJob = heartbeat(); wrongJob.sites[0].job = "other-job";
  assert.equal(await isSummaryFresh(config, raw, wrongJob, artifacts(), now), false);
  const wrongProbe = heartbeat(); wrongProbe.sites[0].probes = ["vancouver"];
  assert.equal(await isSummaryFresh(config, raw, wrongProbe, artifacts(), now), false);
});

test("stale, future and changed summaries fail closed", async () => {
  assert.equal(await isSummaryFresh(config, raw, heartbeat(), artifacts(), now + 21 * 60_000), false);
  assert.equal(await isSummaryFresh(config, raw, heartbeat(), artifacts(), now - 60_000), false);
  assert.equal(await isSummaryFresh(config, raw + " ", heartbeat(), artifacts(), now), false);
});

test("freshness rejects impossible check ordering and mismatched page history", async () => {
  const futureCheck = heartbeat();
  futureCheck.sites[0].checkedAt = new Date(now + 1_000).toISOString();
  assert.equal(await isSummaryFresh(config, raw, futureCheck, artifacts(), now), false);
  const staleGraphs = artifacts();
  staleGraphs.responseHistoryText = JSON.stringify({ "site-a": [999], "site-b": [130] });
  assert.equal(await isSummaryFresh(config, raw, heartbeat(), staleGraphs, now), false);
  const futureHistory = artifacts();
  const futureAvailability = { ...availabilityHistory, "site-a": [{ status: "up", checkedAt: new Date(now + 1_000).toISOString() }] };
  futureHistory.availabilityHistoryText = JSON.stringify(futureAvailability);
  futureHistory.manifest.availabilityHistorySha256 = hash(futureHistory.availabilityHistoryText);
  const futureHeartbeat = heartbeat();
  futureHeartbeat.availabilityHistorySha256 = futureHistory.manifest.availabilityHistorySha256;
  assert.equal(await isSummaryFresh(config, raw, futureHeartbeat, futureHistory, now), false);
  const wrongManifest = artifacts();
  wrongManifest.manifest.publisherWindowKey = 41;
  assert.equal(await isSummaryFresh(config, raw, heartbeat(), wrongManifest, now), false);
});

test("freshness accepts the validated rollback publisher and rejects unknown publishers", async () => {
  const legacy = heartbeat();
  legacy.publisher = "upptime-legacy-fallback/v1";
  const legacyArtifacts = artifacts();
  legacyArtifacts.manifest.publisher = legacy.publisher;
  assert.equal(await isSummaryFresh(config, raw, legacy, legacyArtifacts, now), true);
  const wrong = heartbeat();
  wrong.publisher = "github-actions";
  assert.equal(await isSummaryFresh(config, raw, wrong, artifacts(), now), false);
  const missingWindow = heartbeat();
  delete missingWindow.publisherWindowKey;
  assert.equal(await isSummaryFresh(config, raw, missingWindow, artifacts(), now), false);
});

test("validation rejects a successful action that left one target's old data", async () => {
  const dir = await mkdtemp(join(tmpdir(), "nwplus-monitor-test-"));
  await mkdir(join(dir, "history"));
  await writeFile(join(dir, ".upptimerc.yml"), JSON.stringify(config));
  await writeFile(join(dir, "history/summary.json"), raw);
  const start = new Date(Date.now() - 10_000).toISOString();
  for (const [index, site] of config.sites.entries()) {
    await writeFile(join(dir, `history/${site.slug}.yml`), `url: ${site.url}\nstatus: up\nresponseTime: 100\nlastUpdated: ${new Date(Date.now() - (index ? 3_600_000 : 1_000)).toISOString()}\n`);
  }
  const validator = fileURLToPath(new URL("./validate-monitor.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [validator], { cwd: dir, env: { ...process.env, MONITOR_STARTED_AT: start }, encoding: "utf8" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Missing current-run result/);
  await assert.rejects(readFile(join(dir, "history/monitoring.json")), { code: "ENOENT" });
});

test("legacy rollback validation emits the compatible hash-bound contract", async () => {
  const dir = await mkdtemp(join(tmpdir(), "nwplus-legacy-monitor-test-"));
  await mkdir(join(dir, "history"));
  await writeFile(join(dir, ".upptimerc.yml"), JSON.stringify(config));
  const checkedAt = new Date(Date.now() - 1_000).toISOString();
  const legacySummary = config.sites.map((site, index) => ({ ...site, status: "up", time: 120 + index }));
  await writeFile(join(dir, "history/summary.json"), JSON.stringify(legacySummary));
  for (const [index, site] of config.sites.entries()) {
    await writeFile(join(dir, `history/${site.slug}.yml`), `url: ${site.url}\nstatus: up\nresponseTime: ${1000 + index}\nlastUpdated: ${checkedAt}\n`);
  }
  const validator = fileURLToPath(new URL("./validate-monitor.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [validator], { cwd: dir, env: { ...process.env, MONITOR_STARTED_AT: new Date(Date.now() - 10_000).toISOString() }, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const record = JSON.parse(await readFile(join(dir, "history/monitoring.json"), "utf8"));
  const responseHistory = JSON.parse(await readFile(join(dir, "history/response-times.json"), "utf8"));
  assert.equal(record.publisher, "upptime-legacy-fallback/v1");
  assert.equal(record.sites[0].job, "job-a");
  assert.deepEqual(responseHistory, { "site-a": [1000], "site-b": [1001] });
  assert.equal(record.responseHistorySha256, createHash("sha256").update(JSON.stringify(responseHistory)).digest("hex"));
  assert.equal(record.availabilityHistorySha256, createHash("sha256").update(JSON.stringify(record.availabilityHistory)).digest("hex"));
});

test("legacy rollback canonicalizes history keys when status sites are reordered", async () => {
  const dir = await mkdtemp(join(tmpdir(), "nwplus-legacy-order-test-"));
  await mkdir(join(dir, "history"));
  const reversedConfig = {
    ...config,
    sites: [...config.sites].reverse(),
    monitoring: { ...config.monitoring, sites: [...config.monitoring.sites].reverse() },
  };
  await writeFile(join(dir, ".upptimerc.yml"), JSON.stringify(reversedConfig));
  const checkedAt = new Date(Date.now() - 1_000).toISOString();
  const legacySummary = reversedConfig.sites.map((site, index) => ({ ...site, status: "up", time: 120 + index }));
  await writeFile(join(dir, "history/summary.json"), JSON.stringify(legacySummary));
  for (const [index, site] of reversedConfig.sites.entries()) {
    await writeFile(join(dir, `history/${site.slug}.yml`), `url: ${site.url}\nstatus: up\nresponseTime: ${2000 + index}\nlastUpdated: ${checkedAt}\n`);
  }
  const validator = fileURLToPath(new URL("./validate-monitor.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [validator], { cwd: dir, env: { ...process.env, MONITOR_STARTED_AT: new Date(Date.now() - 10_000).toISOString() }, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const record = JSON.parse(await readFile(join(dir, "history/monitoring.json"), "utf8"));
  const responseHistory = JSON.parse(await readFile(join(dir, "history/response-times.json"), "utf8"));
  assert.deepEqual(Object.keys(responseHistory), ["site-a", "site-b"]);
  assert.deepEqual(responseHistory, { "site-a": [2001], "site-b": [2000] });
  assert.deepEqual(Object.keys(record.availabilityHistory), ["site-a", "site-b"]);
  assert.equal(record.responseHistorySha256, createHash("sha256").update(JSON.stringify(responseHistory)).digest("hex"));
});

test("legacy rollback rejects a missing current response time even with prior history", async () => {
  const dir = await mkdtemp(join(tmpdir(), "nwplus-legacy-stale-response-test-"));
  await mkdir(join(dir, "history"));
  await writeFile(join(dir, ".upptimerc.yml"), JSON.stringify(config));
  const checkedAt = new Date(Date.now() - 1_000).toISOString();
  await writeFile(join(dir, "history/summary.json"), JSON.stringify(config.sites.map((site) => ({ ...site, status: "up" }))));
  await writeFile(join(dir, "history/response-times.json"), JSON.stringify({ "site-a": [120], "site-b": [130] }));
  for (const site of config.sites) {
    await writeFile(join(dir, `history/${site.slug}.yml`), `url: ${site.url}\nstatus: up\nlastUpdated: ${checkedAt}\n`);
  }
  const validator = fileURLToPath(new URL("./validate-monitor.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [validator], { cwd: dir, env: { ...process.env, MONITOR_STARTED_AT: new Date(Date.now() - 10_000).toISOString() }, encoding: "utf8" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Missing current response time/);
});
