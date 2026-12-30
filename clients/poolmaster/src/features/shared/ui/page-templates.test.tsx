import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stubIntersectionObserver } from "@/test/intersection-observer";
import { Notice } from "./notice";
import { PublicInviteJoinPage, type PublicInviteJoinPageProps } from "./page-templates";
import type { PrimaryAction } from "./primary-action";

const joinLeague = (overrides: Partial<PrimaryAction> = {}): PrimaryAction => ({
  disabled: false,
  isBusy: false,
  label: "Join league",
  onClick: vi.fn(),
  testId: "join",
  ...overrides,
});

function renderJoinPage(props: Partial<PublicInviteJoinPageProps> = {}) {
  render(
    <MemoryRouter>
      <PublicInviteJoinPage
        secondaryAction={<button type="button">Not now</button>}
        testId="join-page"
        title="Join Mathworks"
        {...props}
      >
        <p>Accept your invitation.</p>
      </PublicInviteJoinPage>
    </MemoryRouter>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("PublicInviteJoinPage", () => {
  it("shows the title, what the invitation is for, the page's content and both actions", () => {
    const action = joinLeague();
    renderJoinPage({ context: <p>Mathworks league</p>, primaryAction: action });

    expect(screen.getByRole("heading", { name: "Join Mathworks" })).toBeInTheDocument();
    expect(screen.getByText("Mathworks league")).toBeInTheDocument();
    expect(screen.getByText("Accept your invitation.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Not now" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Join league" }));
    expect(action.onClick).toHaveBeenCalledTimes(1);
  });

  it("keeps the primary action alone in a bar at the bottom of a phone while its row is out of view, and drops the bar once the row scrolls in", () => {
    const { scroll } = stubIntersectionObserver();
    const action = joinLeague();
    renderJoinPage({ primaryAction: action });

    scroll(false);
    const bar = screen.getByTestId("join-page-sticky");
    expect(bar).toHaveTextContent(/^Join league$/);
    fireEvent.click(within(bar).getByTestId("join-sticky"));
    expect(action.onClick).toHaveBeenCalledTimes(1);

    scroll(true);
    expect(screen.queryByTestId("join-page-sticky")).not.toBeInTheDocument();
  });

  it.each([
    ["disabled", { disabled: true }, "disabled"],
    // A busy button is held with aria-disabled, so the keyboard keeps its place on it.
    ["busy", { isBusy: true, label: "Joining..." }, "aria-disabled"],
  ])("closes the button in the row and in the phone bar alike while the action is %s", (_state, overrides, heldBy) => {
    const { scroll } = stubIntersectionObserver();
    const action = joinLeague(overrides);
    renderJoinPage({ primaryAction: action });

    scroll(false);
    for (const button of [screen.getByTestId("join"), screen.getByTestId("join-sticky")]) {
      expect(button).toHaveAttribute(heldBy);
      expect(button).toHaveTextContent(action.label);
    }
  });

  it("draws an action that goes to another page as a link, in the row and in the phone bar", () => {
    const { scroll } = stubIntersectionObserver();
    renderJoinPage({ primaryAction: { label: "Sign in", testId: "sign-in", to: "/welcome" } });

    scroll(false);
    expect(screen.getAllByRole("link", { name: "Sign in" }).map((link) => link.getAttribute("href"))).toEqual(["/welcome", "/welcome"]);
  });

  it("brings the reason a join pressed from the phone bar was refused into view above the actions and focuses it, again for each refusal", () => {
    const { scroll } = stubIntersectionObserver();
    const scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => undefined);
    const action = joinLeague();
    const page = (refusal: string | null) => (
      <MemoryRouter>
        <PublicInviteJoinPage primaryAction={action} refusal={refusal ? <Notice tone="danger">{refusal}</Notice> : null} testId="join-page" title="Join Mathworks">
          <p>Accept your invitation.</p>
        </PublicInviteJoinPage>
      </MemoryRouter>
    );
    const { rerender } = render(page(null));
    scroll(false);
    fireEvent.click(screen.getByTestId("join-sticky"));
    expect(scrollIntoView).not.toHaveBeenCalled();

    rerender(page("This league is inactive."));
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView.mock.contexts[0]).toContainElement(screen.getByRole("alert"));
    expect(scrollIntoView.mock.contexts[0]).toHaveFocus();
    expect(screen.getByRole("alert").compareDocumentPosition(screen.getByTestId("join"))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

    rerender(page(null));
    rerender(page("This league is inactive."));
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
  });

  it("shows no phone bar with no primary action", () => {
    const { scroll } = stubIntersectionObserver();
    renderJoinPage();

    scroll(false);
    expect(screen.queryByTestId("join-page-sticky")).not.toBeInTheDocument();
  });
});
