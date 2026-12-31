import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Notice } from "./notice";
import { PlainList } from "./plain-list";

const RULES = ["Pick a winner in every game.", "Later rounds count for more."];

describe("PlainList", () => {
  it("shows its lines in the order given", () => {
    render(<PlainList items={RULES} />);

    expect(screen.getAllByRole("listitem").map((line) => line.textContent)).toEqual(RULES);
  });

  it.each([
    ["bullet", "UL", "list-disc"],
    ["number", "OL", "list-decimal"],
    ["none", "UL", "list-none"],
  ] as const)("marks its lines by %s, in a list a screen reader reads that way", (marker, tag, className) => {
    render(<PlainList items={RULES} marker={marker} />);

    expect(screen.getByRole("list").tagName).toBe(tag);
    expect(screen.getByRole("list")).toHaveClass(className);
  });

  it("writes out the list role on an unmarked list only, since Safari's VoiceOver drops it there", () => {
    render(<><PlainList items={RULES} marker="none" testId="none" /><PlainList items={RULES} testId="bullet" /></>);

    expect(screen.getByTestId("none")).toHaveAttribute("role", "list");
    expect(screen.getByTestId("bullet")).not.toHaveAttribute("role");
  });

  it("sets its lines 8px apart, and 4px apart when dense", () => {
    render(<><PlainList items={RULES} testId="normal" /><PlainList dense items={RULES} testId="dense" /></>);

    expect(screen.getByTestId("normal")).toHaveClass("space-y-2");
    expect(screen.getByTestId("dense")).toHaveClass("space-y-1");
  });

  it("draws nothing, not an empty list, when there are no lines", () => {
    render(<PlainList items={[]} />);

    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });

  it("sets no colour of its own, so inside a danger notice it reads in the notice's colour", () => {
    render(<Notice tone="danger"><PlainList items={RULES} testId="rules" /></Notice>);

    expect(screen.getByTestId("rules")).toHaveClass("text-sm list-disc pl-5 space-y-2", { exact: true });
  });

  it("refuses a class of the page's own in its type", () => {
    // @ts-expect-error -- the list has one look
    render(<PlainList className="text-lg" items={RULES} />);

    expect(screen.getByRole("list")).not.toHaveClass("text-lg");
  });
});
