import type { ApiErrorKind } from "@poolmaster/contract";
import { QueryClient, QueryClientProvider, queryOptions } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stubIntersectionObserver } from "@/test/intersection-observer";
import { refusedByTheApi } from "@/test/refused-by-the-api";
import { actionOf } from "./action-of";
import { LandingPage, type LandingHero } from "./landing-page";

type Event = { name: string };
type Send = () => Promise<Event>;

const there: Send = () => Promise.resolve({ name: "Championship Weekend" });
const refused = (kind: ApiErrorKind): Send => () => Promise.reject(refusedByTheApi(kind));
const start = actionOf.goes({ label: "Start your league", testId: "start", to: "/start?page=championship-weekend" });

const heroOf = (given: Partial<LandingHero> = {}): LandingHero => ({
  action: start,
  art: { photo: "/sports/football.jpg" },
  line: "Two games decide the big one.",
  title: "Championship Weekend",
  ...given,
});

function inApp(children: ReactNode) {
  const client = new QueryClient();
  render(<QueryClientProvider client={client}><MemoryRouter>{children}</MemoryRouter></QueryClientProvider>);
}

const renderHero = (given?: Partial<LandingHero>) => inApp(<LandingPage hero={heroOf(given)} testId="event"><p>Ways to play</p></LandingPage>);

