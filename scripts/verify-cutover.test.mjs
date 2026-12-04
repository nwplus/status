import test from "node:test";
import assert from "node:assert/strict";
import { verifyCutover } from "./verify-cutover.mjs";

const now = Date.parse("2026-12-03T23:00:00Z");
const commits = [
  { sha: "worker-new", commit: { committer: { date: "2026-12-03T22:55:00Z" } } },
  { sha: "worker-old", commit: { committer: { date: "2026-12-03T22:50:00Z" } } },
];
const monitoring = (checkedAt, publisherWindowKey) => ({
  publisher: "grafana-cloud-status-publisher/v1",
  publisherVersion: 1,
  publisherWindowKey,
  checkedAt,
  sites: [{ slug: "site-a", url: "https://example.invalid/a", status: "up" }],
});

function response(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, async json() { return body; } };
}

test("cutover evidence requires two Worker publications and matching Pages builds", async () => {
  const fetchImpl = async (input) => {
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
    if (url.hostname === "raw.githubusercontent.com" && url.pathname.endsWith("/history/response-times.json")) return response({ "site-a": [120, 130] });
    if (url.hostname === "api.github.com" && url.pathname.endsWith("/actions/workflows/locked-site.yml/runs")) {
      return response({ workflow_runs: [{ conclusion: "success", head_sha: "worker-new" }, { conclusion: "success", head_sha: "worker-old" }] });
    }
    throw new Error(`Unexpected request: ${url}`);
  };

  const result = await verifyCutover({ fetchImpl, now });
  assert.equal(result.latest.sha, "worker-new");
  await assert.rejects(() => verifyCutover({ fetchImpl: async (input, options) => {
    const result = await fetchImpl(input, options);
    if (new URL(input).pathname.endsWith("/actions/workflows/locked-site.yml/runs")) {
      return response({ workflow_runs: [{ conclusion: "success", head_sha: "worker-new" }] });
    }
    return result;
  }, now }), /successful locked Pages builds/);
});
