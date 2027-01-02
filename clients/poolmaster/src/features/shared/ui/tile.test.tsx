import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { actionOf } from "./action-of";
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

  it.each([["tile", Tile], ["panel", PanelCard]] as const)("draws a %s's foot after its content, as the standard button the action is", (_name, Card) => {
    render(
      <MemoryRouter>
        <Card data-testid="card" foot={actionOf.create({ label: "Create this contest", to: "/contests/new" })}><p>Pick a winner each week</p></Card>
      </MemoryRouter>,
    );

    const foot = screen.getByTestId("card-foot");
    expect(within(foot).getByRole("link", { name: "Create this contest" })).toHaveAttribute("href", "/contests/new");
    expect(screen.getByText("Pick a winner each week").compareDocumentPosition(foot)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("draws both of a foot's two actions as buttons, the main one last, and folds neither", () => {
    render(
      <MemoryRouter>
        <Tile data-testid="card" foot={[actionOf.create({ label: "Create this contest", to: "/new" }), actionOf.goes({ label: "How it works", to: "/how" })]}>Survivor</Tile>
      </MemoryRouter>,
    );

    expect(within(screen.getByTestId("card-foot")).getAllByRole("link").map((link) => link.textContent)).toEqual(["How it works", "Create this contest"]);
  });

  it.each([["tile", Tile], ["panel", PanelCard]] as const)("draws a %s's title itself, above its content: level 3 in a section, level 4 in a named group", (_name, Card) => {
    const foot = actionOf.goes({ label: "View", to: "/view" });
    render(
      <MemoryRouter>
        <Card foot={foot} title="Survivor"><p>One winner a week</p></Card>
        <Card eyebrow={{ words: "Season long" }} foot={foot} title="Pick'em" titleIn="group"><p>Every game</p></Card>
      </MemoryRouter>,
    );

    const inSection = screen.getByRole("heading", { level: 3, name: "Survivor" });
    const inGroup = screen.getByRole("heading", { level: 4, name: "Pick'em" });
    expect(inSection.compareDocumentPosition(screen.getByText("One winner a week"))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(inGroup.compareDocumentPosition(screen.getByText("Every game"))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.getByText("Season long").compareDocumentPosition(inGroup)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("takes a title only on a card with an action, and only as words", () => {
    const foot = actionOf.goes({ label: "View", to: "/view" });
    // @ts-expect-error a titled box with no action of its own is a SectionCard
    const noAction = <Tile title="Survivor">One</Tile>;
    // @ts-expect-error the same holds for a panel
    const panelNoAction = <PanelCard title="Survivor">Two</PanelCard>;
    // @ts-expect-error the card draws its heading, never the page
    const drawnTitle = <Tile foot={foot} title={<h3>Survivor</h3>}>Three</Tile>;
    // @ts-expect-error the small line goes over a title
    const eyebrowAlone = <Tile eyebrow={{ words: "Season long" }} foot={foot}>Four</Tile>;
    // @ts-expect-error the panel that opens a page holds the page's own title
    const photoPanel = <PanelCard photo={{ src: "/football.jpg" }} title="Survivor">Five</PanelCard>;
    expect([noAction, panelNoAction, drawnTitle, eyebrowAlone, photoPanel]).toHaveLength(5);
  });

  it("draws no foot on a card given none", () => {
    render(<Tile data-testid="card">Survivor</Tile>);

    expect(screen.queryByTestId("card-foot")).not.toBeInTheDocument();
  });

  it("takes at most two actions in a foot, only as data, and only on a card with room around its content", () => {
    const action = actionOf.goes({ label: "View", to: "/view" });
    // @ts-expect-error a third action is one too many for a card
    const threeActions = <Tile foot={[action, action, action]}>One</Tile>;
    // @ts-expect-error a foot is the action's data, never a button the page drew
    const drawnFoot = <Tile foot={<button type="button">View</button>}>Two</Tile>;
    // @ts-expect-error content that reaches the edges leaves a foot no room
    const edgeToEdge = <Tile foot={action} padding="none">Three</Tile>;
    // @ts-expect-error the panel that opens a page places its own action
    const photoPanel = <PanelCard foot={action} photo={{ src: "/football.jpg" }}>Four</PanelCard>;
    expect([threeActions, drawnFoot, edgeToEdge, photoPanel]).toHaveLength(4);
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
