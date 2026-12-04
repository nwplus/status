const STATUS_SITES = Object.freeze([
  { slug: "hackathon-website", name: "nwHacks website", url: "https://nwhacks.io", job: "nwplus-nwhacks-website" },
  { slug: "hacker-portal", name: "Hacker portal", url: "https://portal.nwplus.io", job: "nwplus-portal" },
]);

const UPTIME_WINDOWS = Object.freeze([
  { key: "day", range: "24h", field: "uptimeDay", timeField: "timeDay" },
  { key: "week", range: "7d", field: "uptimeWeek", timeField: "timeWeek" },
  { key: "month", range: "30d", field: "uptimeMonth", timeField: "timeMonth" },
  { key: "year", range: "365d", field: "uptimeYear", timeField: "timeYear" },
]);

const DEFAULT_MAX_SAMPLE_AGE_SECONDS = 15 * 60;
const PUBLISH_WINDOW_MS = 5 * 60 * 1000;

function required(env, name) {
  const value = env[name];
  if (!value) throw new Error(`Missing ${name}`);
  return value;
}

function escapePrometheusRegex(value) {
  return value.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
}

function jobSelector(sites = STATUS_SITES) {
  return sites.map((site) => escapePrometheusRegex(site.job)).join("|");
}

export function buildQueries(sites = STATUS_SITES) {
  const selector = jobSelector(sites);
  const success = `max by (job, instance) (probe_success{job=~"${selector}"})`;
  const duration = `max by (job, instance) (probe_duration_seconds{job=~"${selector}"}) * 1000`;
  const windows = Object.fromEntries(UPTIME_WINDOWS.map(({ key, range }) => [key, {
    uptime: `avg_over_time(max by (job, instance) (probe_success{job=~"${selector}"})[${range}:]) * 100`,
    duration: `avg_over_time(max by (job, instance) (probe_duration_seconds{job=~"${selector}"})[${range}:]) * 1000`,
  }]));
  return { success, duration, windows };
}

function queryEndpoint(base) {
  const url = new URL(base);
  const suffix = "/api/v1/query";
  if (!url.pathname.endsWith(suffix)) url.pathname = `${url.pathname.replace(/\/$/, "")}${suffix}`;
  return url;
}

function basicAuth(username, password) {
  return `Basic ${btoa(`${username}:${password}`)}`;
}

export function parseVectorResponse(payload) {
  if (payload?.status !== "success" || !Array.isArray(payload.data?.result)) {
    throw new Error("Grafana returned an invalid Prometheus response");
  }
  return payload.data.result.map((item) => {
    const [timestamp, value] = item.value || [];
    const parsedTimestamp = Number(timestamp) * 1000;
    const parsedValue = Number(value);
    if (!Number.isFinite(parsedTimestamp) || !Number.isFinite(parsedValue)) {
      throw new Error("Grafana returned a non-numeric Prometheus sample");
    }
    return { metric: item.metric || {}, timestamp: parsedTimestamp, value: parsedValue };
  });
}

async function queryPrometheus(env, query, fetchImpl) {
  const url = queryEndpoint(required(env, "GRAFANA_QUERY_URL"));
  url.searchParams.set("query", query);
  const response = await fetchImpl(url, {
    headers: {
      Accept: "application/json",
      Authorization: basicAuth(required(env, "GRAFANA_METRICS_USER"), required(env, "GRAFANA_METRICS_TOKEN")),
    },
  });
  if (!response.ok) throw new Error(`Grafana Prometheus query failed with HTTP ${response.status}`);
  return parseVectorResponse(await response.json());
}

async function collectMetrics(env, fetchImpl) {
  const queries = buildQueries();
  const requests = [
    queryPrometheus(env, queries.success, fetchImpl),
    queryPrometheus(env, queries.duration, fetchImpl),
  ];
  for (const { key } of UPTIME_WINDOWS) {
    requests.push(queryPrometheus(env, queries.windows[key].uptime, fetchImpl));
    requests.push(queryPrometheus(env, queries.windows[key].duration, fetchImpl));
  }
  const [success, duration, ...windowResults] = await Promise.all(requests);
  const windows = Object.fromEntries(UPTIME_WINDOWS.map(({ key }, index) => [key, {
    uptime: windowResults[index * 2],
    duration: windowResults[index * 2 + 1],
  }]));
  return { success, duration, windows };
}

