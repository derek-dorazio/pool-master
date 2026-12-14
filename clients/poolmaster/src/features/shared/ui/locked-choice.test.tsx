import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { LockedChoice } from "./locked-choice";

describe("LockedChoice", () => {
  it("marks the chosen line with its announced check and leaves the other plain, neither one a button", () => {
    render(
      <>
        <LockedChoice chosenLabel="Picked" isChosen testId="chosen">Kansas City</LockedChoice>
        <LockedChoice chosenLabel="Picked" isChosen={false} testId="other">Buffalo</LockedChoice>
      </>,
    );

    expect(screen.getByTestId("chosen")).toHaveAttribute("data-picked", "true");
    expect(screen.getByLabelText("Picked")).toBeInTheDocument();
    expect(screen.getByTestId("other")).not.toHaveAttribute("data-picked");
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
