import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PanelCard, Tile } from "./tile";

describe("pool-master-3lo.2 / pool-master-fo5.4: shared Tile primitive", () => {
  it("rule: renders a semantic surface variant with caller-provided attributes", () => {
    render(
      <Tile data-testid="tile" variant="subtle">
        Open contest
      </Tile>,
    );

    const tile = screen.getByTestId("tile");

    expect(tile).toHaveTextContent("Open contest");
    expect(tile).toHaveClass("border-border", "bg-background");
  });

  it("draws the navy panel with its own border and light text, so content on it needs no colour of its own", () => {
    render(<Tile data-testid="tile" variant="inverse">Up next</Tile>);

    expect(screen.getByTestId("tile")).toHaveClass("bg-surface-inverse", "border-inverse-border", "text-on-inverse");
    expect(screen.getByTestId("tile")).not.toHaveClass("bg-card");
  });

  it("draws the deeper navy for a panel that sits inside or apart from a navy one", () => {
    render(<Tile data-testid="tile" variant="inverseDeep">Example card</Tile>);

    expect(screen.getByTestId("tile")).toHaveClass("bg-surface-inverse-deep", "text-on-inverse");
  });

  it("draws a red top edge on a live hero and a gold one on an open hero, and none by default", () => {
    render(
      <>
        <Tile data-testid="live" edge="live" variant="inverse">Live</Tile>
        <Tile data-testid="open" edge="open" variant="inverse">Open</Tile>
        <Tile data-testid="plain" variant="inverse">Plain</Tile>
      </>,
    );

    expect(screen.getByTestId("live")).toHaveClass("border-t-4", "border-t-[color:var(--text-danger)]");
    expect(screen.getByTestId("open")).toHaveClass("border-t-4", "border-t-[color:var(--accent-primary)]");
    expect(screen.getByTestId("plain")).not.toHaveClass("border-t-4");
  });

  it("draws the shared 8px corner by default, so an untitled box matches SectionCard and Notice", () => {
    render(<Tile data-testid="tile" padding="sm">Selected icon</Tile>);

    expect(screen.getByTestId("tile")).toHaveClass("rounded-lg", "p-4");
    expect(screen.getByTestId("tile")).not.toHaveClass("rounded-2xl");
  });

  it("draws the larger panel corner only as a PanelCard", () => {
    render(<PanelCard data-testid="tile" variant="inverse">Up next</PanelCard>);

    expect(screen.getByTestId("tile")).toHaveClass("rounded-2xl");
    expect(screen.getByTestId("tile")).not.toHaveClass("rounded-lg");
  });

  it("puts a panel's photo above its content as decoration, in a fixed 5:2 crop that holds its place while it loads", () => {
    render(<PanelCard data-testid="panel" photo={{ src: "/football.jpg", testId: "photo" }}><h1>Super Bowl</h1></PanelCard>);

    const photo = screen.getByTestId("photo");
    expect(photo).toHaveAttribute("src", "/football.jpg");
    expect(photo).toHaveAttribute("alt", "");
    expect(photo).toHaveAttribute("width", "1200");
    expect(photo).toHaveAttribute("height", "480");
    expect(photo).toHaveClass("aspect-[5/2]", "object-cover");
    expect(photo.compareDocumentPosition(screen.getByRole("heading", { name: "Super Bowl" }))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("clips the photo to the panel's corner and keeps the panel's own padding around the content only", () => {
    render(<PanelCard data-testid="panel" photo={{ src: "/football.jpg", testId: "photo" }}>Super Bowl</PanelCard>);

    expect(screen.getByTestId("panel")).toHaveClass("overflow-clip", "rounded-2xl", "p-0");
    expect(screen.getByText("Super Bowl")).toHaveClass("p-5", "sm:p-8");
  });

  it("takes away a photo that will not load and still shows the content, and tries again when given another photo", () => {
    const { rerender } = render(<PanelCard photo={{ src: "/missing.jpg", testId: "photo" }}><h1>Super Bowl</h1></PanelCard>);

    fireEvent.error(screen.getByTestId("photo"));
    expect(screen.queryByTestId("photo")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Super Bowl" })).toBeInTheDocument();

    rerender(<PanelCard photo={{ src: "/golf.jpg", testId: "photo" }}><h1>Super Bowl</h1></PanelCard>);
    expect(screen.getByTestId("photo")).toHaveAttribute("src", "/golf.jpg");
  });

  it("lets a page set no padding, class or style on a panel with a photo", () => {
    // @ts-expect-error the photo's panel owns its padding
    render(<PanelCard padding="sm" photo={{ src: "/football.jpg" }}>One</PanelCard>);
    // @ts-expect-error the photo's panel owns its look
    render(<PanelCard className="p-1" data-testid="classed" photo={{ src: "/football.jpg" }}>Two</PanelCard>);
    // @ts-expect-error the photo's panel owns its look, inline styles included
    render(<PanelCard photo={{ src: "/football.jpg" }} style={{ padding: 3 }}>Three</PanelCard>);

    expect(screen.getByTestId("classed")).not.toHaveClass("p-1");
  });

  it.each([
    ["featured", "border-primary"],
    ["mine", "border-primary/40"],
    ["danger", "border-destructive"],
  ] as const)("draws the %s tile's border in its own colour in place of the plain one, on its normal fill", (emphasis, border) => {
    render(<Tile data-testid="tile" emphasis={emphasis}>Entry</Tile>);

    expect(screen.getByTestId("tile")).toHaveClass(border, "bg-card");
    expect(screen.getByTestId("tile")).not.toHaveClass("border-border");
  });

  it("clips content that reaches the edges to the corners without letting it widen the page, and leaves a padded tile unclipped", () => {
    render(
      <>
        <Tile data-testid="flush" padding="none">Rows</Tile>
        <Tile data-testid="padded">Words</Tile>
      </>,
    );

    expect(screen.getByTestId("flush")).toHaveClass("min-w-0", "overflow-clip", "p-0");
    expect(screen.getByTestId("padded")).not.toHaveClass("overflow-clip");
  });

  it("lets a page set no class or style on a tile or a panel", () => {
    // @ts-expect-error a tile's look is its options
    const classedTile = <Tile className="p-9">One</Tile>;
    // @ts-expect-error a tile's look is its options, inline styles included
    const styledTile = <Tile style={{ padding: 3 }}>Two</Tile>;
    // @ts-expect-error a panel's look is its options
    const classedPanel = <PanelCard className="p-9">Three</PanelCard>;
    // @ts-expect-error a panel's look is its options, inline styles included
    const styledPanel = <PanelCard style={{ padding: 3 }}>Four</PanelCard>;
    expect([classedTile, styledTile, classedPanel, styledPanel]).toHaveLength(4);
  });

  it("renders as a labelled section when asked, so a hero stays a page region", () => {
    render(
      <Tile aria-labelledby="t" as="section" variant="inverse">
        <h2 id="t">Up next</h2>
      </Tile>,
    );

    expect(screen.getByRole("region", { name: "Up next" }).tagName).toBe("SECTION");
  });
});
