import { createColumnHelper, type ColumnFiltersState } from "@tanstack/react-table";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { DataGrid } from "./data-grid";
import { filtersResolvedAt, hasClockSpan, type DateFilter } from "./data-grid-filters";
import { expectDefined } from "@/test/narrow";

// A date column that opens on a span, such as Activity's Started over the past day (#1887), and
// the grid telling its page which filters it shows, so the page can read the window they cover.

type Job = { id: string; queuedAt: string };

const HOUR_MS = 60 * 60_000;
const JOBS: Job[] = [
  { id: "recent", queuedAt: new Date(Date.now() - HOUR_MS).toISOString() },
  { id: "old", queuedAt: new Date(Date.now() - 3 * 24 * HOUR_MS).toISOString() },
];

const columnHelper = createColumnHelper<Job>();
const COLUMNS = [
  columnHelper.accessor("queuedAt", {
    id: "started",
    header: "Started",
    meta: { type: { kind: "datetime", direction: "past", initial: { kind: "relative", toward: "past", amount: 1, unit: "d" } } },
  }),
];

function renderGrid(onFiltersChange?: (filters: ColumnFiltersState) => void) {
  render(
    <DataGrid
      columns={COLUMNS}
      data={JOBS}
      emptyMessage="No jobs."
      rowNoun="page.shared.gridRowUser"
      filterTestIdPrefix="jobs-filter"
      getRowId={(job) => job.id}
      onFiltersChange={onFiltersChange}
      rowTestId={(job) => `row-${job.id}`}
    />,
  );
}

describe("DataGrid date column that opens on a span", () => {
  it("opens filtered to the past day, naming the filter, and shows everything once it is cleared", async () => {
    renderGrid();

    expect(screen.getByTestId("row-recent")).toBeInTheDocument();
    expect(screen.queryByTestId("row-old")).not.toBeInTheDocument();
    expect(screen.getByTestId("jobs-filter-summary")).toHaveTextContent("Past 1 day");

    await userEvent.click(screen.getByTestId("jobs-filter-summary-clear-all"));

    expect(screen.getByTestId("row-old")).toBeInTheDocument();
  });

  it("tells the page the filters it shows on its first render and after each change, the date span with the instants it covers", async () => {
    const onFiltersChange = vi.fn<(filters: ColumnFiltersState) => void>();
    const before = Date.now();
    renderGrid(onFiltersChange);

    expect(onFiltersChange).toHaveBeenCalledTimes(1);
    const [first] = expectDefined(onFiltersChange.mock.calls[0]);
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({ id: "started", value: { kind: "date", span: { kind: "relative", toward: "past", amount: 1, unit: "d" } } });
    const { from } = z.object({ from: z.number() }).parse(first[0].value);
    expect(from).toBeGreaterThanOrEqual(before - 24 * HOUR_MS - 1000);
    expect(from).toBeLessThanOrEqual(Date.now() - 24 * HOUR_MS);

    await userEvent.click(screen.getByTestId("jobs-filter-summary-clear-all"));

    expect(onFiltersChange).toHaveBeenLastCalledWith([]);
  });

  it("still shows a row that arrives after a Past span was applied, since the span reaches up to now", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const opened = Date.parse("2026-11-19T12:00:00.000Z");
      vi.setSystemTime(opened);
      const jobs = [
        { id: "recent", queuedAt: new Date(opened - HOUR_MS).toISOString() },
        { id: "old", queuedAt: new Date(opened - 3 * 24 * HOUR_MS).toISOString() },
      ];
      const grid = (data: Job[]) => (
        <DataGrid columns={COLUMNS} data={data} emptyMessage="No jobs." rowNoun="page.shared.gridRowUser" getRowId={(job) => job.id} rowTestId={(job) => `row-${job.id}`} />
      );
      const { rerender } = render(grid(jobs));

      vi.setSystemTime(opened + HOUR_MS);
      rerender(grid([{ id: "arrived", queuedAt: new Date(opened + 30 * 60_000).toISOString() }, ...jobs]));

      expect(screen.getByTestId("row-arrived")).toBeInTheDocument();
      expect(screen.queryByTestId("row-old")).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops a row once a Past span left open moves past it, as the grid resolves the span again each minute", () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    try {
      const opened = Date.parse("2026-11-19T12:00:00.000Z");
      vi.setSystemTime(opened);
      const pastHour = [
        columnHelper.accessor("queuedAt", {
          id: "started",
          header: "Started",
          meta: { type: { kind: "datetime", direction: "past", initial: { kind: "relative", toward: "past", amount: 1, unit: "h" } } },
        }),
      ];
      const jobs = [
        { id: "forty-minutes", queuedAt: new Date(opened - 40 * 60_000).toISOString() },
        { id: "ten-minutes", queuedAt: new Date(opened - 10 * 60_000).toISOString() },
      ];
      render(<DataGrid columns={pastHour} data={jobs} emptyMessage="No jobs." rowNoun="page.shared.gridRowUser" getRowId={(job) => job.id} rowTestId={(job) => `row-${job.id}`} />);
      expect(screen.getByTestId("row-forty-minutes")).toBeInTheDocument();

      // Thirty minutes on, the first row is seventy minutes old: outside "Past 1 hour".
      act(() => {
        vi.advanceTimersByTime(30 * 60_000);
      });

      expect(screen.queryByTestId("row-forty-minutes")).not.toBeInTheDocument();
      expect(screen.getByTestId("row-ten-minutes")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("filtersResolvedAt", () => {
  const preferences = { timeZone: "UTC", locale: "en-US", hour12: undefined };
  const filter = (span: DateFilter["span"]): { id: string; value: DateFilter } => ({
    id: "started",
    value: { kind: "date", span, from: 0, to: 0, timeZone: "UTC", match: "overlaps" },
  });

  it("resolves a Past span again at the new now, and leaves a picked range exactly as it was", () => {
    const now = Date.parse("2026-11-19T12:00:00.000Z");
    const between = filter({ kind: "between", from: "2026-11-01T00:00:00.000Z", to: "2026-11-02T00:00:00.000Z" });
    const past = filter({ kind: "relative", toward: "past", amount: 2, unit: "h" });

    const [movedPast, keptBetween] = filtersResolvedAt([past, between], now, preferences);

    expect(movedPast.value).toMatchObject({ from: now - 2 * HOUR_MS, to: now });
    expect(keptBetween).toBe(between);
  });

  it("finds a span that moves with the clock only among relative and calendar date filters", () => {
    expect(hasClockSpan([filter({ kind: "between", from: null, to: "2026-11-02T00:00:00.000Z" })])).toBe(false);
    expect(hasClockSpan([filter({ kind: "calendar", period: "today" })])).toBe(true);
    expect(hasClockSpan([{ value: { kind: "enum", values: ["A"], match: "any" } }])).toBe(false);
  });
});