function samplesForJob(samples, job) {
  return samples.filter((sample) => sample.metric.job === job);
}

function latestSample(samples, job, now, maxAgeMs) {
  const matches = samplesForJob(samples, job).sort((a, b) => b.timestamp - a.timestamp);
  const sample = matches[0];
  if (!sample) throw new Error(`Grafana returned no sample for ${job}`);
  const age = now - sample.timestamp;
  if (age < 0 || age > maxAgeMs) throw new Error(`Grafana sample for ${job} is stale`);
  return sample;
}

function aggregateSample(samples, job, now, maxAgeMs, reducer) {
  const matches = samplesForJob(samples, job);
  if (!matches.length) throw new Error(`Grafana returned no sample for ${job}`);
  for (const sample of matches) {
    const age = now - sample.timestamp;
    if (age < 0 || age > maxAgeMs) throw new Error(`Grafana sample for ${job} is stale (age ${age}ms)`);
  }
  return matches.reduce((current, sample) => reducer(current, sample));
}

function maxSample(current, sample) {
  return current.value >= sample.value ? current : sample;
}

function formatPercent(value) {
  if (!Number.isFinite(value) || value < 0 || value > 100) throw new Error("Grafana returned an invalid uptime percentage");
  return `${value.toFixed(2)}%`;
}

function roundedMilliseconds(value) {
  if (!Number.isFinite(value) || value < 0) throw new Error("Grafana returned an invalid duration");
  return Math.round(value);
}

export function buildPublication({ summary, responseHistory, metrics, now, maxSampleAgeMs = DEFAULT_MAX_SAMPLE_AGE_SECONDS * 1000 }) {
  if (!Array.isArray(summary)) throw new Error("The status summary is not an array");
  const nextSummary = STATUS_SITES.map((site) => {
    const previous = summary.find((entry) => entry.slug === site.slug);
    if (!previous || previous.url !== site.url) throw new Error(`Status summary is missing ${site.slug}`);
    const success = aggregateSample(metrics.success, site.job, now, maxSampleAgeMs, maxSample);
    const duration = latestSample(metrics.duration, site.job, now, maxSampleAgeMs);
    const status = success.value >= 0.5 ? "up" : "down";
    const next = {
      ...previous,
      name: previous.name || site.name,
      status,
      code: status === "up" ? 200 : 0,
      responseTime: roundedMilliseconds(duration.value),
      lastUpdated: new Date(now).toISOString(),
    };
    for (const { key, field, timeField } of UPTIME_WINDOWS) {
      const uptime = aggregateSample(metrics.windows[key].uptime, site.job, now, maxSampleAgeMs, maxSample);
      const windowDuration = aggregateSample(metrics.windows[key].duration, site.job, now, maxSampleAgeMs, maxSample);
      next[field] = formatPercent(uptime.value);
      next[timeField] = roundedMilliseconds(windowDuration.value);
    }
    next.uptime = next.uptimeYear;
    next.time = next.timeYear;
    return next;
  });

  const nextResponseHistory = {};
  for (const site of STATUS_SITES) {
    const previousValues = Array.isArray(responseHistory?.[site.slug])
      ? responseHistory[site.slug].filter((value) => Number.isFinite(value)).slice(-27)
      : [];
    const current = nextSummary.find((entry) => entry.slug === site.slug).responseTime;
    nextResponseHistory[site.slug] = [...previousValues, current];
  }
  return { summary: nextSummary, responseHistory: nextResponseHistory };
}

function updateYamlFields(source, fields) {
  const lines = source.replace(/\r\n/g, "\n").trimEnd().split("\n");
  const seen = new Set();
  const updated = lines.map((line) => {
    const match = line.match(/^([A-Za-z][A-Za-z0-9]*):\s*/);
    if (!match || !(match[1] in fields)) return line;
    seen.add(match[1]);
    return `${match[1]}: ${fields[match[1]]}`;
  });
  for (const [key, value] of Object.entries(fields)) if (!seen.has(key)) updated.push(`${key}: ${value}`);
  return `${updated.join("\n")}\n`;
}

