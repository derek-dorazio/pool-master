import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { LinkTile } from "./link-tile";

function inApp(tile: React.ReactNode) {
  return render(<MemoryRouter>{tile}</MemoryRouter>);
}

describe("LinkTile", () => {
  it("is one link to its page, named by its own words", () => {
    inApp(<LinkTile to="/play/golf/pga-tour/masters">The Masters</LinkTile>);

    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(screen.getByRole("link", { name: "The Masters" })).toHaveAttribute("href", "/play/golf/pga-tour/masters");
  });

  it("takes a spoken name when its own words do not make a good one", () => {
    inApp(<LinkTile label="Week 14, December 6" to="/week-14">14</LinkTile>);

    expect(screen.getByRole("link", { name: "Week 14, December 6" })).toHaveTextContent("14");
  });

  it("marks a featured tile as featured, and no other", () => {
    inApp(<><LinkTile emphasis="featured" to="/a">First</LinkTile><LinkTile to="/b">Second</LinkTile></>);

    expect(screen.getByRole("link", { name: "First" })).toHaveAttribute("data-emphasis", "featured");
    expect(screen.getByRole("link", { name: "Second" })).not.toHaveAttribute("data-emphasis");
  });

  it("refuses a class of the page's own in its type", () => {
    // @ts-expect-error -- a link tile has one look
    inApp(<LinkTile className="rounded-none" to="/a">Tile</LinkTile>);

    expect(screen.getByRole("link")).toHaveTextContent("Tile");
  });
});
