import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

const PUBLISHER = "upptime-legacy-fallback/v1";
const PUBLISHER_VERSION = 1;
const MAX_HISTORY_POINTS = 28;
const started = Date.parse(process.env.MONITOR_STARTED_AT);
assert.ok(Number.isFinite(started), "MONITOR_STARTED_AT must be the current run's start time");

const config = JSON.parse(await readFile(".upptimerc.yml", "utf8"));
const raw = await readFile("history/summary.json", "utf8");
const summary = JSON.parse(raw);
assert.equal(summary.length, config.sites.length);

const topology = new Map();
for (const entry of config.monitoring?.sites || []) {
  assert.ok(entry && typeof entry.slug === "string" && typeof entry.job === "string" && entry.job);
  assert.ok(Array.isArray(entry.probes) && entry.probes.length > 0 && entry.probes.every((probe) => typeof probe === "string" && probe));
  assert.equal(new Set(entry.probes).size, entry.probes.length);
  topology.set(entry.slug, { job: entry.job, probes: [...entry.probes].sort() });
}
assert.equal(topology.size, config.sites.length);

const sites = [];
const responseTimes = new Map();
for (const site of config.sites) {
  assert.match(site.slug, /^[a-z0-9-]+$/);
  const history = await readFile(`history/${site.slug}.yml`, "utf8");
  const fields = Object.fromEntries(history.split(/\r?\n/).filter((line) => line.includes(": ")).map((line) => {
    const at = line.indexOf(": "); return [line.slice(0, at), line.slice(at + 2)];
  }));
  assert.equal(fields.url, site.url);
  const checked = Date.parse(fields.lastUpdated);
  assert.ok(checked >= started && checked <= Date.now(), `Missing current-run result for ${site.slug}`);
  assert.ok(["up", "down", "degraded"].includes(fields.status));
  const entries = summary.filter((entry) => entry.slug === site.slug);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].url, site.url);
  assert.equal(entries[0].status, fields.status);
  const configured = topology.get(site.slug);
  assert.ok(configured, `Missing monitoring topology for ${site.slug}`);
  const responseTime = Number(fields.responseTime);
  assert.ok(Number.isFinite(responseTime) && responseTime >= 0, `Missing current response time for ${site.slug}`);
  responseTimes.set(site.slug, responseTime);
  sites.push({ slug: site.slug, url: site.url, job: configured.job, probes: configured.probes, status: fields.status, checkedAt: fields.lastUpdated });
}

async function readJsonIfPresent(path, fallback) {
  try { return JSON.parse(await readFile(path, "utf8")); } catch (error) {
    if (error.code === "ENOENT") return fallback;
    throw error;
  }
}

const previousResponseHistory = await readJsonIfPresent("history/response-times.json", {});
const orderedSites = [...sites].sort((left, right) => left.slug.localeCompare(right.slug));
const responseHistory = Object.fromEntries(orderedSites.map((site) => {
  const previous = Array.isArray(previousResponseHistory?.[site.slug])
    ? previousResponseHistory[site.slug].filter((value) => Number.isFinite(value)).slice(-(MAX_HISTORY_POINTS - 1))
    : [];
  return [site.slug, [...previous, responseTimes.get(site.slug)]];
}));

const previousMonitoring = await readJsonIfPresent("history/monitoring.json", {});
const availabilityHistory = Object.fromEntries(orderedSites.map((site) => {
  const previous = Array.isArray(previousMonitoring?.availabilityHistory?.[site.slug])
    ? previousMonitoring.availabilityHistory[site.slug].filter((point) => point && ["up", "down", "degraded", "unknown"].includes(point.status) && Number.isFinite(Date.parse(point.checkedAt || ""))).slice(-(MAX_HISTORY_POINTS - 1))
    : [];
  return [site.slug, [...previous, { status: site.status, checkedAt: site.checkedAt }]];
}));

const responseHistoryText = JSON.stringify(responseHistory);
const availabilityHistoryText = JSON.stringify(availabilityHistory);
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const checkedAt = new Date().toISOString();
await writeFile("history/response-times.json", responseHistoryText + "\n");
await writeFile("history/monitoring.json", JSON.stringify({
  checkedAt,
  summarySha256: sha256(raw),
  responseHistorySha256: sha256(responseHistoryText),
  availabilityHistorySha256: sha256(availabilityHistoryText),
  publisher: PUBLISHER,
  publisherVersion: PUBLISHER_VERSION,
  publisherWindowKey: Math.floor(Date.parse(checkedAt) / (5 * 60 * 1000)),
  availabilityHistory,
  sites,
}, null, 2) + "\n");
console.log(`Validated current-run results for all ${sites.length} public targets.`);
