import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Sport, sportVocabulary, SportEventParticipantStatus } from "@poolmaster/contract";
import {
  LineupPickList,
  LockedLineupPickList,
  type LineupRowPress,
  type SelectionGroup,
  type SelectionParticipant,
} from "./contest-entry-selection";

function buildParticipant(
  id: string,
  name: string,
  orderIndex: number,
  isSelected = false,
) {
  return {
    sportEventParticipantId: id,
    participantId: `participant-${id}`,
    participantName: name,
    status: SportEventParticipantStatus.ACTIVE,
    price: undefined,
    ranking: orderIndex,
    seedNumber: null,
    orderIndex,
    isAvailable: true,
    pickRefusal: null,
    isSelected,
  };
}

function buildGroup(
  selectedParticipantIds: string[] = [],
): SelectionGroup {
  return {
    groupId: "tier-a",
    groupName: "Tier A",
    groupNumber: 1,
    picksFromGroup: 2,
    selectedParticipantIds,
    participants: [
      buildParticipant("sep-1", "Scottie Scheffler", 1, selectedParticipantIds.includes("sep-1")),
      buildParticipant("sep-2", "Rory McIlroy", 2, selectedParticipantIds.includes("sep-2")),
      buildParticipant("sep-3", "Ludvig Aberg", 3, selectedParticipantIds.includes("sep-3")),
    ],
  };
}

const GOLFER = sportVocabulary(Sport.GOLF).participant;

/** A row's press as a trial that saves nothing: what these tests need to see a press reach the caller. The save is the pick choice's own, tested there. */
const trialOf = (choose: (participant: SelectionParticipant) => void, isHeld = false): LineupRowPress =>
  (participant) => ({ trial: { choose: () => choose(participant), isHeld } });

function withdrawnIn(selectedParticipantIds: string[]): SelectionGroup {
  const group = buildGroup(selectedParticipantIds);
  return {
    ...group,
    participants: group.participants.map((participant) =>
      participant.sportEventParticipantId === "sep-2"
        ? {
            ...participant,
            status: SportEventParticipantStatus.WITHDRAWN,
            isAvailable: false,
            // The API refuses nothing about a pick the entry holds: it can always be given up.
            pickRefusal: participant.isSelected ? null : ("WITHDRAWN" as const),
          }
        : participant,
    ),
  };
}

function renderOpen(group: SelectionGroup, press: LineupRowPress = trialOf(vi.fn()), sport: Sport = Sport.GOLF) {
  render(<LineupPickList group={group} pressOf={press} progress="1/2 saved" sport={sport} />);
}

