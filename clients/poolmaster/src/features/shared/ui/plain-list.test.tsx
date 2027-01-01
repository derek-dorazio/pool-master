import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PlainList } from "./plain-list";

const RULES = ["Pick a winner in every game.", "Later rounds count for more."];

describe("PlainList", () => {
  it("shows its lines in the order given", () => {
    render(<PlainList items={RULES} />);

    expect(screen.getAllByRole("listitem").map((line) => line.textContent)).toEqual(RULES);
  });

  it.each([
    ["bullet", "UL"],
    ["number", "OL"],
    ["none", "UL"],
  ] as const)("marks its lines by %s, in a list a screen reader reads that way", (marker, tag) => {
    render(<PlainList items={RULES} marker={marker} />);

    expect(screen.getByRole("list").tagName).toBe(tag);
  });

  it("writes out the list role on an unmarked list only, since Safari's VoiceOver drops it there", () => {
    render(<><PlainList items={RULES} marker="none" testId="none" /><PlainList items={RULES} testId="bullet" /></>);

    expect(screen.getByTestId("none")).toHaveAttribute("role", "list");
    expect(screen.getByTestId("bullet")).not.toHaveAttribute("role");
  });

  it("draws nothing, not an empty list, when there are no lines", () => {
    render(<PlainList items={[]} />);

    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });

  it("refuses a class of the page's own in its type", () => {
    // @ts-expect-error -- the list has one look
    render(<PlainList className="text-lg" items={RULES} />);

    expect(screen.getByRole("list")).toBeInTheDocument();
  });
});
