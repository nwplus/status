import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const API_ORIGIN = "https://api.github.com";
const RAW_ORIGIN = "https://raw.githubusercontent.com";
const PUBLISHER = "grafana-cloud-status-publisher/v1";
const MAX_PUBLICATION_AGE_MS = 30 * 60 * 1000;
const MAX_PUBLICATION_GAP_MS = 20 * 60 * 1000;

function repositoryParts(repository) {
  const match = /^([^/]+)\/([^/]+)$/.exec(repository);
  if (!match) throw new Error("GITHUB_REPOSITORY must be owner/repository");
  return match;
}

async function requestText(url, fetchImpl) {
  const response = await fetchImpl(url, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "nwplus-status-cutover-check" },
  });
  if (!response.ok) throw new Error(`Cutover verification request failed with HTTP ${response.status}: ${url}`);
  return response.text();
}

async function requestJson(url, fetchImpl) {
  return JSON.parse(await requestText(url, fetchImpl));
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function configuredSites(path = ".upptimerc.yml") {
  const config = JSON.parse(await readFile(path, "utf8"));
  if (!Array.isArray(config.sites) || config.sites.length === 0) throw new Error("Status config has no sites");
  return config.sites.map(({ slug, url }) => ({ slug, url }));
}

function validateMonitoring(record, summary, summarySha256, responseHistory, expectedSites, now) {
  if (record?.publisher !== PUBLISHER || record.publisherVersion !== 1 ||
      !Number.isInteger(record.publisherWindowKey) || !Number.isFinite(Date.parse(record.checkedAt || "")) ||
      !/^[0-9a-f]{64}$/.test(record.summarySha256 || "") || record.summarySha256 !== summarySha256 ||
      !Array.isArray(summary) || summary.length !== expectedSites.length || !Array.isArray(record.sites) ||
      record.sites.length !== expectedSites.length || !responseHistory || typeof responseHistory !== "object" ||
      Array.isArray(responseHistory)) return false;
  const summaryBySlug = new Map(summary.map((site) => [site?.slug, site]));
  const recordBySlug = new Map(record.sites.map((site) => [site?.slug, site]));
  if (summaryBySlug.size !== expectedSites.length || recordBySlug.size !== expectedSites.length ||
      Object.keys(responseHistory).length !== expectedSites.length) return false;
  return expectedSites.every((expected) => {
    const entry = summaryBySlug.get(expected.slug);
    const check = recordBySlug.get(expected.slug);
    const values = responseHistory[expected.slug];
    if (!entry || entry.url !== expected.url || !["up", "down", "degraded"].includes(entry.status) ||
        !check || check.url !== expected.url || check.status !== entry.status || typeof check.job !== "string" ||
        !Array.isArray(check.probes) || check.probes.length === 0 || !Array.isArray(values) || values.length === 0 ||
        values.some((value) => !Number.isFinite(value))) return false;
    const recordTime = Date.parse(record.checkedAt);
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
} = {}) {
  repositoryParts(repository);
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
    const summaryText = await requestText(`${RAW_ORIGIN}/${repository}/${sha}/history/summary.json`, fetchImpl);
    let summary;
    try { summary = JSON.parse(summaryText); } catch { continue; }
    const monitoring = await requestJson(`${RAW_ORIGIN}/${repository}/${sha}/history/monitoring.json`, fetchImpl);
    const responseHistory = await requestJson(`${RAW_ORIGIN}/${repository}/${sha}/history/response-times.json`, fetchImpl);
    if (!validateMonitoring(monitoring, summary, await sha256Hex(summaryText), responseHistory, expectedSites, now)) continue;
    candidates.push({
      sha,
      checkedAt: Date.parse(monitoring.checkedAt),
      windowKey: monitoring.publisherWindowKey,
      commitAt: Date.parse(commit.commit?.committer?.date || commit.commit?.author?.date || ""),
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

  console.log(`Cutover evidence verified: Worker publications ${previous.sha.slice(0, 7)} and ${latest.sha.slice(0, 7)} with matching Pages builds.`);
  return { latest, previous };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await verifyCutover();
}
