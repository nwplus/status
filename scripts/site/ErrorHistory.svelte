<script>
  import Line from "svelte-chartjs/src/Line.svelte";
  import {onMount} from "svelte";
  import {errorSeries, errorTime} from "../utils/error-history.mjs";
  import {compactTimestampLabel, detailedTimestampLabel, STATUS_TIME_ZONE} from "../utils/status-time.mjs";
  export let slug;
  export let chartData = null;
  let period = "Day";
  let selected = null;
  let width = 800;
  let colors = {error: "#c23651", throttle: "#9b7015", diagnostic: "#71717a", text: "#71717a"};
  onMount(() => {
    const update = () => {
      const css = getComputedStyle(document.documentElement);
      colors = {error: css.getPropertyValue("--graph-down-color").trim() || "#c23651", throttle: css.getPropertyValue("--graph-degraded-color").trim() || "#9b7015", diagnostic: css.getPropertyValue("--graph-unknown-color").trim() || "#71717a", text: css.getPropertyValue("--body-color").trim() || "#71717a"};
    };
    update(); const observer = new MutationObserver(update);
    observer.observe(document.documentElement, {attributes: true, attributeFilter: ["data-theme"]});
    return () => observer.disconnect();
  });
  $: result = chartData?.errors;
  $: history = result?.history;
  $: configured = history?.siteSlugs.includes(slug);
  $: end = chartData && Date.now();
  $: start = (end || Date.now()) - (period === "Week" ? 7 : 1) * 86400000;
  $: samples = configured ? history.samples.filter((p) => errorTime(p.checkedAt) >= start && errorTime(p.checkedAt) <= end) : [];
  $: points = errorSeries(samples, start, end || Date.now());
  $: browserPoints = errorSeries(samples, start, end || Date.now(), "browser");
  $: browserResets = new Set(samples.filter((p, i) => i > 0 && p.reported.startedAt !== samples[i - 1].reported.startedAt).map((p) => p.checkedAt));
  $: latest = samples[samples.length - 1];
  $: if (selected && !samples.some((p) => p.checkedAt === selected.checkedAt)) selected = null;
  $: chartKey = JSON.stringify([period, end, history?.checkedAt, state, colors]);
  $: state = !chartData ? "loading" : !result ? "not-configured" : result.state;
  const messages = {loading: "Loading application error history…", "not-configured": "Application error history is not configured.", unavailable: "The latest application snapshot is unavailable. Recorded history is retained.", stale: "Application snapshots are stale. These are the last recorded values, not current health.", malformed: "The latest application snapshot was rejected. Recorded history is retained.", "invalid-config": "Application error history is not configured correctly.", "invalid-history": "Application error history could not be verified.", "out-of-order": "The latest application snapshot arrived out of order and was not recorded."};
  const percent = (n, d) => d ? (n / d * 100).toFixed(2) + "%" : "No traffic";
  const options = (browser) => ({responsive: true, maintainAspectRatio: false,
    scales: {x: {type: "linear", min: start, max: end || Date.now(), ticks: {maxTicksLimit: 5, color: colors.text, callback: (t) => compactTimestampLabel(t)}}, y: {min: 0, ...(browser ? {} : {max: 100}), ticks: {color: colors.text}}},
    plugins: {legend: {labels: {color: colors.text}}, tooltip: {callbacks: {
      title: (items) => items.length ? detailedTimestampLabel(items[0].parsed.x) : "",
      label: (ctx) => {const p=(browser ? browserPoints : points)[ctx.dataIndex]?.sample; return !p ? "No coverage" : browser ? p.reported.eventCount + " browser events (untrusted; interval starts " + detailedTimestampLabel(p.reported.startedAt) + "; up to 1 hour)" : ctx.dataset.label + ": " + Number(ctx.parsed.y).toFixed(2) + "% of " + p.server.requestCount + " requests (rolling 15 min)";}
    }}}});
  const dataset = (label, field, color, rows = points) => ({label, data: rows.map((p) => ({x: p.x, y: p[field]})), borderColor: color, pointBackgroundColor: color, borderWidth: 1.5, pointRadius: 2, pointHoverRadius: 5, fill: false, tension: 0, spanGaps: false});
