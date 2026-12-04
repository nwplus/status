import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { buildPublication, buildQueries, parseVectorResponse, publishStatus, updateHistoryDocument } from "./index.js";

const now = Date.parse("2026-12-03T23:00:00Z");
const sites = [
  { slug: "hackathon-website", url: "https://nwhacks.io", job: "nwplus-nwhacks-website" },
  { slug: "hacker-portal", url: "https://portal.nwplus.io", job: "nwplus-portal" },
];

function sample(job, value, timestamp = now) {
  return { metric: { job }, value, timestamp };
}

function metrics() {
  const success = sites.map((site) => sample(site.job, site.slug === "hackathon-website" ? 1 : 0));
  const duration = sites.map((site) => sample(site.job, site.slug === "hackathon-website" ? 412 : 580));
  const windows = Object.fromEntries(["day", "week", "month", "year"].map((key) => [key, {
    uptime: sites.map((site) => sample(site.job, site.slug === "hackathon-website" ? 100 : 97.25)),
    duration: sites.map((site) => sample(site.job, site.slug === "hackathon-website" ? 412 : 580)),
  }]));
  return { success, duration, windows };
}

test("Grafana queries target the configured synthetic jobs and windows", () => {
  const queries = buildQueries(sites);
  assert.match(queries.success, /probe_success/);
  assert.match(queries.success, /nwplus-nwhacks-website/);
  assert.match(queries.windows.day.uptime, /\[24h:\]/);
  assert.match(queries.windows.year.duration, /probe_duration_seconds/);
});

test("Prometheus vector samples are parsed and invalid responses fail closed", () => {
  assert.deepEqual(parseVectorResponse({ status: "success", data: { result: [{ metric: { job: "x" }, value: ["1", "0.5"] }] } }), [
    { metric: { job: "x" }, timestamp: 1000, value: 0.5 },
  ]);
  assert.throws(() => parseVectorResponse({ status: "error", data: {} }), /invalid Prometheus response/);
});

test("publication updates statuses, response times, uptime windows and graph points", () => {
  const summary = sites.map((site) => ({
    name: site.slug,
    slug: site.slug,
    url: site.url,
    status: "up",
    uptime: "100.00%",
    uptimeDay: "100.00%",
    uptimeWeek: "100.00%",
    uptimeMonth: "100.00%",
    uptimeYear: "100.00%",
    time: 100,
    timeDay: 100,
    timeWeek: 100,
    timeMonth: 100,
    timeYear: 100,
  }));
  const result = buildPublication({
    summary,
    responseHistory: { "hackathon-website": [300], "hacker-portal": [500] },
    metrics: metrics(),
    now,
  });
  assert.equal(result.summary[0].status, "up");
  assert.equal(result.summary[0].responseTime, 412);
  assert.equal(result.summary[1].status, "down");
  assert.equal(result.summary[1].uptimeDay, "97.25%");
  assert.deepEqual(result.responseHistory["hackathon-website"], [300, 412]);
  assert.deepEqual(result.responseHistory["hacker-portal"], [500, 580]);
});

test("history updates preserve unrelated Upptime fields", () => {
  const source = "url: https://nwhacks.io\nstatus: up\nresponseTime: 100\nstartTime: 2026-12-01T00:00:00.000Z\n";
  const updated = updateHistoryDocument(source, {
    url: "https://nwhacks.io",
    status: "down",
    code: 0,
    responseTime: 0,
  }, now);
  assert.match(updated, /status: down/);
  assert.match(updated, /code: 0/);
  assert.match(updated, /startTime: 2026-12-01T00:00:00.000Z/);
  assert.match(updated, /lastUpdated: 2026-12-03T23:00:00.000Z/);
});

test("stale Grafana samples cannot publish", () => {
  const stale = metrics();
  stale.success[0].timestamp = now - 16 * 60 * 1000;
  const summary = sites.map((site) => ({ slug: site.slug, url: site.url }));
  assert.throws(() => buildPublication({ summary, responseHistory: {}, metrics: stale, now }), /stale/);
});

test("publisher uses one GitHub commit and does not expose Grafana credentials", async () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" });
  const summary = sites.map((site) => ({ slug: site.slug, url: site.url, name: site.slug, status: "up" }));
  const files = {
    "history/summary.json": JSON.stringify(summary),
    "history/monitoring.json": JSON.stringify({ publisherWindowKey: -1 }),
    "history/response-times.json": JSON.stringify({ "hackathon-website": [300], "hacker-portal": [500] }),
    "history/hackathon-website.yml": "url: https://nwhacks.io\nstatus: up\n",
    "history/hacker-portal.yml": "url: https://portal.nwplus.io\nstatus: up\n",
  };
  const calls = [];
  const fakeFetch = async (input, options = {}) => {
    const url = new URL(input);
    const method = options.method || "GET";
    calls.push({ method, url: url.toString(), headers: options.headers || {}, body: options.body || "" });
    const json = (body, status = 200) => ({
      ok: status >= 200 && status < 300,
      status,
      async json() { return body; },
      async text() { return JSON.stringify(body); },
    });
    if (url.hostname === "grafana.invalid") {
      const query = url.searchParams.get("query") || "";
      const isDuration = query.includes("probe_duration_seconds");
      const value = isDuration ? 400 : 1;
      return json({ status: "success", data: { result: sites.map((site) => ({ metric: { job: site.job }, value: [String(Date.now() / 1000), String(value)] })) } });
    }
    if (url.pathname === "/app/installations/42/access_tokens") return json({ token: "installation-token" });
    if (url.pathname === "/repos/nwplus/status/git/ref/heads/main") return json({ object: { sha: "parent-sha" } });
    if (url.pathname.startsWith("/repos/nwplus/status/contents/")) {
      const path = url.pathname.split("/contents/")[1];
      return json({ type: "file", content: btoa(files[path]) });
    }
    if (url.pathname === "/repos/nwplus/status/git/commits/parent-sha") return json({ tree: { sha: "parent-tree" } });
    if (url.pathname === "/repos/nwplus/status/git/blobs") return json({ sha: `blob-${calls.length}` });
    if (url.pathname === "/repos/nwplus/status/git/trees") return json({ sha: "next-tree" });
    if (url.pathname === "/repos/nwplus/status/git/commits") return json({ sha: "next-commit" });
    if (url.pathname === "/repos/nwplus/status/git/refs/heads/main") return json({});
    throw new Error(`Unexpected fake request: ${method} ${url}`);
  };
  const result = await publishStatus({
    GITHUB_REPOSITORY: "nwplus/status",
    GITHUB_BRANCH: "main",
    GITHUB_APP_ID: "123",
    GITHUB_INSTALLATION_ID: "42",
    GITHUB_APP_PRIVATE_KEY: privateKeyPem,
    GRAFANA_QUERY_URL: "https://grafana.invalid",
    GRAFANA_METRICS_USER: "metrics-user",
    GRAFANA_METRICS_TOKEN: "metrics-token",
  }, Date.now(), fakeFetch);
  assert.equal(result.published, true);
  assert.equal(calls.filter((call) => call.method === "PATCH").length, 1);
  assert.equal(calls.some((call) => JSON.stringify(call.headers).includes("metrics-token")), false);
  assert.equal(calls.some((call) => JSON.stringify(call.body).includes("metrics-token")), false);
});


