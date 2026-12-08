import { Buffer } from "node:buffer";
export class GitHub {
  constructor({repository, token, fetchImpl = fetch}) {
    if (repository !== "nwplus/status") throw new Error("Unapproved incident repository");
    if (!token) throw new Error("GitHub token required");
    this.base = "https://api.github.com/repos/" + repository; this.token = token; this.fetch = fetchImpl;
  }
  async request(path, {method = "GET", body, missing = false} = {}) {
    const r = await this.fetch(this.base + path, {method, redirect: "error", signal: AbortSignal.timeout(20000),
      headers: {Authorization: "Bearer " + this.token, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "Content-Type": "application/json"},
      ...(body ? {body: JSON.stringify(body)} : {})});
    if (missing && r.status === 404) return null;
    if (!r.ok) throw new Error(`GitHub ${method} failed (${r.status})`);
    if (r.status === 204) return null;
    const text = await r.text(); if (Buffer.byteLength(text) > 4 * 1024 * 1024) throw new Error("GitHub response exceeds bound");
    return JSON.parse(text);
  }
  async pages(path) {
    const out = [];
    for (let page = 1; page <= 100; page++) {
      const rows = await this.request(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
      if (!Array.isArray(rows)) throw new Error("Invalid GitHub collection");
      out.push(...rows); if (rows.length < 100) return out;
    }
    throw new Error("GitHub pagination limit reached; no side effects allowed");
  }
  async requireLabels(slugs) {
    const labels = new Set((await this.pages("/labels")).map((row) => row.name));
    if (["status", "incident-automation", ...slugs].some((label) => !labels.has(label))) throw new Error("Required incident labels are missing; no automatic label provisioning");
  }
  listIssues() {return this.pages("/issues?state=all&sort=created&direction=desc");}
  listComments(n) {return this.pages(`/issues/${n}/comments`);}
  createIssue(body) {return this.request("/issues", {method: "POST", body});}
  createComment(n, body) {return this.request(`/issues/${n}/comments`, {method: "POST", body: {body}});}
  closeIssue(n) {return this.request(`/issues/${n}`, {method: "PATCH", body: {state: "closed", state_reason: "completed"}});}
}
export class StateStore {
  constructor(github, configuredSlugs) {this.github = github; this.slugs = configuredSlugs; this.head = null; this.branch = "incident-state";}
  async load() {
    const ref = await this.github.request("/git/ref/heads/" + this.branch, {missing: true});
    if (!ref) throw new Error("incident-state branch must be initialized explicitly before activation");
    this.head = ref.object.sha;
    const data = await this.github.request(`/contents/state.json?ref=${this.head}`);
    if (data.encoding !== "base64" || typeof data.content !== "string" || data.size > 512000) throw new Error("Invalid incident state envelope");
    const state = JSON.parse(Buffer.from(data.content, "base64").toString("utf8"));
    if (state.version !== 1 || !state.services || !state.operations || Object.keys(state.services).some((s) => !this.slugs.includes(s))) throw new Error("Invalid incident state; preserve and review");
    return state;
  }
  async save(state) {
    const content = JSON.stringify(state);
    if (Buffer.byteLength(content) > 512000) throw new Error("Incident state full; operator review required");
    const parent = this.head;
    const tree = await this.github.request("/git/trees", {method: "POST", body: {tree: [{path: "state.json", mode: "100644", type: "blob", content}]}});
    const commit = await this.github.request("/git/commits", {method: "POST", body: {message: "Record incident reconciliation state", tree: tree.sha, parents: [parent]}});
    // GitHub rejects a non-fast-forward update if another runner claimed this state first.
    await this.github.request("/git/refs/heads/" + this.branch, {method: "PATCH", body: {sha: commit.sha, force: false}});
    this.head = commit.sha;
  }
}
