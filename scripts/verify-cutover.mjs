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

async function requestJson(url, fetchImpl) {
  const response = await fetchImpl(url, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "nwplus-status-cutover-check" },
  });
  if (!response.ok) throw new Error(`Cutover verification request failed with HTTP ${response.status}: ${url}`);
  return response.json();
}

function validateMonitoring(record) {
  if (record?.publisher !== PUBLISHER || record.publisherVersion !== 1 ||
      !Number.isInteger(record.publisherWindowKey) || !Number.isFinite(Date.parse(record.checkedAt || "")) ||
      !Array.isArray(record.sites) || record.sites.length === 0) return false;
  return record.sites.every((site) => typeof site?.slug === "string" && typeof site?.url === "string" &&
    ["up", "down", "degraded", "unknown"].includes(site.status));
}

function validateResponseHistory(history) {
  return history && typeof history === "object" && !Array.isArray(history) &&
    Object.values(history).every((values) => Array.isArray(values) && values.length > 0 && values.every((value) => Number.isFinite(value)));
}

export async function verifyCutover({
  repository = process.env.GITHUB_REPOSITORY || "nwplus/status",
  branch = process.env.GITHUB_BRANCH || "main",
  now = Date.now(),
  fetchImpl = fetch,
} = {}) {
  repositoryParts(repository);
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
    const monitoring = await requestJson(`${RAW_ORIGIN}/${repository}/${sha}/history/monitoring.json`, fetchImpl);
    const responseHistory = await requestJson(`${RAW_ORIGIN}/${repository}/${sha}/history/response-times.json`, fetchImpl);
    if (!validateMonitoring(monitoring) || !validateResponseHistory(responseHistory)) continue;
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

if (process.argv[1] && new URL(`file://${process.argv[1].replaceAll("\\", "/")}`).href === import.meta.url) {
  await verifyCutover();
}
