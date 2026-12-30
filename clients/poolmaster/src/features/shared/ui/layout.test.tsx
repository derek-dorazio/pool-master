import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Grid, InlinePair, Row, Stack } from "./layout";

describe("Stack", () => {
  it.each([
    ["tight", "space-y-2"],
    ["normal", "space-y-4"],
    ["section", "space-y-6"],
  ] as const)("spaces its children by the %s gap and nothing else", (gap, className) => {
    render(<Stack gap={gap} testId="stack">Lines</Stack>);

    expect(screen.getByTestId("stack")).toHaveClass(className, { exact: true });
  });

  it("is a div with the normal gap unless told otherwise", () => {
    render(<Stack testId="stack">Lines</Stack>);

    expect(screen.getByTestId("stack").tagName).toBe("DIV");
    expect(screen.getByTestId("stack")).toHaveClass("space-y-4");
  });

  it.each(["ul", "ol"] as const)("is a real list as %s, so a screen reader counts its items", (as) => {
    render(<Stack as={as}><li>One</li><li>Two</li></Stack>);

    expect(screen.getByRole("list").tagName).toBe(as.toUpperCase());
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
  });

  it("is a section element when it is a part of a page", () => {
    render(<Stack as="section" testId="stack">Lines</Stack>);

    expect(screen.getByTestId("stack").tagName).toBe("SECTION");
  });
});

describe("Row", () => {
  it("wraps its children, centred and close together, unless told otherwise", () => {
    render(<Row testId="row">Chips</Row>);

    expect(screen.getByTestId("row")).toHaveClass("flex flex-wrap items-center gap-2", { exact: true });
  });

  it.each([
    [{ gap: "normal" }, "gap-3"],
    [{ align: "start" }, "items-start"],
    [{ align: "end" }, "items-end"],
    [{ align: "baseline" }, "items-baseline"],
    [{ justify: "end" }, "justify-end"],
    [{ justify: "between" }, "justify-between"],
  ] as const)("lays its children out by %o", (props, className) => {
    render(<Row {...props} testId="row">Chips</Row>);

    expect(screen.getByTestId("row")).toHaveClass("flex", "flex-wrap", className);
  });

  it("puts each child on its own full-width line on a phone when it stacks there", () => {
    render(<Row onPhone="stack" testId="row">Actions</Row>);

    expect(screen.getByTestId("row")).toHaveClass("max-sm:flex-col", "max-sm:items-stretch");
  });
});

describe("Grid", () => {
  it("is one column on a phone and two above it, with the normal gap, unless told otherwise", () => {
    render(<Grid testId="grid">Tiles</Grid>);

    expect(screen.getByTestId("grid")).toHaveClass("grid grid-cols-1 sm:grid-cols-2 gap-4", { exact: true });
  });

  it("goes from one column to two to three when it has three", () => {
    render(<Grid columns={3} gap="tight" testId="grid">Tiles</Grid>);

    expect(screen.getByTestId("grid")).toHaveClass("grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2", { exact: true });
  });
});

describe("InlinePair", () => {
  it("holds its two things on one line, inside the line of text around it", () => {
    render(<InlinePair testId="pair">T2 <span>Yours</span></InlinePair>);

    expect(screen.getByTestId("pair").tagName).toBe("SPAN");
    expect(screen.getByTestId("pair")).toHaveClass("inline-flex items-center gap-1.5", { exact: true });
  });
});

describe("the layout pieces take no class or style of the page's own", () => {
  it("refuses className and style in their types", () => {
    render(
      <>
        {/* @ts-expect-error -- a page names a gap, never a class */}
        <Stack className="space-y-12" testId="stack">Lines</Stack>
        {/* @ts-expect-error -- a page names a gap, never a class */}
        <Row className="gap-7" testId="row">Chips</Row>
        {/* @ts-expect-error -- a page names a column count, never a class */}
        <Grid className="grid-cols-5" testId="grid">Tiles</Grid>
        {/* @ts-expect-error -- the pair has one look */}
        <InlinePair style={{ gap: 20 }} testId="pair">Pair</InlinePair>
      </>,
    );

    expect(screen.getByTestId("stack")).not.toHaveClass("space-y-12");
    expect(screen.getByTestId("row")).not.toHaveClass("gap-7");
    expect(screen.getByTestId("grid")).not.toHaveClass("grid-cols-5");
    expect(screen.getByTestId("pair")).not.toHaveAttribute("style");
  });
});
