import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DataGridSortButton } from "./data-grid-sort-button";

describe("DataGridSortButton", () => {
  it("is at least 44px tall on a phone, so a sortable column header is easy to tap, and sorts on a tap", () => {
    const onClick = vi.fn();
    render(<DataGridSortButton direction={false} onClick={onClick} testId="sort-points" tone="plain">Points</DataGridSortButton>);

    const button = screen.getByTestId("sort-points");
    expect(button).toHaveClass("max-sm:min-h-11", "inline-flex");
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
