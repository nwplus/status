import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

const dir = ".build/status-page/__sapper__/export";
const html = await readFile(join(dir, "index.html"), "utf8");
assert.match(html, /nwPlus service status/);
assert.doesNotMatch(html, /Error response|File not found/);
await readFile(join(dir, "404.html"));
await readFile(join(dir, "theme-toggle.css"));
const config = JSON.parse(await readFile(".upptimerc.yml", "utf8"));
const statusHistory = JSON.parse(await readFile(join(dir, "status-history.json"), "utf8"));
assert.deepEqual(Object.keys(statusHistory).sort(), config.sites.map((site) => site.slug).sort());
assert.ok(config.sites.every((site) => Array.isArray(statusHistory[site.slug])));
assert.ok(Object.values(statusHistory).flat().every((check) => check && ["up", "degraded", "down", "unknown"].includes(check.status) && Number.isFinite(Date.parse(check.checkedAt))));
const responseHistory = JSON.parse(await readFile(join(dir, "response-times.json"), "utf8"));
assert.deepEqual(Object.keys(responseHistory).sort(), config.sites.map((site) => site.slug).sort());
assert.ok(config.sites.every((site) => Array.isArray(responseHistory[site.slug])));
assert.ok(Object.values(responseHistory).flat().every((value) => Number.isFinite(value) && value >= 0));
if (config["status-website"].cname) {
  assert.equal((await readFile(join(dir, "CNAME"), "utf8")).trim(), config["status-website"].cname);
}
let bundles = 0;
async function inspect(path) {
  for (const entry of await readdir(path, { withFileTypes: true })) {
    const file = join(path, entry.name);
    if (entry.isDirectory()) await inspect(file);
    else if (entry.name.endsWith(".js")) {
      const source = await readFile(file, "utf8");
      assert.doesNotMatch(source, /localStorage\.(?:getItem|setItem)\(["']personal-access-token["']/);
      assert.doesNotMatch(source, /\/nwplus\/status\/master\//);
      bundles++;
    }
  }
}
await inspect(dir);
assert.ok(bundles > 0);
assert.match(html, /theme-toggle/);
console.log(`Validated Upptime HTML, fallback and ${bundles} browser bundles.`);
