import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { actionOf } from "./action-of";
import { ExpandableTile } from "./expandable-tile";

const ICONS = { itemPx: 24, items: [{ key: "golf", node: <i>golf icon</i> }], label: "Played on Golf" };

function Harness({ action = "none", hasChoice = true, hasIcons = false }: { action?: "link" | "none" | "opens"; hasChoice?: boolean; hasIcons?: boolean }) {
  const [isOpen, setIsOpen] = useState(false);
  const spokenName = "Choose a league to create a Squares contest";
  return (
    <ExpandableTile
      actions={{
        link: actionOf.create({ label: "+ Create", to: "/create" }),
        none: undefined,
        opens: actionOf.create({ label: "+ Create", spokenName, opens: () => setIsOpen(true), isOpen }),
      }[action]}
      anchor="squares"
      choice={hasChoice ? <><a href="/big-dawgs">Big Dawgs</a><a href="/sunday-crew">Sunday Crew</a></> : undefined}
      face={{ picture: <i>a grid</i>, title: "Squares", line: "Claim boxes on one game.", icons: hasIcons ? ICONS : undefined }}
      isOpen={isOpen}
      onToggle={() => setIsOpen((open) => !open)}
      testId="format"
    >
      <p>Pick a square.</p>
      <a href="/golf">Golf</a>
    </ExpandableTile>
  );
}

const showAt = (address: string, tile = <Harness />) => render(<MemoryRouter initialEntries={[address]}>{tile}</MemoryRouter>);

afterEach(() => vi.restoreAllMocks());

describe("ExpandableTile", () => {
  it("shows its picture, title and line while closed, and says it is collapsed", () => {
    showAt("/");

    const face = screen.getByTestId("format-toggle");
    expect(face).toHaveAttribute("aria-expanded", "false");
    expect(face).toHaveTextContent("a gridSquaresClaim boxes on one game.");
    expect(screen.queryByText("Pick a square.")).not.toBeInTheDocument();
  });

  it("opens to its details when its face is pressed, and closes again", () => {
    showAt("/");

    fireEvent.click(screen.getByTestId("format-toggle"));
    expect(screen.getByTestId("format-toggle")).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("format-details")).toHaveTextContent("Pick a square.");

    fireEvent.click(screen.getByTestId("format-toggle"));
    expect(screen.queryByTestId("format-details")).not.toBeInTheDocument();
  });

  it("shows its icons, named as one list, only while closed", () => {
    showAt("/", <Harness hasIcons />);

    expect(screen.getByRole("img", { name: "Played on Golf" })).toHaveTextContent("golf icon");
    fireEvent.click(screen.getByTestId("format-toggle"));
    expect(screen.queryByTestId("format-icons")).not.toBeInTheDocument();
  });

  it("puts its actions on their own row beside the face's button, not inside it, and only while closed", () => {
    showAt("/", <Harness action="link" />);

    const create = screen.getByRole("link", { name: "+ Create" });
    expect(screen.getByTestId("format-actions")).toContainElement(create);
    expect(screen.getByTestId("format-toggle")).not.toContainElement(create);

    fireEvent.click(screen.getByTestId("format-toggle"));
    expect(screen.queryByTestId("format-actions")).not.toBeInTheDocument();
  });

  it("draws no actions row with no actions", () => {
    showAt("/");

    expect(screen.queryByTestId("format-actions")).not.toBeInTheDocument();
  });

  it("puts the keyboard on the first choice when an action opened it, since the action is gone from an open tile", () => {
    showAt("/", <Harness action="opens" />);

    fireEvent.click(screen.getByRole("button", { name: "Choose a league to create a Squares contest" }));

    expect(screen.getByRole("link", { name: "Big Dawgs" })).toHaveFocus();
  });

  it("leaves the keyboard on the face when the face opened it", () => {
    showAt("/", <Harness action="opens" />);

    screen.getByTestId("format-toggle").focus();
    fireEvent.click(screen.getByTestId("format-toggle"));

    expect(screen.getByTestId("format-toggle")).toHaveFocus();
  });

  it("puts the keyboard on its own face when an action opened it and it has no choice to go to", () => {
    showAt("/", <Harness action="opens" hasChoice={false} />);

    fireEvent.click(screen.getByRole("button", { name: "Choose a league to create a Squares contest" }));

    expect(screen.getByTestId("format-toggle")).toHaveFocus();
  });

  it("leaves the keyboard on the face when the face opens it after an action that did not", () => {
    showAt("/", <Harness action="link" />);

    fireEvent.click(screen.getByRole("link", { name: "+ Create" }));
    screen.getByTestId("format-toggle").focus();
    fireEvent.click(screen.getByTestId("format-toggle"));

    expect(screen.getByTestId("format-toggle")).toHaveFocus();
  });
});

describe("ExpandableTile and the address", () => {
  it("brings itself into view and takes the keyboard when the address names its anchor, once however often it is drawn again", () => {
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView");

    showAt("/how-to-play#squares");
    fireEvent.click(screen.getByTestId("format-toggle"));

    expect(scroll).toHaveBeenCalledTimes(1);
    expect(scroll).toHaveBeenCalledWith({ block: "start", behavior: "smooth" });
    expect(scroll.mock.contexts[0]).toBe(screen.getByTestId("format"));
    expect(screen.getByTestId("format-toggle")).toHaveFocus();
  });

  it.each(["/how-to-play", "/how-to-play#survivor"])("stays put at %s, which does not name it", (address) => {
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView");

    showAt(address);

    expect(scroll).not.toHaveBeenCalled();
    expect(screen.getByTestId("format-toggle")).not.toHaveFocus();
  });

  it("takes the keyboard without a scroll of its own, so the page moves once", () => {
    const focus = vi.spyOn(HTMLElement.prototype, "focus");

    showAt("/how-to-play#squares");

    expect(focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
  });

  it("jumps rather than glides for someone who asked for less motion", () => {
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
    const real = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) => Object.defineProperty(real(query), "matches", { value: query === "(prefers-reduced-motion: reduce)" }));

    showAt("/how-to-play#squares");

    expect(scroll).toHaveBeenCalledWith({ block: "start", behavior: "auto" });
  });
});
