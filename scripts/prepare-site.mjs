import { cp, copyFile, mkdir, readFile, writeFile, stat } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";

export const siteCommit = "7a5549f935bf73be827fe42b9bfe3bd61101ebbb";
const TRUSTED_MONITOR_PUBLISHERS = new Set(["grafana-cloud-status-publisher/v1", "upptime-legacy-fallback/v1"]);
const root = process.cwd();
const site = resolve(root, process.env.STATUS_SITE_ROOT || ".build/status-page");
const head = execFileSync("git", ["-C", site, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
if (head !== siteCommit) throw new Error(`Unexpected Upptime site source: ${head}`);
const rootConfig = JSON.parse(await readFile(join(root, ".upptimerc.yml"), "utf8"));
const orderedSites = [...rootConfig.sites].sort((left, right) => left.slug.localeCompare(right.slug));
const STATUS_TIME_SOURCE = String.raw`export const STATUS_TIME_ZONE = "America/Vancouver";

const preciseFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: STATUS_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});
const shortDateFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: STATUS_TIME_ZONE,
  month: "short",
  day: "numeric",
});

function asTime(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;
  return Date.parse(value || "");
}

function zonedParts(value) {
  const time = asTime(value);
  if (!Number.isFinite(time)) return null;
  return Object.fromEntries(preciseFormatter.formatToParts(new Date(time))
    .filter(({ type }) => type !== "literal")
    .map(({ type, value: part }) => [type, part]));
}

function clock(parts, includeSeconds) {
  return parts.hour + ":" + parts.minute + (includeSeconds ? ":" + parts.second : "");
}

function civilDay(parts) {
  return Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)) / 86400000;
}

export function detailedTimestampLabel(value) {
  const parts = zonedParts(value);
  return parts ? parts.year + "-" + parts.month + "-" + parts.day + " " + clock(parts, true) + " PT" : "Unknown";
}

export function dateOnlyTimestampLabel(value) {
  const time = asTime(value);
  return Number.isFinite(time) ? shortDateFormatter.format(new Date(time)) : "Unknown";
}

export function relativeTimestampLabel(value, now = Date.now()) {
  const elapsed = asTime(now) - asTime(value);
  if (!Number.isFinite(elapsed) || elapsed < 0) return "Unknown";
  if (elapsed < 60000) return "now";
  if (elapsed < 3600000) return Math.floor(elapsed / 60000) + "m ago";
  if (elapsed < 86400000) return Math.floor(elapsed / 3600000) + "h ago";
  return Math.floor(elapsed / 86400000) + "d ago";
}

export function compactTimestampLabel(value, now = Date.now()) {
  const parts = zonedParts(value);
  const current = zonedParts(now);
  if (!parts || !current) return "Unknown";
  const dayDifference = civilDay(current) - civilDay(parts);
  if (dayDifference === 0) return "Today " + clock(parts, false) + " PT";
  if (dayDifference === 1) return "Yesterday " + clock(parts, false) + " PT";
  return shortDateFormatter.format(new Date(asTime(value))) + " " + clock(parts, false) + " PT";
}`;

function statusFromMessage(message) {
  const normalized = message.toLowerCase();
  if (/\bis down\b/.test(normalized)) return "down";
  if (/\bis degraded\b/.test(normalized)) return "degraded";
  if (/\bis up\b/.test(normalized)) return "up";
  return null;
}

function availabilityHistoryFromGit() {
  return Object.fromEntries(orderedSites.map((configuredSite) => {
    const log = execFileSync("git", ["log", "--format=%s%x09%cI", "--", "history/" + configuredSite.slug + ".yml"], { encoding: "utf8" });
    const values = log.split(/\r?\n/)
      .map((entry) => {
        const [message, checkedAt] = entry.split("\t");
        const status = statusFromMessage(message);
        return status ? { status, checkedAt } : null;
      })
      .filter(Boolean)
      .reverse()
      .slice(-28);
    return [configuredSite.slug, values];
  }));
}

function validAvailabilityHistory(value) {
  return rootConfig.sites.every((configuredSite) => Array.isArray(value?.[configuredSite.slug]) && value[configuredSite.slug].every((point) =>
    point && ["up", "down", "degraded", "unknown"].includes(point.status) && Number.isFinite(Date.parse(point.checkedAt || ""))));
}

async function loadAvailabilityHistory() {
  try {
    const raw = await readFile(join(root, "history/monitoring.json"), "utf8");
    const parsed = JSON.parse(raw);
    if (validAvailabilityHistory(parsed.availabilityHistory)) {
      return Object.fromEntries(orderedSites.map((configuredSite) => [configuredSite.slug, parsed.availabilityHistory[configuredSite.slug].slice(-28)]));
    }
  } catch { /* An older bootstrap has no structured history; use its Git history. */ }
  return availabilityHistoryFromGit();
}

function responseTimeFromMessage(message) {
  const start = message.indexOf(" in ");
  const end = message.indexOf("ms", start);
  return start >= 0 && end > start ? Number(message.slice(start + 4, end)) : null;
}

function responseHistoryFromGit() {
  return Object.fromEntries(orderedSites.map((configuredSite) => {
    const log = execFileSync("git", ["log", "--format=%s", "--", "history/" + configuredSite.slug + ".yml"], { encoding: "utf8" });
    const values = log.split(/\r?\n/)
      .map((message) => responseTimeFromMessage(message))
      .filter((value) => Number.isFinite(value))
      .reverse()
      .slice(-28);
    return [configuredSite.slug, values];
  }));
}

async function loadResponseHistory() {
  let raw;
  try {
    raw = await readFile(join(root, "history/response-times.json"), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return responseHistoryFromGit();
    throw error;
  }
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid history/response-times.json");
  return Object.fromEntries(orderedSites.map((configuredSite) => {
    const values = parsed[configuredSite.slug];
    if (!Array.isArray(values) || values.some((value) => !Number.isFinite(value))) {
      throw new Error(`Invalid response-time history for ${configuredSite.slug}`);
    }
    return [configuredSite.slug, values.slice(-28)];
  }));
}

const availabilityHistory = await loadAvailabilityHistory();
const responseHistory = await loadResponseHistory();

function sha256Hex(value) {
  return createHash("sha256").update(value).digest("hex");
}

function validHash(value) {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

async function loadMonitoringManifest() {
    const record = JSON.parse(await readFile(join(root, "history/monitoring.json"), "utf8"));
    if (!TRUSTED_MONITOR_PUBLISHERS.has(record?.publisher) || record.publisherVersion !== 1 ||
        !Number.isInteger(record.publisherWindowKey) || !validHash(record.summarySha256) ||
        !validHash(record.responseHistorySha256) || !validHash(record.availabilityHistorySha256)) throw new Error("Invalid monitoring publication manifest");
    const summaryText = await readFile(join(root, "history/summary.json"), "utf8");
    if (sha256Hex(summaryText) !== record.summarySha256 ||
        sha256Hex(JSON.stringify(responseHistory)) !== record.responseHistorySha256 ||
        sha256Hex(JSON.stringify(availabilityHistory)) !== record.availabilityHistorySha256) {
      throw new Error("Monitoring publication hashes do not match the generated history files");
    }
    return { summaryText, checkedAt: record.checkedAt, sites: record.sites, manifest: {
      publisher: record.publisher,
      publisherVersion: record.publisherVersion,
      publisherWindowKey: record.publisherWindowKey,
      summarySha256: record.summarySha256,
      responseHistorySha256: record.responseHistorySha256,
      availabilityHistorySha256: record.availabilityHistorySha256,
    } };
}

const publication = await loadMonitoringManifest();
const monitoringManifest = publication.manifest;
const errorRecord = JSON.parse(await readFile(join(root, "history/monitoring.json"), "utf8"));
for (const key of ["errorHistorySha256", "errorHistoryCollectionState"]) {
  if (Object.hasOwn(errorRecord, key)) monitoringManifest[key] = errorRecord[key];
}
let errorHistory = null;
if (typeof errorRecord.errorHistorySha256 === "string") {
  try {
    const {ERROR_MAX_BYTES} = await import("./error-history.mjs");
    const {readErrorHistory} = await import("./error-data.mjs");
    const errorPath = join(root, "history/error-history.json");
    if ((await stat(errorPath)).size > ERROR_MAX_BYTES) throw new Error("Error history exceeds byte limit");
    const raw = await readFile(errorPath, "utf8");
    if (Buffer.byteLength(raw) <= ERROR_MAX_BYTES) {
      const checkedAt = publication.checkedAt;
      const result = await readErrorHistory(JSON.parse(raw), {...monitoringManifest, checkedAt}, monitoringManifest,
        rootConfig.sites.map((s) => s.slug), Date.parse(checkedAt));
      errorHistory = result.history;
    }
  } catch { /* Optional error data never prevents availability export. */ }
}
await copyFile(join(root, "scripts/error-history.mjs"), join(site, "src/utils/error-history.mjs"));
await copyFile(join(root, "scripts/error-data.mjs"), join(site, "src/utils/error-data.mjs"));
await copyFile(join(root, "scripts/site/ErrorHistory.svelte"), join(site, "src/components/ErrorHistory.svelte"));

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
await writeFile(join(site, "src/utils/status-time.mjs"), STATUS_TIME_SOURCE);
await writeFile(join(site, "src/components/AvailabilityHistory.svelte"), `<script>
  import Loading from "../components/Loading.svelte";
  import { onMount } from "svelte";
  import config from "../data/config.json";
  import { compactTimestampLabel, detailedTimestampLabel, STATUS_TIME_ZONE } from "../utils/status-time.mjs";

  export let slug;
  let loading = true;
  export let statsWindow = "Day";
  export let chartData = null;
  $: allChecks = chartData?.availability?.[slug] || [];
  $: windowEnd = chartData && Date.now();
  $: windowStart = windowEnd - ({ Day: 1, Week: 7, Month: 30, Year: 365 }[statsWindow] || 1) * 86400000;
  $: checks = allChecks.filter((row) => Date.parse(row.checkedAt) >= windowStart && Date.parse(row.checkedAt) <= windowEnd);
  let activeCheck = "";
  let siteName = slug;

  function checkLabel(check, index, exact = false) {
    const parsed = Date.parse(check.checkedAt || "");
    const checkedAt = Number.isFinite(parsed)
      ? (exact ? detailedTimestampLabel(parsed) : compactTimestampLabel(parsed))
      : "check " + (index + 1);
    return checkedAt + ": " + check.status;
  }

  function historyLabel() {
    return siteName + " uptime history, oldest to newest: " + checks.map((check, index) => checkLabel(check, index, true)).join(", ");
  }

  $: siteName = config.sites.find((site) => site.slug === slug)?.name || slug;
</script>

<style>
  .availability-link {
    display: block;
    margin: 1rem 0 0.15rem;
  }
  .availability-bar {
    display: block;
    position: relative;
    background: rgba(128,128,128,0.08);
    height: 1.1rem;
    width: 100%;
  }
  .availability-segment {
    background: var(--availability-unknown-color);
    border-radius: 2px;
    position: absolute;
    top: 0;
    bottom: 0;
    width: 3px;
    transform: translateX(-50%);
    border: 0;
    padding: 0;
    cursor: crosshair;
  }
  .availability-segment.up { background: var(--availability-up-color); }
  .availability-segment.down { background: var(--availability-down-color); }
  .availability-segment.degraded { background: var(--availability-degraded-color); }
  .availability-segment.unknown { background: var(--availability-unknown-color); }
  .availability-scale {
    color: inherit;
    display: flex;
    font-size: 0.75rem;
    justify-content: space-between;
    margin-top: 0.35rem;
    opacity: 0.72;
  }
</style>

<section class="uptime-history" data-time-zone={STATUS_TIME_ZONE} data-window-start={new Date(windowStart).toISOString()} data-window-end={new Date(windowEnd).toISOString()}>
  {#if !chartData}
    <Loading />
  {:else if checks.length}
    <h2>Uptime history</h2>
    <p>{checks.length} recorded checks in the selected period. Each mark is one check; blank time has no recorded checks.</p>
    <div class="availability-link" role="group" aria-label={historyLabel()}>
      <span class="availability-bar">
        {#each checks as check, index}
          <button type="button" class={"availability-segment " + check.status} style={"left:" + Math.max(0.2, Math.min(99.8, (Date.parse(check.checkedAt) - windowStart) / (windowEnd - windowStart) * 100)) + "%"} title={checkLabel(check, index)} aria-label={checkLabel(check, index, true)} on:mouseenter={() => activeCheck = checkLabel(check, index)} on:focus={() => activeCheck = checkLabel(check, index)} on:click={() => activeCheck = checkLabel(check, index)}></button>
        {/each}
      </span>
      <span class="availability-scale" aria-hidden="true"><span>{compactTimestampLabel(windowStart)}</span><span>{compactTimestampLabel(windowEnd)}</span></span>
      <p class="check-detail">{activeCheck || ("Recorded coverage: " + checkLabel(checks[0], 0) + " to " + checkLabel(checks[checks.length - 1], checks.length - 1))}</p>
    </div>
  {:else}
    <p role="status">No timestamped availability checks in the selected period.</p>
  {/if}
</section>
`);
await replaceOnce("src/components/LiveStatus.svelte", '  import { createOctokit, handleError } from "../utils/createOctokit";', "");
await replaceOnce("src/components/LiveStatus.svelte", '  let loading = true;', '  let loading = true;\n  let monitorFresh = false;\n  let monitorAvailable = false;\n  import { loadStatus } from "../utils/monitor-data.mjs";\n  import { compactTimestampLabel, dateOnlyTimestampLabel, relativeTimestampLabel, detailedTimestampLabel, STATUS_TIME_ZONE } from "../utils/status-time.mjs";');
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
  let availabilityHistory = {};
  let responseHistory = {};
  let historyNow = Date.now();
  $: windowEnd = historyNow;
  $: windowStart = windowEnd - ({ day: 1, week: 7, month: 30, year: 365 }[selected] || 7) * 86400000;
  $: visibleHistory = Object.fromEntries(Object.entries(availabilityHistory).map(([slug, checks]) => [slug,
    checks.filter((check) => Date.parse(check.checkedAt) >= windowStart && Date.parse(check.checkedAt) <= windowEnd)
      .sort((left, right) => Date.parse(left.checkedAt) - Date.parse(right.checkedAt)),
  ]));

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
  }

  function availabilityLabel(site, statuses = []) {
    const checks = statuses.map((check) => typeof check === "string" ? { status: check } : check);
    const counts = checks.reduce((result, check) => {
      result[check.status] = (result[check.status] || 0) + 1;
      return result;
    }, {});
    const summary = ["up", "degraded", "down", "unknown"]
      .filter((status) => counts[status])
      .map((status) => counts[status] + " " + status)
      .join(", ");
    const timeline = checks.map((check, index) => {
      const parsed = Date.parse(check.checkedAt || "");
      const label = Number.isFinite(parsed)
        ? detailedTimestampLabel(parsed)
        : "check " + (index + 1);
      return label + ": " + check.status;
    }).join(", ");
    return site.name + " availability history in the selected period, oldest to newest: " + timeline + ". " + summary + ". Blank time has no recorded checks. Overlapping marks show the most severe status. Open full history.";
  }

`);
await replaceOnce("src/components/LiveStatus.svelte", `        {#if site.showAverageResponseTime === undefined || site.showAverageResponseTime}
          <div>
            {@html config.i18n.averageResponseTime.split("$TIME")[0]}
            <span class="data"
              >{selected === "day"
                ? site.timeDay
                : selected === "week"
                ? site.timeWeek
                : selected === "month"
                ? site.timeMonth
                : selected === "year"
                ? site.timeYear
                : site.time}
              {@html config.i18n.averageResponseTime.split("$TIME")[1]}</span
            >
          </div>
        {/if}
`, "");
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
        monitorAvailable = result.available;
        monitorFresh = result.fresh;
        availabilityHistory = result.chartData.availability;
        historyNow = Date.now();
      } catch { monitorFresh = false; monitorAvailable = false; }
      loading = false;
      if (form) form.classList.remove("changed");
    }
    refresh();
    const timer = setInterval(refresh, 60000);
    return () => clearInterval(timer);
  });`);
await replaceOnce("src/components/LiveStatus.svelte", '  {:else if sites.length}', `  {:else if sites.length}
    <p role="status">{monitorFresh ? "Monitoring checks completed recently." : monitorAvailable ? "Monitoring updates are delayed. Current availability is unknown; values below are last recorded." : "Monitoring data unavailable; current availability is unknown."}</p>`);
await replaceOnce("src/components/LiveStatus.svelte", 'class={`${site.status} link graph`}', 'class={`${monitorFresh ? site.status : "unknown"} graph`}');
await replaceOnce("src/components/LiveStatus.svelte", '<a href={`${config.path}/history/${site.slug}`}>{site.name}</a>', '<a href={`${config.path}/history/${site.slug}`}>{site.name}</a> <span class="status-badge">{monitorFresh ? site.status : "unknown"}</span>');
await replaceOnce("src/components/LiveStatus.svelte", `    {/each}
  {/if}
</section>`, `    {/each}
  {:else}
    <p role="status">Monitoring data unavailable; current availability is unknown.</p>
  {/if}
</section>`);
await replaceOnce("src/components/LiveStatus.svelte", "      </article>", `                {#if visibleHistory[site.slug] && visibleHistory[site.slug].length}
          <a class="availability-link" data-time-zone={STATUS_TIME_ZONE} data-window-start={new Date(windowStart).toISOString()} data-window-end={new Date(windowEnd).toISOString()} href={\`\${config.path}/history/\${site.slug}\`} aria-label={availabilityLabel(site, visibleHistory[site.slug])}>
            <span class="availability-bar" aria-hidden="true">
              {#each visibleHistory[site.slug] as check}
                <span class={\`availability-segment \${check.status}\`} style={"left:" + Math.max(0.2, Math.min(99.8, (Date.parse(check.checkedAt) - windowStart) / (windowEnd - windowStart) * 100)) + "%"} title={compactTimestampLabel(check.checkedAt) + ": " + check.status}></span>
              {/each}
            </span>
            <span class="availability-scale" aria-hidden="true"><span>{dateOnlyTimestampLabel(windowStart)}</span><span title={"Latest check: " + detailedTimestampLabel(visibleHistory[site.slug][visibleHistory[site.slug].length - 1].checkedAt)}>{relativeTimestampLabel(visibleHistory[site.slug][visibleHistory[site.slug].length - 1].checkedAt, historyNow)}</span></span>
          </a>
          <p class="history-coverage">{visibleHistory[site.slug].length} checks · Blank time is unmeasured.</p>
        {:else}
          <p class="history-coverage" role="status">No recorded checks in the selected period.</p>
        {/if}
        <a class="history-link" href={\`\${config.path}/history/\${site.slug}\`}>
          View availability history <span aria-hidden="true">↗</span>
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
  .status-badge {
    display: inline-block;
    padding: 0.12rem 0.45rem;
    border-radius: 0.25rem;
    font-size: 0.75rem;
    color: white;
    background: #52525b;
  }
  .up .status-badge { background: #166534; }
  .down .status-badge { background: #9f1239; }
  .degraded .status-badge { background: #854d0e; }
  .availability-link {
    display: block;
    color: inherit;
    margin: 1rem 0 0.15rem;
    text-decoration: none;
  }
  .history-coverage { font-size: 0.75rem; opacity: 0.72; }
  .availability-bar {
    display: block;
    position: relative;
    isolation: isolate;
    background: rgba(128,128,128,0.08);
    height: 0.7rem;
    width: 100%;
  }
  .availability-segment {
    background: var(--availability-unknown-color);
    border-radius: 2px;
    position: absolute;
    top: 0;
    bottom: 0;
    width: 3px;
    transform: translateX(-50%);
  }
  .availability-segment.up { background: var(--availability-up-color); z-index: 1; }
  .availability-segment.down { background: var(--availability-down-color); z-index: 4; }
  .availability-segment.degraded { background: var(--availability-degraded-color); z-index: 3; }
  .availability-segment.unknown { background: var(--availability-unknown-color); z-index: 2; }
  .availability-scale {
    color: inherit;
    display: flex;
    font-size: 0.75rem;
    justify-content: space-between;
    margin-top: 0.35rem;
    opacity: 0.72;
  }
  .availability-link:hover,
  .availability-link:focus-visible {
    opacity: 0.82;
    outline: 2px solid currentColor;
    outline-offset: 3px;
  }`);
const liveStatusPath = join(site, "src/components/LiveStatus.svelte");
const liveStatusSource = await readFile(liveStatusPath, "utf8");
const allRange = /    <div>\s*<input\s+value="all"[\s\S]*?<\/div>/g;
if ([...liveStatusSource.matchAll(allRange)].length !== 1) throw new Error("Expected one all-time range control");
await writeFile(liveStatusPath, liveStatusSource.replace(allRange, ""));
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
await replaceOnce("src/components/Summary.svelte", '  import { handleError } from "../utils/createOctokit";', '  import { loadStatus } from "../utils/monitor-data.mjs";');
await replaceOnce("src/components/Summary.svelte", "  let summary = null;", "  let summary = null;\n  let monitorFresh = false;");
await replaceOnce("src/components/Summary.svelte", `  onMount(async () => {
    try {
      const res = await fetch(\`\${userContentBaseUrl}/\${owner}/\${repo}/main/history/summary.json\`);
      summary = (await res.json()).find((item) => item.slug === slug);
    } catch (error) {
      handleError(error);
    }
    loading = false;
  });`, `  onMount(() => {
    async function refresh() {
      try {
        const result = await loadStatus(config);
        chartData = result.chartData;
        summary = result.sites.find((site) => site.slug === slug);
        monitorFresh = result.fresh;
      } catch {
        summary = null;
        monitorFresh = false;
      }
      loading = false;
    }
    refresh();
    const timer = setInterval(refresh, 60000);
    return () => clearInterval(timer);
  });`);
await replaceOnce("src/components/Summary.svelte", `      <span class={\`tag \${summary.status}\`}>
        {summary.status === 'up' ? config.i18n.up : config.i18n.down}
      </span>`, `      <span class={\`tag \${monitorFresh ? summary.status : "unknown"}\`}>
        {monitorFresh ? summary.status : "unknown"}
      </span>`);
await replaceOnce("src/components/Summary.svelte", "      <dd>{summary.time}{config.i18n.ms}</dd>", "      <dd>{summary.time == null ? \"Unknown\" : summary.time + config.i18n.ms}</dd>");
await replaceOnce("src/components/Summary.svelte", "  let monitorFresh = false;", `  let monitorFresh = false;
  export let statsWindow = "Day";
  export let chartData = null;
  const windows = { Day: config.i18n.statusPeriodDay || "24 hours", Week: config.i18n.statusPeriodWeek || "7 days", Month: config.i18n.statusPeriodMonth || "30 days", Year: config.i18n.statusPeriodYear || "365 days" };`);
const summaryPath = join(site, "src/components/Summary.svelte");
let periodSummary = await readFile(summaryPath, "utf8");
if (!periodSummary.includes("{summary.uptime}")) throw new Error("Missing detail uptime field");
periodSummary = periodSummary.replace("{config.i18n.overallUptimeTitle}", "Uptime in selected period");
periodSummary = periodSummary.replace("{summary.uptime}", '{summary["uptime" + statsWindow] && summary["uptime" + statsWindow] !== "unknown" ? summary["uptime" + statsWindow] : "Unknown"}');
periodSummary = periodSummary.replace('summary.time == null ? "Unknown" : summary.time + config.i18n.ms', 'summary["time" + statsWindow] == null ? "Unknown" : summary["time" + statsWindow] + config.i18n.ms');
periodSummary = periodSummary.replace(/<dl\b[^>]*>/, (tag) => `<label>{config.i18n.statusPeriodLabel || "Statistics period"} <select bind:value={statsWindow}>
  {#each Object.entries(windows) as [value, label]}
    <option {value}>{label}</option>
  {/each}
</select></label>
<p>{monitorFresh ? "Unavailable periods are shown as Unknown." : "Last published statistics; current status is unknown."}</p>
` + tag);
if (!periodSummary.includes("Statistics period")) throw new Error("Missing detail statistics list");
await writeFile(summaryPath, periodSummary);
await writeFile(join(site, "src/components/Graph.svelte"), `<script>
  import config from "../data/config.json";
  import Line from "svelte-chartjs/src/Line.svelte";
  import { onMount } from "svelte";
  import { compactTimestampLabel, detailedTimestampLabel, STATUS_TIME_ZONE } from "../utils/status-time.mjs";
  export let slug;
  export let chartData = null;
  let width = 800;
  export let statsWindow = "Day";
  const periodMilliseconds = { Day: 1, Week: 7, Month: 30, Year: 365 };
  const fallbackColors = { up: "#20bf6b", degraded: "#f7b731", down: "#eb3b5a", unknown: "#71717a" };
  const periodBounds = (period, publication) => {
    const max = Date.now();
    return { min: max - (periodMilliseconds[period] || 1) * 86400000, max };
  };
  const withinPeriod = (rows, bounds) => rows.filter((row) => {
    const time = Date.parse(row.checkedAt);
    return time >= bounds.min && time <= bounds.max;
  });
  const cssColor = (name, fallback) => {
    if (typeof document === "undefined") return fallback;
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
  };
  const statusColors = () => ({
    up: cssColor("--graph-up-color", fallbackColors.up),
    degraded: cssColor("--graph-degraded-color", fallbackColors.degraded),
    down: cssColor("--graph-down-color", fallbackColors.down),
    unknown: cssColor("--graph-unknown-color", fallbackColors.unknown),
  });
  $: bounds = periodBounds(statsWindow, chartData);
  $: points = withinPeriod(chartData?.latency?.[slug] || [], bounds);
  $: availabilityByTime = new Map((chartData?.availability?.[slug] || []).map((point) => [point.checkedAt, point.status]));
  // Latency has no independent status. Only an exact timestamp match supplies its colour;
  // unmatched samples remain neutral rather than being inferred from milliseconds.
  $: pointStatuses = points.map((point) => availabilityByTime.get(point.checkedAt) || "unknown");
  let colors = fallbackColors;
  onMount(() => {
    const refreshColors = () => colors = statusColors();
    refreshColors();
    const observer = new MutationObserver(refreshColors);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  });
  $: pointColors = pointStatuses.map((status) => colors[status] || colors.unknown);
  // Include the publication points and moving domain in the key so an open detail page
  // replaces the Chart.js instance when the minute poll observes a new snapshot.
  $: chartKey = slug + statsWindow + bounds.min + bounds.max + Object.values(colors).join(":") + points.map((point, index) => point.checkedAt + ":" + point.ms + ":" + pointStatuses[index]).join("|");
</script>
<section bind:clientWidth={width} data-time-zone={STATUS_TIME_ZONE} data-point-statuses={pointStatuses.join(",")} data-point-colors={pointColors.join(",")} data-window-start={new Date(bounds.min).toISOString()} data-window-end={new Date(bounds.max).toISOString()}>
  <h2>{config.i18n.statusRecentResponseTimes || "Recent response times"}</h2>
  {#if points.length}
    <p class="graph-coverage" title={"Selected window: " + detailedTimestampLabel(bounds.min) + " to " + detailedTimestampLabel(bounds.max) + "; coverage: " + detailedTimestampLabel(points[0].checkedAt) + " to " + detailedTimestampLabel(points[points.length - 1].checkedAt)}>{points.length} recorded samples · selected window: {compactTimestampLabel(bounds.min)} to {compactTimestampLabel(bounds.max)} · coverage: {compactTimestampLabel(points[0].checkedAt)} to {compactTimestampLabel(points[points.length - 1].checkedAt)}</p>
    {#key chartKey}
      <Line {width} height={320} data={{labels: points.map((point) => compactTimestampLabel(point.checkedAt)), datasets: [{label: config.i18n.responseTimeMs, data: points.map((point) => ({x: Date.parse(point.checkedAt), y: point.ms})), borderColor: colors.unknown, pointBackgroundColor: pointColors, pointBorderColor: pointColors, fill: false, tension: 0, spanGaps: false, pointRadius: 3, pointHoverRadius: 5, segment: {borderColor: (context) => pointColors[context.p0DataIndex] || colors.unknown}}]}} options={{responsive: true, scales: {x: {type: "linear", min: bounds.min, max: bounds.max, ticks: {maxTicksLimit: 8, callback: (value) => compactTimestampLabel(value)}}}, plugins: {tooltip: {callbacks: {title: (items) => items.length ? detailedTimestampLabel(items[0].parsed.x) : "", label: (context) => "Response time: " + context.parsed.y + "ms · " + (pointStatuses[context.dataIndex] || "unknown")}}}}} />
    {/key}
  {:else if !chartData}
    <p>{config.i18n.statusResponseLoading || "Loading response times…"}</p>
  {:else}
    <p class="graph-coverage" data-window-start={new Date(bounds.min).toISOString()} data-window-end={new Date(bounds.max).toISOString()}>{(config.i18n.statusResponseEmpty || "No timestamped response measurements available.")} Selected window: {detailedTimestampLabel(bounds.min)} to {detailedTimestampLabel(bounds.max)}.</p>
  {/if}
</section>
`);
await replaceOnce("src/routes/history/[number].svelte", '  import Graph from "../../components/Graph.svelte";\n', '  import Graph from "../../components/Graph.svelte";\n  import AvailabilityHistory from "../../components/AvailabilityHistory.svelte";\n  let statsWindow = "Day";\n  let chartData = null;\n');
await replaceOnce("src/routes/history/[number].svelte", "<Summary {slug} />\n", "<Summary {slug} bind:statsWindow bind:chartData />\n<AvailabilityHistory {slug} {statsWindow} {chartData} />\n");
await replaceOnce("src/routes/history/[number].svelte", "<Graph {slug} />", "<Graph {slug} {statsWindow} {chartData} />");
await replaceOnce("src/routes/history/[number].svelte", '  import Graph from "../../components/Graph.svelte";', '  import Graph from "../../components/Graph.svelte";\n  import ErrorHistory from "../../components/ErrorHistory.svelte";');
await replaceOnce("src/routes/history/[number].svelte", "<Graph {slug} {statsWindow} {chartData} />", "<Graph {slug} {statsWindow} {chartData} />\n<ErrorHistory {slug} {chartData} />");
// Background PNG generation is excluded; compact availability points are exported for the cards.
const livePath = join(site, "src/components/LiveStatus.svelte");
const liveSource = await readFile(livePath, "utf8");
await writeFile(livePath, liveSource.replace(/\n        style="--background:[\s\S]*?\.png`\}\x27\)"/, ""));

await mkdir(join(root, ".build"), { recursive: true });
await copyFile(join(root, ".upptimerc.yml"), join(root, ".build/.upptimerc.yml"));
await cp(join(root, "assets"), join(site, "assets"), { recursive: true });
await cp(join(root, "assets"), join(site, "static"), { recursive: true });
await replaceOnce("static/global.css", `article.up {
  border-left: 0.2rem solid;
}`, `article.up {
  border-left: 0.2rem solid;
}
article.unknown {
  border-left: 0.2rem solid;
}`);
await replaceOnce("static/global.css", `article.up {
  border-left-color: var(--up-border-left-color) !important;
  color: var(--up-color-color);
}`, `article.up {
  border-left-color: var(--up-border-left-color) !important;
  color: var(--up-color-color);
}
article.unknown {
  border-left-color: var(--unknown-border-left-color) !important;
}`);
await writeFile(join(site, "static/status-history.json"), JSON.stringify(availabilityHistory));
await writeFile(join(site, "static/response-times.json"), JSON.stringify(responseHistory));
await writeFile(join(site, "static/monitoring.json"), JSON.stringify(monitoringManifest));
for (const file of ["package.json", "package-lock.json", ".npmrc"]) {
  await copyFile(join(root, "locked-build/site", file), join(site, file));
}
console.log(`Prepared official Upptime site ${siteCommit} with locked dependencies and comment escaping.`);

const historyEnd = Date.parse(publication.checkedAt);
const historyStart = historyEnd - 365 * 86400000;
// Read exact recorded objects in one Git process, rather than spawning once per sample.
function* recordedPublications(path) {
  const revisions = execFileSync("git", ["log", "--since=" + new Date(historyStart).toISOString(), "--format=%H", "--", path], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }).trim().split(/\s+/).filter(Boolean);
  // Release each bounded blob batch before reading the next, regardless of retention length.
  for (let start = 0; start < revisions.length; start += 64) {
    const specs = revisions.slice(start, start + 64).map((revision) => revision + ":" + path);
    const objects = execFileSync("git", ["cat-file", "--batch"], { input: specs.join("\n") + "\n", maxBuffer: 8 * 1024 * 1024 });
    let offset = 0;
    for (const spec of specs) {
      const end = objects.indexOf(10, offset);
      const header = objects.subarray(offset, end).toString("utf8").split(" ");
      const size = Number(header[2]);
      if (end < offset || header[1] !== "blob" || !Number.isSafeInteger(size) || size < 0 || end + size + 1 >= objects.length) throw new Error("Missing recorded monitoring object: " + spec);
      const record = JSON.parse(objects.subarray(end + 1, end + 1 + size).toString("utf8"));
      offset = end + size + 2;
      yield record;
    }
  }
}
const datedResponses = Object.fromEntries(orderedSites.map(({ slug }) => [slug, new Map()]));
const datedChecks = Object.fromEntries(orderedSites.map(({ slug }) => [slug, new Map()]));
const inHistory = (time) => Number.isFinite(time) && time >= historyStart && time <= historyEnd;
for (const snapshot of recordedPublications("history/summary.json")) {
  if (!Array.isArray(snapshot)) continue;
  for (const row of snapshot) {
    const seen = datedResponses[row?.slug];
    const configured = orderedSites.find(({slug}) => slug === row?.slug);
    const time = Date.parse(row?.lastUpdated);
    if (!seen || !configured || row.url !== configured.url || !inHistory(time) || !Number.isFinite(row.responseTime) || row.responseTime < 0 || seen.has(time)) continue;
    seen.set(time, { checkedAt: new Date(time).toISOString(), ms: row.responseTime });
  }
}
for (const record of recordedPublications("history/monitoring.json")) {
  for (const {slug} of orderedSites) {
    const rows = record?.availabilityHistory?.[slug];
    if (!Array.isArray(rows)) continue;
    for (const point of rows) {
      const time = Date.parse(point?.checkedAt);
      if (!inHistory(time) || !["up", "down", "degraded", "unknown"].includes(point?.status) || datedChecks[slug].has(time)) continue;
      datedChecks[slug].set(time, {checkedAt: new Date(time).toISOString(), status: point.status});
    }
  }
}
const orderedPoints = (series) => Object.fromEntries(Object.entries(series).map(([slug, values]) => [slug, [...values.entries()].sort(([a], [b]) => a - b).map(([, point]) => point)]));
const datedResponseTimes = orderedPoints(datedResponses);
const datedAvailability = orderedPoints(datedChecks);
await writeFile(join(site, "static/dated-response-times.json"), JSON.stringify(datedResponseTimes));
await writeFile(join(site, "static/dated-availability.json"), JSON.stringify(datedAvailability));

// Ship one coherent publication so browsers never mix Pages and GitHub revisions.
await writeFile(join(site, "static/status-snapshot.json"), JSON.stringify({
  errorHistory,
  datedResponseTimes,
  datedAvailability,
  summaryText: publication.summaryText,
  heartbeat: { ...monitoringManifest, checkedAt: publication.checkedAt, sites: publication.sites },
  manifest: { ...monitoringManifest, datedResponseTimesSha256: sha256Hex(JSON.stringify(datedResponseTimes)), datedAvailabilitySha256: sha256Hex(JSON.stringify(datedAvailability)) },
  availabilityHistoryText: JSON.stringify(availabilityHistory),
  responseHistoryText: JSON.stringify(responseHistory),
}));

await writeFile(join(site, "static/error-history.json"), JSON.stringify(errorHistory));
