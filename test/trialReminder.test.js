const test = require("node:test"), assert = require("node:assert");
const { trialReminderDue: due } = require("../src/arbox-monitor");
const s = { date: "2026-12-28", start_time: "20:40" };
test("trial reminder: 3 hours after booking, never after the class started", () => {
  const b = { booking_time: "2026-12-28 11:12:29" };
  assert.equal(due(s, b, new Date("2026-12-28T11:20:00")), false);
  assert.equal(due(s, b, new Date("2026-12-28T14:15:00")), true);
  assert.equal(due(s, b, new Date("2026-12-28T20:45:00")), false);
  assert.equal(due(s, { booking_time: "2026-12-26 10:00:00" }, new Date("2026-12-28T09:01:00")), true);
});
