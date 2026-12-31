import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resizeAll } from "@/test/resize-observer";
import {
  SimpleTable,
  TableBody,
  TableCell,
  TableCheckCell,
  TableGroupRow,
  TableHead,
  TableHeaderCell,
  TableRow,
  type SimpleTableProps,
  type TableHeadProps,
} from "./simple-table";

function renderTable(props: {
  density?: SimpleTableProps["density"];
  surface?: SimpleTableProps["surface"];
  tone?: TableHeadProps["tone"];
}) {
  return render(
    <SimpleTable density={props.density} surface={props.surface}>
      <TableHead data-testid="head" tone={props.tone}>
        <tr>
          <TableHeaderCell>Team</TableHeaderCell>
          <TableHeaderCell numeric>Points</TableHeaderCell>
        </tr>
      </TableHead>
      <TableBody>
        <TableRow data-testid="row-mine" isHighlighted>
          <TableCell>Mine</TableCell>
          <TableCell numeric>12</TableCell>
        </TableRow>
        <TableRow data-testid="row-other">
          <TableCell>Other</TableCell>
          <TableCell numeric>9</TableCell>
        </TableRow>
      </TableBody>
    </SimpleTable>,
  );
}

describe("SimpleTable", () => {
  it("gives the header the shared table-header fill and small uppercase column names by default", () => {
    renderTable({});

    const head = screen.getByTestId("head");
    expect(head).toHaveClass("bg-[var(--table-header-surface)]", "uppercase", "text-muted-foreground");
  });

  it("draws a scoreboard header navy with gold column names, as the leaderboard does", () => {
    renderTable({ tone: "scoreboard" });

    expect(screen.getByTestId("head")).toHaveClass("bg-surface-inverse", "text-primary");
  });

  it("drops the header fill and uses the navy panel's muted text when the table sits on a navy panel", () => {
    renderTable({ surface: "inverse" });

    const head = screen.getByTestId("head");
    expect(head).toHaveClass("text-on-inverse-muted");
    expect(head).not.toHaveClass("bg-[var(--table-header-surface)]");
    expect(screen.getByTestId("row-other")).toHaveClass("border-inverse-border");
  });

  it("leaves a plain header unstyled so its cells can carry content such as plan names", () => {
    renderTable({ tone: "plain" });

    expect(screen.getByTestId("head")).toHaveClass("", { exact: true });
  });

  it("shades only the highlighted row, so the viewer finds their own entry", () => {
    renderTable({});

    expect(screen.getByTestId("row-mine")).toHaveClass("bg-primary/10");
    expect(screen.getByTestId("row-other")).not.toHaveClass("bg-primary/10");
  });

  it("sets numeric columns right-aligned in even-width digits and other columns left", () => {
    renderTable({});

    const mine = screen.getByTestId("row-mine");
    expect(within(mine).getByRole("cell", { name: "12" })).toHaveClass("text-right", "tabular-nums");
    expect(within(mine).getByRole("cell", { name: "Mine" })).toHaveClass("text-left");
    expect(screen.getByRole("columnheader", { name: "Points" })).toHaveClass("text-right");
  });

  it("tightens every cell in a compact table, and gives a default one more room above a phone's width", () => {
    const { unmount } = renderTable({ density: "compact" });
    expect(screen.getByRole("cell", { name: "Mine" })).toHaveClass("px-1", "py-1.5");
    unmount();

    renderTable({});
    expect(screen.getByRole("cell", { name: "Mine" })).toHaveClass("px-1", "py-2", "sm:px-2");
  });

  it("keeps a row at least 44px tall on a phone, so presses in two rows never overlap, and in a compact table only a row with something to press", () => {
    const { unmount } = renderTable({});
    expect(screen.getAllByRole("rowgroup")[1]).toHaveClass("max-sm:[&>tr]:h-11");
    unmount();

    renderTable({ density: "compact" });
    expect(screen.getAllByRole("rowgroup")[1]).toHaveClass("max-sm:[&>tr:has(:is(a,button))]:h-11");
    expect(screen.getAllByRole("rowgroup")[1]).not.toHaveClass("max-sm:[&>tr]:h-11");
  });

  it("heads a group with its label spanning the columns, as a row group heading with no toggle", () => {
    render(
      <SimpleTable>
        <TableBody>
          <TableGroupRow colSpan={3} label="Limits" testId="group" />
        </TableBody>
      </SimpleTable>,
    );

    const heading = within(screen.getByTestId("group")).getByRole("rowheader", { name: "Limits" });
    expect(heading).toHaveAttribute("colspan", "3");
    expect(heading).toHaveAttribute("scope", "rowgroup");
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("makes a foldable group's label the toggle, saying whether it is open, with its counts beside it while folded", () => {
    const onToggle = vi.fn();
    render(
      <SimpleTable>
        <TableBody>
          <TableGroupRow colSpan={3} summary={["4 of 12", null]} isOpen={false} label="Emails" onToggle={onToggle} toggleTestId="toggle" />
        </TableBody>
      </SimpleTable>,
    );

    const toggle = screen.getByTestId("toggle");
    expect(toggle).toHaveAccessibleName("Emails");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["4 of 12", ""]);
    expect(screen.getByRole("rowheader", { name: "Emails" })).not.toHaveAttribute("colspan");
    fireEvent.click(toggle);
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it("keeps the first column in place only when asked, and draws its edge only once the table has scrolled under it", () => {
    const { unmount } = renderTable({});
    expect(screen.getByRole("table")).toHaveAttribute("data-first-column", "scrolls");
    expect(screen.getByRole("table")).not.toHaveClass("[&_tr>*:first-child]:sticky");
    unmount();

    render(
      <SimpleTable data-testid="plans" firstColumn="stays">
        <TableBody><TableRow><TableHeaderCell scope="row">Entries</TableHeaderCell><TableCell>20</TableCell></TableRow></TableBody>
      </SimpleTable>,
    );
    const table = screen.getByRole("table");
    expect(table).toHaveAttribute("data-first-column", "stays");
    expect(table).toHaveClass("[&_tr>*:first-child]:sticky", "[&_tr>*:first-child]:left-0");
    const edge = "[&_tr>*:first-child:not([colspan])]:shadow-[inset_-1px_0_0_var(--border)]";
    expect(table).not.toHaveClass(edge);

    fireEvent.scroll(screen.getByTestId("plans-scroll"), { target: { scrollLeft: 40 } });
    expect(table).toHaveClass(edge);
    fireEvent.scroll(screen.getByTestId("plans-scroll"), { target: { scrollLeft: 0 } });
    expect(table).not.toHaveClass(edge);
  });

  describe("a table's scroll box", () => {
    afterEach(() => vi.restoreAllMocks());

    /** jsdom lays nothing out: gives every element a table's width inside a phone's. */
    function layOut({ box, table }: { box: number; table: number }) {
      vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(box);
      vi.spyOn(Element.prototype, "scrollWidth", "get").mockReturnValue(Math.max(box, table));
    }

    function renderWithButton(label?: string) {
      render(
        <SimpleTable aria-label={label} data-testid="plans" firstColumn="stays">
          <TableBody><TableRow><TableHeaderCell scope="row"><button type="button">About entries</button></TableHeaderCell><TableCell>20</TableCell></TableRow></TableBody>
        </SimpleTable>,
      );
    }

    it("is a Tab stop named after the table while the table is wider than it, even with a button inside, so the keyboard can scroll it", () => {
      layOut({ box: 360, table: 520 });
      renderWithButton("What the plan includes");

      const box = screen.getByRole("region", { name: "What the plan includes" });
      expect(box).toBe(screen.getByTestId("plans-scroll"));
      expect(box).toHaveAttribute("tabindex", "0");
    });

    it("still has a name when the table has none of its own", () => {
      layOut({ box: 360, table: 520 });
      renderWithButton();

      expect(screen.getByRole("region", { name: "Table" })).toHaveAttribute("tabindex", "0");
    });

    it("adds no Tab stop and no region when the table fits, and becomes one when its place gets narrower", () => {
      layOut({ box: 720, table: 520 });
      renderWithButton("What the plan includes");

      expect(screen.queryByRole("region")).not.toBeInTheDocument();
      expect(screen.getByTestId("plans-scroll")).not.toHaveAttribute("tabindex");

      layOut({ box: 360, table: 520 });
      act(() => resizeAll());
      expect(screen.getByRole("region", { name: "What the plan includes" })).toHaveAttribute("tabindex", "0");
    });
  });

  it("gives a staying first cell each row's own fill, so nothing shows through it", () => {
    render(
      <SimpleTable firstColumn="stays">
        <TableHead data-testid="head" tone="scoreboard"><tr><TableHeaderCell>Plan</TableHeaderCell></tr></TableHead>
        <TableBody>
          <TableGroupRow colSpan={1} label="Limits" testId="group" />
          <TableRow data-testid="mine" isHighlighted><TableCell>Mine</TableCell></TableRow>
        </TableBody>
      </SimpleTable>,
    );

    expect(screen.getByRole("table")).toHaveClass("[--first-cell:var(--card)]");
    expect(screen.getByTestId("head")).toHaveClass("[--first-cell:var(--surface-inverse)]");
    expect(screen.getByTestId("group")).toHaveClass("[--first-cell:var(--muted)]");
    expect(screen.getByTestId("mine")).toHaveClass("[--first-cell:color-mix(in_srgb,var(--primary)_10%,var(--card))]");
  });

  it("tints the cells of the highlighted column and no other", () => {
    render(
      <SimpleTable>
        <TableHead><tr><TableHeaderCell>Free</TableHeaderCell><TableHeaderCell isHighlighted>Pro</TableHeaderCell></tr></TableHead>
        <TableBody><TableRow><TableCell>20</TableCell><TableCell isHighlighted>50</TableCell></TableRow></TableBody>
      </SimpleTable>,
    );

    for (const name of ["Pro", "50"]) {
      const cell = screen.getByText(name);
      expect(cell).toHaveAttribute("data-highlighted", "true");
      expect(cell).toHaveClass("bg-primary/10");
    }
    for (const name of ["Free", "20"]) {
      expect(screen.getByText(name)).not.toHaveAttribute("data-highlighted");
    }
  });

  it("shades the live column and says it is being played to a screen reader, once, on its heading", () => {
    render(
      <SimpleTable>
        <TableHead>
          <tr>
            <TableHeaderCell>1</TableHeaderCell>
            <TableHeaderCell isLive>2</TableHeaderCell>
          </tr>
        </TableHead>
        <TableBody>
          <TableRow>
            <TableCell>7</TableCell>
            <TableCell isLive>3</TableCell>
          </TableRow>
        </TableBody>
      </SimpleTable>,
    );

    const live = screen.getByRole("columnheader", { name: "2 being played" });
    expect(live).toHaveClass("bg-done/10");
    expect(live).toHaveAttribute("data-live", "true");
    expect(screen.getByRole("cell", { name: "3" })).toHaveClass("bg-done/10");
    expect(screen.getByRole("columnheader", { name: "1" })).not.toHaveAttribute("data-live");
    expect(screen.getByRole("cell", { name: "7" })).not.toHaveClass("bg-done/10");
  });

  it("gives a label column a wider fixed share and lets a long name wrap, never cutting it short", () => {
    render(
      <SimpleTable columns="labelThenEven" data-testid="score">
        <TableBody>
          <TableRow><TableHeaderCell scope="row">Kansas City Chiefs</TableHeaderCell><TableCell numeric>7</TableCell></TableRow>
        </TableBody>
      </SimpleTable>,
    );

    expect(screen.getByTestId("score")).toHaveClass("sm:table-fixed", "[&_tr>*:first-child]:w-2/5", "[&_tr>*:first-child]:wrap-anywhere");
    expect(screen.getByTestId("score")).not.toHaveClass("[&_tr>*:first-child]:truncate");
  });

  it("lets a page set no class or style on a table or any part of it", () => {
    // @ts-expect-error a table's look is its options
    const table = <SimpleTable className="table-fixed" />;
    // @ts-expect-error a table's look is its options, inline styles included
    const styledTable = <SimpleTable style={{ width: 3 }} />;
    // @ts-expect-error a header's look is its tone
    const head = <TableHead className="p-9" />;
    // @ts-expect-error a table's body has no look of its own
    const body = <TableBody className="p-9" />;
    // @ts-expect-error a row's look is its options
    const row = <TableRow className="p-9" />;
    // @ts-expect-error a heading cell's look is its options
    const headerCell = <TableHeaderCell className="p-9" />;
    // @ts-expect-error a cell's look is its options
    const cell = <TableCell className="p-9" />;
    // @ts-expect-error a cell's look is its options, inline styles included
    const styledCell = <TableCell style={{ width: 3 }} />;
    expect([table, styledTable, head, body, row, headerCell, cell, styledCell]).toHaveLength(8);
  });

  it("says Included or Not included to a screen reader where it draws a tick or a dash", () => {
    render(
      <SimpleTable><TableBody><TableRow><TableCheckCell included isHighlighted /><TableCheckCell included={false} /></TableRow></TableBody></SimpleTable>,
    );

    expect(screen.getByRole("cell", { name: "Included" })).toHaveAttribute("data-highlighted", "true");
    expect(screen.getByRole("cell", { name: "Not included" })).not.toHaveAttribute("data-highlighted");
  });

  it("puts a note on its own line under the value, red when the reader must act on it", () => {
    render(
      <SimpleTable>
        <TableBody>
          <TableRow>
            <TableCell note={{ text: "You use 34", tone: "danger", testId: "over" }}>20</TableCell>
            <TableCell note={{ text: "Drafts included", tone: "muted", testId: "aside" }}>50</TableCell>
            <TableCell note={null}>100</TableCell>
          </TableRow>
        </TableBody>
      </SimpleTable>,
    );

    expect(screen.getByTestId("over")).toHaveClass("block", "text-destructive");
    expect(screen.getByTestId("aside")).toHaveClass("block", "text-muted-foreground");
    expect(screen.getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["20You use 34", "50Drafts included", "100"]);
  });
});
