import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";

const lockBytes = await readFile("locked-build/site/package-lock.json");
const lock = JSON.parse(lockBytes);
const cutoff = Date.parse("2026-11-25T00:00:00Z");
const pending = Object.entries(lock.packages).filter(([path]) => path);
const checked = [];
const failures = [];
const cache = new Map();

async function metadata(name) {
  if (!cache.has(name)) {
    cache.set(name, fetch(`https://registry.npmjs.org/${encodeURIComponent(name)}`, {
      signal: AbortSignal.timeout(30_000),
    }).then(async (response) => {
      if (!response.ok) throw new Error(`Registry lookup failed for ${name}: ${response.status}`);
      return response.json();
    }));
  }
  return cache.get(name);
}

async function worker() {
  while (pending.length) {
    const [path, entry] = pending.pop();
    try {
      const name = entry.name || path.split("node_modules/").at(-1);
      const url = new URL(entry.resolved);
      if (url.origin !== "https://registry.npmjs.org" || !entry.integrity?.startsWith("sha512-")) {
        throw new Error("Expected npm registry tarball with SHA-512 integrity");
      }
      const meta = await metadata(name);
      const published = meta.time?.[entry.version];
      if (!published || !Number.isFinite(Date.parse(published)) || Date.parse(published) > cutoff) {
        throw new Error(`Unverified or too-new release date: ${published}`);
      }
      const release = meta.versions?.[entry.version];
      if (release?.dist?.integrity !== entry.integrity) throw new Error("Registry integrity mismatch");
      checked.push({ path, name, version: entry.version, published,
        scripts: Object.fromEntries(Object.entries(release.scripts || {}).filter(([key]) =>
          ["preinstall", "install", "postinstall", "prepare"].includes(key))),
      });
    } catch (error) {
      failures.push(`${path}: ${error.message}`);
    }
  }
}

await Promise.all(Array.from({ length: 6 }, worker));
checked.sort((a, b) => a.path.localeCompare(b.path));
await writeFile("locked-build/site/dependency-review.json", JSON.stringify({
  cutoff: new Date(cutoff).toISOString(), lockSha256: createHash("sha256").update(lockBytes.toString().replaceAll("\r\n", "\n")).digest("hex"), packages: checked,
}, null, 2) + "\n");
console.log(`Verified ${checked.length} locked package versions; ${failures.length} failures.`);
console.log("Install lifecycle hooks (disabled by npm ci --ignore-scripts):", checked.filter((entry) =>
  Object.keys(entry.scripts).some((key) => key !== "prepare")).map((entry) => `${entry.name}@${entry.version}`));
if (failures.length) {
  console.error(failures.join("\n"));
  process.exitCode = 1;
}
