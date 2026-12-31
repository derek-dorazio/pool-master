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
  it("opens its page by its own words, in the size and colour of the text around it", () => {
    const link = show(<TextLink testId="team" to="/teams/1">Casey Crushers</TextLink>);

    expect(link).toHaveAccessibleName("Casey Crushers");
    expect(link).toHaveAttribute("href", "/teams/1");
    expect(link).toHaveAttribute("data-testid", "team");
    expect(link.className).not.toMatch(/(^| )text-/);
  });

  it("underlines a name only on hover", () => {
    const link = show(<TextLink to="/">Casey Crushers</TextLink>);

    expect(link).toHaveClass("hover:underline");
    expect(link).not.toHaveClass("underline");
  });

  it.each([
    ["a name", <TextLink key="1" to="/">Casey Crushers</TextLink>],
    ["a name cut short", <TextLink key="2" to="/" truncate>Casey Crushers</TextLink>],
    ["a link on its own line", <TextLink key="3" to="/" underline="always">Already running</TextLink>],
  ])("gives %s a phone's reach and hands the same space back, so the rows of a list stay close", (_kind, element) => {
    expect(show(element)).toHaveClass("max-sm:py-3.5", "max-sm:-my-3.5");
  });

  it("is always underlined inside a sentence and stays part of its line, so the sentence wraps as one", () => {
    const link = show(<TextLink to="/" underline="always">Upgrade to Premium</TextLink>);

    expect(link).toHaveClass("underline");
    expect(link).not.toHaveClass("max-sm:inline-flex");
  });

  it("shows the shared ring under the keyboard", () => {
    expect(show(<TextLink to="/">Casey Crushers</TextLink>)).toHaveClass("focus-visible:ring-2", "focus-visible:ring-ring");
  });

  it("cuts a long name short and shows the whole of it on hover", () => {
    const link = show(<TextLink to="/" truncate variant="strong">Chalk All The Way</TextLink>);

    expect(link).toHaveClass("truncate", "text-foreground");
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
