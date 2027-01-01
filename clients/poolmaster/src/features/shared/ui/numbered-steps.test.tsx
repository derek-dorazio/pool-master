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

  it("puts a step's picture in its tile when it has one", () => {
    render(<NumberedSteps steps={[{ title: "Start your league", body: "Name it.", picture: <img alt="A league being named" src="/x.png" /> }]} />);

    expect(screen.getByAltText("A league being named")).toBeInTheDocument();
  });

  it("draws a step with no body as its numeral and title only", () => {
    render(<NumberedSteps steps={[{ title: "Start your league" }]} testId="steps" />);
    const [step] = within(screen.getByTestId("steps")).getAllByRole("listitem");

    expect(step).toHaveTextContent(/^1Start your league$/);
  });
});
