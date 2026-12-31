import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { TeamLine } from "./team-line";

describe("TeamLine", () => {
  it("marks a right pick with a check and no strike", () => {
    render(<TeamLine mark="right" name="Auburn" seed={1} testId="line" />);

    expect(screen.getByTestId("line")).toHaveAttribute("data-mark", "right");
    expect(screen.getByLabelText("Right")).toBeInTheDocument();
    expect(screen.getByText("Auburn")).not.toHaveClass("line-through");
  });

  it("strikes a wrong pick through with a cross and shows the team that really won in grey", () => {
    render(<TeamLine actualName="UC San Diego" mark="wrong" name="Michigan" seed={5} testId="line" />);

    expect(screen.getByText("Michigan")).toHaveClass("line-through");
    expect(screen.getByLabelText("Wrong")).toBeInTheDocument();
    expect(screen.getByText("UC San Diego")).toHaveClass("text-muted-foreground");
  });

  it("leaves a game not played yet plain: no check, no cross, no other team", () => {
    render(<TeamLine actualName="Somebody" name="Duke" seed={1} testId="line" />);

    expect(screen.queryByLabelText("Right")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Wrong")).not.toBeInTheDocument();
    expect(screen.queryByText("Somebody")).not.toBeInTheDocument();
  });

  it("is a button that opens its chooser when given one, and is not a button otherwise", () => {
    const onChoose = vi.fn();
    const { rerender } = render(<TeamLine name="Duke" onChoose={onChoose} seed={1} testId="line" />);

    fireEvent.click(screen.getByRole("button", { name: /Duke/ }));
    expect(onChoose).toHaveBeenCalledTimes(1);
    // It says nothing about being picked: a pick is the pick choice around a line, never the line.
    expect(screen.getByTestId("line")).not.toHaveAttribute("aria-pressed");

    rerender(<TeamLine name="Duke" seed={1} testId="line" />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("draws an open line as a dashed placeholder with no seed, a button only when it has a chooser", () => {
    const { rerender } = render(<TeamLine isOpen name="Sweet 16 winner" seed={3} testId="line" />);

    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.getByTestId("line")).toHaveClass("border-dashed");
    expect(screen.queryByText("3")).not.toBeInTheDocument();

    rerender(<TeamLine isOpen name="Empty seat" onChoose={vi.fn()} testId="line" />);
    expect(screen.getByRole("button", { name: "Empty seat" })).toHaveClass("border-dashed");
  });

  it("gives a name its whole self on hover, since a long one is cut short on the line", () => {
    render(<TeamLine actualName="Southern Illinois University Edwardsville" mark="wrong" name="North Carolina Agricultural and Technical" testId="line" />);

    expect(screen.getByText("North Carolina Agricultural and Technical")).toHaveAttribute("title", "North Carolina Agricultural and Technical");
    expect(screen.getByText("Southern Illinois University Edwardsville")).toHaveAttribute("title", "Southern Illinois University Edwardsville");
  });

  it("puts the seed after the name on the right half of a bracket", () => {
    render(<TeamLine isMirrored name="Duke" seed={1} testId="line" />);

    expect(screen.getByTestId("line")).toHaveClass("flex-row-reverse");
  });
});
