import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Chip, StatusBadge } from "./status-badge";

describe("pool-master-3lo.5: shared StatusBadge and Chip primitives", () => {
  it("says the tone a status is drawn in", () => {
    render(<StatusBadge tone="active">Active</StatusBadge>);

    expect(screen.getByText("Active")).toHaveAttribute("data-tone", "active");
  });

  it("is neutral when given no tone", () => {
    render(<Chip>Pro</Chip>);

    expect(screen.getByText("Pro")).toHaveAttribute("data-tone", "neutral");
  });

  it.each(["brand", "brandTint", "placeholder"] as const)("says a chip's %s tone", (tone) => {
    render(<Chip tone={tone}>NBA</Chip>);

    expect(screen.getByText("NBA")).toHaveAttribute("data-tone", tone);
  });

  it("lets a page set no class or style on a badge or a chip", () => {
    // @ts-expect-error a badge's look is its tone
    const classedBadge = <StatusBadge className="p-9">Draft</StatusBadge>;
    // @ts-expect-error a badge's look is its tone, inline styles included
    const styledBadge = <StatusBadge style={{ padding: 3 }}>Draft</StatusBadge>;
    // @ts-expect-error a chip's look is its tone and size
    const classedChip = <Chip className="p-9">New</Chip>;
    // @ts-expect-error a chip's look is its tone and size, inline styles included
    const styledChip = <Chip style={{ padding: 3 }}>New</Chip>;
    expect([classedBadge, styledBadge, classedChip, styledChip]).toHaveLength(4);
  });

  it("draws the pill on its child when asked, so a pill that goes somewhere stays one link", () => {
    render(
      <Chip asChild tone="brandTint">
        <a href="/play/nba">NBA</a>
      </Chip>,
    );

    const link = screen.getByRole("link", { name: "NBA" });
    expect(link).toHaveAttribute("data-tone", "brandTint");
    expect(link).toHaveAttribute("href", "/play/nba");
  });
});
