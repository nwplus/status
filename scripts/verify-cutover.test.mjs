import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { verifyCutover } from "./verify-cutover.mjs";

const now = Date.parse("2026-12-03T23:00:00Z");
const commits = [
  { sha: "worker-new", commit: { committer: { date: "2026-12-03T22:55:00Z" } } },
  { sha: "worker-old", commit: { committer: { date: "2026-12-03T22:50:00Z" } } },
];
const summaryText = JSON.stringify([{ slug: "site-a", url: "https://example.invalid/a", status: "up" }]);
const summarySha256 = createHash("sha256").update(summaryText).digest("hex");
const responseHistory = { "site-a": [120, 130] };
const responseHistorySha256 = createHash("sha256").update(JSON.stringify(responseHistory)).digest("hex");
const expectedSites = [{ slug: "site-a", url: "https://example.invalid/a", job: "job-a", probes: ["montreal"] }];
const monitoring = (checkedAt, publisherWindowKey, hash = summarySha256) => {
  const availabilityHistory = { "site-a": [{ status: "up", checkedAt }] };
  return {
    publisher: "grafana-cloud-status-publisher/v1",
    publisherVersion: 1,
    publisherWindowKey,
    checkedAt,
    summarySha256: hash,
    responseHistorySha256,
    availabilityHistorySha256: createHash("sha256").update(JSON.stringify(availabilityHistory)).digest("hex"),
    availabilityHistory,
    sites: [{ slug: "site-a", url: "https://example.invalid/a", job: "job-a", probes: ["montreal"], status: "up", checkedAt }],
  };
};

const latestMonitoring = monitoring("2026-12-03T22:55:00Z", 2);
const publicArtifacts = {
  manifest: {
    publisher: latestMonitoring.publisher,
    publisherVersion: latestMonitoring.publisherVersion,
    publisherWindowKey: latestMonitoring.publisherWindowKey,
    summarySha256: latestMonitoring.summarySha256,
    responseHistorySha256: latestMonitoring.responseHistorySha256,
    availabilityHistorySha256: latestMonitoring.availabilityHistorySha256,
  },
  responseHistory,
  availabilityHistory: latestMonitoring.availabilityHistory,
};

function response(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, async json() { return body; }, async text() { return typeof body === "string" ? body : JSON.stringify(body); } };
}

test("cutover evidence requires two Worker publications and matching Pages builds", async () => {
  const calls = [];
  const fetchImpl = async (input, options = {}) => {
    calls.push({ url: new URL(input).toString(), options });
    const url = new URL(input);
    if (url.hostname === "api.github.com" && url.pathname.endsWith("/commits")) return response(commits);
    if (url.hostname === "api.github.com" && url.pathname.endsWith("/commits/worker-new")) {
      return response({ files: [{ filename: "history/monitoring.json" }, { filename: "history/response-times.json" }] });
    }
    if (url.hostname === "api.github.com" && url.pathname.endsWith("/commits/worker-old")) {
      return response({ files: [{ filename: "history/monitoring.json" }, { filename: "history/response-times.json" }] });
    }
    if (url.hostname === "raw.githubusercontent.com" && url.pathname.endsWith("worker-new/history/monitoring.json")) return response(monitoring("2026-12-03T22:55:00Z", 2));
    if (url.hostname === "raw.githubusercontent.com" && url.pathname.endsWith("worker-old/history/monitoring.json")) return response(monitoring("2026-12-03T22:50:00Z", 1));
    if (url.hostname === "raw.githubusercontent.com" && url.pathname.endsWith("/history/summary.json")) return response(summaryText);
    if (url.hostname === "raw.githubusercontent.com" && url.pathname.endsWith("/history/response-times.json")) return response(responseHistory);
    if (url.hostname === "api.github.com" && url.pathname.endsWith("/actions/workflows/locked-site.yml/runs")) {
      return response({ workflow_runs: [{ conclusion: "success", head_sha: "worker-new" }, { conclusion: "success", head_sha: "worker-old" }] });
    }
    if (url.hostname === "status.nwplus.io" && url.pathname.endsWith("/monitoring.json")) return response(publicArtifacts.manifest);
    if (url.hostname === "status.nwplus.io" && url.pathname.endsWith("/response-times.json")) return response(publicArtifacts.responseHistory);
    if (url.hostname === "status.nwplus.io" && url.pathname.endsWith("/status-history.json")) return response(publicArtifacts.availabilityHistory);
    throw new Error(`Unexpected request: ${url}`);
  };

  const result = await verifyCutover({ fetchImpl, now, sites: expectedSites, publicBase: "https://status.nwplus.io" });
  assert.equal(result.latest.sha, "worker-new");
  const rawCalls = calls.filter(({ url }) => new URL(url).hostname === "raw.githubusercontent.com");
  assert.ok(rawCalls.length > 0);
  assert.ok(rawCalls.every(({ options }) => options.redirect === "error" && !Object.hasOwn(options.headers, "Authorization")));
  await assert.rejects(() => verifyCutover({ fetchImpl, now, sites: expectedSites, publicBase: "https://127.0.0.1" }), /allowlisted public HTTPS host/);
  await assert.rejects(() => verifyCutover({ fetchImpl: async (input, options) => {
    const result = await fetchImpl(input, options);
    if (new URL(input).pathname.endsWith("/actions/workflows/locked-site.yml/runs")) {
      return response({ workflow_runs: [{ conclusion: "success", head_sha: "worker-new" }] });
    }
    return result;
  }, now, sites: expectedSites, publicBase: "https://status.nwplus.io" }), /successful locked Pages builds/);
  await assert.rejects(() => verifyCutover({ fetchImpl: async (input, options) => {
    const result = await fetchImpl(input, options);
    if (new URL(input).pathname.endsWith("worker-new/history/monitoring.json")) {
      return response(monitoring("2026-12-03T22:55:00Z", 2, "0".repeat(64)));
    }
    return result;
  }, now, sites: expectedSites, publicBase: "https://status.nwplus.io" }), /two recent Grafana Worker publications/);
  await assert.rejects(() => verifyCutover({ fetchImpl: async (input, options) => {
    const result = await fetchImpl(input, options);
    if (new URL(input).pathname.endsWith("worker-new/history/monitoring.json")) {
      return response(monitoring("2026-12-03T23:01:00Z", 2));
    }
    return result;
  }, now, sites: expectedSites, publicBase: "https://status.nwplus.io" }), /two recent Grafana Worker publications/);
  await assert.rejects(() => verifyCutover({ fetchImpl: async (input, options) => {
    const result = await fetchImpl(input, options);
    if (new URL(input).pathname.endsWith("worker-new/history/monitoring.json")) {
      const invalid = monitoring("2026-12-03T22:55:00Z", 2);
      invalid.sites[0].probes = ["vancouver"];
      return response(invalid);
    }
    return result;
  }, now, sites: expectedSites, publicBase: "https://status.nwplus.io" }), /two recent Grafana Worker publications/);
  await assert.rejects(() => verifyCutover({ fetchImpl: async (input, options) => {
    const url = new URL(input);
    if (url.hostname === "status.nwplus.io" && url.pathname.endsWith("/monitoring.json")) {
      return response({ ...publicArtifacts.manifest, publisherWindowKey: 1 });
    }
    return fetchImpl(input, options);
  }, now, sites: expectedSites, publicBase: "https://status.nwplus.io" }), /deployed Pages artifact/);
});
