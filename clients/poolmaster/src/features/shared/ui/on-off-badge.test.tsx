import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { OnOffBadge } from "./on-off-badge";

describe("OnOffBadge", () => {
  it("says On in the active colour and Off in grey", () => {
    render(
      <>
        <OnOffBadge on testId="on" />
        <OnOffBadge on={false} testId="off" />
      </>,
    );

    expect(screen.getByTestId("on")).toHaveTextContent(/^On$/);
    expect(screen.getByTestId("on")).toHaveClass("bg-[var(--status-active-surface)]");
    expect(screen.getByTestId("off")).toHaveTextContent(/^Off$/);
    expect(screen.getByTestId("off")).toHaveClass("bg-[var(--status-neutral-surface)]");
  });

  it("takes other words for the pair and keeps the colours", () => {
    const words = { on: "Shown", off: "Hidden" };
    render(
      <>
        <OnOffBadge on testId="on" words={words} />
        <OnOffBadge on={false} testId="off" words={words} />
      </>,
    );

    expect(screen.getByTestId("on")).toHaveTextContent(/^Shown$/);
    expect(screen.getByTestId("on")).toHaveClass("bg-[var(--status-active-surface)]");
    expect(screen.getByTestId("off")).toHaveTextContent(/^Hidden$/);
  });
});
