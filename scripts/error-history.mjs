export const ERROR_RETENTION_MS = 7 * 86400000;
export const ERROR_MAX_SAMPLES = 2016;
export const ERROR_MAX_BYTES = 700 * 1024;
export const ERROR_GAP_MS = 450000;
const states = new Set(["ready", "not-configured", "unavailable", "stale", "malformed", "invalid-config", "invalid-history", "out-of-order"]);
const count = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 1e12;
const exact = (o, keys) => o && typeof o === "object" && !Array.isArray(o) && Object.keys(o).sort().join() === keys.split(" ").sort().join();
export const errorTime = (s) => typeof s === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s ? Date.parse(s) : NaN;
const bytes = (v) => new TextEncoder().encode(JSON.stringify(v)).length;
const targetKey = (slugs) => [...slugs].sort().join(",");
function validTargetTransition(change, history) {
  return exact(change, "checkedAt previousSiteSlugs previousSampleCheckedAt") &&
    Number.isFinite(errorTime(change.checkedAt)) && errorTime(change.checkedAt) <= errorTime(history.checkedAt) &&
    history.siteSlugs.length > 0 && Array.isArray(change.previousSiteSlugs) && change.previousSiteSlugs.length > 0 && change.previousSiteSlugs.length <= 16 &&
    new Set(change.previousSiteSlugs).size === change.previousSiteSlugs.length &&
    change.previousSiteSlugs.every((s) => typeof s === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s)) &&
    targetKey(change.previousSiteSlugs) !== targetKey(history.siteSlugs) &&
    (change.previousSampleCheckedAt === null || (Number.isFinite(errorTime(change.previousSampleCheckedAt)) && errorTime(change.previousSampleCheckedAt) <= errorTime(change.checkedAt)));
}
export function validErrorSample(p, end) {
  if (!exact(p, "checkedAt window server reported") || !exact(p.window, "startedAt complete") ||
      !exact(p.server, "requestCount error5xxCount throttle429Count client4xxCount lastObservedAt") ||
      !exact(p.reported, "eventCount batchCount bytes startedAt lastReceivedAt")) return false;
  const t = errorTime(p.checkedAt), start = errorTime(p.window.startedAt), rStart = errorTime(p.reported.startedAt);
  const s = p.server, r = p.reported;
  const observed = s.lastObservedAt === null ? null : errorTime(s.lastObservedAt);
  const received = r.lastReceivedAt === null ? null : errorTime(r.lastReceivedAt);
  return Number.isFinite(t) && t <= end && t >= end - ERROR_RETENTION_MS &&
    Number.isFinite(start) && start <= t && start >= t - 900000 &&
    p.window.complete === (t - start === 900000) && Number.isFinite(rStart) && rStart <= t && rStart > t - 3600000 &&
    [s.requestCount, s.error5xxCount, s.throttle429Count, s.client4xxCount, r.eventCount, r.batchCount, r.bytes].every(count) &&
    s.error5xxCount + s.client4xxCount <= s.requestCount && s.throttle429Count <= s.client4xxCount &&
    (observed === null ? s.requestCount === 0 : Number.isFinite(observed) && observed <= t && (s.requestCount === 0 || observed >= start)) &&
    r.batchCount <= 300 && r.eventCount <= r.batchCount * 50 &&
    (received === null ? r.eventCount === 0 : r.eventCount > 0 && Number.isFinite(received) && received >= rStart && received <= t);
}
export function projectErrorSample(payload) {
  const {checkedAt, window: w, server: s, reported: r} = payload;
  return {checkedAt: new Date(checkedAt).toISOString(), window: {startedAt: new Date(w.startedAt).toISOString(), complete: w.complete},
    server: {requestCount: s.requestCount, error5xxCount: s.error5xxCount, throttle429Count: s.throttle429Count, client4xxCount: s.client4xxCount, lastObservedAt: s.lastObservedAt === null ? null : new Date(s.lastObservedAt).toISOString()},
    reported: {eventCount: r.eventCount, batchCount: r.batchCount, bytes: r.bytes, startedAt: new Date(r.window.startedAt).toISOString(), lastReceivedAt: r.lastReceivedAt === null ? null : new Date(r.lastReceivedAt).toISOString()}};
}
export function validErrorHistory(h, end = Date.now(), slugs = null) {
  const hasTransition = !!h && Object.hasOwn(h, "targetTransition");
  if (!exact(h, "schemaVersion checkedAt retentionSeconds maxSamples maxBytes pollSeconds siteSlugs state samples" + (hasTransition ? " targetTransition" : "")) ||
      h.schemaVersion !== 1 || !Number.isFinite(errorTime(h.checkedAt)) || errorTime(h.checkedAt) > end ||
      h.retentionSeconds !== ERROR_RETENTION_MS / 1000 || h.maxSamples !== ERROR_MAX_SAMPLES || h.maxBytes !== ERROR_MAX_BYTES ||
      h.pollSeconds !== 300 || !states.has(h.state) || !Array.isArray(h.siteSlugs) || h.siteSlugs.length > 16 ||
      new Set(h.siteSlugs).size !== h.siteSlugs.length || h.siteSlugs.some((s) => typeof s !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s)) ||
      (slugs && h.siteSlugs.some((s) => !slugs.includes(s))) || !Array.isArray(h.samples) || h.samples.length > ERROR_MAX_SAMPLES || bytes(h) > ERROR_MAX_BYTES) return false;
  if (hasTransition && !validTargetTransition(h.targetTransition, h)) return false;
  let prior = hasTransition && h.targetTransition.previousSampleCheckedAt !== null ? errorTime(h.targetTransition.previousSampleCheckedAt) : -Infinity;
  return h.samples.every((p) => {
    const t = errorTime(p?.checkedAt);
    const ok = validErrorSample(p, errorTime(h.checkedAt)) && t > prior && (!hasTransition || t >= errorTime(h.targetTransition.checkedAt));
    prior = t; return ok;
  });
}
export function buildErrorHistory(previous, sample, now, siteSlugs, state = "ready", scopeObservedAt = now) {
  const record = {schemaVersion: 1, checkedAt: new Date(now).toISOString(), retentionSeconds: ERROR_RETENTION_MS / 1000,
    maxSamples: ERROR_MAX_SAMPLES, maxBytes: ERROR_MAX_BYTES, pollSeconds: 300, siteSlugs: [...siteSlugs].sort(), state, samples: []};
  if (!siteSlugs.length) { record.state = state === "invalid-config" ? state : "not-configured"; return record; }
  if (previous) {
    if (!validErrorHistory(previous, now)) {
      record.state = "invalid-history"; return record;
    }
    if (targetKey(previous.siteSlugs) !== targetKey(siteSlugs)) {
      // A verified binding change starts a new scope, never relabels old samples.
      record.targetTransition = {checkedAt: new Date(scopeObservedAt).toISOString(), previousSiteSlugs: [...previous.siteSlugs].sort(),
        previousSampleCheckedAt: previous.samples.at(-1)?.checkedAt ?? previous.targetTransition?.previousSampleCheckedAt ?? null};
    } else {
      record.samples = previous.samples.filter((p) => errorTime(p.checkedAt) >= now - ERROR_RETENTION_MS);
      if (previous.targetTransition) record.targetTransition = structuredClone(previous.targetTransition);
    }
  }
  if (sample) {
    if (!validErrorSample(sample, now) || now - errorTime(sample.checkedAt) > 1200000) record.state = "malformed";
    else {
      const last = record.samples.at(-1);
      const watermark = last?.checkedAt ?? record.targetTransition?.previousSampleCheckedAt;
      const inScope = !record.targetTransition || errorTime(sample.checkedAt) >= errorTime(record.targetTransition.checkedAt);
      if (inScope && (!watermark || errorTime(sample.checkedAt) > errorTime(watermark))) record.samples.push(structuredClone(sample));
      else if (!last || sample.checkedAt !== last.checkedAt || JSON.stringify(sample) !== JSON.stringify(last)) record.state = "out-of-order";
    }
  }
  record.samples = record.samples.slice(-ERROR_MAX_SAMPLES);
  const sizes = record.samples.map((p) => bytes(p));
  let size = bytes({...record, samples: []}) + sizes.reduce((a, b) => a + b, 0) + Math.max(0, sizes.length - 1);
  let drop = 0;
  while (size > ERROR_MAX_BYTES && drop < sizes.length) { size -= sizes[drop] + (drop + 1 < sizes.length ? 1 : 0); drop++; }
  record.samples = record.samples.slice(drop);
  return record;
}
export function errorSeries(samples, min, max, kind = "server") {
  const rows = [];
  let last = null;
  for (const p of samples.filter((p) => errorTime(p.checkedAt) >= min && errorTime(p.checkedAt) <= max)) {
    const x = errorTime(p.checkedAt);
    const reset = last && (kind === "browser" ? p.reported.startedAt !== last.reported.startedAt : errorTime(p.window.startedAt) > errorTime(last.checkedAt));
    if (last && (x - errorTime(last.checkedAt) > ERROR_GAP_MS || reset)) rows.push({x: x - 1, y: null, throttle: null, browser: null});
    rows.push({x, y: p.server.requestCount ? p.server.error5xxCount / p.server.requestCount * 100 : null,
      throttle: p.server.requestCount ? p.server.throttle429Count / p.server.requestCount * 100 : null,
      browser: p.reported.eventCount, sample: p});
    last = p;
  }
  return rows;
}
