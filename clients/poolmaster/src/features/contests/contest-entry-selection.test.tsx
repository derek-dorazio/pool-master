import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Sport, sportVocabulary, SportEventParticipantStatus } from "@poolmaster/contract";
import { entryTiebreakerUi } from "./contest-tiebreaker";
import {
  EditableSelectionGroup,
  LockedSelectionGroup,
  TiebreakerField,
  type SelectionGroup,
  type SelectionParticipant,
  type TierRowPress,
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
const trialOf = (choose: (participant: SelectionParticipant) => void, isHeld = false): TierRowPress =>
  (participant) => ({ trial: { choose: () => choose(participant), isHeld } });

describe("pool-master-dn4.7: contest entry selection components", () => {
  it("rule: renders editable tier summary chips and participant option cards", async () => {
    const user = userEvent.setup();
    const handleParticipantSelect = vi.fn();
    const handleToggle = vi.fn();

    render(
      <EditableSelectionGroup
        noun={GOLFER} sport="GOLF"
        group={buildGroup(["sep-1"])}
        isExpanded
        pressOf={trialOf(handleParticipantSelect)}
        onToggle={handleToggle}
        setToggleRef={vi.fn()}
      />,
    );

    expect(screen.getByTestId("contest-entry-group-tier-a")).toBeInTheDocument();
    expect(screen.getAllByText("Scottie Scheffler")).toHaveLength(2);
    expect(screen.getByText("1/2 saved")).toBeInTheDocument();
    expect(screen.getByTestId("contest-entry-participant-sep-1")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("contest-entry-participant-sep-2")).toHaveAttribute("aria-pressed", "false");

    await user.click(
      screen.getByTestId("contest-entry-participant-sep-2"),
    );

    expect(handleParticipantSelect).toHaveBeenCalledWith(
      expect.objectContaining({ sportEventParticipantId: "sep-2" }),
    );

    await user.click(screen.getByTestId("contest-entry-group-toggle-tier-a"));
    expect(handleToggle).toHaveBeenCalledTimes(1);
  });

  it("shows each team's bracket seed before its name in a basketball tier, on the option and the saved chip", () => {
    const group = buildGroup(["sep-1"]);
    group.participants = [
      { ...buildParticipant("sep-1", "Duke", 1, true), seedNumber: 1 },
      { ...buildParticipant("sep-2", "Vermont", 2), seedNumber: 16 },
    ];

    render(
      <EditableSelectionGroup
        noun={sportVocabulary(Sport.BASKETBALL).participant} sport="BASKETBALL"
        group={group}
        isExpanded
        pressOf={trialOf(vi.fn())}
        onToggle={vi.fn()}
        setToggleRef={vi.fn()}
      />,
    );

    expect(screen.getByTestId("contest-entry-participant-sep-2")).toHaveTextContent("(16) Vermont");
    expect(screen.getByTestId("contest-entry-selected-sep-1")).toHaveTextContent("(1) Duke");
  });

  it("a full tier's other golfers can still be pressed, since a press there swaps one out", () => {
    render(
      <EditableSelectionGroup
        noun={GOLFER} sport="GOLF"
        group={buildGroup(["sep-1", "sep-2"])}
        isExpanded
        pressOf={trialOf(vi.fn())}
        onToggle={vi.fn()}
        setToggleRef={vi.fn()}
      />,
    );

    expect(screen.getByText("2/2 saved")).toBeInTheDocument();
    expect(screen.getByTestId("contest-entry-participant-sep-3")).not.toHaveAttribute("aria-disabled");
  });

  it("rule: renders locked selections as read-only rows", () => {
    render(<LockedSelectionGroup noun={GOLFER} sport="GOLF" group={buildGroup(["sep-1"])} />);

    expect(screen.getByTestId("contest-entry-group-tier-a")).toHaveTextContent("Locked");
    expect(
      screen.getByTestId("contest-entry-locked-participant-tier-a-sep-1"),
    ).toHaveTextContent("Scottie Scheffler");
  });

  it("titles a tier's section with its name, its saved count and status in the title row, and says when a locked tier saved no one", () => {
    const { unmount } = render(
      <EditableSelectionGroup
        noun={GOLFER} sport="GOLF"
        group={buildGroup(["sep-1"])}
        isExpanded={false}
        pressOf={trialOf(vi.fn())}
        onToggle={vi.fn()}
        setToggleRef={vi.fn()}
      />,
    );

    expect(screen.getByRole("heading", { name: "Tier A" })).toBeInTheDocument();
    expect(screen.getByTestId("contest-entry-group-count-tier-a")).toHaveTextContent("1/2 saved");
    expect(screen.getByTestId("contest-entry-group-tier-a")).toHaveTextContent("In progress");
    expect(screen.getByTestId("contest-entry-group-summary-tier-a")).toHaveTextContent("Choose 2 golfers from this tier.");
    unmount();

    render(<LockedSelectionGroup noun={GOLFER} sport="GOLF" group={buildGroup([])} />);
    expect(screen.getByRole("heading", { name: "Tier A" })).toBeInTheDocument();
    expect(screen.getByTestId("contest-entry-group-tier-a")).toHaveTextContent("No golfer was saved from this tier.");
  });

  it("offers every guess in the contest's tiebreaker range and reports the one picked", async () => {
    const user = userEvent.setup();
    const handleChange = vi.fn();
    const tiebreaker = entryTiebreakerUi({ kind: "WINNING_SCORE_TO_PAR", min: -3, max: 2 });
    if (!tiebreaker) {
      throw new Error("A contest with a tiebreaker offers its guesses.");
    }

    render(
      <TiebreakerField
        disabled={false}
        onChange={handleChange}
        tiebreaker={tiebreaker}
        value=""
      />,
    );

    expect(screen.getByLabelText(tiebreaker.label)).toBeInTheDocument();
    await user.selectOptions(screen.getByTestId("contest-entry-tiebreaker-select"), "-1");

    expect(handleChange).toHaveBeenCalledWith("-1");
    expect(screen.queryByTestId("contest-entry-submit")).not.toBeInTheDocument();
  });
});

describe("contest entry selection: withdrawn golfers and card details", () => {
  function groupWithWithdrawn(selectedParticipantIds: string[]): SelectionGroup {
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

  function renderEditable(group: SelectionGroup, onParticipantSelect = vi.fn()) {
    render(
      <EditableSelectionGroup
        noun={GOLFER} sport="GOLF"
        group={group}
        isExpanded
        pressOf={trialOf(onParticipantSelect)}
        onToggle={vi.fn()}
        setToggleRef={vi.fn()}
      />,
    );
  }

  it("keeps a held golfer who has withdrawn clickable, so the entry can unselect them", async () => {
    const onSelect = vi.fn();
    renderEditable(groupWithWithdrawn(["sep-1", "sep-2"]), onSelect);

    const withdrawn = screen.getByTestId("contest-entry-participant-sep-2");
    expect(withdrawn).not.toHaveAttribute("aria-disabled");
    expect(withdrawn).toHaveAttribute("aria-pressed", "true");

    await userEvent.setup().click(withdrawn);
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ sportEventParticipantId: "sep-2" }));
  });

  it("disables a withdrawn golfer the entry does not hold, labelled with the sport's word and no server text", () => {
    renderEditable(groupWithWithdrawn(["sep-1"]));

    const withdrawn = screen.getByTestId("contest-entry-participant-sep-2");
    expect(withdrawn).toHaveAttribute("aria-disabled", "true");
    expect(withdrawn).toHaveTextContent("Withdrawn");
    expect(withdrawn).not.toHaveTextContent("SportEventParticipant");
    expect(withdrawn).not.toHaveTextContent("WITHDRAWN");
  });

  it("labels a scratched horse in a horse racing contest \"Scratched\", the sport's word for withdrawn", () => {
    render(
      <EditableSelectionGroup
        noun={{ one: "horse", many: "horses" }}
        sport="HORSE_RACING"
        group={groupWithWithdrawn(["sep-1"])}
        isExpanded
        pressOf={trialOf(vi.fn())}
        onToggle={vi.fn()}
        setToggleRef={vi.fn()}
      />,
    );

    const scratched = screen.getByTestId("contest-entry-participant-sep-2");
    expect(scratched).toHaveAttribute("aria-disabled", "true");
    expect(scratched).toHaveTextContent("Scratched");
    expect(scratched).not.toHaveTextContent("Withdrawn");
  });

  it("holds every golfer while a preview's trial is being read", () => {
    render(
      <EditableSelectionGroup
        noun={GOLFER} sport="GOLF"
        group={buildGroup(["sep-1"])}
        isExpanded
        pressOf={trialOf(vi.fn(), true)}
        onToggle={vi.fn()}
        setToggleRef={vi.fn()}
      />,
    );
    expect(screen.getByTestId("contest-entry-participant-sep-3")).toHaveAttribute("aria-disabled", "true");
  });

  it("shows a golfer's world ranking in the tier's rank column, and no salary or rank number of the tier", () => {
    const group = buildGroup([]);
    renderEditable({
      ...group,
      participants: group.participants.map((participant) =>
        participant.sportEventParticipantId === "sep-1"
          ? { ...participant, price: 3200 }
          : participant,
      ),
    });

    const card = screen.getByTestId("contest-entry-participant-sep-1");
    expect(card).toHaveTextContent("Rank 1");
    expect(card).not.toHaveTextContent("3200");
    expect(card).not.toHaveTextContent("Contest rank");
    expect(card).not.toHaveTextContent("In the field");
  });

  it("draws each locked pick as one line of a list with its name and world ranking, with no column table to scroll", () => {
    render(<LockedSelectionGroup noun={GOLFER} sport="GOLF" group={buildGroup(["sep-1", "sep-2"])} />);

    const tier = screen.getByTestId("contest-entry-group-tier-a");
    expect(within(tier).queryByRole("table")).not.toBeInTheDocument();
    expect(within(tier).queryByRole("columnheader")).not.toBeInTheDocument();

    const row = screen.getByTestId("contest-entry-locked-participant-tier-a-sep-2");
    expect(row.tagName).not.toBe("TR");
    expect(row).toHaveTextContent("Rory McIlroy Rank 2");
    // No rank number of the tier, and no status for a golfer still in the field (#3451).
    expect(row).not.toHaveTextContent("Contest");
    expect(row).not.toHaveTextContent("Active");
    // The tier's badge, and once more for the list; the padlocks are silent (#4660).
    expect(within(tier).getAllByText("Locked")).toHaveLength(2);
    expect(within(row).queryByRole("img")).not.toBeInTheDocument();
  });

  it("says in the sport's word when a locked pick is out of the event", () => {
    const group = buildGroup(["sep-1", "sep-2"]);
    group.participants = group.participants.map((participant) => (participant.sportEventParticipantId === "sep-2"
      ? { ...participant, status: SportEventParticipantStatus.WITHDRAWN, isAvailable: false }
      : participant));
    render(<LockedSelectionGroup noun={{ one: "horse", many: "horses" }} sport="HORSE_RACING" group={group} />);

    expect(screen.getByTestId("contest-entry-locked-participant-tier-a-sep-2-reason")).toHaveTextContent("Scratched");
    expect(screen.queryByTestId("contest-entry-locked-participant-tier-a-sep-1-reason")).not.toBeInTheDocument();
  });

  it("draws a locked golfer who missed the cut with golf's own word for it, not the common one", () => {
    const group = buildGroup(["sep-1"]);
    const participants = group.participants.map((participant) => ({ ...participant, isAvailable: false, status: "ELIMINATED" as const }));
    render(<LockedSelectionGroup group={{ ...group, participants }} noun={GOLFER} sport="GOLF" />);

    expect(screen.getByTestId("contest-entry-locked-participant-tier-a-sep-1-reason")).toHaveTextContent(/^Cut$/);
  });

  it("says no golfer was saved for a locked tier the entry left empty", () => {
    render(<LockedSelectionGroup noun={GOLFER} sport="GOLF" group={buildGroup([])} />);

    expect(screen.getByText("No golfer was saved from this tier.")).toBeInTheDocument();
  });
});
