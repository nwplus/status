import { createHash } from "node:crypto";
import { validErrorHistory, errorTime } from "./error-history.mjs";
import { isSummaryFresh } from "./monitor-data.mjs";
export const defaults = Object.freeze({ sustainMs: 600000, maxGapMs: 450000, freshnessMs: 450000, minRequests: 20, errorRatio: 0.05, recoveryObservations: 2 });
export const initialState = () => ({version: 1, services: {}, operations: {}});
const digest = (s) => createHash("sha256").update(s).digest("hex");
const time = (s) => Number.isFinite(errorTime(s)) ? errorTime(s) : NaN;
export function validateSettings(c, config) {
  if (!c || c.version !== 1 || typeof c.enabled !== "boolean" || !Array.isArray(c.serverSiteSlugs) ||
      new Set(c.serverSiteSlugs).size !== c.serverSiteSlugs.length || c.serverSiteSlugs.some((s) => !config.sites.some((x) => x.slug === s))) throw new Error("Invalid incident settings");
  const p = {...defaults, ...c.thresholds};
  for (const k of ["sustainMs", "maxGapMs", "freshnessMs", "minRequests", "recoveryObservations"]) if (!Number.isSafeInteger(p[k]) || p[k] <= 0) throw new Error("Invalid incident threshold");
  if (p.sustainMs < 600000 || p.maxGapMs > 450000 || p.freshnessMs > 450000 || p.minRequests < 20 || p.recoveryObservations < 2 || !Number.isFinite(p.errorRatio) || p.errorRatio < 0.05 || p.errorRatio > 1) throw new Error("Unsafe incident threshold");
  return p;
}
// This boundary accepts only a coherent publication from the reviewed publisher, not browser reports.
export async function observation(config, publication, errorHistory, now, settings) {
  const p = validateSettings(settings, config), h = publication.heartbeat;
  const valid = h?.publisher === "grafana-cloud-status-publisher/v1" && await isSummaryFresh(config, publication.summaryText, h, publication, now);
  const errorsValid = valid && h.errorHistoryCollectionState === "written" && errorHistory?.state === "ready" &&
    validErrorHistory(errorHistory, now, config.sites.map((s) => s.slug)) && errorHistory.checkedAt === h.checkedAt &&
    h.errorHistorySha256 === digest(JSON.stringify(errorHistory));
  const sample = errorsValid ? errorHistory.samples.at(-1) : null;
  return Object.fromEntries(config.sites.map(({slug}) => {
    const effective = h?.sites?.find((s) => s.slug === slug);
    // Older publisher versions have no application impact; then the effective status is a probe.
    const raw = h?.httpProbes?.find((s) => s.slug === slug) ?? (!h?.applicationImpact ? effective : null);
    const t = time(raw?.checkedAt);
    const fresh = valid && Number.isFinite(t) && t <= now && now - t <= p.freshnessMs && ["up", "down"].includes(raw?.status);
    const serverTime = time(sample?.checkedAt), lastObserved = time(sample?.server?.lastObservedAt);
    const serverValid = errorsValid && settings.serverSiteSlugs.includes(slug) && errorHistory.siteSlugs.includes(slug) && sample?.window.complete === true &&
      Number.isFinite(serverTime) && serverTime <= now && now - serverTime <= p.freshnessMs && Number.isFinite(lastObserved) &&
      serverTime - lastObserved <= 300000 && sample.server.requestCount >= p.minRequests;
    return [slug, {
      probe: {at: fresh ? raw.checkedAt : null, value: fresh ? (raw.status === "down" ? "bad" : "healthy") : "unknown"},
      server: {at: serverValid ? sample.checkedAt : null, activityAt: serverValid ? sample.server.lastObservedAt : null,
        value: serverValid ? (sample.server.error5xxCount / sample.server.requestCount >= p.errorRatio ? "bad" : sample.server.throttle429Count / sample.server.requestCount >= p.errorRatio ? "unknown" : "healthy") : "unknown"},
    }];
  }));
}
function advance(prior = {}, row, now, p) {
  const out = {...prior};
  const t = time(row?.at), prev = time(prior.at);
  if (!row || row.value === "unknown" || !Number.isFinite(t) || t > now || now - t > p.freshnessMs) return {...out, badSince: null, healthy: 0, valid: false};
  if (Number.isFinite(prev) && t <= prev) {
    // A duplicate is not a new healthy or unhealthy observation. A changed replay is unknown.
    if (t < prev || row.value !== prior.value) return {...out, badSince: null, healthy: 0, valid: false};
    return out;
  }
  const consecutive = prior.valid && Number.isFinite(prev) && t - prev <= p.maxGapMs;
  const newActivity = !row.activityAt || row.activityAt !== prior.activityAt;
  out.at = row.at; out.activityAt = row.activityAt || null; out.value = row.value; out.valid = true;
  out.badSince = row.value === "bad" ? (consecutive && prior.value === "bad" ? prior.badSince : row.at) : null;
  out.healthy = row.value === "healthy" && newActivity ? (consecutive && prior.value === "healthy" ? prior.healthy || 0 : 0) + 1 : 0;
  return out;
}
export function authorizeResolution(service, episode, at, reason = "trusted-recovery") {
  // An old delivery completion must never replace a newer source-qualified activation.
  if (service.notification && service.notification.episodeId !== episode.id) return;
  const transition = {state: "resolved", episodeId: episode.id, at, reason};
  service.notification = transition;
  service.lastResolution = transition;
}
function queueRecovery(service, episode, at) {
  episode.recoveredAt ||= at;
  service.pendingClosures ||= [];
  if (!service.pendingClosures.some((record) => record.id === episode.id)) service.pendingClosures.push(episode);
  authorizeResolution(service, episode, episode.recoveredAt);
  service.episode = null;
}
export function evaluate(state, observations, now, settings = defaults) {
  if (state?.version !== 1 || !state.services || !state.operations) throw new Error("Invalid durable incident state");
  const next = structuredClone(state), p = {...defaults, ...settings};
  for (const [slug, rows] of Object.entries(observations)) {
    const service = next.services[slug] ||= {signals: {}, episode: null};
    // Preserve an already-authorized recovery from an older persisted state too.
    if (service.episode?.recoveredAt) queueRecovery(service, service.episode, service.episode.recoveredAt);
    for (const kind of ["probe", "server"]) {
      const signal = advance(service.signals[kind], rows[kind], now, p);
      const resolvedAt = time(service.lastResolution?.at);
      // A different cause may already be bad when an epoch resolves. Require a fresh
      // post-resolution streak instead of permanently rejecting its older start.
      if (signal.valid && signal.value === "bad" && time(signal.badSince) <= resolvedAt && time(signal.at) > resolvedAt) signal.badSince = signal.at;
      service.signals[kind] = signal;
    }
    const triggering = ["probe", "server"].filter((kind) => {
      const signal = service.signals[kind];
      return signal.valid && signal.value === "bad" && signal.badSince && time(signal.at) - time(signal.badSince) >= p.sustainMs;
    });
    const active = service.episode;
    if (active) {
      active.causes = [...new Set([...active.causes, ...triggering])].sort();
      const recovered = service.signals.probe.valid && service.signals.probe.value === "healthy" && active.causes.every((kind) => service.signals[kind].valid && service.signals[kind].value === "healthy" && service.signals[kind].healthy >= p.recoveryObservations);
      if (recovered) queueRecovery(service, active, new Date(now).toISOString());
    } else if (triggering.length) {
      const startedAt = triggering.map((kind) => service.signals[kind].badSince).sort()[0];
      // A resolved epoch cannot reactivate. A later epoch needs a new sustained source streak.
      if (service.lastResolution && time(startedAt) <= time(service.lastResolution.at)) continue;
      const id = digest(slug + ":" + startedAt).slice(0, 24);
      service.episode = {id, startedAt, causes: triggering, issue: null, recoveredAt: null};
      service.notification = {state: "active", episodeId: id, at: new Date(now).toISOString(), reason: "qualified-failure"};
    }
  }
  return next;
}
export const episodeMarker = (id) => `<!-- nwplus-incident:${id} -->`;
export const recoveryMarker = (id) => `<!-- nwplus-recovered:${id} -->`;
export function issuePayload(slug, episode, config) {
  const name = config.sites.find((s) => s.slug === slug)?.name || slug;
  return {title: `${name}: investigating service disruption`, labels: ["status", slug, "incident-automation"],
    body: `${episodeMarker(episode.id)}\nStatus: Investigating\n\nWe are investigating a sustained ${episode.causes.includes("probe") ? "availability failure" : "server-error increase"} affecting ${name}.\n\nFirst qualifying observation: ${episode.startedAt}\n\nUpdates will be posted here. Automated recovery requires subsequent healthy observations; missing data is not recovery.`};
}
