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
and older samples are not accepted. A verified malformed schema, decoded JSON,
encoding or digest mismatch is replaced with an explicit invalid-history empty
record, never silently blessed or backfilled. A confirmed Contents 404 is a
bootstrap. An unreadable, skipped, timed-out or transport-failed read is NOT
corruption: the publisher omits this blob from its tree update, preserving the
exact prior bytes and trusted prior digest for the next successful cycle.

A valid, nonempty display-target set change (add, remove or replace) is an
explicit scope transition, not invalid configuration. Only after reading and
verifying the prior blob/digest does the publisher start a fresh target-scoped
timeline. It does not copy any previous samples, including samples for members
that remain in the set. Target lists are compared as unordered sets and newly
written lists are sorted; ordering alone never restarts a timeline.

A transitioned history adds the optional, digest-covered `targetTransition`:
`{checkedAt, previousSiteSlugs, previousSampleCheckedAt}`. The first timestamp is
when the new configured set was observed, before its API read in the publication
that verifies the transition; the previous
nonempty target list is sorted. The final nullable timestamp is the most recent
sample known from a prior scope, carried through multiple empty transitions.
New samples must have their original API checkedAt at or after the new scope
boundary AND strictly after that watermark; a cached snapshot before either
boundary cannot acquire new target labels. Original source clocks
are not rewritten to the publication timestamp. The boundary persists unchanged
on subsequent publications until another genuine set change, even if the oldest
active samples later age out. Unknown fields, future boundaries, identical prior
and current sets, samples before the scope boundary, or samples at/before the
prior-scope watermark are invalid.
The common fixture is `fixtures/error-target-transition-v1.json` in both sources.

If the source is temporarily unavailable but prior history is verified, the new
scope may be explicitly empty/unavailable with its boundary retained. Later
successful publications append actual new samples without manual reset. If the
prior history cannot be read, its blob/digest is preserved with unavailable
collection and the transition waits for a successful verified read. A missing or
empty target list disables display instead of creating an empty-set transition.
Unknown/duplicate/over-limit targets remain invalid configuration and preserve
prior data. No transition changes availability or enables status impact.

The UI exposes the scope change and its precise time, previous/current targets,
and an explicit no-backfill/no-reassignment notice, including an empty new scope.
A new active scope replaces the old active file only after verification; older
public snapshots remain in Git commit history/caches. This is not seamless new-
target history or an erasure mechanism. All time/count/byte caps still apply to
the complete current-scope record including its bounded transition descriptor.

Each sample contains only `checkedAt`, `window: {startedAt, complete}`,
`server: {requestCount, error5xxCount, throttle429Count, client4xxCount,
lastObservedAt}`, and `reported: {eventCount, batchCount, bytes, startedAt,
lastReceivedAt}`. Nullable last-observed times stay null. Counts are safe integers
from 0 to 10^12. All timestamps are canonical UTC ISO milliseconds. Server
windows are rolling 900 seconds. Reported counters belong to a resettable interval
of up to 3600 seconds, anchored by `reported.startedAt`, NOT a rolling hour. The
API replaces the entire reporting interval when its age reaches one hour, or on
process restart. An event can therefore disappear after less than one hour:
an event at 14:30 is counted at 14:55 but absent at 15:00 when the interval began
at 14:00. The
API implementation and rate limits are unchanged. Origins retain these boundaries.
Neither overlapping server samples nor browser interval counters may be summed or
reset-differenced into invented five-minute totals. No request payloads, identities,
messages, stacks, paths, URLs or arbitrary dimensions are retained.

Retention on a successfully read history removes samples older than seven days,
then keeps the latest 2016, then removes oldest samples until the complete UTF-8 JSON is at most 700 KiB.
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
history object, plus `errorHistoryCollectionState`: `written`, `unavailable` or
`invalid-config`. An unreadable/skipped read carries forward the prior digest
only from the known publisher/version, leaves the blob untouched, and records
unavailable collection. Invalid target configuration likewise preserves the blob
instead of replacing its contents. No new sample or fresh collection is asserted.
The original blob `checkedAt` and sample clocks remain unchanged. A later
successful read verifies the preserved digest and appends only its actual current
snapshot, leaving a gap for failed cycles. If there is no prior trusted digest,
collection failure exposes no verified history rather than inventing one.

Static export includes `/error-history.json` and embeds the same
object in `/status-snapshot.json`; heartbeat and manifest bind its digest. The
consumer checks schema, temporal consistency, projection, size and digest before
showing it. Missing/malformed/mismatched optional data disables only the error
panel, never valid availability. Both heartbeat and static manifest carry matching
collection state. `written` requires blob checkedAt equal to the publication;
`unavailable`/`invalid-config` permit an older verified blob and visibly label the
failed collection. Neither permits a future blob. The preserved digest is checked
again, never treated as proof that an unread blob is valid. Old publications
without this additive collection field retain the original strict equality rule.
Old publications without a digest remain compatible and display unconfigured.
Live polling uses the coherent snapshot.

Charts default to 24 hours, offer seven days, use the full selected domain and
America/Vancouver labels. A gap over 7.5 minutes breaks both series. A restarted
server window breaks server lines only. A changed browser reporting origin breaks
browser lines independently and is disclosed in keyboard timestamp details and
rows; it does not break the server line or establish recovery. Zero requests yield
no server rate, not 0%; missing coverage stays unknown. Browser diagnostics are
shown separately and never drive availability.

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
