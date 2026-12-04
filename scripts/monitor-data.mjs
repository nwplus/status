export const MONITOR_PUBLISHER = "grafana-cloud-status-publisher/v1";

export async function isSummaryFresh(config, summaryText, heartbeat, now = Date.now()) {
  if (heartbeat?.publisher !== MONITOR_PUBLISHER || heartbeat.publisherVersion !== 1 || !Number.isInteger(heartbeat.publisherWindowKey)) return false;
  const age = now - Date.parse(heartbeat?.checkedAt);
  if (!Number.isFinite(age) || age < 0 || age >= 20 * 60 * 1000) return false;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(summaryText));
  const hash = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  if (heartbeat.summarySha256 !== hash) return false;
  const summary = JSON.parse(summaryText);
  if (!Array.isArray(summary) || summary.length !== config.sites.length) return false;
  return config.sites.every((site) => {
    const entries = summary.filter((entry) => entry.slug === site.slug);
    const checks = heartbeat.sites?.filter((entry) => entry.slug === site.slug) || [];
    if (entries.length !== 1 || checks.length !== 1) return false;
    const [entry] = entries;
    const [check] = checks;
    const checkAge = now - Date.parse(check.checkedAt);
    return entry.url === site.url && check.url === site.url && check.status === entry.status &&
      ["up", "down", "degraded"].includes(entry.status) && checkAge >= 0 && checkAge < 20 * 60 * 1000;
  });
}

export async function loadStatus(config) {
  const base = `https://raw.githubusercontent.com/${config.owner}/${config.repo}/main/history`;
  const summaryResponse = await fetch(`${base}/summary.json`, { cache: "no-store" });
  if (!summaryResponse.ok) throw new Error("Status summary unavailable");
  const summaryText = await summaryResponse.text();
  const sites = JSON.parse(summaryText);
  if (!Array.isArray(sites)) throw new Error("Invalid status summary");
  let fresh = false;
  try {
    const response = await fetch(`${base}/monitoring.json`, { cache: "no-store" });
    if (response.ok) fresh = await isSummaryFresh(config, summaryText, await response.json());
  } catch { /* A missing or invalid heartbeat leaves the last recorded values unknown. */ }
  const completeSites = config.sites.map((configuredSite) => {
    const current = sites.find((site) => site.slug === configuredSite.slug);
    return current || { ...configuredSite, status: "unknown", code: 0 };
  });
  return { sites: completeSites, fresh };
}
