import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PanelCard, Tile } from "./tile";

describe("pool-master-3lo.2 / pool-master-fo5.4: shared Tile primitive", () => {
  it("says a navy panel is an inverse surface, so the theme colours what is in it", () => {
    render(<Tile data-testid="tile" variant="inverse">Up next</Tile>);

    expect(screen.getByTestId("tile")).toHaveAttribute("data-surface", "inverse");
  });

  it("marks a live hero and an open hero by their edge, and none by default", () => {
    render(
      <>
        <Tile data-testid="live" edge="live" variant="inverse">Live</Tile>
        <Tile data-testid="open" edge="open" variant="inverse">Open</Tile>
        <Tile data-testid="plain" variant="inverse">Plain</Tile>
      </>,
    );

    expect(screen.getByTestId("live")).toHaveAttribute("data-edge", "live");
    expect(screen.getByTestId("open")).toHaveAttribute("data-edge", "open");
    expect(screen.getByTestId("plain")).not.toHaveAttribute("data-edge");
  });

  it("puts a panel's photo above its content as decoration, sized so it holds its place while it loads", () => {
    render(<PanelCard data-testid="panel" photo={{ src: "/football.jpg", testId: "photo" }}><h1>Super Bowl</h1></PanelCard>);

    const photo = screen.getByTestId("photo");
    expect(photo).toHaveAttribute("src", "/football.jpg");
    expect(photo).toHaveAttribute("alt", "");
    expect(photo).toHaveAttribute("width", "1200");
    expect(photo).toHaveAttribute("height", "480");
    expect(photo.compareDocumentPosition(screen.getByRole("heading", { name: "Super Bowl" }))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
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

    expect(screen.getByTestId("classed")).toHaveTextContent("Two");
  });

  it.each(["featured", "mine", "danger"] as const)("says a %s tile is one", (emphasis) => {
    render(<Tile data-testid="tile" emphasis={emphasis}>Entry</Tile>);

    expect(screen.getByTestId("tile")).toHaveAttribute("data-emphasis", emphasis);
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
