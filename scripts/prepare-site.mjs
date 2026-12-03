import { cp, copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";

export const siteCommit = "7a5549f935bf73be827fe42b9bfe3bd61101ebbb";
const root = process.cwd();
const site = resolve(root, ".build/status-page");
const head = execFileSync("git", ["-C", site, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
if (head !== siteCommit) throw new Error(`Unexpected Upptime site source: ${head}`);
const rootConfig = JSON.parse(await readFile(join(root, ".upptimerc.yml"), "utf8"));

function responseTimeFromMessage(message) {
  const start = message.indexOf(" in ");
  const end = message.indexOf("ms", start);
  return start >= 0 && end > start ? Number(message.slice(start + 4, end)) : null;
}

const responseHistory = Object.fromEntries(rootConfig.sites.map((configuredSite) => {
  const log = execFileSync("git", ["log", "--format=%s", "--", "history/" + configuredSite.slug + ".yml"], { encoding: "utf8" });
  const values = log.split(/\r?\n/)
    .map((message) => responseTimeFromMessage(message))
    .filter((value) => Number.isFinite(value))
    .reverse()
    .slice(-28);
  return [configuredSite.slug, values];
}));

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
await replaceOnce("src/components/LiveStatus.svelte", '  import { createOctokit, handleError } from "../utils/createOctokit";', "");
await replaceOnce("src/components/LiveStatus.svelte", '  let loading = true;', '  let loading = true;\n  let monitorFresh = false;\n  import { loadStatus } from "../utils/monitor-data.mjs";');
await replaceOnce("src/components/LiveStatus.svelte", `  const octokit = createOctokit();
  const owner = config.owner;
  const repo = config.repo;
`, "");
await replaceOnce("src/components/LiveStatus.svelte", `  let { apiBaseUrl, userContentBaseUrl } = config["status-website"] || {};
  if (!apiBaseUrl) apiBaseUrl = "https://api.github.com";
  if (!userContentBaseUrl) userContentBaseUrl = "https://raw.githubusercontent.com";

  const graphsBaseUrl = \`\${userContentBaseUrl}/\${owner}/\${repo}/main/graphs\`;
`, "");
await replaceOnce("src/components/LiveStatus.svelte", '  let sites = [];', `  let sites = [];
  let responseHistory = {};
  let historyLoaded = false;

  function sparklinePoints(values = []) {
    if (values.length < 2) return "";
    const min = Math.min(...values);
    const range = Math.max(...values) - min || 1;
    return values.map((value, index) => {
      const x = (index / (values.length - 1)) * 120;
      const y = 28 - ((value - min) / range) * 22;
      return x.toFixed(1) + "," + y.toFixed(1);
    }).join(" ");
  }

  function sparklineLabel(site, values = []) {
    if (!values.length) return "Response-time graph unavailable for " + site.name;
    return site.name + " response-time graph, latest " + values[values.length - 1] + " milliseconds";
  }

  async function loadResponseHistory() {
    if (historyLoaded) return;
    historyLoaded = true;
    try {
      const response = await fetch(config.path + "/response-times.json", { cache: "no-store" });
      if (!response.ok) throw new Error("Response-time history unavailable");
      const data = await response.json();
      responseHistory = Object.fromEntries(config.sites.map((site) => [
        site.slug,
        Array.isArray(data[site.slug]) ? data[site.slug].filter((value) => Number.isFinite(value)).slice(-28) : [],
      ]));
    } catch {
      responseHistory = {};
    }
  }`);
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
        loadResponseHistory();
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
await replaceOnce("src/components/LiveStatus.svelte", 'class={`${site.status} link graph`}', 'class={`${monitorFresh ? site.status : "unknown"} graph`}');
await replaceOnce("src/components/LiveStatus.svelte", '<a href={`${config.path}/history/${site.slug}`}>{site.name}</a>', '<a href={`${config.path}/history/${site.slug}`}>{site.name}</a> <span>{monitorFresh ? site.status : "unknown"}</span>');
await replaceOnce("src/components/LiveStatus.svelte", `    {/each}
  {/if}
</section>`, `    {/each}
  {:else}
    <p role="status">Monitoring data unavailable; current availability is unknown.</p>
  {/if}
</section>`);
await replaceOnce("src/components/LiveStatus.svelte", "      </article>", `        {#if responseHistory[site.slug] && responseHistory[site.slug].length > 1}
          <a class="sparkline-link" href={\`\${config.path}/history/\${site.slug}\`} aria-label={sparklineLabel(site, responseHistory[site.slug])}>
            <svg class="sparkline" viewBox="0 0 120 32" aria-hidden="true">
              <polyline points={sparklinePoints(responseHistory[site.slug])} />
            </svg>
          </a>
        {/if}
        <a class="history-link" href={\`\${config.path}/history/\${site.slug}\`}>
          View response-time history <span aria-hidden="true">↗</span>
        </a>
      </article>`);
await replaceOnce("src/components/LiveStatus.svelte", `  .data {
    padding: 0.15rem 0.25rem;
    border-radius: 0.2rem;
  }`, `  .data {
    padding: 0.15rem 0.25rem;
    border-radius: 0.2rem;
  }
  .live-status {
    display: grid;
    gap: 0.75rem;
  }
  .live-status > [role="status"] {
    grid-column: 1 / -1;
  }
  .live-status > article + article {
    margin-top: 0;
  }
  @media (min-width: 600px) {
    .live-status {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }
  .history-link {
    display: inline-flex;
    gap: 0.35rem;
    margin-top: 0.8rem;
    position: relative;
    z-index: 1;
    color: inherit;
    font-size: 0.875rem;
    font-weight: 600;
    opacity: 0.82;
    text-decoration: none;
  }
  .history-link:hover,
  .history-link:focus-visible {
    opacity: 1;
    text-decoration: underline;
  }
  .sparkline-link {
    display: block;
    margin: 0.9rem 0 0.15rem;
    max-width: 16rem;
    color: var(--nav-current-border-bottom-color);
  }
  .sparkline {
    display: block;
    height: 2.25rem;
    overflow: visible;
    width: 100%;
  }
  .sparkline polyline {
    fill: none;
    stroke: currentColor;
    stroke-linecap: round;
    stroke-linejoin: round;
    stroke-width: 2.5;
    vector-effect: non-scaling-stroke;
  }
  .up .sparkline-link { color: var(--up-border-left-color); }
  .down .sparkline-link { color: var(--down-border-left-color); }
  .degraded .sparkline-link { color: var(--degraded-border-left-color); }
  .sparkline-link:hover,
  .sparkline-link:focus-visible {
    opacity: 0.78;
    outline: 2px solid currentColor;
    outline-offset: 3px;
  }`);
await replaceOnce("src/components/Nav.svelte", '  import config from "../data/config.json";\n', '  import config from "../data/config.json";\n  import { onMount } from "svelte";\n');
await replaceOnce("src/components/Nav.svelte", `  export let segment;
</script>`, `  export let segment;
  let theme = "light";
  const themeStorageKey = "nwplus-theme";

  function systemTheme() {
    return typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  }

  function setTheme(next) {
    theme = next;
    if (typeof document !== "undefined") document.documentElement.dataset.theme = next;
    try { localStorage.setItem(themeStorageKey, next); } catch {}
  }

  onMount(() => {
    let stored = "";
    try { stored = localStorage.getItem(themeStorageKey) || ""; } catch {}
    setTheme(stored === "dark" || stored === "light" ? stored : systemTheme());
  });
</script>`);
await replaceOnce("src/components/Nav.svelte", "    <ul>\n", "    <div class=\"nav-actions\">\n      <ul>\n");
await replaceOnce("src/components/Nav.svelte", `    </ul>
  </div>
</nav>`, `      </ul>
      <button
        class="theme-toggle"
        type="button"
        on:click={() => setTheme(theme === "dark" ? "light" : "dark")}
        aria-pressed={theme === "dark"}
        aria-label="Dark theme"
        title={theme === "dark" ? "Use light theme" : "Use dark theme"}
      >
        <span aria-hidden="true">{theme === "dark" ? "☀" : "☾"}</span>
      </button>
    </div>
  </div>
</nav>`);
await replaceOnce("src/components/Nav.svelte", `  .container {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }`, `  .container {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  .nav-actions {
    display: flex;
    align-items: center;
    gap: 0.25rem;
  }
  .theme-toggle {
    align-items: center;
    background: var(--card-background-color);
    border: 1px solid var(--card-border-color);
    border-radius: 999px;
    color: inherit;
    cursor: pointer;
    display: inline-flex;
    font-size: 1.1rem;
    height: 2.25rem;
    justify-content: center;
    line-height: 1;
    padding: 0;
    width: 2.25rem;
  }
  .theme-toggle:hover,
  .theme-toggle:focus-visible {
    border-color: var(--nav-current-border-bottom-color);
    outline: 2px solid var(--nav-current-border-bottom-color);
    outline-offset: 2px;
  }`);
await replaceOnce("src/routes/_layout.svelte", '  <link rel="stylesheet" href={`${config.path}/global.css`} />', '  <link rel="stylesheet" href={`${config.path}/global.css`} />\n  <link rel="stylesheet" href={`${config.path}/theme-toggle.css`} />');
// Background PNG generation is excluded; compact response-time points are exported for the cards.
const livePath = join(site, "src/components/LiveStatus.svelte");
const liveSource = await readFile(livePath, "utf8");
await writeFile(livePath, liveSource.replace(/\n        style="--background:[\s\S]*?\.png`\}\x27\)"/, ""));

await mkdir(join(root, ".build"), { recursive: true });
await copyFile(join(root, ".upptimerc.yml"), join(root, ".build/.upptimerc.yml"));
await cp(join(root, "assets"), join(site, "assets"), { recursive: true });
await cp(join(root, "assets"), join(site, "static"), { recursive: true });
await writeFile(join(site, "static/response-times.json"), JSON.stringify(responseHistory));
for (const file of ["package.json", "package-lock.json", ".npmrc"]) {
  await copyFile(join(root, "locked-build/site", file), join(site, file));
}
console.log(`Prepared official Upptime site ${siteCommit} with locked dependencies and comment escaping.`);
