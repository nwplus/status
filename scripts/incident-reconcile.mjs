import { episodeMarker, recoveryMarker, issuePayload, authorizeResolution } from "./incident-engine.mjs";
// save() is a non-force Git-ref CAS. A failed save fences the entire invocation.
export async function reconcile(state, {github, save, config, enabled = false}) {
  if (!enabled) return state;
  const issues = await github.listIssues(), errors = [];
  const persist = async () => {
    try {await save(state);} catch (error) {
      const fenced = new Error(error instanceof Error ? error.message : String(error), {cause: error});
      fenced.incidentFenceLost = true;
      throw fenced;
    }
  };
  for (const [slug, service] of Object.entries(state.services)) {
    const records = [...(service.pendingClosures || []), ...(service.episode ? [service.episode] : [])];
    for (const ep of records) {
      const pending = (service.pendingClosures || []).some((r) => r.id === ep.id);
      const retire = () => {service.pendingClosures = (service.pendingClosures || []).filter((r) => r.id !== ep.id);};
      try {
        const found = issues.filter((i) => !i.pull_request && i.body?.includes(episodeMarker(ep.id)));
        if (found.length > 1) throw new Error("Duplicate incident markers require operator review");
        let issue = found[0];
        if (issue && (issue.user?.login !== "github-actions[bot]" || !["status", slug, "incident-automation"].every((label) => issue.labels?.some((v) => (typeof v === "string" ? v : v.name) === label)))) throw new Error("Incident marker identity or labels changed; operator review required");
        if (ep.issue && (!issue || issue.number !== ep.issue)) throw new Error("Canonical incident missing; no automatic replacement");
        const createKey = "create:" + ep.id;
        if (!issue && state.operations[createKey]) throw new Error("Uncertain issue creation; reconcile existing intent before retry");
        if (!issue && !pending) {
          if (!ep.causes.some((kind) => service.signals[kind]?.valid && service.signals[kind].value === "bad")) continue;
          state.operations[createKey] = {phase: "attempted"}; await persist();
          issue = await github.createIssue(issuePayload(slug, ep, config));
          issues.push(issue);
        }
        if (!issue) {retire(); await persist(); continue;}
        ep.issue = issue.number;
        state.operations[createKey] = {phase: "confirmed", issue: issue.number}; await persist();
        if (issue.state === "closed") {
          if (pending) retire();
          else {
            ep.humanClosed = true;
            authorizeResolution(service, ep, issue.closed_at || new Date().toISOString(), "human-closure");
          }
          await persist(); continue;
        }
        if (!pending) {
          if (ep.humanClosed) {ep.humanClosed = false; await persist();}
          continue; // Reopening a GitHub issue is not a new source-qualified notification epoch.
        }
        const comments = await github.listComments(issue.number), marker = recoveryMarker(ep.id), key = "recover:" + ep.id;
        if (!comments.some((c) => c.body?.includes(marker))) {
          if (state.operations[key]) throw new Error("Uncertain recovery comment; reconcile existing intent before retry");
          state.operations[key] = {phase: "attempted"}; await persist();
          await github.createComment(issue.number, `${marker}\nStatus: Monitoring\n\nFresh trusted observations met the recovery requirement at ${ep.recoveredAt}. Closure of this episode is pending. Later qualifying failures are tracked separately; missing data was not counted as healthy.`);
        }
        state.operations[key] = {phase: "confirmed"}; await persist();
        // This immutable recovery targets only its own issue, never a later active episode's issue.
        await github.closeIssue(issue.number);
        retire(); await persist();
      } catch (error) {
        if (error.incidentFenceLost) throw error;
        errors.push(error); // A delivery failure for old A must not prevent safely opening new B.
      }
    }
  }
  if (errors.length) throw errors[0];
  return state;
}
