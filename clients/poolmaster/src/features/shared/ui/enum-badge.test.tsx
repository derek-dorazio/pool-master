import { render, screen } from "@testing-library/react";
import { ContestStatus, Sport, SurvivorWeekOutcome } from "@poolmaster/contract";
import { enumLabel, type SharedEnums } from "@poolmaster/contract/display-strings";
import { describe, expect, it } from "vitest";
import { EnumBadge } from "./enum-badge";
import { ENUM_TONES, type TonedEnum } from "./enum-tones";
import type { StatusBadgeProps } from "./status-badge";

/** One enum's coloured statuses: each drawn, beside the words and the colour it must have. */
function statusesOf<E extends TonedEnum>(enumName: E) {
  const tones: Readonly<Record<string, StatusBadgeProps["tone"]>> = ENUM_TONES[enumName];
  return (Object.keys(ENUM_TONES[enumName]) as SharedEnums[E][]).map((value) => ({
    enumName,
    value,
    drawn: <EnumBadge enum={enumName} testId="badge" value={value} />,
    tone: tones[value],
    words: enumLabel(enumName, value),
  }));
}

/** Read from the table itself, so a new enum is covered as it is added. */
const everyStatus = (Object.keys(ENUM_TONES) as TonedEnum[]).flatMap((enumName) => statusesOf(enumName));

describe("EnumBadge", () => {
  it.each(everyStatus)("draws $enumName $value in its display words and its own tone", ({ drawn, tone, words }) => {
    render(drawn);

    const badge = screen.getByTestId("badge");
    expect(badge).toHaveTextContent(words);
    expect(badge).toHaveAttribute("data-tone", tone);
  });

  it("draws play under way in one colour, whether of a contest, an event, a season's phase or slot, a round, a match or a line of Starting soon, and a postponed match in one colour", () => {
    const { ContestStatus: contest, MatchStatus: match, RoundStatus: round, SeasonCompetitionStatus: phase, SeasonSlotStatus: slot, SportEventStatus: event, StartWatchState: watch } = ENUM_TONES;

    expect([contest.ACTIVE, event.IN_PROGRESS, phase.IN_PROGRESS, slot.IN_PROGRESS, round.IN_PROGRESS, match.IN_PROGRESS, watch.LIVE]).toEqual(["live", "live", "live", "live", "live", "live", "live"]);
    expect([match.POSTPONED, watch.POSTPONED]).toEqual(["warning", "warning"]);
  });

  it("uses the short words where the value has them, and its name where it has none", () => {
    render(
      <>
        <EnumBadge enum="SurvivorWeekOutcome" short testId="out" value={SurvivorWeekOutcome.ELIMINATED} />
        <EnumBadge enum="SurvivorWeekOutcome" short testId="survived" value={SurvivorWeekOutcome.SURVIVED} />
      </>,
    );

    expect(screen.getByTestId("out")).toHaveTextContent(/^Out$/);
    expect(screen.getByTestId("survived")).toHaveTextContent(/^Survived$/);
  });

  it("draws a figure after the words without changing the tone", () => {
    render(
      <>
        <EnumBadge detail="4 pts" enum="PickOutcome" testId="with" value="CORRECT" />
        <EnumBadge enum="PickOutcome" testId="without" value="CORRECT" />
      </>,
    );

    expect(screen.getByTestId("with")).toHaveTextContent(/^Correct · 4 pts$/);
    expect(screen.getByTestId("with")).toHaveAttribute("data-tone", ENUM_TONES.PickOutcome.CORRECT);
    expect(screen.getByTestId("without")).toHaveAttribute("data-tone", ENUM_TONES.PickOutcome.CORRECT);
  });

  it.each([
    ["the sport's own word where it has one", Sport.GOLF, /^Cut$/],
    ["the common word for a sport with none of its own", Sport.HORSE_RACING, /^Eliminated$/],
    ["the common word where no sport is named", null, /^Eliminated$/],
  ])("draws a participant out of its event in %s, always in the same tone", (_case, sport, words) => {
    render(<EnumBadge enum="SportEventParticipantStatus" sport={sport} testId="badge" value="ELIMINATED" />);

    expect(screen.getByTestId("badge")).toHaveTextContent(words);
    expect(screen.getByTestId("badge")).toHaveAttribute("data-tone", ENUM_TONES.SportEventParticipantStatus.ELIMINATED);
  });

  it.each([ContestStatus.ACTIVE, ContestStatus.COMPLETED])(
    "gives a contest's %s status a tone no other contest status has, so Live and Final stand out in a list",
    (status) => {
      const others = Object.values(ContestStatus).filter((other) => other !== status).map((other) => ENUM_TONES.ContestStatus[other]);

      expect(others).not.toContain(ENUM_TONES.ContestStatus[status]);
    },
  );

  it("refuses an enum that has no colours, and a value of another enum, at compile time", () => {
    // @ts-expect-error -- Sport has no table of colours, so it cannot be drawn as a status
    const withoutTable = <EnumBadge enum="Sport" value="GOLF" />;
    // @ts-expect-error -- SUSPENDED is a user's status, not a contest's
    const wrongValue = <EnumBadge enum="ContestStatus" value="SUSPENDED" />;

    expect([withoutTable, wrongValue]).toHaveLength(2);
  });

  it("holds the status's own words together with no-break spaces, and leaves the detail's ordinary", () => {
    render(
      <>
        <EnumBadge enum="CupContestCount" testId="alone" value="NO_RESULT" />
        <EnumBadge detail="Conference Championship" enum="CupContestCount" testId="detailed" value="NO_RESULT" />
      </>,
    );

    // A no-break space holds the two words together; the detail keeps ordinary spaces.
    expect(screen.getByText("No\u00a0result · Conference Championship", { normalizer: (text) => text })).toBe(screen.getByTestId("detailed"));
  });
});
