import type { ApiErrorKind } from "@poolmaster/contract";
import { QueryClient, QueryClientProvider, queryOptions } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { z } from "zod";
import { apiWrite } from "@/lib/api-writes";
import { DataMemoryRouter } from "@/test/data-memory-router";
import { stubIntersectionObserver } from "@/test/intersection-observer";
import { actionOf } from "./action-of";
import { joinForm } from "./join-form";
import { PublicInviteJoinPage, type PublicInviteJoinPageProps } from "./page-templates";
import { refusalOf } from "./refusal";
import { refusedByTheApi } from "@/test/refused-by-the-api";

type Invitation = { league: string; isUsed: boolean };
type Send = () => Promise<{ invitation: Invitation }>;

/** Stands in for a generated read and its named options. */
const readOf = (send: Send) => queryOptions({ queryKey: ["invitation"], queryFn: send, select: (answer) => answer.invitation, retry: false });
type Work = Pick<PublicInviteJoinPageProps<ReturnType<typeof readOf>>, "actions" | "form">;

const pending: Send = () => Promise.resolve({ invitation: { league: "Mathworks", isUsed: false } });
const used: Send = () => Promise.resolve({ invitation: { league: "Mathworks", isUsed: true } });
const refused = (kind: ApiErrorKind): Send => () => Promise.reject(refusedByTheApi(kind));

function renderJoinPage({ send = pending, ...work }: { send?: Send } & Work = {}) {
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <DataMemoryRouter initialEntries={["/invite/ABC"]}>
        <PublicInviteJoinPage
          {...(work as { actions?: never; form?: never })}
          ended={({ isUsed }) => (isUsed ? { kind: "expired", title: "Already used", body: "Open your leagues." } : null)}
          reads={readOf(send)}
          testId="join"
          title={({ league }) => `Join ${league}`}
          wayBack={{ back: { label: "Go to my leagues", to: "/welcome" }, notFound: { title: "This link doesn't work", body: "Check it was copied whole." } }}
        >
          {({ league }) => <p>League: {league}</p>}
        </PublicInviteJoinPage>
      </DataMemoryRouter>
    </QueryClientProvider>,
  );
}

const createAccount = actionOf.goes({ label: "Create account", state: { authMode: "register" }, testId: "create", to: "/register" });
const signIn = actionOf.goes({ label: "Sign in", testId: "sign-in", to: "/login" });

