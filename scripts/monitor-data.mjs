import { readErrorHistory } from "./error-data.mjs";
export const MONITOR_PUBLISHER = "grafana-cloud-status-publisher/v1";
const LEGACY_MONITOR_PUBLISHER = "upptime-legacy-fallback/v1";
const TRUSTED_MONITOR_PUBLISHERS = new Set([MONITOR_PUBLISHER, LEGACY_MONITOR_PUBLISHER]);
const MAX_STATUS_AGE_MS = 20 * 60 * 1000;

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function topology(config) {
  const entries = config.monitoring?.sites;
  if (!Array.isArray(entries) || entries.length !== config.sites.length) return null;
  const bySlug = new Map();
  for (const entry of entries) {
    if (!entry || typeof entry.slug !== "string" || !entry.slug || typeof entry.job !== "string" || !entry.job ||
        !Array.isArray(entry.probes) || entry.probes.length === 0 ||
        entry.probes.some((probe) => typeof probe !== "string" || !probe) ||
        new Set(entry.probes).size !== entry.probes.length || bySlug.has(entry.slug)) return null;
    bySlug.set(entry.slug, { job: entry.job, probes: [...entry.probes].sort() });
  }
  if (bySlug.size !== config.sites.length || config.sites.some((site) => !bySlug.has(site.slug))) return null;
  return bySlug;
}

function sameProbeSet(actual, expected) {
  return Array.isArray(actual) && actual.length === expected.length &&
    actual.every((probe) => typeof probe === "string") &&
    [...actual].sort().every((probe, index) => probe === expected[index]);
}

