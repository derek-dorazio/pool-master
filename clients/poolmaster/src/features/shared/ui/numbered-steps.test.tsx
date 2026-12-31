import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { NumberedSteps } from "./numbered-steps";

const STEPS = [
  { title: "Start your league", body: "Name it." },
  { title: "Invite with one link", body: "Send it to the group chat." },
];

describe("NumberedSteps", () => {
  it("numbers the steps in order, each with its title and body", () => {
    render(<NumberedSteps steps={STEPS} testId="steps" />);
    const [first, second] = within(screen.getByTestId("steps")).getAllByRole("listitem");

    expect(within(first).getByText("1")).toBeInTheDocument();
    expect(within(first).getByRole("heading", { name: "Start your league" })).toBeInTheDocument();
    expect(within(second).getByText("2")).toBeInTheDocument();
    expect(within(second).getByText("Send it to the group chat.")).toBeInTheDocument();
  });

  it("sets every numeral in the one gold style", () => {
    render(<NumberedSteps steps={STEPS} />);

    expect(screen.getByText("1")).toHaveClass("text-primary", "font-display");
    expect(screen.getByText("2")).toHaveClass("text-primary", "font-display");
  });

  it("puts a step's picture in its tile when it has one", () => {
    render(<NumberedSteps steps={[{ title: "Start your league", body: "Name it.", picture: <img alt="A league being named" src="/x.png" /> }]} />);

    expect(screen.getByAltText("A league being named")).toBeInTheDocument();
  });

  it("sets the compact steps three across at every width, and the others three across from a tablet", () => {
    render(<><NumberedSteps density="compact" steps={STEPS} testId="compact" /><NumberedSteps steps={STEPS} testId="roomy" /></>);

    expect(screen.getByTestId("compact")).toHaveClass("grid-cols-3");
    expect(screen.getByTestId("roomy")).toHaveClass("md:grid-cols-3");
    expect(screen.getByTestId("roomy")).not.toHaveClass("grid-cols-3");
  });

  it("draws a step with no body as its numeral and title only", () => {
    render(<NumberedSteps steps={[{ title: "Start your league" }]} testId="steps" />);
    const [step] = within(screen.getByTestId("steps")).getAllByRole("listitem");

    expect(step).toHaveTextContent(/^1Start your league$/);
  });

  it("sets compact steps with a smaller numeral and title than the comfortable default", () => {
    const { rerender } = render(<NumberedSteps steps={STEPS} />);
    expect(screen.getByText("1")).toHaveClass("text-2xl");
    expect(screen.getByRole("heading", { name: "Start your league" })).not.toHaveClass("text-sm");

    rerender(<NumberedSteps density="compact" steps={STEPS} />);
    expect(screen.getByText("1")).toHaveClass("text-lg");
    expect(screen.getByRole("heading", { name: "Start your league" })).toHaveClass("text-sm");
  });
});