type Request = { body: { code: string } };
const log = { feature: "join-page-test", action: "join" };
const joinWrite = (send: (request: Request) => Promise<{ id: string }>) => apiWrite(() => ({ mutationFn: send }), { invalidates: () => [], log });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("PublicInviteJoinPage", () => {
  it("titles the card from the invitation and shows what it leads to", async () => {
    renderJoinPage();

    expect(await screen.findByRole("heading", { level: 1, name: "Join Mathworks" })).toBeInTheDocument();
    expect(screen.getByText("League: Mathworks")).toBeInTheDocument();
  });

  it("waits in its card with no title, no action and nothing to fill in until the invitation is there", () => {
    renderJoinPage({ send: () => new Promise(() => undefined), actions: () => [signIn] });

    expect(within(screen.getByTestId("join")).getByTestId("join-loading")).toBeInTheDocument();
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("offers Try again and no action when the invitation could not be read", async () => {
    renderJoinPage({ send: refused("INTERNAL"), actions: () => [signIn] });

    expect(await screen.findByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Sign in" })).not.toBeInTheDocument();
  });

  it.each([
    ["the API does not know", refused("NOT_FOUND"), "join-not-found", "This link doesn't work"],
    ["that was read but is over", used, "join-ended", "Already used"],
  ])("is a status page with the one way on for an invitation %s", async (_which, send, testId, title) => {
    renderJoinPage({ send, actions: () => [signIn] });

    const page = await screen.findByTestId(testId);
    expect(within(page).getByRole("heading", { name: title })).toBeInTheDocument();
    expect(screen.getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")])).toEqual([["Go to my leagues", "/welcome"]]);
  });

  it("draws the first action as the main one, last in the row, and repeats it alone in the phone's bar while the row is out of view", async () => {
    const { scroll } = stubIntersectionObserver();
    renderJoinPage({ actions: () => [createAccount, signIn] });

    await screen.findByTestId("create");
    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual(["Sign in", "Create account"]);
    expect(screen.getByTestId("create")).toHaveAttribute("data-variant", "primary");
    expect(screen.getByTestId("sign-in")).not.toHaveAttribute("data-variant", "primary");

    scroll(false);
    const bar = within(screen.getByTestId("join-sticky"));
    expect(bar.getAllByRole("link").map((link) => [link.textContent, link.getAttribute("href")])).toEqual([["Create account", "/register"]]);

    scroll(true);
    expect(screen.queryByTestId("join-sticky")).not.toBeInTheDocument();
  });

  it("draws the main of several actions last, where a card's row of buttons ends, and the least important first", async () => {
    renderJoinPage({ actions: () => [createAccount, signIn, actionOf.goes({ label: "How it works", to: "/how-to-play" })] });

    await screen.findByTestId("create");
    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual(["How it works", "Sign in", "Create account"]);
  });

  it("sends a join once however it is pressed: from the bar, then from the row while it is on its way", async () => {
    const { scroll } = stubIntersectionObserver();
    const send = vi.fn((_request: Request) => new Promise<{ id: string }>(() => undefined));
    const write = joinWrite(send);
    renderJoinPage({ actions: () => [actionOf.runs({ label: "Join as co-owner", action: { write, request: { body: { code: "ABC" } } }, testId: "accept" })] });

    await screen.findByTestId("accept");
    scroll(false);
    fireEvent.click(screen.getByTestId("accept-sticky"));
    await waitFor(() => expect(screen.getByTestId("accept")).toHaveAttribute("aria-busy", "true"));
    expect(screen.getByTestId("accept-sticky")).toHaveAttribute("aria-busy", "true");
    fireEvent.click(screen.getByTestId("accept"));

    expect(send).toHaveBeenCalledTimes(1);
  });

  it("says in both places why the main action cannot be pressed", async () => {
    const { scroll } = stubIntersectionObserver();
    renderJoinPage({ actions: () => [actionOf.goes({ label: "Sign in", testId: "sign-in", to: "/login", refusal: refusalOf("LeagueChangeRefusal", "LEAGUE_INACTIVE") })] });

    await screen.findByTestId("sign-in");
    scroll(false);
    expect(screen.getAllByText("This league is inactive, so it takes no changes until a commissioner activates it again.")).toHaveLength(2);
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("opens what the main action opens from the row and from the phone's bar", async () => {
    const { scroll } = stubIntersectionObserver();
    const opens = vi.fn();
    renderJoinPage({ actions: () => [actionOf.opens({ label: "Read the rules", opens, testId: "rules" })] });

    fireEvent.click(await screen.findByTestId("rules"));
    scroll(false);
    fireEvent.click(screen.getByTestId("rules-sticky"));

    expect(opens).toHaveBeenCalledTimes(2);
  });

  it("repeats a main action that has no test id in the phone's bar all the same", async () => {
    const { scroll } = stubIntersectionObserver();
    renderJoinPage({ actions: () => [actionOf.goes({ label: "Sign in", to: "/login" })] });

    await screen.findByRole("link", { name: "Sign in" });
    scroll(false);

    expect(within(screen.getByTestId("join-sticky")).getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login");
  });

  it("shows the invitation with no button and no phone bar when there is nothing to offer this viewer", async () => {
    const { scroll } = stubIntersectionObserver();
    renderJoinPage({ actions: () => [] });

    expect(await screen.findByText("League: Mathworks")).toBeInTheDocument();
    scroll(false);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.queryByTestId("join-sticky")).not.toBeInTheDocument();
  });

  it("draws the form it is given as a section under the invitation, and leaves the phone's bar to it", async () => {
    const { scroll } = stubIntersectionObserver();
    const send = vi.fn((_request: Request) => Promise.resolve({ id: "membership-1" }));
    const write = joinWrite(send);
    renderJoinPage({
      form: ({ league }) => joinForm({
        creates: `Join ${league}`,
        fields: (field) => [field.text("code", { label: "Code" })],
        request: (values) => ({ body: values }),
        schema: z.object({ code: z.string().min(1) }),
        testId: "team",
        then: () => undefined,
        title: "Your team",
        values: { code: "ABC" },
        write,
      }),
    });

    const section = await screen.findByRole("region", { name: "Your team" });
    expect(screen.getByText("League: Mathworks").compareDocumentPosition(section)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    scroll(false);
    expect(screen.queryByTestId("join-sticky")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("team-save-sticky"));
    await waitFor(() => expect(send).toHaveBeenCalledWith({ body: { code: "ABC" } }, expect.anything()));
  });

  it("takes a form or actions, never both, and shows the invitation alone when given neither", async () => {
    type Props = PublicInviteJoinPageProps<ReturnType<typeof readOf>>;
    type Neither = Omit<Props, "actions" | "form" | "handWiredForm">;
    type Form = { form: NonNullable<Props["form"]> };
    type Actions = { actions: NonNullable<Props["actions"]> };
    expectTypeOf<Neither & Form>().toExtend<Props>();
    expectTypeOf<Neither & Actions>().toExtend<Props>();
    expectTypeOf<Neither & Form & Actions>().not.toExtend<Props>();

    renderJoinPage();
    expect(await screen.findByText("League: Mathworks")).toBeInTheDocument();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });
});