const renderReading = (send: Send) => inApp(
  <LandingPage
    hero={({ name }) => heroOf({ title: name })}
    reads={queryOptions({ queryKey: ["event"], queryFn: send, retry: false })}
    smallPrint={({ name }) => `${name} is run by its own league.`}
    testId="event"
    wayBack={{ back: { label: "See every way to play", to: "/how-to-play" }, notFound: { title: "This page has moved", body: "The event is over." } }}
  >
    {({ name }) => <p>Ways to play {name}</p>}
  </LandingPage>,
);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("LandingPage", () => {
  it("draws the one action it is given in the hero, and again in the phone's bar only once the hero's has scrolled away", () => {
    const { scroll } = stubIntersectionObserver();
    renderHero();

    expect(screen.getAllByRole("link", { name: "Start your league" })).toHaveLength(1);
    expect(screen.getByTestId("start")).toHaveAttribute("data-variant", "primary");

    scroll(false);
    const inBar = within(screen.getByTestId("event-sticky")).getByRole("link", { name: "Start your league" });
    expect(inBar).toHaveAttribute("href", "/start?page=championship-weekend");

    scroll(true);
    expect(screen.queryByTestId("event-sticky")).not.toBeInTheDocument();
  });

  it("keeps an action's short words on both its buttons, its full name for a screen reader, and whether what it opens is open", () => {
    const { scroll } = stubIntersectionObserver();
    renderHero({ action: actionOf.create({ label: "+ Create", spokenName: "Create a Survivor contest", opens: () => undefined, isOpen: false }) });
    scroll(false);

    const buttons = screen.getAllByRole("button", { name: "Create a Survivor contest" });
    expect(buttons.map((button) => button.textContent)).toEqual(["+ Create", "+ Create"]);
    for (const button of buttons) expect(button).toHaveAttribute("aria-expanded", "false");
  });

  it("draws a second action after the main one, never as a second gold button and never in the phone's bar", () => {
    const { scroll } = stubIntersectionObserver();
    renderHero({ secondAction: actionOf.goes({ label: "See the cards", testId: "cards", to: "#card-types" }) });
    scroll(false);

    expect(within(screen.getByTestId("event-actions")).getAllByRole("link").map((link) => link.textContent)).toEqual(["Start your league", "See the cards"]);
    expect(screen.getByTestId("cards")).toHaveAttribute("data-variant", "secondary");
    expect(within(screen.getByTestId("event-sticky")).getAllByRole("link")).toHaveLength(1);
  });

  it("outlines a second action that is gold anywhere else, so the hero has one gold button", () => {
    renderHero({ secondAction: actionOf.create({ label: "Create contest", testId: "create", to: "/contests/new" }) });

    expect(screen.getByTestId("create")).toHaveAttribute("data-variant", "secondary");
    expect(screen.getByTestId("create")).toHaveAttribute("href", "/contests/new");
  });

  it("makes the hero's title the page's one top heading, and reads a title of two lines as one name", () => {
    renderHero({ title: ["Who shows up", "when it counts?"] });

    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 1, name: "Who shows up when it counts?" })).toBeInTheDocument();
  });

  it("shows the trail, eyebrow, line, facts by their kind and note it is given", () => {
    renderHero({
      breadcrumbs: [{ href: "/how-to-play", label: "How to Play" }, { label: "Championship Weekend" }],
      eyebrow: "NFL",
      facts: [{ kind: "text", text: "Opens once the game time is set" }, { kind: "labelledDate", label: "Entries close", value: "2027-01-24T20:00:00Z" }],
      note: { kind: "offer", text: "Your first league is free" },
    });

    expect(screen.getByRole("link", { name: "How to Play" })).toHaveAttribute("href", "/how-to-play");
    expect(screen.getByText("NFL")).toBeInTheDocument();
    expect(screen.getByTestId("event-line")).toHaveTextContent("Two games decide the big one.");
    expect(screen.getByTestId("event-facts")).toHaveTextContent("Opens once the game time is set");
    expect(screen.getByTestId("event-facts")).toHaveTextContent(/Entries close Jan 24/);
    expect(screen.getByTestId("event-note")).toHaveTextContent("Your first league is free");
    expect(screen.getByTestId("event-note")).toHaveAttribute("data-tone", "active");
  });

  it("leaves out the facts, note and small print a page has none of", () => {
    renderHero();

    for (const part of ["event-facts", "event-note", "event-small-print"]) expect(screen.queryByTestId(part)).not.toBeInTheDocument();
  });

  it("opens with the sport's photo, as decoration, or with the drawing beside the words", () => {
    renderHero();
    expect(screen.getByTestId("event-photo")).toHaveAttribute("src", "/sports/football.jpg");
    expect(screen.getByTestId("event-photo")).toHaveAttribute("alt", "");

    renderHero({ art: { picture: <p>A bracket, drawn</p> } });
    expect(screen.getByText("A bracket, drawn")).toBeInTheDocument();
    expect(screen.getAllByTestId("event-photo")).toHaveLength(1);
  });

  it("draws the hero, sections and small print from what it read, in that order", async () => {
    renderReading(there);

    const title = await screen.findByRole("heading", { level: 1, name: "Championship Weekend" });
    const section = screen.getByText("Ways to play Championship Weekend");
    const smallPrint = screen.getByText("Championship Weekend is run by its own league.");
    expect(title.compareDocumentPosition(section)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(section.compareDocumentPosition(smallPrint)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("shows the loading line and no hero, section or phone bar while its read waits", () => {
    const { scroll } = stubIntersectionObserver();
    renderReading(() => new Promise(() => undefined));
    scroll(false);

    expect(screen.getByTestId("event-loading")).toBeInTheDocument();
    expect(screen.getByTestId("event-title-placeholder")).toHaveAttribute("aria-hidden", "true");
    for (const part of ["event-hero", "event-sticky"]) expect(screen.queryByTestId(part)).not.toBeInTheDocument();
    expect(screen.queryByText(/Ways to play/)).not.toBeInTheDocument();
  });

  it("offers Try again when the read goes wrong, and becomes the page when it lands", async () => {
    const send = vi.fn(refused("INTERNAL"));
    renderReading(send);

    expect(await screen.findByTestId("event-error")).toBeInTheDocument();
    send.mockImplementation(there);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByRole("heading", { level: 1, name: "Championship Weekend" })).toBeInTheDocument();
  });

  it.each([
    { kind: "NOT_FOUND", part: "event-not-found", title: "This page has moved" },
    { kind: "NO_ACCESS", part: "event-no-access", title: "You don't have access to this." },
  ] as const)("is a status page with one way on when the API answers $kind", async ({ kind, part, title }) => {
    renderReading(refused(kind));

    expect(await screen.findByTestId(part)).toHaveTextContent(title);
    expect(screen.getByRole("link", { name: "See every way to play" })).toHaveAttribute("href", "/how-to-play");
  });

  it("does not compile with reads and no way back, or with both a photo and a picture", () => {
    const refusedByTypes = () => (
      <>
        {/* @ts-expect-error -- reads without a way back */}
        <LandingPage hero={() => heroOf()} reads={queryOptions({ queryKey: ["event"], queryFn: there })} testId="event">{() => null}</LandingPage>
        {/* @ts-expect-error -- a photo and a picture at once */}
        <LandingPage hero={heroOf({ art: { photo: "/a.jpg", picture: <p>Drawn</p> } })} testId="event">{null}</LandingPage>
      </>
    );
    expect(refusedByTypes).toBeTypeOf("function");
  });
});
