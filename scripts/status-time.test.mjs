import test from "node:test";
import assert from "node:assert/strict";
import {dateOnlyTimestampLabel, relativeTimestampLabel} from "../.build/status-page/src/utils/status-time.mjs";
const now = Date.parse("2026-12-08T07:30:00Z");
test("home dates omit clocks and use Vancouver civil dates", () => {
  assert.equal(dateOnlyTimestampLabel("2026-12-08T06:30:00Z"), "Dec 7");
  assert.equal(dateOnlyTimestampLabel(now), "Dec 8");
  assert.equal(dateOnlyTimestampLabel("invalid"), "Unknown");
});
test("home age is based on the last check, not the window endpoint", () => {
  for (const [age, label] of [[0,"now"],[59999,"now"],[60000,"1m ago"],[300000,"5m ago"],[3599999,"59m ago"],[3600000,"1h ago"],[7200000,"2h ago"],[86400000,"1d ago"]]) {
    assert.equal(relativeTimestampLabel(now - age, now), label);
  }
  assert.equal(relativeTimestampLabel("invalid", now), "Unknown");
  assert.equal(relativeTimestampLabel(now + 1, now), "Unknown");
  assert.equal(relativeTimestampLabel(now - 300000, now + 60000), "6m ago");
});
