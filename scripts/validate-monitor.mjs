import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

const started = Date.parse(process.env.MONITOR_STARTED_AT);
assert.ok(Number.isFinite(started), "MONITOR_STARTED_AT must be the current run's start time");
const config = JSON.parse(await readFile(".upptimerc.yml", "utf8"));
const raw = await readFile("history/summary.json", "utf8");
const summary = JSON.parse(raw);
assert.equal(summary.length, config.sites.length);
const sites = [];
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
  sites.push({ slug: site.slug, url: site.url, status: fields.status, checkedAt: fields.lastUpdated });
}
await writeFile("history/monitoring.json", JSON.stringify({
  checkedAt: new Date().toISOString(),
  summarySha256: createHash("sha256").update(raw).digest("hex"), sites,
}, null, 2) + "\n");
console.log(`Validated current-run results for all ${sites.length} public targets.`);
