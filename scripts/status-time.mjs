export const STATUS_TIME_ZONE = "America/Vancouver";

const preciseFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: STATUS_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});
const shortDateFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: STATUS_TIME_ZONE,
  month: "short",
  day: "numeric",
});

function asTime(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;
  return Date.parse(value || "");
}

function zonedParts(value) {
  const time = asTime(value);
  if (!Number.isFinite(time)) return null;
  return Object.fromEntries(preciseFormatter.formatToParts(new Date(time))
    .filter(({ type }) => type !== "literal")
    .map(({ type, value: part }) => [type, part]));
}

function clock(parts, includeSeconds) {
  return parts.hour + ":" + parts.minute + (includeSeconds ? ":" + parts.second : "");
}

function civilDay(parts) {
  return Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)) / 86400000;
}

export function detailedTimestampLabel(value) {
  const parts = zonedParts(value);
  return parts ? parts.year + "-" + parts.month + "-" + parts.day + " " + clock(parts, true) + " PT" : "Unknown";
}

export function dateOnlyTimestampLabel(value) {
  const time = asTime(value);
  return Number.isFinite(time) ? shortDateFormatter.format(new Date(time)) : "Unknown";
}

export function relativeTimestampLabel(value, now = Date.now()) {
  const elapsed = asTime(now) - asTime(value);
  if (!Number.isFinite(elapsed) || elapsed < 0) return "Unknown";
  if (elapsed < 60000) return "now";
  if (elapsed < 3600000) return Math.floor(elapsed / 60000) + "m ago";
  if (elapsed < 86400000) return Math.floor(elapsed / 3600000) + "h ago";
  return Math.floor(elapsed / 86400000) + "d ago";
}

export function compactTimestampLabel(value, now = Date.now()) {
  const parts = zonedParts(value);
  const current = zonedParts(now);
  if (!parts || !current) return "Unknown";
  const dayDifference = civilDay(current) - civilDay(parts);
  if (dayDifference === 0) return "Today " + clock(parts, false) + " PT";
  if (dayDifference === 1) return "Yesterday " + clock(parts, false) + " PT";
  return shortDateFormatter.format(new Date(asTime(value))) + " " + clock(parts, false) + " PT";
}