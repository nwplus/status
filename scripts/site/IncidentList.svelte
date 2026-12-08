<script>
  import { onMount } from "svelte";
  import config from "../data/config.json";
  import { watchIncidents, issueTime } from "../utils/incident-data.mjs";
  export let closed = false;
  export let maintenance = false;
  export let slug = null;
  let view = {state: "loading", issues: []};
  onMount(() => watchIncidents(config, null, (next) => view = next));
  $: incidents = (view.issues || []).filter((i) => (i.state === "closed") === closed && i.labels.includes(maintenance ? "maintenance" : "status") && (!slug || i.labels.includes(slug)));
</script>
<section aria-label={maintenance ? (closed ? "Past scheduled maintenance" : "Scheduled maintenance") : closed ? "Past incidents" : "Active incidents"} data-incidents-state={view.state}>
  {#if view.state === "loading"}
    <p role="status">Loading incidents…</p>
  {:else}
    {#if view.state !== "ready" && view.primary !== false}
      <article class="unknown" role="status">Incident updates unavailable. {view.checkedAt ? "Last checked: " + issueTime(view.checkedAt) + "." : "No current incident data."} <a href={`https://github.com/${config.owner}/${config.repo}/issues?q=label%3Astatus`}>Check GitHub</a></article>
    {:else if view.state === "ready" && !maintenance && !closed && !incidents.length}
      <article>No open incidents. Availability is reported separately below.</article>
    {/if}
    {#if incidents.length}
      <h2>{maintenance ? (closed ? "Past scheduled maintenance" : "Scheduled maintenance") : closed ? "Past incidents" : "Active incidents"}</h2>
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