export function updateHistoryDocument(source, site, now) {
  return updateYamlFields(source, {
    url: site.url,
    status: site.status,
    code: site.code,
    responseTime: site.responseTime,
    lastUpdated: new Date(now).toISOString(),
  });
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function jsonText(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function validateRepository(repository) {
  if (!/^[^/]+\/[^/]+$/.test(repository)) throw new Error("GITHUB_REPOSITORY must be owner/repository");
  return repository;
}

function bytesToBase64(bytes) {
  let output = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    output += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(output);
}

function base64UrlBytes(bytes) {
  return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlJson(value) {
  return base64UrlBytes(new TextEncoder().encode(JSON.stringify(value)));
}

function pemBytes(pem) {
  const body = pem.replace(/-----BEGIN [^-]+-----|-----END [^-]+-----|\s/g, "");
  const binary = atob(body);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function derLength(length) {
  if (length < 128) return Uint8Array.of(length);
  const bytes = [];
  for (let value = length; value; value = Math.floor(value / 256)) bytes.unshift(value & 255);
  return Uint8Array.of(0x80 | bytes.length, ...bytes);
}

function der(tag, content) {
  return Uint8Array.of(tag, ...derLength(content.length), ...content);
}

function concatBytes(...parts) {
  const output = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) { output.set(part, offset); offset += part.length; }
  return output;
}

function pkcs1ToPkcs8(pkcs1) {
  const rsaAlgorithm = Uint8Array.of(0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00);
  return der(0x30, concatBytes(Uint8Array.of(0x02, 0x01, 0x00), rsaAlgorithm, der(0x04, pkcs1)));
}

async function githubAppJwt(appId, privateKey, now = Date.now()) {
  const keyBytes = pemBytes(privateKey);
  const pkcs8 = privateKey.includes("BEGIN RSA PRIVATE KEY") ? pkcs1ToPkcs8(keyBytes) : keyBytes;
  const key = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const issuedAt = Math.floor(now / 1000) - 60;
  const header = base64UrlJson({ alg: "RS256", typ: "JWT" });
  const payload = base64UrlJson({ iat: issuedAt, exp: issuedAt + 540, iss: String(appId) });
  const input = new TextEncoder().encode(`${header}.${payload}`);
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, input);
  return `${header}.${payload}.${base64UrlBytes(new Uint8Array(signature))}`;
}

async function githubRequest(env, token, path, options = {}, fetchImpl = fetch) {
  const response = await fetchImpl(`${env.GITHUB_API_URL || "https://api.github.com"}${path}`, {
    ...options,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "User-Agent": "nwplus-status-publisher",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(options.headers || {}),
    },
  });
  if (!response.ok) throw new Error(`GitHub API ${options.method || "GET"} ${path} failed with HTTP ${response.status}`);
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

async function installationToken(env, fetchImpl) {
  const jwt = await githubAppJwt(required(env, "GITHUB_APP_ID"), required(env, "GITHUB_APP_PRIVATE_KEY"));
  const installation = required(env, "GITHUB_INSTALLATION_ID");
  const result = await githubRequest(env, jwt, `/app/installations/${encodeURIComponent(installation)}/access_tokens`, { method: "POST" }, fetchImpl);
  if (!result?.token) throw new Error("GitHub App did not return an installation token");
  return result.token;
}

async function readGithubFile(env, token, repository, branch, path, fetchImpl, allowMissing = false) {
  const encodedPath = path.split("/").map(encodeURIComponent).join("/");
  try {
    const result = await githubRequest(env, token, `/repos/${repository}/contents/${encodedPath}?ref=${encodeURIComponent(branch)}`, {}, fetchImpl);
    if (result?.type !== "file" || typeof result.content !== "string") throw new Error(`GitHub path is not a file: ${path}`);
    return new TextDecoder().decode(Uint8Array.from(atob(result.content.replace(/\s/g, "")), (character) => character.charCodeAt(0)));
  } catch (error) {
    if (allowMissing && String(error.message).includes("HTTP 404")) return null;
    throw error;
  }
}

async function commitFiles(env, token, repository, branch, parentSha, files, fetchImpl) {
  const commit = await githubRequest(env, token, `/repos/${repository}/git/commits/${parentSha}`, {}, fetchImpl);
  const tree = [];
  for (const [path, content] of Object.entries(files)) {
    const blob = await githubRequest(env, token, `/repos/${repository}/git/blobs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content, encoding: "utf-8" }),
    }, fetchImpl);
    tree.push({ path, mode: "100644", type: "blob", sha: blob.sha });
  }
  const nextTree = await githubRequest(env, token, `/repos/${repository}/git/trees`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ base_tree: commit.tree.sha, tree }),
  }, fetchImpl);
  const nextCommit = await githubRequest(env, token, `/repos/${repository}/git/commits`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message: "chore: publish Grafana monitor results", parents: [parentSha], tree: nextTree.sha }),
  }, fetchImpl);
  await githubRequest(env, token, `/repos/${repository}/git/refs/heads/${encodeURIComponent(branch)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sha: nextCommit.sha, force: false }),
  }, fetchImpl);
  return nextCommit.sha;
}

export async function publishStatus(env, scheduledTime = Date.now(), fetchImpl = fetch) {
  const repository = validateRepository(required(env, "GITHUB_REPOSITORY"));
  const branch = env.GITHUB_BRANCH || "main";
  const token = await installationToken(env, fetchImpl);
  const ref = await githubRequest(env, token, `/repos/${repository}/git/ref/heads/${encodeURIComponent(branch)}`, {}, fetchImpl);
  const parentSha = ref?.object?.sha;
  if (!parentSha) throw new Error("GitHub branch ref did not return a commit SHA");
  const files = await Promise.all([
    readGithubFile(env, token, repository, parentSha, "history/summary.json", fetchImpl),
    readGithubFile(env, token, repository, parentSha, "history/monitoring.json", fetchImpl, true),
    readGithubFile(env, token, repository, parentSha, "history/response-times.json", fetchImpl, true),
    ...STATUS_SITES.map((site) => readGithubFile(env, token, repository, parentSha, `history/${site.slug}.yml`, fetchImpl)),
  ]);
  const [summaryText, monitoringText, responseHistoryText, ...historyTexts] = files;
  const previousMonitoring = monitoringText ? JSON.parse(monitoringText) : null;
  const windowKey = Math.floor(Number(scheduledTime) / PUBLISH_WINDOW_MS);
  if (previousMonitoring?.publisherWindowKey === windowKey) return { published: false, reason: "duplicate-window" };

  const metrics = await collectMetrics(env, fetchImpl);
  const now = Date.now();
  const previousSummary = JSON.parse(summaryText);
  const previousResponseHistory = responseHistoryText ? JSON.parse(responseHistoryText) : {};
  const publication = buildPublication({
    summary: previousSummary,
    responseHistory: previousResponseHistory,
    metrics,
    now,
    maxSampleAgeMs: Number(env.MAX_SAMPLE_AGE_SECONDS || DEFAULT_MAX_SAMPLE_AGE_SECONDS) * 1000,
  });
  const nextSummaryText = jsonText(publication.summary);
  const monitoringRecord = {
    checkedAt: new Date(now).toISOString(),
    summarySha256: await sha256Hex(nextSummaryText),
    publisher: "grafana-cloud-synthetic-monitoring",
    publisherWindowKey: windowKey,
    sites: publication.summary.map((site) => ({ slug: site.slug, url: site.url, status: site.status, checkedAt: site.lastUpdated })),
  };
  const nextFiles = {
    "history/summary.json": nextSummaryText,
    "history/monitoring.json": jsonText(monitoringRecord),
    "history/response-times.json": jsonText(publication.responseHistory),
  };
  for (const [index, site] of STATUS_SITES.entries()) {
    nextFiles[`history/${site.slug}.yml`] = updateHistoryDocument(historyTexts[index], publication.summary.find((entry) => entry.slug === site.slug), now);
  }
  const sha = await commitFiles(env, token, repository, branch, parentSha, nextFiles, fetchImpl);
  return { published: true, commitSha: sha, checkedAt: monitoringRecord.checkedAt };
}

export default {
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(publishStatus(env, controller.scheduledTime));
  },
};


