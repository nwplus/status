import { detailedTimestampLabel } from "./status-time.mjs";
export const INCIDENT_POLL_MS = 300000;
const caches = new Map(), streams = new Map();
export const issueTime = detailedTimestampLabel;
export function incidentPhase(issue, comments = []) {
  if (issue.labels.includes("maintenance")) return issue.state === "closed" ? "Completed" : "Scheduled";
  if (issue.state === "closed") return "Resolved";
  const labels = issue.labels.map((v) => v.toLowerCase());
  for (const phase of ["Monitoring", "Identified", "Investigating"]) if (labels.includes(phase.toLowerCase())) return phase;
  for (const text of [{body: issue.body, updated_at: issue.updated_at}, ...comments].sort((a, b) => (Date.parse(b.updated_at || b.created_at) || 0) - (Date.parse(a.updated_at || a.created_at) || 0)).map((c) => c.body)) {
    const match = text.match(/^Status:\s*(Investigating|Identified|Monitoring)\s*$/im);
    if (match) return match[1][0].toUpperCase() + match[1].slice(1).toLowerCase();
  }
  return "Investigating";
}
const string = (s, n) => typeof s === "string" && s.length <= n;
function date(s) {return typeof s === "string" && Number.isFinite(Date.parse(s));}
export function publicIssue(i) {
  if (!i || i.pull_request || !Number.isSafeInteger(i.number) || i.number <= 0 || !string(i.title, 1024) || !string(i.body ?? "", 65536) ||
      !["open", "closed"].includes(i.state) || !date(i.created_at) || !date(i.updated_at) || (i.state === "closed" && !date(i.closed_at)) || !Array.isArray(i.labels)) throw new Error("Invalid public incident");
  const labels = i.labels.map((x) => typeof x === "string" ? x : x?.name);
  if (labels.some((s) => !string(s, 100)) || (!labels.includes("status") && !labels.includes("maintenance"))) throw new Error("Not a public status incident");
  const start = (i.body || "").match(/^\s*start:\s*(.+)$/im)?.[1]?.trim(), end = (i.body || "").match(/^\s*end:\s*(.+)$/im)?.[1]?.trim();
  return {start: date(start) ? start : null, end: date(end) ? end : null, number: i.number, title: i.title, body: (i.body || "").replace(/<!--[\s\S]*?-->/g, "").trim(), state: i.state,
    created_at: i.created_at, updated_at: i.updated_at, closed_at: i.closed_at || null, labels, comments: Number.isSafeInteger(i.comments) && i.comments >= 0 ? i.comments : 0};
}
export function publicComment(c) {
  if (!Number.isSafeInteger(c?.id) || c.id <= 0 || !string(c.body ?? "", 65536) || !date(c.created_at) || !date(c.updated_at)) throw new Error("Invalid public comment");
  return {id: c.id, body: (c.body || "").replace(/<!--[\s\S]*?-->/g, "").trim(), created_at: c.created_at, updated_at: c.updated_at};
}
export function createIncidentClient(config, fetchImpl = fetch, clock = () => Date.now()) {
  if (!/^[A-Za-z0-9-]+$/.test(config.owner) || !/^[A-Za-z0-9_.-]+$/.test(config.repo)) throw new Error("Invalid incident repository");
  const base = `https://api.github.com/repos/${config.owner}/${config.repo}`;
  const cache = new Map(); let retryAt = 0;
  async function request(path) {
    if (clock() < retryAt) throw new Error("Public incident requests temporarily rate limited");
    const old = cache.get(path);
    const response = await fetchImpl(base + path, {cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10000),
      headers: {Accept: "application/vnd.github+json", ...(old?.etag ? {"If-None-Match": old.etag} : {})}});
    if ([403, 429].includes(response.status)) {
      const reset = Number(response.headers.get("x-ratelimit-reset")) * 1000;
      const after = Number(response.headers.get("retry-after")) * 1000;
      retryAt = Math.max(clock() + 60000, Number.isFinite(reset) ? reset : 0, clock() + (Number.isFinite(after) ? after : 0));
      throw new Error("Public incident requests temporarily rate limited");
    }
    if (response.status === 304 && old) return {data: old.data, more: old.more};
    if (!response.ok) throw new Error("Incident update unavailable");
    const text = await response.text();
    if (new TextEncoder().encode(text).length > 2 * 1024 * 1024) throw new Error("Incident response too large");
    const data = JSON.parse(text), link = response.headers.get("link") || "", more = /rel="next"/.test(link);
    const etag = response.headers.get("etag");
    cache.set(path, {data, more, etag}); return {data, more};
  }
  async function pages(path) {
    const all = [];
    for (let page = 1; page <= 10; page++) {
      const {data, more} = await request(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
      if (!Array.isArray(data)) throw new Error("Invalid incident collection");
      all.push(...data);
      if (!more && data.length < 100) return all;
      if (!more && data.length === 100) continue; // Also safe with proxies that omit Link.
    }
    throw new Error("Incident list incomplete; view full history on GitHub");
  }
  return {
    async list() {const rows = await pages("/issues?state=all&sort=created&direction=desc"); return {issues: rows.filter((r) => !r.pull_request && r.labels?.some((x) => ["status", "maintenance"].includes(typeof x === "string" ? x : x?.name))).map(publicIssue), checkedAt: clock()};},
    async detail(number) {
      if (!/^\d+$/.test(String(number)) || Number(number) < 1) throw new Error("Invalid incident number");
      const {data} = await request(`/issues/${number}`), rows = await pages(`/issues/${number}/comments?sort=created&direction=asc`);
      return {issue: publicIssue(data), comments: rows.map(publicComment), checkedAt: clock()};
    },
  };
}
// Home active/history views share one list request and polling timer. Detail uses two requests per poll.
export function watchIncidents(config, number, listener) {
  const repo = config.owner + "/" + config.repo, key = repo + ":" + (number || "list");
  let stream = streams.get(key);
  if (!stream) {
    const client = caches.get(repo) || createIncidentClient(config); caches.set(repo, client);
    stream = {listeners: new Set(), value: {state: "loading", issues: [], comments: []}, stopped: false, timer: null};
    streams.set(key, stream);
    const refresh = async () => {
      try {
        const value = number ? await client.detail(number) : await client.list();
        stream.value = {...value, state: "ready"};
      } catch {stream.value = {...stream.value, state: "unavailable"};}
      if (stream.stopped) return;
      for (const fn of stream.listeners) fn({...stream.value, primary: fn === [...stream.listeners][0]});
      stream.timer = setTimeout(refresh, INCIDENT_POLL_MS);
    };
    refresh();
  }
  stream.listeners.add(listener); listener({...stream.value, primary: listener === [...stream.listeners][0]});
  return () => {stream.listeners.delete(listener); for (const fn of stream.listeners) fn({...stream.value, primary: fn === [...stream.listeners][0]}); if (!stream.listeners.size) {stream.stopped = true; clearTimeout(stream.timer); streams.delete(key);}};
}
