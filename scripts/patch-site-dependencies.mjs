import { readFile, writeFile, rename } from "node:fs/promises";
import { fileURLToPath } from "node:url";

// The maintained minifier returns a Promise; Sapper's legacy bundle uses generators.
const patches = [
  ["api.js", "require('html-minifier');", "// Minifier is loaded asynchronously by minify_html.js."],
  ["build.js", "require('html-minifier');", "// Minifier is loaded asynchronously by minify_html.js."],
  ["export.js", "require('html-minifier');", "// Minifier is loaded asynchronously by minify_html.js."],
  ["minify_html.js", "var htmlMinifier = require('html-minifier');", "// Maintained minifier is an ES module."],
  ["minify_html.js", "function minify_html(html) {", "async function minify_html(html) { const htmlMinifier = await import('html-minifier');"],
  ["build.js", "minify_html.minify_html(template)", "yield minify_html.minify_html(template)"],
  ["export.js", "function save(url, status, type, body) {", "async function save(url, status, type, body) {"],
  ["export.js", "body = minify_html.minify_html(body);", "body = await minify_html.minify_html(body);"],
];
for (const [file, before, after] of patches) {
  const path = fileURLToPath(new URL(`../.build/status-page/node_modules/sapper/dist/${file}`, import.meta.url));
  const source = await readFile(path, "utf8");
  if (source.includes(after)) continue;
  if (source.split(before).length !== 2) throw new Error(`Sapper patch context changed: ${file}`);
  await writeFile(path, source.replace(before, after));
}
// Upstream exports into a base-path subdirectory before merging it into export/.
// Preserve prior output elsewhere so stale browser bundles cannot survive that merge.
const output = new URL("../.build/status-page/__sapper__/export", import.meta.url);
const previous = new URL(`../.build/status-page/__sapper__/previous-export-${Date.now()}`, import.meta.url);
try { await rename(output, previous); }
catch (error) { if (error.code !== "ENOENT") throw error; }
