// Prometheus remote-write v1: protobuf WriteRequest, encoded as a raw Snappy block.
// Only a fixed metric and allowlisted service labels can leave this process.
const utf8 = (s) => Buffer.from(s, "utf8");
function uint(n) { const out = []; let v = BigInt(n); do {let b = Number(v & 127n); v >>= 7n; out.push(v ? b | 128 : b);} while (v); return Buffer.from(out); }
const field = (n, b) => Buffer.concat([uint(n * 8 + 2), uint(b.length), b]);
const label = (name, value) => Buffer.concat([field(1, utf8(name)), field(2, utf8(value))]);
export function metricBody(rows, allowedSlugs) {
  if (!Array.isArray(rows) || rows.length > 16) throw new Error("Invalid metric batch");
  const seen = new Set();
  const body = Buffer.concat(rows.map((row) => {
    if (!allowedSlugs.includes(row.service) || typeof row.service !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(row.service) || row.service.length > 80 || seen.has(row.service) || ![0, 1].includes(row.value) || !Number.isSafeInteger(row.at) || row.at <= 0) throw new Error("Invalid metric sample");
    seen.add(row.service);
    const value = Buffer.alloc(8); value.writeDoubleLE(row.value);
    const sample = Buffer.concat([Buffer.from([9]), value, Buffer.from([16]), uint(row.at)]);
    const labels = [["__name__", "nwplus_status_server_incident_active"], ["environment", "production"], ["service", row.service]];
    return field(1, Buffer.concat([...labels.map(([k, v]) => field(1, label(k, v))), field(2, sample)]));
  }));
  // A single uncompressed Snappy literal is valid and avoids adding a compressor dependency.
  if (!body.length) return Buffer.from([0]);
  const size = body.length - 1;
  const literal = body.length < 60 ? Buffer.from([size << 2]) : size < 256 ? Buffer.from([60 << 2, size]) : Buffer.from([61 << 2, size & 255, size >> 8]);
  return Buffer.concat([uint(body.length), literal, body]);
}
function attemptedActive(state, service) {
  return state.notificationSeries?.[service]?.active === true || state.metricOutbox?.some((row) => row.service === service && row.value === 1);
}
export function metricRows(state, observations, now, configuredSlugs) {
  return configuredSlugs.flatMap((service) => {
    const record = state.services[service], ep = record?.episode;
    const active = attemptedActive(state, service), known = state.notificationSeries?.[service];
    const recovered = observations[service]?.server.value === "healthy" && record?.signals.server.valid && record.signals.server.healthy >= 2 &&
      observations[service]?.probe.value === "healthy" && record?.signals.probe.valid;
    if (ep?.humanClosed || (ep ? !!ep.recoveredAt : recovered)) return [{service, value: 0, at: now}];
    // A potentially published series must not disappear while another service remains present.
    // Grafana MissingSeries eviction is distinct from whole-query NoData/KeepLast.
    if (active) return [{service, value: 1, at: now}];
    if (ep?.causes.includes("server") && !ep.recoveredAt) {
      if (observations[service]?.probe.value === "bad") return []; // Only NEW alerts are suppressed.
      return [{service, value: 1, at: now}];
    }
    // Refresh a previously authorized resolution, not an inferred healthy-service zero.
    if (known?.active === false) return [{service, value: 0, at: now}];
    return [];
  });
}
export function rememberMetricBatch(state, rows) {
  if (!Array.isArray(rows) || rows.some((r) => ![0, 1].includes(r.value) || !Number.isSafeInteger(r.at) || r.at <= 0 || typeof r.service !== "string")) throw new Error("Invalid persisted metric intent");
  state.notificationSeries ||= {};
  for (const row of rows) {
    const prior = state.notificationSeries[row.service];
    state.notificationSeries[row.service] = {active: row.value === 1,
      firstAttemptAt: prior?.active === (row.value === 1) && Number.isSafeInteger(prior.firstAttemptAt) ? prior.firstAttemptAt : row.at,
      lastAttemptAt: row.at};
  }
}
export async function publishMetrics(state, observations, now, slugs, {save, deliver}) {
  const pending = state.metricOutbox || [];
  metricBody(pending, slugs); // Validate old outboxes before interpreting a value as an authorized resolution.
  for (const [service, record] of Object.entries(state.notificationSeries || {})) {
    if (!slugs.includes(service) || !record || typeof record.active !== "boolean") throw new Error("Notification series requires operator reconciliation");
  }
  let pendingError = null;
  if (pending.length) {
    rememberMetricBatch(state, pending); // Includes old-format outboxes after restart.
    await save(state);
    try {await deliver(pending);}
    catch (error) {pendingError = error;}
    if (!pendingError) {state.metricOutbox = []; await save(state);}
  }
  const rows = metricRows(state, observations, now, slugs);
  if (!rows.length) {if (pendingError) throw pendingError; return;}
  // Save both the attempted-series latch and outbox BEFORE any new network request.
  // A newer authorized value supersedes a rejected/ambiguous old sample, not its lifecycle.
  state.metricOutbox = rows;
  rememberMetricBatch(state, rows);
  await save(state);
  await deliver(rows);
  state.metricOutbox = [];
  await save(state);
}
export async function deliverMetrics(rows, {url, user, token, allowedHost, fetchImpl = fetch}, allowedSlugs) {
  if (!rows.length) return;
  const dest = new URL(url);
  if (dest.protocol !== "https:" || dest.hostname !== allowedHost || !dest.hostname.endsWith(".grafana.net") || dest.port || dest.username || dest.password || dest.search || dest.hash || dest.pathname !== "/api/prom/push") throw new Error("Unapproved Grafana metrics endpoint");
  if (!user || !token) throw new Error("Grafana metrics:write credential required");
  const response = await fetchImpl(dest, {method: "POST", redirect: "error", signal: AbortSignal.timeout(10000),
    headers: {Authorization: "Basic " + Buffer.from(user + ":" + token).toString("base64"), "Content-Type": "application/x-protobuf", "Content-Encoding": "snappy", "X-Prometheus-Remote-Write-Version": "0.1.0"}, body: metricBody(rows, allowedSlugs)});
  if (!response.ok) throw new Error(`Grafana metric delivery failed (${response.status})`);
}
