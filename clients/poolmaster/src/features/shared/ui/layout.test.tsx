import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Grid, InlinePair, Row, Stack } from "./layout";

describe("Stack", () => {
  it("is a div unless told otherwise", () => {
    render(<Stack testId="stack">Lines</Stack>);

    expect(screen.getByTestId("stack").tagName).toBe("DIV");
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

    expect(screen.getByTestId("stack")).toHaveTextContent("Lines");
    expect(screen.getByTestId("row")).toHaveTextContent("Chips");
    expect(screen.getByTestId("grid")).toHaveTextContent("Tiles");
    expect(screen.getByTestId("pair")).not.toHaveAttribute("style");
  });
});
