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

  it("fills its grid cell, so tiles in a row are one height, and shows a ring under the keyboard", () => {
    inApp(<LinkTile to="/a">Tile</LinkTile>);

    expect(screen.getByRole("link")).toHaveClass("h-full", "rounded-lg", "focus-visible:ring-2", "focus-visible:ring-ring");
  });

  it("puts the gold edge on a featured tile only", () => {
    inApp(<><LinkTile emphasis="featured" to="/a">First</LinkTile><LinkTile to="/b">Second</LinkTile></>);

    expect(screen.getByRole("link", { name: "First" })).toHaveClass("border-primary");
    expect(screen.getByRole("link", { name: "Second" })).toHaveClass("border-border");
    expect(screen.getByRole("link", { name: "Second" })).not.toHaveClass("border-primary");
  });

  it.each([
    ["none", ["p-0"]],
    ["sm", ["p-4"]],
    ["md", ["p-4", "sm:p-6"]],
    ["lg", ["p-5", "sm:p-8"]],
  ] as const)("keeps the %s space inside its edge, as a Tile does", (padding, classNames) => {
    inApp(<LinkTile padding={padding} to="/a">Tile</LinkTile>);

    expect(screen.getByRole("link")).toHaveClass(...classNames);
  });

  it("refuses a class of the page's own in its type", () => {
    // @ts-expect-error -- a link tile has one look
    inApp(<LinkTile className="rounded-none" to="/a">Tile</LinkTile>);

    expect(screen.getByRole("link")).not.toHaveClass("rounded-none");
  });
});
