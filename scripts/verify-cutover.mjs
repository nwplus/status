import { readFile } from "node:fs/promises";
import { isIP } from "node:net";
import { pathToFileURL } from "node:url";

const API_ORIGIN = "https://api.github.com";
const RAW_ORIGIN = "https://raw.githubusercontent.com";
const ALLOWED_PUBLIC_HOSTS = new Set(["status.nwplus.io", "nwplus.github.io"]);
const PUBLISHER = "grafana-cloud-status-publisher/v1";
const MAX_PUBLICATION_AGE_MS = 30 * 60 * 1000;
const MAX_PUBLICATION_GAP_MS = 20 * 60 * 1000;

function repositoryParts(repository) {
  const match = /^([^/]+)\/([^/]+)$/.exec(repository);
  if (!match) throw new Error("GITHUB_REPOSITORY must be owner/repository");
  return match;
}

async function requestText(url, fetchImpl, { useGithubAuth = true } = {}) {
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  const response = await fetchImpl(url, {
    redirect: "error",
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "nwplus-status-cutover-check",
      ...(useGithubAuth && token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
  if (!response.ok) throw new Error(`Cutover verification request failed with HTTP ${response.status}: ${url}`);
  return response.text();
}

async function requestJson(url, fetchImpl, options = {}) {
  return JSON.parse(await requestText(url, fetchImpl, options));
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function configuredSites(path = ".upptimerc.yml") {
  const config = JSON.parse(await readFile(path, "utf8"));
  if (!Array.isArray(config.sites) || config.sites.length === 0 || !Array.isArray(config.monitoring?.sites) ||
      config.monitoring.sites.length !== config.sites.length) throw new Error("Status config has no complete monitoring topology");
  const topology = new Map();
  for (const entry of config.monitoring.sites) {
    if (!entry || typeof entry.slug !== "string" || typeof entry.job !== "string" || !entry.job ||
        !Array.isArray(entry.probes) || entry.probes.length === 0 || entry.probes.some((probe) => typeof probe !== "string" || !probe) ||
        new Set(entry.probes).size !== entry.probes.length || topology.has(entry.slug)) throw new Error("Status config has invalid monitoring topology");
    topology.set(entry.slug, { job: entry.job, probes: [...entry.probes].sort() });
  }
  if (topology.size !== config.sites.length || config.sites.some((site) => !topology.has(site.slug))) throw new Error("Status config has incomplete monitoring topology");
  return config.sites.map(({ slug, url }) => ({ slug, url, ...topology.get(slug) }));
}

function publicSiteBase(config) {
  const statusWebsite = config["status-website"] || {};
  const prefix = String(statusWebsite.baseUrl || "").replace(/\/+$/, "");
  const candidate = statusWebsite.cname
    ? `https://${statusWebsite.cname}${prefix}`
    : `https://${config.owner}.github.io/${config.repo}${prefix}`;
  return validatePublicSiteBase(candidate);
}

function validatePublicSiteBase(candidate) {
  let url;
  try { url = new URL(candidate); } catch { throw new Error("Cutover public artifact host must be an allowlisted public HTTPS host"); }
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.search || url.hash ||
      isIP(url.hostname) || !ALLOWED_PUBLIC_HOSTS.has(url.hostname.toLowerCase())) {
    throw new Error("Cutover public artifact host must be an allowlisted public HTTPS host");
  }
  return url.toString().replace(/\/$/, "");
}

function sameProbeSet(actual, expected) {
  return Array.isArray(actual) && actual.length === expected.length && [...actual].sort().every((probe, index) => probe === expected[index]);
}

function validHash(value) {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

async function validateMonitoring(record, summary, summarySha256, responseHistory, expectedSites, now) {
  if (record?.publisher !== PUBLISHER || record.publisherVersion !== 1 ||
      !Number.isInteger(record.publisherWindowKey) || !Number.isFinite(Date.parse(record.checkedAt || "")) ||
      !validHash(record.summarySha256) || record.summarySha256 !== summarySha256 ||
      !validHash(record.responseHistorySha256) || !validHash(record.availabilityHistorySha256) ||
      !Array.isArray(summary) || summary.length !== expectedSites.length || !Array.isArray(record.sites) ||
      record.sites.length !== expectedSites.length || !responseHistory || typeof responseHistory !== "object" ||
      Array.isArray(responseHistory) || !record.availabilityHistory || typeof record.availabilityHistory !== "object" ||
      Array.isArray(record.availabilityHistory) ||
      record.responseHistorySha256 !== await sha256Hex(JSON.stringify(responseHistory)) ||
      record.availabilityHistorySha256 !== await sha256Hex(JSON.stringify(record.availabilityHistory))) return false;
  const recordTime = Date.parse(record.checkedAt);
  const summaryBySlug = new Map(summary.map((site) => [site?.slug, site]));
  const recordBySlug = new Map(record.sites.map((site) => [site?.slug, site]));
  const availabilityBySlug = new Map(Object.entries(record.availabilityHistory));
  if (summaryBySlug.size !== expectedSites.length || recordBySlug.size !== expectedSites.length ||
      Object.keys(responseHistory).length !== expectedSites.length || availabilityBySlug.size !== expectedSites.length ||
      expectedSites.some((expected) => !Object.hasOwn(responseHistory, expected.slug) || !availabilityBySlug.has(expected.slug))) return false;
  return expectedSites.every((expected) => {
    const entry = summaryBySlug.get(expected.slug);
    const check = recordBySlug.get(expected.slug);
    const values = responseHistory[expected.slug];
    const availability = availabilityBySlug.get(expected.slug);
    if (!entry || entry.url !== expected.url || !["up", "down", "degraded"].includes(entry.status) ||
        !check || check.url !== expected.url || check.status !== entry.status || check.job !== expected.job ||
        !sameProbeSet(check.probes, expected.probes) || !Array.isArray(values) || values.length === 0 ||
        values.some((value) => !Number.isFinite(value) || value < 0) || !Array.isArray(availability) || availability.length === 0 ||
        availability.some((point) => !point || !["up", "down", "degraded", "unknown"].includes(point.status) ||
          !Number.isFinite(Date.parse(point.checkedAt || "")) || Date.parse(point.checkedAt) > recordTime)) return false;
    const checkTime = Date.parse(check.checkedAt || "");
    return Number.isFinite(checkTime) && checkTime <= recordTime && recordTime <= now &&
      now - recordTime < 20 * 60 * 1000 && checkTime <= now && now - checkTime < 20 * 60 * 1000;
  });
}

export async function verifyCutover({
  repository = process.env.GITHUB_REPOSITORY || "nwplus/status",
  branch = process.env.GITHUB_BRANCH || "main",
  now = Date.now(),
  fetchImpl = fetch,
  sites = null,
  publicBase = null,
} = {}) {
  repositoryParts(repository);
  const config = JSON.parse(await readFile(".upptimerc.yml", "utf8"));
  const expectedSites = sites || await configuredSites();
  const commitsUrl = new URL(`${API_ORIGIN}/repos/${repository}/commits`);
  commitsUrl.searchParams.set("path", "history/monitoring.json");
  commitsUrl.searchParams.set("sha", branch);
  commitsUrl.searchParams.set("per_page", "20");
  const commits = await requestJson(commitsUrl, fetchImpl);
  if (!Array.isArray(commits)) throw new Error("Cutover verification received an invalid commit list");

  const candidates = [];
  for (const commit of commits) {
    const sha = commit?.sha;
    if (typeof sha !== "string") continue;
    const detail = await requestJson(`${API_ORIGIN}/repos/${repository}/commits/${sha}`, fetchImpl);
    const changed = new Set((detail.files || []).map((file) => file.filename));
    if (!changed.has("history/monitoring.json") || !changed.has("history/response-times.json")) continue;
    const summaryText = await requestText(`${RAW_ORIGIN}/${repository}/${sha}/history/summary.json`, fetchImpl, { useGithubAuth: false });
    let summary;
    try { summary = JSON.parse(summaryText); } catch { continue; }
    const monitoring = await requestJson(`${RAW_ORIGIN}/${repository}/${sha}/history/monitoring.json`, fetchImpl, { useGithubAuth: false });
    const responseHistory = await requestJson(`${RAW_ORIGIN}/${repository}/${sha}/history/response-times.json`, fetchImpl, { useGithubAuth: false });
    if (!await validateMonitoring(monitoring, summary, await sha256Hex(summaryText), responseHistory, expectedSites, now)) continue;
    candidates.push({
      sha,
      checkedAt: Date.parse(monitoring.checkedAt),
      windowKey: monitoring.publisherWindowKey,
      commitAt: Date.parse(commit.commit?.committer?.date || commit.commit?.author?.date || ""),
      publisher: monitoring.publisher,
      publisherVersion: monitoring.publisherVersion,
      summarySha256: monitoring.summarySha256,
      responseHistorySha256: monitoring.responseHistorySha256,
      availabilityHistorySha256: monitoring.availabilityHistorySha256,
    });
  }

  candidates.sort((left, right) => right.checkedAt - left.checkedAt);
  const [latest, previous] = candidates;
  if (!latest || !previous || latest.windowKey === previous.windowKey ||
      latest.checkedAt > now + 5 * 60 * 1000 || now - latest.checkedAt > MAX_PUBLICATION_AGE_MS ||
      latest.checkedAt <= previous.checkedAt || latest.checkedAt - previous.checkedAt > MAX_PUBLICATION_GAP_MS) {
    throw new Error("Cutover requires two recent Grafana Worker publications in different windows");
  }

  const runsUrl = new URL(`${API_ORIGIN}/repos/${repository}/actions/workflows/locked-site.yml/runs`);
  runsUrl.searchParams.set("branch", branch);
  runsUrl.searchParams.set("status", "success");
  runsUrl.searchParams.set("per_page", "50");
  const runs = await requestJson(runsUrl, fetchImpl);
  const successfulRuns = new Set((runs.workflow_runs || []).filter((run) => run.conclusion === "success").map((run) => run.head_sha));
  if (!successfulRuns.has(latest.sha) || !successfulRuns.has(previous.sha)) {
    throw new Error("Cutover requires successful locked Pages builds for both Worker publications");
  }

  const deployedBase = validatePublicSiteBase(publicBase || publicSiteBase(config));
  let deployedManifest;
  let deployedResponseHistory;
  let deployedAvailabilityHistory;
  try {
    const [manifestText, responseHistoryText, availabilityHistoryText] = await Promise.all([
      requestText(`${deployedBase}/monitoring.json`, fetchImpl, { useGithubAuth: false }),
      requestText(`${deployedBase}/response-times.json`, fetchImpl, { useGithubAuth: false }),
      requestText(`${deployedBase}/status-history.json`, fetchImpl, { useGithubAuth: false }),
    ]);
    deployedManifest = JSON.parse(manifestText);
    deployedResponseHistory = JSON.parse(responseHistoryText);
    deployedAvailabilityHistory = JSON.parse(availabilityHistoryText);
    if (await sha256Hex(responseHistoryText) !== latest.responseHistorySha256 ||
        await sha256Hex(availabilityHistoryText) !== latest.availabilityHistorySha256 ||
        deployedManifest?.publisher !== latest.publisher ||
        deployedManifest?.publisherVersion !== latest.publisherVersion ||
        deployedManifest?.publisherWindowKey !== latest.windowKey ||
        deployedManifest?.summarySha256 !== latest.summarySha256 ||
        deployedManifest?.responseHistorySha256 !== latest.responseHistorySha256 ||
        deployedManifest?.availabilityHistorySha256 !== latest.availabilityHistorySha256 ||
        !deployedResponseHistory || typeof deployedResponseHistory !== "object" || Array.isArray(deployedResponseHistory) ||
        !deployedAvailabilityHistory || typeof deployedAvailabilityHistory !== "object" || Array.isArray(deployedAvailabilityHistory) ||
        expectedSites.some((site) => !Array.isArray(deployedResponseHistory[site.slug]) || !Array.isArray(deployedAvailabilityHistory[site.slug]))) {
      throw new Error("deployed artifact content does not match the latest Worker publication");
    }
  } catch (error) {
    throw new Error(`Cutover requires a matching deployed Pages artifact: ${error.message}`);
  }

  console.log(`Cutover evidence verified: Worker publications ${previous.sha.slice(0, 7)} and ${latest.sha.slice(0, 7)} with matching Pages builds.`);
  return { latest, previous };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await verifyCutover();
}
