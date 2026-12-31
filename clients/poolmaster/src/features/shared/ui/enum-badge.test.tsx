import { render, screen } from "@testing-library/react";
import { ContestStatus, Sport, SurvivorWeekOutcome } from "@poolmaster/contract";
import { enumLabel, type SharedEnums } from "@poolmaster/contract/display-strings";
import { describe, expect, it } from "vitest";
import themeCss from "@/styles/globals.css?raw";
import { EnumBadge } from "./enum-badge";
import { ENUM_TONES, type TonedEnum } from "./enum-tones";
import { StatusBadge, type StatusBadgeProps } from "./status-badge";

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

// jsdom resolves no CSS variables, so read the theme file itself: a token resolves through
// `var(--…)` until it reaches a raw colour.
const themeTokens = new Map(
  [...themeCss.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()]),
);

function resolveToken(name: string): string {
  const value = themeTokens.get(name) ?? "";
  const reference = /^var\((--[\w-]+)\)$/.exec(value);
  return reference ? resolveToken(reference[1]) : value;
}

/** The text and surface colours a contest status is drawn in, as raw theme values. */
function drawnColourOf(status: ContestStatus) {
  const { unmount } = render(<EnumBadge enum="ContestStatus" testId="badge" value={status} />);
  const classes = [...screen.getByTestId("badge").classList];
  unmount();
  const tokenIn = (prefix: string) =>
    resolveToken(/var\((--[\w-]+)\)/.exec(classes.find((name) => name.startsWith(prefix)) ?? "")?.[1] ?? "");
  return { text: tokenIn("[color:"), surface: tokenIn("bg-[") };
}

describe("EnumBadge", () => {
  it.each(everyStatus)("draws $enumName $value in its display words and its own colour", ({ drawn, tone, words }) => {
    render(
      <>
        {drawn}
        <StatusBadge data-testid="expected" tone={tone} />
      </>,
    );

    const badge = screen.getByTestId("badge");
    expect(badge).toHaveTextContent(words);
    expect(badge).toHaveClass([...screen.getByTestId("expected").classList].join(" "), { exact: true });
  });

  it("draws play under way in one colour, whether of a contest, an event, a round, a match or a line of Starting soon, and a postponed match in one colour", () => {
    const { ContestStatus: contest, MatchStatus: match, RoundStatus: round, SportEventStatus: event, StartWatchState: watch } = ENUM_TONES;

    expect([contest.ACTIVE, event.IN_PROGRESS, round.IN_PROGRESS, match.IN_PROGRESS, watch.LIVE]).toEqual(["live", "live", "live", "live", "live"]);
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

  it("draws a figure after the words without changing the colour", () => {
    render(
      <>
        <EnumBadge detail="4 pts" enum="PickOutcome" testId="with" value="CORRECT" />
        <EnumBadge enum="PickOutcome" testId="without" value="CORRECT" />
      </>,
    );

    expect(screen.getByTestId("with")).toHaveTextContent(/^Correct · 4 pts$/);
    expect(screen.getByTestId("with")).toHaveClass("bg-[var(--status-active-surface)]");
    expect(screen.getByTestId("without")).toHaveClass("bg-[var(--status-active-surface)]");
  });

  it.each([
    ["the sport's own word where it has one", Sport.GOLF, /^Cut$/],
    ["the common word for a sport with none of its own", Sport.HORSE_RACING, /^Eliminated$/],
    ["the common word where no sport is named", null, /^Eliminated$/],
  ])("draws a participant out of its event in %s, always in the same colour", (_case, sport, words) => {
    render(
      <>
        <EnumBadge enum="SportEventParticipantStatus" sport={sport} testId="badge" value="ELIMINATED" />
        <StatusBadge data-testid="expected" tone={ENUM_TONES.SportEventParticipantStatus.ELIMINATED} />
      </>,
    );

    expect(screen.getByTestId("badge")).toHaveTextContent(words);
    expect(screen.getByTestId("badge")).toHaveClass([...screen.getByTestId("expected").classList].join(" "), { exact: true });
  });

  it.each([ContestStatus.ACTIVE, ContestStatus.COMPLETED])(
    "draws a contest's %s status in a text colour no other contest status has, so Live and Final stand out in a list",
    (status) => {
      const { text } = drawnColourOf(status);
      const others = Object.values(ContestStatus).filter((other) => other !== status).map((other) => drawnColourOf(other).text);

      expect(text).not.toBe("");
      expect(others).not.toContain(text);
    },
  );

  it("draws a final contest on a solid surface, not one of the tinted surfaces the other statuses have", () => {
    expect(drawnColourOf(ContestStatus.COMPLETED).surface).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it("refuses an enum that has no colours, and a value of another enum, at compile time", () => {
    // @ts-expect-error -- Sport has no table of colours, so it cannot be drawn as a status
    const withoutTable = <EnumBadge enum="Sport" value="GOLF" />;
    // @ts-expect-error -- SUSPENDED is a user's status, not a contest's
    const wrongValue = <EnumBadge enum="ContestStatus" value="SUSPENDED" />;

    expect([withoutTable, wrongValue]).toHaveLength(2);
  });

  it("never splits the status's own words, while a detail too long for its column may go to a second line", () => {
    render(
      <>
        <EnumBadge enum="CupContestCount" testId="alone" value="NO_RESULT" />
        <EnumBadge detail="Conference Championship" enum="CupContestCount" testId="detailed" value="NO_RESULT" />
      </>,
    );

    expect(screen.getByTestId("alone")).toHaveClass("whitespace-nowrap");
    expect(screen.getByTestId("detailed")).toHaveClass("whitespace-normal");
    expect(screen.getByTestId("detailed")).not.toHaveClass("whitespace-nowrap");
    // A no-break space holds the two words together; the detail keeps ordinary spaces.
    expect(screen.getByText("No\u00a0result · Conference Championship", { normalizer: (text) => text })).toBe(screen.getByTestId("detailed"));
  });
});