</script>
<section class="error-history" bind:clientWidth={width} data-error-state={state} data-time-zone={STATUS_TIME_ZONE} data-error-samples={samples.length} data-error-gaps={points.filter((p) => !p.sample).length} data-browser-gaps={browserPoints.filter((p) => !p.sample).length} data-window-start={new Date(start).toISOString()} data-window-end={new Date(end || Date.now()).toISOString()}>
  <header><h2>Application errors</h2><label>History period <select bind:value={period} aria-label="Error history period"><option value="Day">24 hours</option><option value="Week">7 days</option></select></label></header>
  <p class="definition">Server rates cover rolling 15-minute windows, not five-minute totals. Browser counts cover a resettable interval of up to one hour, not a rolling hour. They never determine service status.</p>
  {#if messages[state]}<p role="status" class="notice">{messages[state]}</p>{/if}
  {#if history && !configured && state !== "not-configured"}<p>Application error history is not configured for this service.</p>{/if}
  {#if configured}
    {#if history.targetTransition}
      <details class="scope-transition" data-target-transition-at={history.targetTransition.checkedAt}>
        <summary>New target-scoped timeline · {compactTimestampLabel(history.targetTransition.checkedAt)}</summary>
        <p>Target set change observed at {detailedTimestampLabel(history.targetTransition.checkedAt)} from {history.targetTransition.previousSiteSlugs.join(", ")} to {history.siteSlugs.join(", ")}. Earlier samples were not reassigned or backfilled. Older public snapshots remain in Git history.</p>
      </details>
    {/if}
    {#if latest}
      <dl class="metrics">
        <div><dt>Server 5xx</dt><dd>{percent(latest.server.error5xxCount, latest.server.requestCount)}</dd><small>{latest.server.error5xxCount} of {latest.server.requestCount} requests</small></div>
        <div><dt>Throttles (429)</dt><dd>{latest.server.throttle429Count}</dd><small>{percent(latest.server.throttle429Count, latest.server.requestCount)} of requests</small></div>
      </dl>
      <p class="coverage">{samples.length} snapshots · {detailedTimestampLabel(samples[0].checkedAt)} to {detailedTimestampLabel(latest.checkedAt)}.<br />Up to 7 days retained, capped at 2,016 snapshots / 700 KiB. Gaps are unknown; no traffic has no rate.{!latest.window.complete ? " Latest server window is warming up after start or restart." : ""}</p>
      {#key chartKey}
        <div class="plot" role="img" aria-label="Server 5xx and throttle rates over the selected period. Exact values in recorded snapshots below."><Line {width} height={240} data={{datasets: [dataset("Server 5xx (%)", "y", colors.error), dataset("Throttles 429 (%)", "throttle", colors.throttle)]}} options={options(false)} /></div>
        <h3>Browser reports <span>Untrusted diagnostics</span></h3>
        <p>{latest.reported.eventCount} events since {detailedTimestampLabel(latest.reported.startedAt)}. This reporting interval resets after at most one hour or on process restart; recent events can disappear at reset.</p>
        <div class="plot diagnostic" role="img" aria-label="Untrusted browser event counts since the reporting interval started. Resets are gaps; separate from rolling server rates."><Line {width} height={160} data={{datasets: [dataset("Browser events (resettable interval)", "browser", colors.diagnostic, browserPoints)]}} options={options(true)} /></div>
      {/key}
      <details><summary>Recorded snapshots and exact timestamps</summary><div class="records" role="region" aria-label="Scrollable recorded snapshots"><table><caption>America/Vancouver. Server values use overlapping 15-minute windows; browser values use resettable reporting intervals. Rows are not additive.</caption><thead><tr><th>Observed</th><th>Requests</th><th>5xx</th><th>429</th><th>Browser</th><th>Coverage</th></tr></thead><tbody>{#each [...samples].reverse() as p}<tr title={"Server window " + detailedTimestampLabel(p.window.startedAt) + "; last request " + detailedTimestampLabel(p.server.lastObservedAt) + "; browser reporting interval " + detailedTimestampLabel(p.reported.startedAt) + "; last browser report " + detailedTimestampLabel(p.reported.lastReceivedAt)}><th scope="row"><button class="sample-time" type="button" on:click={() => selected = p}><time datetime={p.checkedAt}>{detailedTimestampLabel(p.checkedAt)}</time></button></th><td>{p.server.requestCount}</td><td>{p.server.error5xxCount}</td><td>{p.server.throttle429Count}</td><td>{p.reported.eventCount}{#if browserResets.has(p.checkedAt)} <small>Interval reset</small>{/if}</td><td>{!p.window.complete ? "Warming up" : p.server.requestCount ? "Observed" : "No traffic"}</td></tr>{/each}</tbody></table></div>{#if selected}<p class="sample-detail" role="status">Observed {detailedTimestampLabel(selected.checkedAt)}. Server window starts {detailedTimestampLabel(selected.window.startedAt)}; last request {detailedTimestampLabel(selected.server.lastObservedAt)}. Browser reporting interval starts {detailedTimestampLabel(selected.reported.startedAt)}; last report {detailedTimestampLabel(selected.reported.lastReceivedAt)}. It resets after at most one hour or on process restart.{browserResets.has(selected.checkedAt) ? " Browser counters reset since the previous recorded snapshot; this is not evidence of recovery." : ""}</p>{/if}</details>
    {:else}
      <p class="notice">No recorded application snapshots in this period. Coverage is unknown, not zero.</p>
    {/if}
  {/if}
</section>
<style>
  .error-history {margin-top: 2.5rem; padding-top: 1.5rem; border-top: 1px solid var(--card-border-color, #71717a55); min-width: 0;}
  header {display:flex; flex-wrap:wrap; justify-content:space-between; align-items:baseline; gap: .75rem;}
  h2 {margin:0;} h3 {margin-bottom:.4rem;} h3 span {font-size:.8rem; font-weight:normal; margin-left:.5rem;}
  label, select, .coverage, small, .definition, table {font-size:.85rem;} select {margin-left:.5rem; color:inherit; background:var(--body-background-color, transparent); padding:.35rem; border:1px solid #71717a88; border-radius:.25rem;}
  .definition, .coverage {line-height:1.6;} .notice {padding:.5rem 0;}
  .metrics {display:flex; flex-wrap:wrap; gap:2.5rem; margin:1.25rem 0;} .metrics dt {font-size:.85rem;} .metrics dd {font-size:1.6rem; font-variant-numeric:tabular-nums; margin: .3rem 0;} small {display:block;}
  .plot {height:240px; position:relative; width:100%;} .diagnostic {height:160px;}
  details {margin-top:1rem;} summary {cursor:pointer;} .records {max-height:22rem; overflow:auto; margin-top:1rem;}
  table {width:100%; border-collapse:collapse; font-variant-numeric:tabular-nums;} caption {text-align:left; padding-bottom:.75rem;}
  th, td {text-align:left; padding:.5rem; border-bottom:1px solid #71717a44; white-space:nowrap;} th {font-weight:500;}
  .sample-time {border:0; border-radius:0; padding:0; color:inherit; background:transparent; font:inherit; text-align:left; cursor:pointer; text-decoration:underline; text-underline-offset:3px;}
  .sample-time:focus-visible, summary:focus-visible, select:focus-visible {outline:2px solid currentColor; outline-offset:2px;}
</style>
