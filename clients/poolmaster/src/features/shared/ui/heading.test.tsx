import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Heading } from "./heading";

describe("Heading", () => {
  it("renders the tag its level names, whatever the look, so a page keeps one h1 and a correct outline", () => {
    render(
      <>
        <Heading level={1} variant="card">League home</Heading>
        <Heading level={3} variant="hero">The biggest stars</Heading>
      </>,
    );

    expect(screen.getByRole("heading", { level: 1, name: "League home" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 3, name: "The biggest stars" })).toBeInTheDocument();
  });

  it("passes ids and test ids through, so a dialog can point its label at the title", () => {
    render(<Heading data-testid="contest-title" id="dialog-title" level={2} variant="page">Masters picks</Heading>);

    expect(screen.getByTestId("contest-title")).toHaveAttribute("id", "dialog-title");
  });

  it("only lets a card title take a size, so the fixed steps of the scale cannot be bent per call", () => {
    // @ts-expect-error -- size is for card titles only
    render(<Heading level={1} size="sm" variant="page">Profile</Heading>);

    expect(screen.getByRole("heading", { level: 1, name: "Profile" })).toBeInTheDocument();
  });
});
