import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { QueryState } from "./read-states";

describe("QueryState", () => {
  const renderRows = (rows: string[]) => <ul>{rows.map((row) => <li key={row}>{row}</li>)}</ul>;
  const refetch = () => undefined;

  it("shows the loading line, with placeholder rows when asked, while the query has no data", () => {
    render(
      <QueryState loading="Loading standings..." query={{ data: undefined, isError: false, refetch }} rows={2} testId="standings">
        {renderRows}
      </QueryState>,
    );

    expect(screen.getByRole("status")).toHaveTextContent("Loading standings...");
    expect(screen.getByTestId("standings-loading")).toBeInTheDocument();
    expect(screen.getAllByTestId("loading-placeholder-row")).toHaveLength(2);
  });

  it("shows the error line with Try again when the query failed, even if older data is still cached, and Try again refetches", () => {
    const failedRefetch = vi.fn();
    render(
      <QueryState error="We couldn't load the standings." query={{ data: ["Avery"], isError: true, refetch: failedRefetch }} testId="standings">
        {renderRows}
      </QueryState>,
    );

    expect(screen.getByTestId("standings-error")).toHaveTextContent("We couldn't load the standings.");
    expect(screen.queryByText("Avery")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(failedRefetch).toHaveBeenCalledTimes(1);
  });

  it("says the shared failure words when the page gives none", () => {
    render(<QueryState query={{ data: undefined, isError: true, refetch }}>{renderRows}</QueryState>);

    expect(screen.getByRole("alert")).toHaveTextContent("That did not load.");
  });

  it("shows the italic empty line when the data holds nothing to show", () => {
    render(
      <QueryState empty="No submitted entries yet." isEmpty={(rows) => rows.length === 0} query={{ data: [] as string[], isError: false, refetch }} testId="standings">
        {renderRows}
      </QueryState>,
    );

    expect(screen.getByTestId("standings-empty")).toHaveClass("italic");
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });

  it("renders its children with the data once it is there", () => {
    render(<QueryState empty="Nobody yet." isEmpty={(rows) => rows.length === 0} query={{ data: ["Avery", "Blake"], isError: false, refetch }}>{renderRows}</QueryState>);

    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Avery", "Blake"]);
  });

  it("draws its states in a card of their own when asked, for a page-level query", () => {
    render(<QueryState query={{ data: undefined, isError: false, refetch }} size="tile">{renderRows}</QueryState>);

    expect(screen.getByRole("status")).toHaveClass("rounded-lg", "border");
  });

  it("takes the empty words and the empty test only together, so an empty state never draws blank", () => {
    render(
      <>
        {/* @ts-expect-error -- empty words without a test of emptiness */}
        <QueryState empty="Nobody yet." query={{ data: ["Avery"], isError: false, refetch }}>{renderRows}</QueryState>
        {/* @ts-expect-error -- a test of emptiness with nothing to say */}
        <QueryState isEmpty={(rows: string[]) => rows.length === 0} query={{ data: ["Blake"], isError: false, refetch }}>{renderRows}</QueryState>
      </>,
    );

    expect(screen.getAllByRole("listitem")).toHaveLength(2);
  });

  it("shows a read loading, not failed, when it moves to that read while Try again is still running on the last one", () => {
    const line = (query: { isError: boolean; isFetching: boolean; errorUpdatedAt: number }) => (
      <QueryState query={{ data: undefined, refetch, ...query }} testId="standings">{renderRows}</QueryState>
    );
    const { rerender } = render(line({ isError: true, isFetching: false, errorUpdatedAt: 5 }));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    rerender(line({ isError: false, isFetching: true, errorUpdatedAt: 5 }));
    expect(screen.getByRole("button", { name: "Try again" })).toHaveAttribute("aria-busy", "true");

    rerender(line({ isError: false, isFetching: true, errorUpdatedAt: 0 }));

    expect(screen.getByTestId("standings-loading")).toBeInTheDocument();
    expect(screen.queryByTestId("standings-error")).not.toBeInTheDocument();
  });
});
