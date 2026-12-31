import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MetricGrid, MetricTile } from "./metric-grid";

describe("MetricGrid", () => {
  it("shows each metric tile's label and its value in the large figure size", () => {
    render(
      <MetricGrid>
        <MetricTile label="Active" value="3" />
      </MetricGrid>,
    );

    expect(screen.getByText("Active")).toBeInTheDocument();
    expect(screen.getByText("3")).toHaveClass("text-lg");
  });

  it("puts three, four or six figures on a line, with six already three across on a phone", () => {
    const { rerender } = render(<MetricGrid testId="grid"><MetricTile label="Members" value={24} /></MetricGrid>);
    expect(screen.getByTestId("grid")).toHaveClass("grid-cols-2", "sm:grid-cols-3");

    rerender(<MetricGrid testId="grid" columns={4}><MetricTile label="Members" value={24} /></MetricGrid>);
    expect(screen.getByTestId("grid")).toHaveClass("grid-cols-2", "sm:grid-cols-4");

    rerender(<MetricGrid testId="grid" columns={6}><MetricTile label="Members" value={24} /></MetricGrid>);
    expect(screen.getByTestId("grid")).toHaveClass("grid-cols-3", "sm:grid-cols-6");
  });
});
