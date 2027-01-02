import { describe, expect, it } from "vitest";
import { formatFactDate, startToDateTimeLocalValue, type DisplayPreferences } from "./date-time-format";

const US: DisplayPreferences = { timeZone: "America/New_York", locale: "en-US", hour12: true };
const UK: DisplayPreferences = { timeZone: "Europe/London", locale: "en-GB", hour12: false };
const WORDS = { format: "words", isLinedUp: true, withTime: false } as const;
const NUMERIC = { format: "numeric", isLinedUp: true, withTime: false } as const;

describe("formatFactDate", () => {
  it("lined up, writes the month as a word or a number in the member's locale order, the day always two digits", () => {
    expect(formatFactDate("2027-03-05", WORDS, US)).toBe("Mar 05, 2027");
    expect(formatFactDate("2027-03-05", NUMERIC, US)).toBe("03/05/2027");
    expect(formatFactDate("2027-03-05", WORDS, UK)).toBe("05 Mar 2027");
    expect(formatFactDate("2027-03-05", NUMERIC, UK)).toBe("05/03/2027");
  });

  it("lined up, writes a time on the member's clock, hour and minute two digits", () => {
    const instant = "2027-03-05T14:04:00.000Z";
    expect(formatFactDate(instant, { ...WORDS, withTime: true }, US)).toBe("Mar 05, 2027, 09:04 AM");
    expect(formatFactDate(instant, { ...NUMERIC, withTime: true }, UK)).toBe("05/03/2027, 14:04");
  });

  it("pads no part in a line of words, and names the zone of a time", () => {
    const inLine = { isLinedUp: false };
    expect(formatFactDate("2027-03-05", { ...WORDS, ...inLine }, US)).toBe("Mar 5, 2027");
    expect(formatFactDate("2027-03-05", { ...NUMERIC, ...inLine }, US)).toBe("3/5/2027");
    expect(formatFactDate("2027-03-05", { ...WORDS, ...inLine }, UK)).toBe("5 Mar 2027");
    expect(formatFactDate("2027-03-05T14:04:00.000Z", { ...WORDS, ...inLine, withTime: true }, US)).toBe("Mar 5, 2027, 9:04 AM EST");
  });

  it("shows an instant on the day it falls in the member's zone, and a calendar date on its own day anywhere", () => {
    expect(formatFactDate("2027-03-05T03:00:00.000Z", WORDS, US)).toBe("Mar 04, 2027");
    expect(formatFactDate("2027-03-05", WORDS, { ...US, timeZone: "Pacific/Honolulu" })).toBe("Mar 05, 2027");
  });

  it("writes nothing for no date or one that cannot be read", () => {
    expect(formatFactDate(null, WORDS, US)).toBe("");
    expect(formatFactDate("not a date", WORDS, US)).toBe("");
  });
});

describe("startToDateTimeLocalValue", () => {
  it("puts a day-only start on its own day west of UTC, where its 00:00 UTC instant is the evening before", () => {
    expect(startToDateTimeLocalValue("2027-04-08T00:00:00.000Z", "DATE", "America/New_York")).toBe("2027-04-08T00:00");
  });

  it("puts a timed start at its wall clock in the member's zone, and none as blank", () => {
    expect(startToDateTimeLocalValue("2027-04-08T12:40:00.000Z", "DATE_TIME", "America/New_York")).toBe("2027-04-08T08:40");
    expect(startToDateTimeLocalValue(null, null, "America/New_York")).toBe("");
  });
});
