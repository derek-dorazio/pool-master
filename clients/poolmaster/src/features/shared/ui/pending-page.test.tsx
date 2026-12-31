import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PendingPage } from "./pending-page";
import { LoadingState } from "./state";

describe("PendingPage", () => {
  it("draws a hidden header placeholder above the loading state, so the frame stays while the body swaps", () => {
    render(
      <PendingPage testId="team">
        <LoadingState body="Loading this member..." testId="team-loading" />
      </PendingPage>,
    );

    const header = screen.getByTestId("team-header");
    expect(header).toHaveAttribute("aria-hidden", "true");
    expect(header.compareDocumentPosition(screen.getByTestId("team-loading")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("status")).toHaveTextContent("Loading this member...");
  });

  it("names no test id of its own when the page gives none, and still shows the body's state", () => {
    render(
      <PendingPage>
        <LoadingState body="Loading..." />
      </PendingPage>,
    );

    expect(screen.getByRole("status")).toHaveTextContent("Loading...");
    expect(screen.queryByTestId("undefined-header")).not.toBeInTheDocument();
  });

  it("spaces header and body with the gap the loaded page uses, so the body does not shift when the read arrives", () => {
    const { rerender } = render(<PendingPage testId="page"><LoadingState /></PendingPage>);
    expect(screen.getByTestId("page")).toHaveClass("space-y-6");

    rerender(<PendingPage spacing={8} testId="page"><LoadingState /></PendingPage>);
    expect(screen.getByTestId("page")).toHaveClass("space-y-8");
    expect(screen.getByTestId("page")).not.toHaveClass("space-y-6");
  });
});
