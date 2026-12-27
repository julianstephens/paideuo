/* oxlint-disable import/no-commonjs */
// Stored IANA names are validated during authoring. Resolving their local
// civil date is a separate runtime dependency: PocketBase can silently resolve
// a missing zone to UTC. Never use that fallback for publication decisions.
const unavailableMessage =
  "Schedule timezone is unavailable on the server. Install IANA timezone data (tzdata) in PocketBase and retry.";

const todayFor = (timezone, now) => {
  const date = require("./calendar-sessions.js").calendarTodayIn(timezone, now);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? "")) throw new ApiError(503, unavailableMessage);
  return date;
};

// Expose only this fixed, non-sensitive server configuration diagnostic to MCP.
const publicErrorMessage = (error) =>
  error.status === 503 && error.message === unavailableMessage ? unavailableMessage : null;

// Fixed instants straddling a civil-date boundary exercise both DST offsets
// and a non-US zone without reading any program, account or current clock.
const timezoneHealth = () => {
  try {
    return (
      todayFor("America/New_York", new DateTime("2026-01-02 04:30:00.000Z")) === "2026-01-01" &&
      todayFor("America/New_York", new DateTime("2026-07-02 04:30:00.000Z")) === "2026-07-02" &&
      todayFor("Asia/Tokyo", new DateTime("2026-01-01 16:00:00.000Z")) === "2026-01-02"
    );
  } catch {
    return false;
  }
};

module.exports = { todayFor, publicErrorMessage, timezoneHealth };
