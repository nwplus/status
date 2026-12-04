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
const config = { sites: [{ slug: "site-a", url: "https://example.com" }, { slug: "site-b", url: "https://example.org" }] };
const raw = JSON.stringify(config.sites.map((site) => ({ ...site, status: "up" })));
const heartbeat = () => ({ publisher: "grafana-cloud-status-publisher/v1", publisherVersion: 1, publisherWindowKey: 42, checkedAt: new Date(now).toISOString(), summarySha256: createHash("sha256").update(raw).digest("hex"), sites: config.sites.map((site) => ({ ...site, status: "up", checkedAt: new Date(now).toISOString() })) });

test("freshness requires matching data for every configured target", async () => {
  assert.equal(await isSummaryFresh(config, raw, heartbeat(), now), true);
  const partial = heartbeat(); partial.sites.pop();
  assert.equal(await isSummaryFresh(config, raw, partial, now), false);
  const mismatched = heartbeat(); mismatched.sites[0].status = "down";
  assert.equal(await isSummaryFresh(config, raw, mismatched, now), false);
});
test("stale, future and changed summaries fail closed", async () => {
  assert.equal(await isSummaryFresh(config, raw, heartbeat(), now + 21 * 60_000), false);
  assert.equal(await isSummaryFresh(config, raw, heartbeat(), now - 60_000), false);
  assert.equal(await isSummaryFresh(config, raw + " ", heartbeat(), now), false);
});
test("freshness rejects legacy or non-Grafana publishers", async () => {
  const legacy = heartbeat();
  delete legacy.publisher;
  assert.equal(await isSummaryFresh(config, raw, legacy, now), false);
  const wrong = heartbeat();
  wrong.publisher = "github-actions";
  assert.equal(await isSummaryFresh(config, raw, wrong, now), false);
  const missingWindow = heartbeat();
  delete missingWindow.publisherWindowKey;
  assert.equal(await isSummaryFresh(config, raw, missingWindow, now), false);
});
test("validation rejects a successful action that left one target's old data", async () => {
  const dir = await mkdtemp(join(tmpdir(), "nwplus-monitor-test-"));
  await mkdir(join(dir, "history"));
  await writeFile(join(dir, ".upptimerc.yml"), JSON.stringify(config));
  await writeFile(join(dir, "history/summary.json"), raw);
  const start = new Date(Date.now() - 10_000).toISOString();
  for (const [index, site] of config.sites.entries()) {
    await writeFile(join(dir, `history/${site.slug}.yml`), `url: ${site.url}\nstatus: up\nlastUpdated: ${new Date(Date.now() - (index ? 3_600_000 : 1_000)).toISOString()}\n`);
  }
  const validator = fileURLToPath(new URL("./validate-monitor.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [validator], { cwd: dir, env: { ...process.env, MONITOR_STARTED_AT: start }, encoding: "utf8" });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Missing current-run result/);
  await assert.rejects(readFile(join(dir, "history/monitoring.json")), { code: "ENOENT" });
});
