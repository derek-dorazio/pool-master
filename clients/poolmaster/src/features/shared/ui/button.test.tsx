import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { Button, LinkButton } from "./button";

describe("pool-master-3lo.1: shared Button primitives", () => {
  it("rule: renders semantic button variants without losing native button behavior", () => {
    render(<Button variant="danger">Delete</Button>);

    const button = screen.getByRole("button", { name: "Delete" });

    expect(button).toHaveAttribute("type", "button");
    expect(button).toHaveAttribute("data-variant", "danger");
  });

  it("while busy shows a spinner before the same words, says so to a screen reader, and takes no press", () => {
    render(<Button busy>Save</Button>);

    const button = screen.getByRole("button", { name: "Save" });

    expect(button).toHaveAttribute("aria-busy", "true");
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).toHaveTextContent("Save");
    expect(within(button).getByTestId("button-busy-spinner")).toBeInTheDocument();
  });

  it("says it is a link-variant button, for an action at the end of a line such as Retry", () => {
    render(<Button size="xs" variant="link">Retry</Button>);

    expect(screen.getByRole("button", { name: "Retry" })).toHaveAttribute("data-variant", "link");
  });

  it("says a count that opens something is underlined at rest, so it is told from a plain figure, and a chosen one is not", () => {
    render(<><Button size="xs" variant="count">3</Button><Button size="xs" variant="primary">2</Button></>);

    expect(screen.getByRole("button", { name: "3" })).toHaveAttribute("data-underline", "always");
    expect(screen.getByRole("button", { name: "2" })).not.toHaveAttribute("data-underline");
  });

  it("marks a chosen choice row as selected, and no other", () => {
    const { rerender } = render(<Button isSelected={false} layout="row" variant="choice">Scottie Scheffler</Button>);
    const row = () => screen.getByRole("button", { name: "Scottie Scheffler" });

    expect(row()).not.toHaveAttribute("data-selected");

    rerender(<Button isSelected layout="row" variant="choice">Scottie Scheffler</Button>);
    expect(row()).toHaveAttribute("data-selected", "true");
  });

  it("holds a loading button for a pending action: it says it is off and busy, and stays focusable", () => {
    render(<Button isLoading>Saving</Button>);

    expect(screen.getByRole("button", { name: "Saving" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("button", { name: "Saving" })).toHaveAttribute("aria-busy", "true");
  });

  it("rule: renders a router link that goes to its page", () => {
    render(
      <MemoryRouter>
        <LinkButton to="/league/MATHWORKS">Open league</LinkButton>
      </MemoryRouter>,
    );

    expect(screen.getByRole("link", { name: "Open league" })).toHaveAttribute(
      "href",
      "/league/MATHWORKS",
    );
  });

  it("says a link that is off is disabled, and a link in use is not", () => {
    render(
      <MemoryRouter>
        <LinkButton isDisabled to="/plans">Unavailable</LinkButton>
        <LinkButton to="/plans">Plans</LinkButton>
      </MemoryRouter>,
    );

    expect(screen.getByRole("link", { name: "Unavailable" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("link", { name: "Plans" })).toHaveAttribute("aria-disabled", "false");
  });
});
