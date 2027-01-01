import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { TextLink } from "./text-link";

function show(link: ReactNode) {
  render(<MemoryRouter>{link}</MemoryRouter>);
  return screen.getByRole("link");
}

describe("TextLink", () => {
  it("opens its page by its own words", () => {
    const link = show(<TextLink testId="team" to="/teams/1">Casey Crushers</TextLink>);

    expect(link).toHaveAccessibleName("Casey Crushers");
    expect(link).toHaveAttribute("href", "/teams/1");
    expect(link).toHaveAttribute("data-testid", "team");
  });

  it("underlines a name only on hover", () => {
    const link = show(<TextLink to="/">Casey Crushers</TextLink>);

    expect(link).toHaveAttribute("data-underline", "hover");
  });

  it("says it is always underlined inside a sentence", () => {
    const link = show(<TextLink to="/" underline="always">Upgrade to Premium</TextLink>);

    expect(link).toHaveAttribute("data-underline", "always");
  });

  it("shows the whole of a cut-short name on hover", () => {
    const link = show(<TextLink to="/" truncate variant="strong">Chalk All The Way</TextLink>);

    expect(link).toHaveAttribute("title", "Chalk All The Way");
  });

  it("refuses a page's class or style when it is compiled", () => {
    // @ts-expect-error the link owns its look
    show(<TextLink className="p-1" to="/">One</TextLink>);
    // @ts-expect-error the link owns its look, inline styles included
    render(<MemoryRouter><TextLink style={{ padding: 3 }} to="/">Two</TextLink></MemoryRouter>);

    expect(screen.getAllByRole("link")).toHaveLength(2);
  });
});
