# Error history contract, version 1

Local implementation, not deployed or activated. The publisher and consumer carry
identical `error-history.mjs` validators and `fixtures/error-snapshot-v1.json`.
Publisher source: `infra/monitoring/status-publisher/src/`; consumer: `scripts/`.

`history/error-history.json` is a single JSON object. `schemaVersion: 1`,
`checkedAt` is the publisher observation time (UTC ISO milliseconds),
`pollSeconds: 300`, `retentionSeconds: 604800`, `maxSamples: 2016`,
`maxBytes: 716800`, `siteSlugs` is the explicit display target list and `state`
is ready, not-configured, unavailable, stale, malformed, invalid-config,
invalid-history or out-of-order. `samples` are strictly increasing by the API's
original `checkedAt`; exact duplicates are ignored. Changed duplicate timestamps
and older samples are not accepted. Invalid prior history is replaced with an
explicit invalid-history empty record, never silently blessed or backfilled.

Each sample contains only `checkedAt`, `window: {startedAt, complete}`,
`server: {requestCount, error5xxCount, throttle429Count, client4xxCount,
lastObservedAt}`, and `reported: {eventCount, batchCount, bytes, startedAt,
lastReceivedAt}`. Nullable last-observed times stay null. Counts are safe integers
from 0 to 10^12. All timestamps are canonical UTC ISO milliseconds. Server
windows are rolling 900 seconds; reported windows are rolling 3600 seconds.
Origins and completeness retain warm-up/restart evidence. These overlapping
samples MUST NOT be summed as five-minute totals. No request payloads, identities,
messages, stacks, paths, URLs or arbitrary dimensions are retained.

Retention removes samples older than seven days, then keeps the latest 2016,
then removes oldest samples until the complete UTF-8 JSON is at most 700 KiB.
This is up to seven days, not promised coverage: sample size, skipped polls,
optional-source failures and restarts shorten it. Contents API base64 envelope
is bounded at 1,000,000 bytes before parsing; decoded content is bounded at
716800 bytes, below GitHub's 1 MiB inline limit. No historical backfill.

`ERROR_HISTORY_SITE_SLUGS` enables display independently of
`APPLICATION_IMPACT_SITE_SLUGS`. Both default empty. Display reuses the existing
`APPLICATION_IMPACT_URL` and HTTPS allowlist, timeout, 8 KiB read and validation.
Display alone never enables impact. A shared source is read once. Disabled:
31 clean calls; impact only: 32; display (with or without impact): 33, including
one bounded history read. Retries share the existing 48-call budget. The new
blob joins the existing non-force, single-commit Git publication.

Monitoring adds `errorHistorySha256`, SHA-256 of canonical JSON.stringify of the
history object. Static export includes `/error-history.json` and embeds the same
object in `/status-snapshot.json`; heartbeat and manifest bind its digest. The
consumer checks schema, temporal consistency, projection, size and digest before
showing it. Missing/malformed/mismatched optional data disables only the error
panel, never valid availability. Old publications without the digest remain
compatible and display unconfigured. Live polling uses the coherent snapshot.

Charts default to 24 hours, offer seven days, use the full selected domain and
America/Vancouver labels. A gap over 7.5 minutes or a restarted server window
breaks lines. Zero requests yield no rate, not 0%; missing coverage stays unknown.
Browser diagnostics are shown separately and never drive availability.

Retention bounds the active published file and chart window, not deletion from
Git commit history or third-party caches. Previously published aggregates can
remain in repository history. Disabling display removes its digest from new
monitoring publications; an old blob without a matching digest is not consumed.
Fixture size test: 1,890 snapshots span about 157.4 hours at five-minute cadence,
716,506 blob bytes and 987,250 Contents response bytes (including base64 wrapping).
Actual coverage depends on values and null timestamps; seven days is a ceiling.
The coherent browser snapshot has a 16 MiB decode cap and ten-second body deadline.
No CPU headroom or Cloudflare Free runtime acceptance is certified by these tests.

Optional reads reserve twelve shared calls for the four Git publication operations
with their three-attempt allowance; retry pressure skips optional collection rather
than spending the remaining commit capacity. The total ceiling remains 48.
