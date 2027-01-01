import { describe, expect, it } from "vitest";
import { countdownUntil } from "./countdown-parts";

const NOW = new Date("2026-05-01T12:00:00.000Z");

describe("countdownUntil", () => {
  it("splits the time remaining into whole days, hours and minutes", () => {
    // 2 days, 3 hours, 4 minutes and 59 seconds after NOW: the partial minute is dropped.
    expect(countdownUntil("2026-05-03T15:04:59.000Z", NOW)).toEqual({ days: 2, hours: 3, minutes: 4 });
  });

  it("reads zero days when less than a day remains", () => {
    expect(countdownUntil("2026-05-01T13:30:00.000Z", NOW)).toEqual({ days: 0, hours: 1, minutes: 30 });
  });

  it("never goes negative once the moment has passed", () => {
    expect(countdownUntil("2026-04-29T08:00:00.000Z", NOW)).toEqual({ days: 0, hours: 0, minutes: 0 });
  });
});
