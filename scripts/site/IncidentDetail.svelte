<script>
  import { onMount } from "svelte";
  import config from "../data/config.json";
  import { watchIncidents, phaseAuthority, issueTime } from "../utils/incident-data.mjs";
  export let number;
  let view = {state: "loading", comments: []};
  onMount(() => watchIncidents(config, number, (next) => view = next));
  $: incident = view.issue;
</script>
<svelte:head><title>Incident #{number}</title></svelte:head>
<section data-incident-state={view.state}>
  {#if view.state === "loading"}<p role="status">Loading incident…</p>{/if}
  {#if view.state === "unavailable"}<article class="unknown" role="status">Incident updates unavailable. {view.checkedAt ? "Last checked: " + issueTime(view.checkedAt) : "No current incident data."}</article>{/if}
  {#if incident}
    <h2>{incident.title} <span class="tag" data-incident-phase={view.phase}>{view.phase}</span></h2>
    <dl>
      {#if incident.start}<dt>Scheduled start</dt><dd>{issueTime(incident.start)}</dd>{/if}
      {#if incident.end}<dt>Scheduled end</dt><dd>{issueTime(incident.end)}</dd>{/if}
      <dt>Opened</dt><dd><time datetime={incident.created_at}>{issueTime(incident.created_at)}</time></dd>
      <dt>Updated</dt><dd><time datetime={incident.updated_at}>{issueTime(incident.updated_at)}</time></dd>
      {#if incident.closed_at}<dt>Resolved</dt><dd><time datetime={incident.closed_at}>{issueTime(incident.closed_at)}</time></dd>{/if}
    </dl>
    <article><p class="incident-text">{incident.body}</p><p class="author">{incident.author.login ? "@" + incident.author.login : "Unknown author"} · {phaseAuthority(incident, incident)}</p></article>
    {#each view.comments as comment (comment.id)}
      <article><p class="author">{comment.author.login ? "@" + comment.author.login : "Unknown author"} · {phaseAuthority(comment, incident)}</p><p class="incident-text">{comment.body}</p><a href={`https://github.com/${config.owner}/${config.repo}/issues/${number}#issuecomment-${comment.id}`}><time datetime={comment.created_at}>{issueTime(comment.created_at)}</time></a>{#if comment.updated_at !== comment.created_at}<span> · Edited {issueTime(comment.updated_at)}</span>{/if}</article>
    {/each}
  {/if}
  <p><a href={`https://github.com/${config.owner}/${config.repo}/issues/${number}`}>View incident on GitHub</a></p>
</section>
<footer><a href={config.path || "/"}>Back to status</a></footer>
<style>footer {margin-top: 2rem;} .incident-text {white-space: pre-wrap; overflow-wrap: anywhere;} h2 {line-height: 1.3; overflow-wrap: anywhere;}</style>
