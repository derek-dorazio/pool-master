import { LeagueChangeRefusal } from "@poolmaster/contract";
import { describe, expect, it } from "vitest";
import { refusalOf, type StatedRefusal } from "./refusal";

describe("refusalOf", () => {
  it("is null, and so a live control, where the API refuses nothing", () => {
    expect(refusalOf("LeagueChangeRefusal", null)).toBeNull();
  });

  it("gives the API's reason in the contract's own words", () => {
    expect(refusalOf("LeagueChangeRefusal", LeagueChangeRefusal.LEAGUE_INACTIVE)?.words)
      .toBe("This league is inactive, so it takes no changes until a commissioner activates it again.");
  });

  it("puts the fact the answer carries into words that name one", () => {
    expect(refusalOf("GameSidePickRefusal", "TEAM_USED", { where: "Week 11" })?.words).toBe("Used · Week 11");
  });

  it("does not compile without the fact its words name", () => {
    // @ts-expect-error the words say where the team was used
    const withoutItsFact = () => refusalOf("GameSidePickRefusal", "TEAM_USED");
    expect(withoutItsFact).toBeTypeOf("function");
  });
});

describe("what a shared piece takes as a refusal", () => {
  it("does not compile for a sentence, an object made on the page, or an enum that is not a refusal", () => {
    // @ts-expect-error a sentence a page wrote is not the API's refusal
    const sentence: StatedRefusal = "Entries are closed.";
    // @ts-expect-error nothing outside refusal.ts can make one
    const madeOnThePage: StatedRefusal = { words: "Entries are closed." };
    // @ts-expect-error a status is not a reason
    const fromAStatus = () => refusalOf("LeagueStatus", "INACTIVE");
    // @ts-expect-error a code of another enum is not this one's
    const fromAnotherEnum = () => refusalOf("LeagueChangeRefusal", "ENTRIES_CLOSED");

    expect([sentence, madeOnThePage, fromAStatus, fromAnotherEnum]).toHaveLength(4);
  });
});
