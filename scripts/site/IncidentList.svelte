<script>
  import { onMount } from "svelte";
  import config from "../data/config.json";
  import { watchIncidents, issueTime } from "../utils/incident-data.mjs";
  import { loadStatus } from "../utils/monitor-data.mjs";
  export let closed = false;
  export let maintenance = false;
  export let slug = null;
  let view = {state: "loading", issues: []};
  let downSites = [];
  let errorSpike = null;
  onMount(() => {
    const stopIncidents = watchIncidents(config, null, (next) => view = next);
    if (closed || maintenance || slug) return stopIncidents;
    async function refreshStatus() {
      try {
        const result = await loadStatus(config);
        downSites = result.fresh
          ? (result.sites || []).filter((s) => s.status === "down" || s.status === "degraded")
          : [];
        const err = result.chartData?.errors;
        const samples = err?.state === "ready" ? err.history?.samples || [] : [];
        const latest = samples[samples.length - 1];
        const reqs = latest?.server?.requestCount || 0;
        const err5xx = latest?.server?.error5xxCount || 0;
        const rate = reqs > 0 ? err5xx / reqs : 0;
        errorSpike = latest?.window?.complete && reqs >= 20 && rate >= 0.05
          ? { rate: (rate * 100).toFixed(2), err5xx, reqs, checkedAt: latest.checkedAt }
          : null;
      } catch {
        // Keep the last known live alerts on transient refresh failure so an active
        // outage never flashes "No open incidents."
      }
    }
    refreshStatus();
    const timer = setInterval(refreshStatus, 60000);
    return () => { stopIncidents(); clearInterval(timer); };
  });
  $: incidents = (view.issues || []).filter((i) => (i.state === "closed") === closed && i.labels.includes(maintenance ? "maintenance" : "status") && (!slug || i.labels.includes(slug)));
  $: incidentSlugs = new Set(incidents.flatMap((i) => i.labels || []));
  $: visibleDownSites = downSites.filter((s) => !incidentSlugs.has(s.slug));
  $: hasLiveAlerts = !closed && !maintenance && !slug && (visibleDownSites.length > 0 || Boolean(errorSpike));
</script>
<section aria-label={maintenance ? (closed ? "Past scheduled maintenance" : "Scheduled maintenance") : closed ? "Past incidents" : "Active incidents"} data-incidents-state={view.state}>
  {#if view.state === "loading"}
    <p role="status">Loading incidents…</p>
  {:else}
    {#if view.state !== "ready" && view.primary !== false}
      <article class="unknown" role="status">Incident updates unavailable. {view.checkedAt ? "Last checked: " + issueTime(view.checkedAt) + "." : "No current incident data."} <a href={`https://github.com/${config.owner}/${config.repo}/issues?q=label%3Astatus`}>Check GitHub</a></article>
    {:else if view.state === "ready" && !maintenance && !closed && !incidents.length && !hasLiveAlerts}
      <article>No open incidents. Availability is reported separately below.</article>
    {/if}
    {#if incidents.length || hasLiveAlerts}
      <h2>{maintenance ? (closed ? "Past scheduled maintenance" : "Scheduled maintenance") : closed ? "Past incidents" : "Active incidents"}</h2>
      {#each visibleDownSites as site (site.slug)}
        <article data-live-alert="down-system" data-site-slug={site.slug} class={site.status === "down" ? "down down-active link" : "degraded link"}>
          <div class="f">
            <div>
              <h4>{site.name} is {site.status}</h4>
              <p>Detected by live availability monitoring.</p>
            </div>
            <div class="f r"><a href={`${config.path}/history/${site.slug}`}>View history</a></div>
          </div>
        </article>
      {/each}
      {#if errorSpike}
        <article data-live-alert="error-spike" class="down down-active link">
          <div class="f">
            <div>
              <h4>Elevated application errors ({errorSpike.rate}% 5xx)</h4>
              <p>{errorSpike.err5xx} server 5xx errors out of {errorSpike.reqs} requests in the latest 15-minute window · Observed <time datetime={errorSpike.checkedAt}>{issueTime(errorSpike.checkedAt)}</time></p>
            </div>
            <div class="f r"><a href="#application-errors">View error history</a></div>
          </div>
        </article>
      {/if}
      {#each incidents as incident (incident.number)}
        <article data-incident-number={incident.number} class={closed ? "link" : "down down-active link"}>
          <div class="f">
            <div>
              <h4>{incident.title}</h4>
              <p data-incident-phase={incident.phase}>{incident.phase} · <time datetime={incident.created_at} title={issueTime(incident.created_at)}>{issueTime(incident.created_at)}</time></p>
              {#if incident.closed_at}<p>{incident.labels.includes("maintenance") ? "Completed" : "Resolved"} <time datetime={incident.closed_at}>{issueTime(incident.closed_at)}</time> · {Math.max(0, (Date.parse(incident.closed_at) - Date.parse(incident.created_at)) / 60000).toFixed(0)} minutes</p>{/if}
              <p>{#if incident.start}Scheduled: {issueTime(incident.start)}{#if incident.end} to {issueTime(incident.end)}{/if} · {/if}{incident.comments == null ? "Unknown number of" : incident.comments} updates · Updated <time datetime={incident.updated_at}>{issueTime(incident.updated_at)}</time></p>
            </div>
            <div class="f r"><a href={`${config.path}/incident/${incident.number}`}>Incident #{incident.number}</a></div>
          </div>
        </article>
      {/each}
    {/if}
  {/if}
</section>
<style>section {margin-bottom: 2rem;} h2 {margin-top: 2rem;} p {margin: 0.3rem 0;} h4 {overflow-wrap: anywhere;} .f > div {min-width: 0;}</style>