function validHash(value) {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

function parseHistory(text, sites, kind) {
  let parsed;
  try { parsed = JSON.parse(text); } catch { return null; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const keys = Object.keys(parsed);
  if (keys.length !== sites.length || sites.some((site) => !Object.hasOwn(parsed, site.slug))) return null;
  for (const site of sites) {
    const values = parsed[site.slug];
    if (!Array.isArray(values) || values.length === 0) return null;
    if (kind === "response" && values.some((value) => !Number.isFinite(value) || value < 0)) return null;
    if (kind === "availability" && values.some((value) => !value || !["up", "down", "degraded", "unknown"].includes(value.status) ||
      !Number.isFinite(Date.parse(value.checkedAt || "")))) return null;
  }
  return parsed;
}

function publicSiteBase(config) {
  const statusWebsite = config["status-website"] || {};
  const prefix = String(statusWebsite.baseUrl || "").replace(/\/$/, "");
  return statusWebsite.cname
    ? `https://${statusWebsite.cname}${prefix}`
    : `https://${config.owner}.github.io/${config.repo}${prefix}`;
}

export async function isSummaryFresh(config, summaryText, heartbeat, staticArtifacts = {}, now = Date.now()) {
  if (!TRUSTED_MONITOR_PUBLISHERS.has(heartbeat?.publisher) || heartbeat.publisherVersion !== 1 || !Number.isInteger(heartbeat.publisherWindowKey)) return false;
  const expectedTopology = topology(config);
  if (!expectedTopology) return false;
  const heartbeatTime = Date.parse(heartbeat?.checkedAt || "");
  const age = now - heartbeatTime;
  if (!Number.isFinite(heartbeatTime) || !Number.isFinite(age) || age < 0 || age >= MAX_STATUS_AGE_MS) return false;
  const summaryHash = await sha256Hex(summaryText);
  if (!validHash(heartbeat.summarySha256) || heartbeat.summarySha256 !== summaryHash ||
      !validHash(heartbeat.responseHistorySha256) || !validHash(heartbeat.availabilityHistorySha256)) return false;

  const manifest = staticArtifacts.manifest;
  if (!manifest || manifest.publisher !== heartbeat.publisher || manifest.publisherVersion !== 1 ||
      manifest.publisherWindowKey !== heartbeat.publisherWindowKey ||
      manifest.summarySha256 !== heartbeat.summarySha256 ||
      manifest.responseHistorySha256 !== heartbeat.responseHistorySha256 ||
      manifest.availabilityHistorySha256 !== heartbeat.availabilityHistorySha256) return false;

  const responseHistoryText = staticArtifacts.responseHistoryText;
  const availabilityHistoryText = staticArtifacts.availabilityHistoryText;
  if (typeof responseHistoryText !== "string" || typeof availabilityHistoryText !== "string") return false;
  const responseHistory = parseHistory(responseHistoryText, config.sites, "response");
  const availabilityHistory = parseHistory(availabilityHistoryText, config.sites, "availability");
  if (!responseHistory || !availabilityHistory ||
      config.sites.some((site) => availabilityHistory[site.slug].some((point) => Date.parse(point.checkedAt) > heartbeatTime)) ||
      await sha256Hex(JSON.stringify(responseHistory)) !== heartbeat.responseHistorySha256 ||
      await sha256Hex(JSON.stringify(availabilityHistory)) !== heartbeat.availabilityHistorySha256) return false;

  let summary;
  try { summary = JSON.parse(summaryText); } catch { return false; }
  if (!Array.isArray(summary) || summary.length !== config.sites.length || !Array.isArray(heartbeat.sites) || heartbeat.sites.length !== config.sites.length) return false;
  const summaryBySlug = new Map(summary.map((entry) => [entry?.slug, entry]));
  const checksBySlug = new Map(heartbeat.sites.map((entry) => [entry?.slug, entry]));
  if (summaryBySlug.size !== config.sites.length || checksBySlug.size !== config.sites.length) return false;
  return config.sites.every((site) => {
    const entry = summaryBySlug.get(site.slug);
    const check = checksBySlug.get(site.slug);
    const expected = expectedTopology.get(site.slug);
    if (!entry || !check || !expected || entry.url !== site.url || check.url !== site.url || check.status !== entry.status ||
        check.job !== expected.job || !sameProbeSet(check.probes, expected.probes) ||
        !["up", "down", "degraded"].includes(entry.status)) return false;
    const checkTime = Date.parse(check.checkedAt || "");
    const checkAge = now - checkTime;
    return Number.isFinite(checkTime) && checkTime <= heartbeatTime && checkAge >= 0 && checkAge < MAX_STATUS_AGE_MS;
  });
}

async function readSnapshot(response) {
  const limit = 16 * 1024 * 1024;
  if (Number(response.headers.get("content-length")) > limit) throw new Error("Status snapshot exceeds byte limit");
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", {fatal: true});
  let text = "", size = 0, timer;
  const deadline = new Promise((_, reject) => {timer = setTimeout(() => {reader.cancel().catch(() => {}); reject(new Error("Status snapshot timed out"));}, 10000);});
  try {
    while (true) {
      const {done, value} = await Promise.race([reader.read(), deadline]);
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new Error("Status snapshot exceeds byte limit");
      text += decoder.decode(value, {stream: true});
    }
    return JSON.parse(text + decoder.decode());
  } finally {clearTimeout(timer); reader.cancel().catch(() => {});}
}

export async function loadStatus(config) {
  let errors = {state: "loading", history: null};
  let sites = [];
  let fresh = false;
  let chartData = { availability: {}, latency: {} };
  try {
    const response = await fetch(`${publicSiteBase(config)}/status-snapshot.json`, { cache: "no-store" });
    if (!response.ok) throw new Error("Status snapshot unavailable");
    const { summaryText, heartbeat, manifest, availabilityHistoryText, responseHistoryText, datedResponseTimes, datedAvailability, errorHistory } = await readSnapshot(response);
    const parsed = JSON.parse(summaryText);
    if (!Array.isArray(parsed)) throw new Error("Invalid status summary");
    const checkedAt = Date.parse(heartbeat?.checkedAt);
    const artifacts = { manifest, availabilityHistoryText, responseHistoryText };
    if (!await isSummaryFresh(config, summaryText, heartbeat, artifacts, checkedAt)) throw new Error("Invalid status publication");
    sites = parsed.map((row) => {
      const result = { ...row };
      for (const suffix of ["", "Day", "Week", "Month", "Year"]) {
        const uptime = row["uptime" + suffix];
        const time = row["time" + suffix];
        result["uptime" + suffix] = typeof uptime === "string" && /^\d+(?:\.\d+)?%$/.test(uptime) && Number(uptime.slice(0, -1)) <= 100 ? uptime : "unknown";
        result["time" + suffix] = Number.isFinite(time) && time >= 0 ? time : null;
      }
      return result;
    });
    const availability = JSON.parse(availabilityHistoryText);
    const points = (rows, valid) => Array.isArray(rows) ? rows.filter((point) => Number.isFinite(Date.parse(point?.checkedAt)) && valid(point)) : [];
    const verifiedLatency = validHash(manifest.datedResponseTimesSha256) && datedResponseTimes &&
      await sha256Hex(JSON.stringify(datedResponseTimes)) === manifest.datedResponseTimesSha256 ? datedResponseTimes : null;
    const verifiedAvailability = manifest.datedAvailabilitySha256 === undefined ? availability :
      validHash(manifest.datedAvailabilitySha256) && datedAvailability &&
      await sha256Hex(JSON.stringify(datedAvailability)) === manifest.datedAvailabilitySha256 ? datedAvailability : null;
    chartData = {
      availability: Object.fromEntries(config.sites.map(({slug}) => [slug, points(verifiedAvailability?.[slug], (p) => ["up", "down", "degraded", "unknown"].includes(p.status))])),
      latency: Object.fromEntries(config.sites.map(({slug}) => [slug, points(verifiedLatency?.[slug], (p) => Number.isFinite(p.ms) && p.ms >= 0)])),
    };
    fresh = await isSummaryFresh(config, summaryText, heartbeat, { manifest, availabilityHistoryText, responseHistoryText });
    try { errors = await readErrorHistory(errorHistory, heartbeat, manifest, config.sites.map((s) => s.slug)); }
    catch { errors = {state: "invalid-history", history: null}; }
  } catch { errors = {state: "unavailable", history: null}; /* Never mark unavailable or invalid data current. */ }
  return {
    sites: config.sites.map((site) => sites.find((row) => row?.slug === site.slug) || { ...site, status: "unknown", code: 0 }),
    fresh,
    errors,
    chartData: {...chartData, errors},
    available: sites.length > 0,
  };
}
