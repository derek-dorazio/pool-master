import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DataGridSortButton } from "./data-grid-sort-button";

describe("DataGridSortButton", () => {
  it("sorts on a press", () => {
    const onClick = vi.fn();
    render(<DataGridSortButton direction={false} onClick={onClick} testId="sort-points" tone="plain">Points</DataGridSortButton>);

    const button = screen.getByTestId("sort-points");
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["asc", "Points, sorted ascending"],
    ["desc", "Points, sorted descending"],
  ] as const)("says its column is sorted %s, in its name and on the button", (direction, name) => {
    render(<DataGridSortButton direction={direction} onClick={() => undefined} testId="sort-points" tone="plain">Points</DataGridSortButton>);

    expect(screen.getByRole("button", { name })).toHaveAttribute("data-sorted", direction);
  });

  it("says no direction while its column is not sorted", () => {
    render(<DataGridSortButton direction={false} onClick={() => undefined} testId="sort-points" tone="plain">Points</DataGridSortButton>);

    expect(screen.getByRole("button", { name: "Points" })).not.toHaveAttribute("data-sorted");
  });
});
