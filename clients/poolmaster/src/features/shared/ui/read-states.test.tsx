import { displayString } from "@poolmaster/contract/display-strings";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/errors";
import { QueryState } from "./read-states";

describe("QueryState", () => {
  const renderRows = (rows: string[]) => <ul>{rows.map((row) => <li key={row}>{row}</li>)}</ul>;
  const refetch = () => undefined;

  it("shows the loading line, with placeholder rows when asked, while the query has no data", () => {
    render(
      <QueryState loading="Loading standings..." query={{ data: undefined, isError: false, error: null, refetch }} rows={2} testId="standings">
        {renderRows}
      </QueryState>,
    );

    expect(screen.getByRole("status")).toHaveTextContent("Loading standings...");
    expect(screen.getByTestId("standings-loading")).toBeInTheDocument();
    expect(screen.getAllByTestId("loading-placeholder-row")).toHaveLength(2);
  });

  it("shows the error line with Try again when the query failed with no earlier answer to show, and Try again refetches", () => {
    const failedRefetch = vi.fn();
    render(
      <QueryState error="We couldn't load the standings." query={{ data: undefined, isError: true, error: new Error("Failed to fetch"), refetch: failedRefetch }} testId="standings">
        {renderRows}
      </QueryState>,
    );

    expect(screen.getByTestId("standings-error")).toHaveTextContent("We couldn't load the standings.");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(failedRefetch).toHaveBeenCalledTimes(1);
  });

  it("says the shared failure words when the page gives none", () => {
    render(<QueryState query={{ data: undefined, isError: true, error: new Error("Failed to fetch"), refetch }}>{renderRows}</QueryState>);

    expect(screen.getByRole("alert")).toHaveTextContent("That did not load.");
  });

  it("shows the empty line when the data holds nothing to show", () => {
    render(
      <QueryState empty="No submitted entries yet." isEmpty={(rows) => rows.length === 0} query={{ data: [] as string[], isError: false, error: null, refetch }} testId="standings">
        {renderRows}
      </QueryState>,
    );

    expect(screen.getByTestId("standings-empty")).toHaveTextContent("No submitted entries yet.");
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });

  it("renders its children with the data once it is there", () => {
    render(<QueryState empty="Nobody yet." isEmpty={(rows) => rows.length === 0} query={{ data: ["Avery", "Blake"], isError: false, error: null, refetch }}>{renderRows}</QueryState>);

    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Avery", "Blake"]);
  });

  it("draws its states in a card of their own when asked, for a page-level query", () => {
    render(<QueryState query={{ data: undefined, isError: false, error: null, refetch }} size="tile">{renderRows}</QueryState>);

    expect(screen.getByRole("status")).toHaveAttribute("data-surface", "default");
  });

  it("takes the empty words and the empty test only together, so an empty state never draws blank", () => {
    render(
      <>
        {/* @ts-expect-error -- empty words without a test of emptiness */}
        <QueryState empty="Nobody yet." query={{ data: ["Avery"], isError: false, error: null, refetch }}>{renderRows}</QueryState>
        {/* @ts-expect-error -- a test of emptiness with nothing to say */}
        <QueryState isEmpty={(rows: string[]) => rows.length === 0} query={{ data: ["Blake"], isError: false, error: null, refetch }}>{renderRows}</QueryState>
      </>,
    );

    expect(screen.getAllByRole("listitem")).toHaveLength(2);
  });

  it("shows a read loading, not failed, when it moves to that read while Try again is still running on the last one", () => {
    const line = (query: { isError: boolean; isFetching: boolean; errorUpdatedAt: number }) => (
      <QueryState query={{ data: undefined, error: null, refetch, ...query }} testId="standings">{renderRows}</QueryState>
    );
    const { rerender } = render(line({ isError: true, isFetching: false, errorUpdatedAt: 5 }));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    rerender(line({ isError: false, isFetching: true, errorUpdatedAt: 5 }));
    expect(screen.getByRole("button", { name: "Try again" })).toHaveAttribute("aria-busy", "true");

    rerender(line({ isError: false, isFetching: true, errorUpdatedAt: 0 }));

    expect(screen.getByTestId("standings-loading")).toBeInTheDocument();
    expect(screen.queryByTestId("standings-error")).not.toBeInTheDocument();
  });

  it.each([
    { status: 404, words: "We can't find this." },
    { status: 403, words: "You don't have access to this." },
  ])("says so with no Try again when the API answers $status, since reading again cannot help", ({ status, words }) => {
    const error = new ApiError({ error: { code: "NOT_FOUND", kind: 'INVALID_REQUEST', message: "x" } }, status);
    render(<QueryState query={{ data: undefined, isError: true, error, refetch }} testId="standings">{renderRows}</QueryState>);

    expect(screen.getByTestId("standings-error")).toHaveTextContent(words);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("gives the reason after the screen's own sentence when the API answers 403, so it does not read as a passing fault", () => {
    const error = new ApiError({ error: { code: "LEAGUE_MEMBERSHIP_REQUIRED", kind: 'NO_ACCESS', message: "x" } }, 403);
    render(<QueryState error="We couldn't load this team." query={{ data: undefined, isError: true, error, refetch }} testId="team">{renderRows}</QueryState>);

    expect(screen.getByTestId("team-error")).toHaveTextContent("We couldn't load this team. You don't have access to this.");
  });

  it("does not add a reason to a sentence that is already the refusal's own words", () => {
    const words = displayString("error.LEAGUE_NOT_FOUND");
    const error = new ApiError({ error: { code: "LEAGUE_NOT_FOUND", kind: 'NOT_FOUND', message: "x" } }, 404);
    render(<QueryState error={words} query={{ data: undefined, isError: true, error, refetch }} testId="league">{renderRows}</QueryState>);

    expect(screen.getByText(words)).toBeInTheDocument();
  });

  it("keeps the line's words while Try again is running, so they do not change under the person", () => {
    const error = new ApiError({ error: { code: "RATE_LIMITED", kind: 'RATE_LIMIT', message: "x" } }, 429);
    const line = (query: { isError: boolean; isFetching: boolean; error: unknown }) => (
      <QueryState error="We couldn't load this team." query={{ data: undefined, errorUpdatedAt: 5, refetch, ...query }} testId="team">{renderRows}</QueryState>
    );
    const { rerender } = render(line({ isError: true, isFetching: false, error }));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    rerender(line({ isError: false, isFetching: true, error: null }));

    expect(screen.getByTestId("team-error")).toHaveTextContent("Too many requests. Wait a minute and try again.");
  });

  it.each([408, 429])("keeps Try again when the API answers %s, with the code's own words, since the next try may work", (status) => {
    const error = new ApiError({ error: { code: "RATE_LIMITED", kind: 'RATE_LIMIT', message: "x" } }, status);
    render(<QueryState error="We couldn't load this team." query={{ data: undefined, isError: true, error, refetch }} testId="team">{renderRows}</QueryState>);

    expect(screen.getByTestId("team-error")).toHaveTextContent("Too many requests. Wait a minute and try again.");
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("gives a refusal's own words and no Try again, in place of the screen's sentence, since they say why", () => {
    const error = new ApiError({ error: { code: "PLAN_FEATURE_NOT_INCLUDED", kind: 'PLAN_LIMIT', message: "x" } }, 409);
    render(<QueryState error="We couldn't load this contest." query={{ data: undefined, isError: true, error, refetch }} testId="contest">{renderRows}</QueryState>);

    expect(screen.getByTestId("contest-error")).toHaveTextContent(displayString("error.PLAN_FEATURE_NOT_INCLUDED"));
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("keeps the screen's sentence for a refusal this build has no words for, still with no Try again", () => {
    const error = new ApiError("<html>", 409);
    render(<QueryState error="We couldn't load this contest." query={{ data: undefined, isError: true, error, refetch }} testId="contest">{renderRows}</QueryState>);

    expect(screen.getByTestId("contest-error")).toHaveTextContent("We couldn't load this contest.");
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("offers Try again when the API answers with a fault of its own, since the next try may work", () => {
    const error = new ApiError({ error: { code: "INTERNAL_ERROR", kind: 'INTERNAL', message: "x" } }, 503);
    render(<QueryState error="We couldn't load this contest." query={{ data: undefined, isError: true, error, refetch }} testId="contest">{renderRows}</QueryState>);

    expect(screen.getByTestId("contest-error")).toHaveTextContent("We couldn't load this contest.");
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });
});
