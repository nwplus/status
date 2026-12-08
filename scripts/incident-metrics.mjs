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
function rowFor(service, value, now, episodeId = null) {return {service, value, at: now, episodeId};}
function pendingEpoch(state, service, row) {
  if (Object.hasOwn(row, "episodeId")) return row.episodeId;
  const record = state.services[service], life = record?.notification, known = state.notificationSeries?.[service];
  if (record?.lastResolution && life?.state === "active" && life.episodeId !== record.lastResolution.episodeId) throw new Error("Legacy metric intent spans epochs; operator reconciliation required");
  return known?.episodeId || life?.episodeId || record?.episode?.id || null;
}
export function metricRows(state, observations, now, configuredSlugs) {
  return configuredSlugs.flatMap((service) => {
    const record = state.services[service], life = record?.notification, known = state.notificationSeries?.[service];
    if (life?.state === "resolved") return [rowFor(service, 0, now, life.episodeId)];
    if (life?.state === "active" && record.episode?.id === life.episodeId && record.episode.causes.includes("server")) {
      // A resolved epoch is terminal even if an old retained record or replay says active.
      if (known?.resolvedEpisodeId === life.episodeId) return [rowFor(service, 0, now, life.episodeId)];
      const attempted = (known?.active === true && known.episodeId === life.episodeId) ||
        state.metricOutbox?.some((r) => r.service === service && r.value === 1 && pendingEpoch(state, service, r) === life.episodeId);
      if (attempted || observations[service]?.probe.value !== "bad") return [rowFor(service, 1, now, life.episodeId)];
      // NEW B is probe-suppressed; finishing a previously authorized A resolution cannot silence B's probe alert.
      if (record.lastResolution) return [rowFor(service, 0, now, record.lastResolution.episodeId)];
      return [];
    }
    if (record?.lastResolution) return [rowFor(service, 0, now, record.lastResolution.episodeId)];
    // Legacy active transport state can keep its heartbeat, never create an activation from episode presence.
    const legacyPending = state.metricOutbox?.find((r) => r.service === service && r.value === 1);
    const recovered = observations[service]?.server.value === "healthy" && record?.signals.server.valid && record.signals.server.healthy >= 2 &&
      observations[service]?.probe.value === "healthy" && record?.signals.probe.valid;
    if (record?.episode?.humanClosed || recovered) return [rowFor(service, 0, now, known?.episodeId || null)];
    if (known?.active) return [rowFor(service, 1, now, known.episodeId || null)];
    if (known?.active === false) return [rowFor(service, 0, now, known.episodeId || null)];
    if (legacyPending) return [rowFor(service, 1, now, pendingEpoch(state, service, legacyPending))];
    return [];
  });
}
export function rememberMetricBatch(state, rows) {
  if (!Array.isArray(rows) || rows.some((r) => ![0, 1].includes(r.value) || !Number.isSafeInteger(r.at) || r.at <= 0 || typeof r.service !== "string" || (r.episodeId !== null && typeof r.episodeId !== "string"))) throw new Error("Invalid persisted metric intent");
  state.notificationSeries ||= {};
  for (const row of rows) {
    const prior = state.notificationSeries[row.service];
    state.notificationSeries[row.service] = {active: row.value === 1, episodeId: row.episodeId,
      resolvedEpisodeId: row.value === 0 && row.episodeId ? row.episodeId : prior?.resolvedEpisodeId || null,
      firstAttemptAt: prior?.active === (row.value === 1) && prior.episodeId === row.episodeId && Number.isSafeInteger(prior.firstAttemptAt) ? prior.firstAttemptAt : row.at,
      lastAttemptAt: row.at};
  }
}
export async function publishMetrics(state, observations, now, slugs, {save, deliver}) {
  const pending = state.metricOutbox || [];
  metricBody(pending, slugs);
  if (pending.some((r) => Object.hasOwn(r, "episodeId") && r.episodeId !== null && (typeof r.episodeId !== "string" || !/^[a-z0-9-]{1,80}$/.test(r.episodeId)))) throw new Error("Invalid persisted metric epoch");
  for (const [service, record] of Object.entries(state.notificationSeries || {})) {
    if (!slugs.includes(service) || !record || typeof record.active !== "boolean") throw new Error("Notification series requires operator reconciliation");
  }
  // Reconcile old transport intent against current durable authorization BEFORE replay.
  const desired = metricRows(state, observations, now, slugs), byService = new Map(desired.map((r) => [r.service, r]));
  const compatible = pending.map((r) => ({...r, episodeId: pendingEpoch(state, r.service, r)})).filter((r) => {
    const current = byService.get(r.service);
    return current && current.value === r.value && current.episodeId === r.episodeId;
  });
  let pendingError = null;
  if (pending.length) {
    state.metricOutbox = compatible;
    rememberMetricBatch(state, compatible);
    await save(state); // Obsolete A intents retire atomically; they cannot resolve or reactivate B.
    if (compatible.length) {
      try {await deliver(compatible);} catch (error) {pendingError = error;}
      if (!pendingError) {state.metricOutbox = []; await save(state);}
    }
  }
  const rows = metricRows(state, observations, now, slugs);
  if (!rows.length) {if (pendingError) throw pendingError; return;}
  state.metricOutbox = rows;
  rememberMetricBatch(state, rows);
  await save(state); // Both epoch-aware outbox and attempted-series state precede delivery.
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
