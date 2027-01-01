import type { ReactNode } from "react";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MemoryRouter } from "react-router";
import { Button, EmptyState, ErrorState, HeroTile, LoadingState, Notice, PanelCard, SectionCard, Tile } from ".";

describe("Notice", () => {
  it("a danger notice is announced as an alert with its title and sentence", () => {
    render(
      <Notice tone="danger" title="Invite failed">
        Two addresses bounced.
      </Notice>,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("Invite failedTwo addresses bounced.");
  });

  it("a notice of any other tone is plain text, not an alert", () => {
    render(<Notice tone="warning">Picks close Thursday at 8:00 AM.</Notice>);

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByText("Picks close Thursday at 8:00 AM.")).toBeInTheDocument();
  });

  it("a notice shows its one action under the sentence", () => {
    render(<Notice action={<Button>Retry</Button>}>Sync failed.</Notice>);

    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });

  it.each([
    ["a navy tile", (notice: ReactNode) => <Tile data-testid="panel" variant="inverse">{notice}</Tile>],
    ["a deep navy tile", (notice: ReactNode) => <Tile data-testid="panel" variant="inverseDeep">{notice}</Tile>],
    ["a navy panel card", (notice: ReactNode) => <PanelCard data-testid="panel" variant="inverse">{notice}</PanelCard>],
    ["a hero tile", (notice: ReactNode) => (
      <MemoryRouter><HeroTile edge="open" eyebrow="Open" testId="panel" title="Masters pool" to="/c">{notice}</HeroTile></MemoryRouter>
    )],
  ])("a notice with an action in %s sits on the navy surface, with its words and its action drawn", (_panel, inPanel) => {
    render(inPanel(<Notice action={<Button variant="secondary">Retry</Button>} tone="danger">We could not load the draw.</Notice>));

    const panel = screen.getByTestId("panel");
    expect(panel).toHaveAttribute("data-surface", "inverse");
    expect(within(panel).getByRole("alert")).toHaveTextContent("We could not load the draw.");
    expect(within(panel).getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });

  it.each([
    ["tile", (notice: ReactNode) => <Tile data-testid="card">{notice}</Tile>],
    ["section card", (notice: ReactNode) => <SectionCard testId="card" title="Rules">{notice}</SectionCard>],
  ])("a notice in a light %s inside a navy panel is back on the light surface", (_card, inCard) => {
    render(<Tile variant="inverse">{inCard(<Notice tone="danger">We could not load the draw.</Notice>)}</Tile>);

    const card = screen.getByTestId("card");
    expect(card).toHaveAttribute("data-surface", "default");
    expect(within(card).getByRole("alert")).toBeInTheDocument();
  });

  it.each([
    ["empty", <EmptyState action={<Button variant="secondary">Retry</Button>} body="No entries yet." key="empty" testId="card" />],
    ["failed", <ErrorState action={<Button variant="secondary">Retry</Button>} key="failed" testId="card" />],
    ["loading", <LoadingState key="loading" testId="card" />],
  ])("the %s state's own light card inside a navy panel is back on the light surface", (_state, state) => {
    render(<Tile variant="inverse">{state}</Tile>);

    expect(screen.getByTestId("card")).toHaveAttribute("data-surface", "default");
  });

  it("a state line with no card of its own stays on the navy panel it is in", () => {
    render(<Tile variant="inverse"><ErrorState size="inline" testId="line" /></Tile>);

    expect(screen.getByTestId("line")).not.toHaveAttribute("data-surface");
  });
});
