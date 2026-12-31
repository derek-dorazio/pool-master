import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Chip, StatusBadge } from "./status-badge";

describe("pool-master-3lo.5: shared StatusBadge and Chip primitives", () => {
  it("rule: renders lifecycle statuses through semantic tones", () => {
    render(<StatusBadge tone="active">Active</StatusBadge>);

    expect(screen.getByText("Active")).toHaveClass(
      "[color:var(--status-active-text)]",
    );
  });

  it("keeps a status on one line, so a two-word one is never split across its pill in a narrow phone column", () => {
    render(<StatusBadge>Set up</StatusBadge>);

    expect(screen.getByText("Set up")).toHaveClass("whitespace-nowrap");
  });

  it("lets a chip wrap, because a chip may hold a longer line than a status", () => {
    render(<Chip>Opens once the game time is set</Chip>);

    expect(screen.getByText("Opens once the game time is set")).not.toHaveClass("whitespace-nowrap");
  });

  it("rule: renders compact chips without uppercase transformation", () => {
    render(<Chip tone="warning">Needs review</Chip>);

    expect(screen.getByText("Needs review")).toHaveClass("normal-case");
  });

  it("draws the brand pill filled gold with its dark text", () => {
    render(<Chip tone="brand">New</Chip>);

    expect(screen.getByText("New")).toHaveClass("bg-primary", "text-primary-foreground", "normal-case");
  });

  it("outlines the brand pill in the colour of its text, so it reads on navy and on white alike", () => {
    render(<StatusBadge tone="brandOutline">The ultimate pool</StatusBadge>);

    const pill = screen.getByText("The ultimate pool");
    expect(pill).toHaveClass("border-current", "bg-transparent", "font-display", "uppercase");
    expect(pill.className).not.toMatch(/\btext-(foreground|muted|primary)/);
  });

  it("draws the header tagline as a gold outlined pill in the display face with normal letter spacing", () => {
    render(<StatusBadge tone="brandTagline">The ultimate game-day contest manager.</StatusBadge>);

    const pill = screen.getByText("The ultimate game-day contest manager.");
    expect(pill).toHaveClass("border-current", "bg-transparent", "font-display", "text-primary", "tracking-normal");
    expect(pill).not.toHaveClass("tracking-eyebrow");
  });

  it("draws an open round as a gold-tinted pill and a round still to come as a dashed one", () => {
    render(
      <>
        <Chip tone="brandTint">NBA</Chip>
        <Chip tone="placeholder">WNBA</Chip>
      </>,
    );

    expect(screen.getByText("NBA")).toHaveClass("border-primary", "bg-primary/10");
    expect(screen.getByText("WNBA")).toHaveClass("border-dashed", "text-muted-foreground");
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
    expect(link).toHaveClass("rounded-full", "bg-primary/10");
    expect(link).toHaveAttribute("href", "/play/nba");
  });
});
