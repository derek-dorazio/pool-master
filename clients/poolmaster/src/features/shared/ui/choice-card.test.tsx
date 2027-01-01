import { fireEvent, render, screen } from "@testing-library/react";
import { Layers } from "lucide-react";
import { describe, expect, it, vi } from "vitest";
import { ChoiceCard, ChoiceCardText } from "./choice-card";
import { refusalOf } from "./refusal";

describe("ChoiceCard", () => {
  it("reads as a checked radio only when selected, and reports a click as the choice", () => {
    const onSelect = vi.fn();
    render(
      <div role="radiogroup">
        <ChoiceCard isSelected onSelect={vi.fn()} testId="choice-a">The Masters</ChoiceCard>
        <ChoiceCard isSelected={false} onSelect={onSelect} testId="choice-b">RBC Heritage</ChoiceCard>
      </div>,
    );

    expect(screen.getByRole("radio", { name: "The Masters" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "RBC Heritage" })).not.toBeChecked();

    fireEvent.click(screen.getByTestId("choice-b"));
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("ignores a click on a disabled card, so a choice that cannot be made is never reported", () => {
    const onSelect = vi.fn();
    render(
      <ChoiceCard isDisabled isSelected={false} onSelect={onSelect} testId="choice-budget">Budget</ChoiceCard>,
    );

    expect(screen.getByRole("radio", { name: "Budget" })).toBeDisabled();
    fireEvent.click(screen.getByTestId("choice-budget"));
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("names a card by its label and reads its description after it", () => {
    render(
      <ChoiceCard isSelected onSelect={() => undefined} testId="choice-tiered">
        <ChoiceCardText description="Pick one golfer from each tier." label="Tiered picks" />
      </ChoiceCard>,
    );

    expect(screen.getByRole("radio", { name: /^Tiered picks\s*Pick one golfer from each tier\.$/ })).toBeChecked();
  });

  it("draws an icon before the label without adding to the card's name", () => {
    render(
      <ChoiceCard isSelected onSelect={() => undefined} testId="choice-tiered">
        <ChoiceCardText description="One from each tier." icon={Layers} label="Tiered picks" />
      </ChoiceCard>,
    );

    expect(screen.getByRole("radio", { name: /^Tiered picks\s*One from each tier\.$/ })).toBeInTheDocument();
    expect(screen.getByText("Tiered picks").innerHTML).toMatch(/^<svg [^>]*aria-hidden="true"/);
  });
});

describe("ChoiceCard the API refuses", () => {
  it("is held with the API's reason under it, stays in the tab order, and reports no click", () => {
    const onSelect = vi.fn();
    render(<ChoiceCard isSelected={false} onSelect={onSelect} refusal={refusalOf("ContestEntryRefusal", "ENTRIES_CLOSED")} testId="choice-budget">Budget</ChoiceCard>);

    const card = screen.getByRole("radio", { name: "Budget" });
    expect(card).toHaveAttribute("aria-disabled", "true");
    expect(card).toBeEnabled();
    expect(card).toHaveAccessibleDescription("Entries are closed.");
    expect(screen.getByTestId("choice-budget-refused")).toBeVisible();
    fireEvent.click(card);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("is live when the API refuses nothing", () => {
    const onSelect = vi.fn();
    render(<ChoiceCard isSelected={false} onSelect={onSelect} refusal={refusalOf("ContestEntryRefusal", null)} testId="choice-budget">Budget</ChoiceCard>);

    fireEvent.click(screen.getByRole("radio", { name: "Budget" }));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("choice-budget-refused")).not.toBeInTheDocument();
  });
});
