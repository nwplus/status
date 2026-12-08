import { episodeMarker, recoveryMarker, issuePayload } from "./incident-engine.mjs";
// save() is a non-force Git-ref CAS. Losing a race aborts before any subsequent side effect.
export async function reconcile(state, {github, save, config, enabled = false}) {
  if (!enabled) return state;
  const issues = await github.listIssues(); // Complete pagination is required, never search-index consistency.
  for (const [slug, service] of Object.entries(state.services)) {
    const ep = service.episode;
    if (!ep) continue;
    const found = issues.filter((i) => !i.pull_request && i.body?.includes(episodeMarker(ep.id)));
    if (found.length > 1) throw new Error("Duplicate incident markers require operator review");
    let issue = found[0];
    if (issue && (issue.user?.login !== "github-actions[bot]" || !["status", slug, "incident-automation"].every((label) => issue.labels?.some((v) => (typeof v === "string" ? v : v.name) === label)))) throw new Error("Incident marker identity or labels changed; operator review required");
    if (ep.issue && (!issue || issue.number !== ep.issue)) throw new Error("Canonical incident missing; no automatic replacement");
    const createKey = "create:" + ep.id;
    if (!issue && state.operations[createKey]) throw new Error("Uncertain issue creation; reconcile existing intent before retry");
    if (!issue && !ep.recoveredAt) {
      if (!ep.causes.some((kind) => service.signals[kind]?.valid && service.signals[kind].value === "bad")) continue;
      state.operations[createKey] = {phase: "attempted"};
      await save(state);
      // Never retry this POST. A lost response is reconciled by the marker on a later run.
      issue = await github.createIssue(issuePayload(slug, ep, config));
      issues.push(issue);
    }
    if (!issue) {service.episode = null; await save(state); continue;}
    ep.issue = issue.number;
    state.operations[createKey] = {phase: "confirmed", issue: issue.number};
    await save(state);
    if (issue.state === "closed") {
      if (ep.recoveredAt) service.episode = null;
      else ep.humanClosed = true;
      await save(state); continue;
    }
    if (ep.humanClosed) {ep.humanClosed = false; await save(state);}
    if (!ep.recoveredAt) continue;
    const comments = await github.listComments(issue.number), marker = recoveryMarker(ep.id);
    const key = "recover:" + ep.id;
    if (!comments.some((c) => c.body?.includes(marker))) {
      if (state.operations[key]) throw new Error("Uncertain recovery comment; reconcile existing intent before retry");
      state.operations[key] = {phase: "attempted"}; await save(state);
      await github.createComment(issue.number, `${marker}\nStatus: Resolved\n\nSubsequent fresh, trusted observations met the recovery requirement at ${ep.recoveredAt}. Monitoring data gaps were not counted as healthy.`);
    }
    state.operations[key] = {phase: "confirmed"}; await save(state);
    // PATCH is idempotent; the next run first reconciles the current issue state.
    await github.closeIssue(issue.number);
    service.episode = null; await save(state);
  }
  return state;
}
