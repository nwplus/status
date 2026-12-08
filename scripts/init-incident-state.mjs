import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { GitHub } from "./incident-github.mjs";
import { initialState, validateSettings } from "./incident-engine.mjs";
export async function initialize(github) {
  const existing = await github.request("/git/ref/heads/incident-state", {missing: true});
  if (existing) throw new Error("Incident state already exists; never reset it");
  const content = JSON.stringify(initialState());
  const tree = await github.request("/git/trees", {method: "POST", body: {tree: [{path: "state.json", mode: "100644", type: "blob", content}]}});
  const commit = await github.request("/git/commits", {method: "POST", body: {message: "Initialize incident reconciliation state", tree: tree.sha, parents: []}});
  try {await github.request("/git/refs", {method: "POST", body: {ref: "refs/heads/incident-state", sha: commit.sha}});}
  catch (error) {
    // A lost ref-create response must reconcile to this exact commit, never overwrite another initializer.
    const actual = await github.request("/git/ref/heads/incident-state", {missing: true});
    if (actual?.object?.sha !== commit.sha) throw error;
  }
  return commit.sha;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = JSON.parse(await readFile(".upptimerc.yml", "utf8")), settings = JSON.parse(await readFile("incident-automation.json", "utf8"));
  validateSettings(settings, config);
  if (!settings.enabled || process.env.INCIDENT_AUTOMATION_ENABLED !== "true") throw new Error("Explicit incident activation required before initialization");
  const sha = await initialize(new GitHub({repository: process.env.GITHUB_REPOSITORY, token: process.env.GH_TOKEN}));
  console.log("Initialized incident-state at " + sha);
}
