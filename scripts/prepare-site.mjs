import { cp, copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";

export const siteCommit = "7a5549f935bf73be827fe42b9bfe3bd61101ebbb";
const root = process.cwd();
const site = resolve(root, ".build/status-page");
const head = execFileSync("git", ["-C", site, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
if (head !== siteCommit) throw new Error(`Unexpected Upptime site source: ${head}`);

async function replaceOnce(path, before, after) {
  const target = join(site, path);
  const source = (await readFile(target, "utf8")).replaceAll("\r\n", "\n");
  if (source.split(before).length !== 2) throw new Error(`Upstream patch context changed: ${path}`);
  await writeFile(target, source.replace(before, after));
}

// Public issue comments are untrusted input. Svelte escapes text interpolation.
await replaceOnce("src/components/Incident.svelte", '  import snarkdown from "snarkdown";\n', "");
await replaceOnce("src/components/Incident.svelte", "  let md = snarkdown;\n", "");
await replaceOnce("src/components/Incident.svelte", "{@html md(comment.body)}", "{comment.body}");
await replaceOnce("src/components/Incident.svelte", `{@html config.i18n.incidentCommentSummary
            .replace(
              /\\$DATE/g,
              \`<a href=\${comment.html_url}>\${new Date(comment.created_at).toLocaleString(config.i18n.locale)}</a>\`
            )
            .replace(/\\$AUTHOR/g, \`<a href=\${comment.user.html_url}>@\${comment.user.login}</a>\`)}`, `<a href={\`https://github.com/\${config.owner}/\${config.repo}/issues/\${number}#issuecomment-\${comment.id}\`}>{new Date(comment.created_at).toLocaleString(config.i18n.locale)}</a>
          <a href={\`https://github.com/\${encodeURIComponent(comment.user.login)}\`}>@{comment.user.login}</a>`);

// Visitors never need to enter or persist GitHub credentials on a public status page.
await replaceOnce("rollup.config.js", `        dev,
        hydratable: true,
        emitCss: true,`, `        compilerOptions: { dev, hydratable: true },
        emitCss: true,`);
await replaceOnce("rollup.config.js", `        generate: "ssr",
        hydratable: true,
        dev,`, `        compilerOptions: { generate: "ssr", hydratable: true, dev },`);
await replaceOnce("rollup.config.js", "        browser: true,", '        browser: true,\n        exportConditions: ["browser"],');
await replaceOnce("src/utils/createOctokit.js", `  let token = "";
  if (
    typeof window !== "undefined" &&
    "localStorage" in window &&
    localStorage.getItem("personal-access-token")
  )
    token = localStorage.getItem("personal-access-token");`, "");
await replaceOnce("src/utils/createOctokit.js", "    auth: token || undefined,\n", "");
await writeFile(join(site, "src/routes/rate-limit-exceeded.svelte"), `<script>
  import config from "../data/config.json";
</script>
<svelte:head><title>Status temporarily unavailable</title></svelte:head>
<h1>Status temporarily unavailable</h1>
<p>GitHub's public request limit has been reached. Please try again shortly.</p>
<p><a href={\`https://github.com/\${config.owner}/\${config.repo}/issues\`}>View incident reports on GitHub</a></p>
`);
for (const file of ["LiveStatus.svelte", "Summary.svelte"]) {
  const path = join(site, "src/components", file);
  const source = await readFile(path, "utf8");
  if (!source.includes("/master/")) throw new Error(`Branch patch context changed: ${file}`);
  await writeFile(path, source.replaceAll("/master/", "/main/"));
}
await copyFile(join(root, "scripts/monitor-data.mjs"), join(site, "src/utils/monitor-data.mjs"));
await replaceOnce("src/components/LiveStatus.svelte", '  let loading = true;', '  let loading = true;\n  let monitorFresh = false;\n  import { loadStatus } from "../utils/monitor-data.mjs";');
await replaceOnce("src/components/LiveStatus.svelte", `  onMount(async () => {
    try {
      const res = await fetch(\`\${userContentBaseUrl}/\${owner}/\${repo}/main/history/summary.json\`);
      sites = await res.json();
    } catch (error) {
      handleError(error);
    }
    loading = false;
    if (form) form.classList.remove("changed");
  });`, `  onMount(() => {
    async function refresh() {
      try {
        const result = await loadStatus(config);
        sites = result.sites;
        monitorFresh = result.fresh;
      } catch { monitorFresh = false; }
      loading = false;
      if (form) form.classList.remove("changed");
    }
    refresh();
    const timer = setInterval(refresh, 60000);
    return () => clearInterval(timer);
  });`);
await replaceOnce("src/components/LiveStatus.svelte", '  {:else if sites.length}', `  {:else if sites.length}
    <p role="status">{monitorFresh ? "Monitoring checks completed recently." : "Monitoring updates are delayed. Current availability is unknown; values below are last recorded."}</p>`);
await replaceOnce("src/components/LiveStatus.svelte", 'class={`${site.status} link graph`}', 'class={`${monitorFresh ? site.status : "unknown"} link graph`}');
await replaceOnce("src/components/LiveStatus.svelte", '<a href={`${config.path}/history/${site.slug}`}>{site.name}</a>', '<a href={`${config.path}/history/${site.slug}`}>{site.name}</a> <span>{monitorFresh ? site.status : "unknown"}</span>');
await replaceOnce("src/components/LiveStatus.svelte", `    {/each}
  {/if}
</section>`, `    {/each}
  {:else}
    <p role="status">Monitoring data unavailable; current availability is unknown.</p>
  {/if}
</section>`);
// Background PNG generation is excluded; Upptime's interactive history charts remain.
const livePath = join(site, "src/components/LiveStatus.svelte");
const liveSource = await readFile(livePath, "utf8");
await writeFile(livePath, liveSource.replace(/\n        style="--background:[\s\S]*?\.png`\}\x27\)"/, ""));

await mkdir(join(root, ".build"), { recursive: true });
await copyFile(join(root, ".upptimerc.yml"), join(root, ".build/.upptimerc.yml"));
await cp(join(root, "assets"), join(site, "assets"), { recursive: true });
await cp(join(root, "assets"), join(site, "static"), { recursive: true });
for (const file of ["package.json", "package-lock.json", ".npmrc"]) {
  await copyFile(join(root, "locked-build/site", file), join(site, file));
}
console.log(`Prepared official Upptime site ${siteCommit} with locked dependencies and comment escaping.`);
