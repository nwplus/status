import {validErrorHistory, ERROR_MAX_BYTES, errorTime} from "./error-history.mjs";
export async function readErrorHistory(history, heartbeat, manifest, slugs, now = Date.now()) {
  if (!heartbeat?.errorHistorySha256 && !manifest?.errorHistorySha256) return {state: "not-configured", history: null};
  const hash = heartbeat?.errorHistorySha256;
  if (!/^[0-9a-f]{64}$/.test(hash || "") || hash !== manifest?.errorHistorySha256 ||
      !history || !validErrorHistory(history, Date.parse(heartbeat.checkedAt), slugs) || history.checkedAt !== heartbeat.checkedAt || errorTime(history.checkedAt) > now)
    return {state: "invalid-history", history: null};
  const text = JSON.stringify(history);
  if (new TextEncoder().encode(text).length > ERROR_MAX_BYTES) return {state: "invalid-history", history: null};
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  if ([...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2,"0")).join("") !== hash) return {state: "invalid-history", history: null};
  const last = history.samples.at(-1);
  const stale = now - errorTime(history.checkedAt) >= 1200000 || (last && now - errorTime(last.checkedAt) >= 1200000);
  return {state: stale ? "stale" : history.state, history};
}
