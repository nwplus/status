import { detailedTimestampLabel } from "./status-time.mjs";
export const INCIDENT_POLL_MS = 300000;
const caches = new Map(), streams = new Map();
export const issueTime = detailedTimestampLabel;
const associations = new Set(["OWNER", "MEMBER", "COLLABORATOR", "CONTRIBUTOR", "FIRST_TIMER", "FIRST_TIME_CONTRIBUTOR", "MANNEQUIN", "NONE"]);
const maintainers = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const string = (s, n) => typeof s === "string" && s.length <= n;
const date = (s) => typeof s === "string" && Number.isFinite(Date.parse(s));
export function publicAuthor(user, association) {
  const valid = Number.isSafeInteger(user?.id) && user.id > 0 && typeof user.login === "string" &&
    /^[A-Za-z0-9][A-Za-z0-9-]{0,38}(?:\[bot\])?$/.test(user.login) && ["User", "Bot"].includes(user.type);
  return valid ? {id: user.id, login: user.login, type: user.type, association: associations.has(association) ? association : "UNKNOWN"} :
    {id: null, login: null, type: "Unknown", association: "UNKNOWN"};
}
const actionsBot = (a) => a?.id === 41898282 && a.login === "github-actions[bot]" && a.type === "Bot";
export function phaseAuthority(record, issue) {
  const a = record?.author;
  if (a?.type === "User" && Number.isSafeInteger(a.id) && a.id > 0 && /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(a.login || "") && maintainers.has(a.association)) return "Maintainer update";
  if (issue?.repository === "nwplus/status" && issue.labels.includes("incident-automation") && actionsBot(issue.author) && actionsBot(a)) return "Automation update";
  return "Discussion";
}
function directive(body) {
  const match = String(body || "").trim().split(/\r?\n/, 1)[0].match(/^Status:[ \t]*(Investigating|Identified|Monitoring)[ \t]*$/i);
  return match ? match[1][0].toUpperCase() + match[1].slice(1).toLowerCase() : null;
}
export function incidentPhase(issue, comments = []) {
  if (issue.labels.includes("maintenance")) return issue.state === "closed" ? "Completed" : "Scheduled";
  if (issue.state === "closed") return "Resolved";
  const labels = issue.labels.map((v) => v.toLowerCase());
  for (const phase of ["Monitoring", "Identified", "Investigating"]) if (labels.includes(phase.toLowerCase())) return phase;
  const candidates = [];
  if (phaseAuthority(issue, issue) !== "Discussion" && directive(issue.body)) {
    candidates.push({phase: directive(issue.body), at: Date.parse(issue.phaseBodyAt || issue.created_at), kind: 0, id: 0});
  }
  for (const comment of comments) if (phaseAuthority(comment, issue) !== "Discussion" && directive(comment.body)) {
    candidates.push({phase: directive(comment.body), at: Date.parse(comment.updated_at), kind: 1, id: comment.id});
  }
  // Comments win ties; issue.updated_at is NOT a body-edit timestamp.
  candidates.sort((a, b) => b.at - a.at || b.kind - a.kind || b.id - a.id);
  return candidates[0]?.phase || "Investigating";
}
export function publicIssue(i, repository = "nwplus/status") {
  if (!i || i.pull_request || !Number.isSafeInteger(i.number) || i.number <= 0 || !string(i.title, 1024) || !string(i.body ?? "", 65536) ||
      !["open", "closed"].includes(i.state) || !date(i.created_at) || !date(i.updated_at) || (i.state === "closed" && !date(i.closed_at)) || !Array.isArray(i.labels)) throw new Error("Invalid public incident");
  const labels = i.labels.map((x) => typeof x === "string" ? x : x?.name);
  if (labels.some((s) => !string(s, 100)) || (!labels.includes("status") && !labels.includes("maintenance"))) throw new Error("Not a public status incident");
  const start = (i.body || "").match(/^\s*start:\s*(.+)$/im)?.[1]?.trim(), end = (i.body || "").match(/^\s*end:\s*(.+)$/im)?.[1]?.trim();
  return {repository, author: publicAuthor(i.user, i.author_association), phaseBodyAt: i.created_at,
    start: date(start) ? start : null, end: date(end) ? end : null, number: i.number, title: i.title, body: (i.body || "").replace(/<!--[\s\S]*?-->/g, "").trim(), state: i.state,
    created_at: i.created_at, updated_at: i.updated_at, closed_at: i.closed_at || null, labels, comments: Number.isSafeInteger(i.comments) && i.comments >= 0 ? i.comments : null};
}
export function publicComment(c) {
  if (!Number.isSafeInteger(c?.id) || c.id <= 0 || !string(c.body ?? "", 65536) || !date(c.created_at) || !date(c.updated_at)) throw new Error("Invalid public comment");
  return {id: c.id, author: publicAuthor(c.user, c.author_association), body: (c.body || "").replace(/<!--[\s\S]*?-->/g, "").trim(), created_at: c.created_at, updated_at: c.updated_at};
}
export function createIncidentClient(config, fetchImpl = fetch, clock = () => Date.now()) {
  if (!/^[A-Za-z0-9-]+$/.test(config.owner) || !/^[A-Za-z0-9_.-]+$/.test(config.repo)) throw new Error("Invalid incident repository");
  const repository = config.owner + "/" + config.repo, base = "https://api.github.com/repos/" + repository;
  const cache = new Map(), inFlight = new Map(), bodyVersions = new Map();
  let retryAt = 0, requests = [], total = 0;
  async function readRequest(path) {
    const now = clock();
    requests = requests.filter((at) => at > now - 3600000);
    if (now < retryAt) throw new Error("Public incident requests temporarily rate limited");
    if (requests.length >= 48) {retryAt = requests[0] + 3600000; throw new Error("Local anonymous request budget reached");}
    const old = cache.get(path); requests.push(now); total++;
    const response = await fetchImpl(base + path, {cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10000),
      headers: {Accept: "application/vnd.github+json", ...(old?.etag ? {"If-None-Match": old.etag} : {})}});
    if ([403, 429].includes(response.status)) {
      const reset = Number(response.headers.get("x-ratelimit-reset")) * 1000, after = Number(response.headers.get("retry-after")) * 1000;
      retryAt = Math.max(now + 60000, Number.isFinite(reset) ? reset : 0, now + (Number.isFinite(after) ? after : 0));
      throw new Error("Public incident requests temporarily rate limited");
    }
    if (response.status === 304 && old) return {data: old.data, more: old.more};
    if (!response.ok) throw new Error("Incident update unavailable");
    const text = await response.text();
    if (new TextEncoder().encode(text).length > 2 * 1024 * 1024) throw new Error("Incident response too large");
    const data = JSON.parse(text), more = /rel="next"/.test(response.headers.get("link") || "");
    cache.set(path, {data, more, etag: response.headers.get("etag")}); return {data, more};
  }
  function request(path) {
    if (!inFlight.has(path)) inFlight.set(path, readRequest(path).finally(() => inFlight.delete(path)));
    return inFlight.get(path);
  }
  async function pages(path) {
    const all = [];
    for (let page = 1; page <= 10; page++) {
      const {data, more} = await request(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
      if (!Array.isArray(data)) throw new Error("Invalid incident collection");
      all.push(...data);
      if (!more && data.length < 100) return all;
    }
    throw new Error("Incident list incomplete; view full history on GitHub");
  }
  function projectIssue(raw) {
    const issue = publicIssue(raw, repository), prior = bodyVersions.get(issue.number);
    if (prior && Date.parse(issue.updated_at) < Date.parse(prior.updated_at)) throw new Error("Incident revision moved backwards");
    // Advance the body phase clock only when the actual directive changes, not on comment activity or copy edits.
    issue.phaseBodyAt = prior ? (directive(prior.body) !== directive(issue.body) ? issue.updated_at : prior.phaseBodyAt) : issue.created_at;
    bodyVersions.set(issue.number, issue);
    return issue;
  }
  const commentPages = async (n) => (await pages(`/issues/${n}/comments?sort=created&direction=asc`)).map(publicComment);
  const pollMs = (before) => Math.max(INCIDENT_POLL_MS, Math.ceil((total - before) * 3600000 / 36));
  return {
    async list() {
      const before = total, rows = await pages("/issues?state=all&sort=created&direction=desc");
      const issues = rows.filter((r) => !r.pull_request && r.labels?.some((x) => ["status", "maintenance"].includes(typeof x === "string" ? x : x?.name))).map(projectIssue);
      for (const issue of issues) {
        // Closed/maintenance phases and explicit maintainer-controlled phase labels need no comment read.
        const needsComments = issue.state === "open" && !issue.labels.includes("maintenance") && issue.comments !== 0 && !issue.labels.some((x) => /^(investigating|identified|monitoring)$/i.test(x));
        issue.phase = incidentPhase(issue, needsComments ? await commentPages(issue.number) : []);
      }
      return {issues, checkedAt: clock(), pollMs: pollMs(before)};
    },
    async detail(number) {
      if (!/^\d+$/.test(String(number)) || Number(number) < 1) throw new Error("Invalid incident number");
      const before = total, {data} = await request(`/issues/${number}`), comments = await commentPages(number), issue = projectIssue(data);
      return {issue, comments, phase: incidentPhase(issue, comments), checkedAt: clock(), pollMs: pollMs(before)};
    },
  };
}
// Active/history/maintenance share one list stream, cache, in-flight reads and request budget.
export function watchIncidents(config, number, listener) {
  const repo = config.owner + "/" + config.repo, key = repo + ":" + (number || "list");
  let stream = streams.get(key);
  if (!stream) {
    const client = caches.get(repo) || createIncidentClient(config); caches.set(repo, client);
    stream = {listeners: new Set(), value: {state: "loading", issues: [], comments: []}, stopped: false, timer: null};
    streams.set(key, stream);
    const refresh = async () => {
      try {stream.value = {...(number ? await client.detail(number) : await client.list()), state: "ready"};}
      catch {stream.value = {...stream.value, state: "unavailable"};}
      if (stream.stopped) return;
      for (const fn of stream.listeners) fn({...stream.value, primary: fn === [...stream.listeners][0]});
      stream.timer = setTimeout(refresh, stream.value.pollMs || INCIDENT_POLL_MS);
    };
    refresh();
  }
  stream.listeners.add(listener); listener({...stream.value, primary: listener === [...stream.listeners][0]});
  return () => {stream.listeners.delete(listener); for (const fn of stream.listeners) fn({...stream.value, primary: fn === [...stream.listeners][0]}); if (!stream.listeners.size) {stream.stopped = true; clearTimeout(stream.timer); streams.delete(key);}};
}
