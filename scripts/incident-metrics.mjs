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
export function metricRows(state, observations, now, configuredSlugs) {
  return configuredSlugs.flatMap((service) => {
    const record = state.services[service], ep = record?.episode;
    // Absence, unknown or no traffic cannot resolve an existing Grafana alert.
    if (ep?.causes.includes("server") && !ep.humanClosed) {
      // A concurrently failing HTTP probe already has a Grafana-owned outage alert.
      // Never send a false recovery zero to silence an earlier server alert.
      if (observations[service]?.probe.value === "bad") return [];
      return [{service, value: 1, at: now}];
    }
    if (observations[service]?.server.value === "healthy" && record?.signals.server.healthy >= 2) return [{service, value: 0, at: now}];
    if (ep?.humanClosed) return [{service, value: 0, at: now}];
    return [];
  });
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