describe("a lineup's list while its picks are open", () => {
  it("names the list with its progress, marks the rows the entry holds and hands a press on another to the caller", async () => {
    const choose = vi.fn();
    renderOpen(buildGroup(["sep-1"]), trialOf(choose));

    expect(screen.getByTestId("contest-entry-group-list-tier-a-heading")).toHaveTextContent("Tier A · 1/2 saved");
    expect(screen.getByTestId("contest-entry-participant-sep-1")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("contest-entry-participant-sep-2")).toHaveAttribute("aria-pressed", "false");

    await userEvent.setup().click(screen.getByTestId("contest-entry-participant-sep-2"));

    expect(choose).toHaveBeenCalledWith(expect.objectContaining({ sportEventParticipantId: "sep-2" }));
  });

  it("shows each team's bracket seed before its name in a basketball list", () => {
    const group = buildGroup(["sep-1"]);
    group.participants = [
      { ...buildParticipant("sep-1", "Duke", 1, true), seedNumber: 1 },
      { ...buildParticipant("sep-2", "Vermont", 2), seedNumber: 16 },
    ];
    renderOpen(group, trialOf(vi.fn()), Sport.BASKETBALL);

    expect(screen.getByTestId("contest-entry-participant-sep-2")).toHaveTextContent("(16) Vermont");
  });

  it("a full tier's other golfers can still be pressed, since a press there swaps one out", () => {
    renderOpen(buildGroup(["sep-1", "sep-2"]));

    expect(screen.getByTestId("contest-entry-participant-sep-3")).not.toHaveAttribute("aria-disabled");
  });

  it("keeps a held golfer who has withdrawn pressable, so the entry can give them back", async () => {
    const choose = vi.fn();
    renderOpen(withdrawnIn(["sep-1", "sep-2"]), trialOf(choose));

    const withdrawn = screen.getByTestId("contest-entry-participant-sep-2");
    expect(withdrawn).not.toHaveAttribute("aria-disabled");
    expect(withdrawn).toHaveAttribute("aria-pressed", "true");

    await userEvent.setup().click(withdrawn);
    expect(choose).toHaveBeenCalledWith(expect.objectContaining({ sportEventParticipantId: "sep-2" }));
  });

  it("holds a withdrawn golfer the entry does not hold, with the sport's word and no API code", () => {
    renderOpen(withdrawnIn(["sep-1"]));

    const withdrawn = screen.getByTestId("contest-entry-participant-sep-2");
    expect(withdrawn).toHaveAttribute("aria-disabled", "true");
    expect(withdrawn).toHaveTextContent("Withdrawn");
    expect(withdrawn).not.toHaveTextContent("WITHDRAWN");
  });

  it("calls a scratched horse \"Scratched\", horse racing's word for withdrawn", () => {
    renderOpen(withdrawnIn(["sep-1"]), trialOf(vi.fn()), Sport.HORSE_RACING);

    const scratched = screen.getByTestId("contest-entry-participant-sep-2");
    expect(scratched).toHaveAttribute("aria-disabled", "true");
    expect(scratched).toHaveTextContent("Scratched");
    expect(scratched).not.toHaveTextContent("Withdrawn");
  });

  it("holds every row while a preview's trial is being read", () => {
    renderOpen(buildGroup(["sep-1"]), trialOf(vi.fn(), true));

    expect(screen.getByTestId("contest-entry-participant-sep-3")).toHaveAttribute("aria-disabled", "true");
  });

  it("shows the world ranking in a Rank column and no Price column where the API sent no price", () => {
    renderOpen(buildGroup([]));

    expect(screen.getByTestId("contest-entry-group-list-tier-a-heading")).toHaveTextContent("Rank");
    expect(screen.getByTestId("contest-entry-group-list-tier-a-heading")).not.toHaveTextContent("Price");
    const row = screen.getByTestId("contest-entry-participant-sep-1");
    expect(row).toHaveTextContent("Rank 1");
    expect(row).not.toHaveTextContent("In the field");
  });

  it("shows each row's price in a Price column after its rank where the API sent prices, and a row with none keeps its place", () => {
    const group = buildGroup([]);
    renderOpen({ ...group, participants: group.participants.map((participant, at) => ({ ...participant, price: at === 2 ? null : 12000 - at * 250 })) });

    expect(screen.getByTestId("contest-entry-group-list-tier-a-heading")).toHaveTextContent(/Rank.*Price/);
    expect(screen.getByTestId("contest-entry-participant-sep-1-fact-1")).toHaveTextContent("$12,000");
    expect(screen.getByTestId("contest-entry-participant-sep-2-fact-1")).toHaveTextContent("$11,750");
    expect(screen.getByTestId("contest-entry-participant-sep-3-fact-1")).not.toHaveTextContent("$");
  });
});

describe("a lineup's list once its picks are closed", () => {
  it("draws only the picks the entry holds, each one line of a list with its name and world ranking", () => {
    render(<LockedLineupPickList group={buildGroup(["sep-1", "sep-2"])} noun={GOLFER} sport="GOLF" />);

    const list = screen.getByTestId("contest-entry-group-list-tier-a");
    expect(within(list).queryByRole("table")).not.toBeInTheDocument();
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    const row = screen.getByTestId("contest-entry-locked-participant-tier-a-sep-2");
    expect(row).toHaveTextContent("Rory McIlroy Rank 2");
    // No status for a golfer still in the field (#3451), and the list says once that it is locked.
    expect(row).not.toHaveTextContent("Active");
    expect(within(list).getAllByText("Locked")).toHaveLength(1);
  });

  it("says in the sport's word when a locked pick is out of the event", () => {
    const group = buildGroup(["sep-1", "sep-2"]);
    group.participants = group.participants.map((participant) => (participant.sportEventParticipantId === "sep-2"
      ? { ...participant, status: SportEventParticipantStatus.WITHDRAWN, isAvailable: false }
      : participant));
    render(<LockedLineupPickList group={group} noun={{ one: "horse", many: "horses" }} sport="HORSE_RACING" />);

    expect(screen.getByTestId("contest-entry-locked-participant-tier-a-sep-2-reason")).toHaveTextContent("Scratched");
    expect(screen.queryByTestId("contest-entry-locked-participant-tier-a-sep-1-reason")).not.toBeInTheDocument();
  });

  it("calls a locked golfer who missed the cut by golf's own word for it", () => {
    const group = buildGroup(["sep-1"]);
    const participants = group.participants.map((participant) => ({ ...participant, isAvailable: false, status: "ELIMINATED" as const }));
    render(<LockedLineupPickList group={{ ...group, participants }} noun={GOLFER} sport="GOLF" />);

    expect(screen.getByTestId("contest-entry-locked-participant-tier-a-sep-1-reason")).toHaveTextContent(/^Cut$/);
  });

  it("says no golfer was saved for a locked tier the entry left empty, under the tier's name", () => {
    render(<LockedLineupPickList group={buildGroup([])} noun={GOLFER} sport="GOLF" />);

    expect(screen.getByTestId("contest-entry-group-list-tier-a")).toHaveTextContent("Tier A");
    expect(screen.getByText("No golfer was saved from this tier.")).toBeInTheDocument();
  });
});
