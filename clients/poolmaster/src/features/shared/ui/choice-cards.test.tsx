import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { apiWrite } from "@/lib/api-writes";
import { ChoiceCards } from "./choice-cards";
import { FormPage } from "./form-page";
import { refusalOf } from "./refusal";
import { useChosenCard, type OpensOn } from "./use-address-choice";

const readNames = vi.fn(() => Promise.resolve([{ name: "Rory" }, { name: "Scottie" }]));
const FORMATS = [
  { value: "TIERED", label: "Tiered picks", description: "One from each tier.", link: { label: "How to Play", to: "/how-to-play" }, count: { count: "2 golfers", title: "2 golfers in Round 1", names: { queryKey: ["golfers"], queryFn: readNames }, nameOf: (golfer: { name: string }) => golfer.name } },
  { value: "BUDGET", label: "Budget", description: "Spend a budget." },
  { value: "BRACKET", label: "Bracket", refusal: refusalOf("ContestEntryRefusal", "ENTRIES_CLOSED") },
];
const write = apiWrite(() => ({ mutationFn: (_request: { path: { id: string }; body: { name: string } }) => Promise.resolve({}) }), { invalidates: () => [], log: { feature: "choice-cards-test", action: "contest.create" } });

function SetUp({ formats = FORMATS, opensOn = "first" }: { formats?: typeof FORMATS; opensOn?: OpensOn }) {
  const format = useChosenCard("format", formats, opensOn);
  return (
    <>
      <ChoiceCards label="Format" opensOn={opensOn} options={formats} param="format" testId="format" />
      <p data-testid="below">{format ?? "nothing chosen"}</p>
      {format === null ? null : (
        <FormPage
          creates="Create contest"
          fields={(field) => [field.text("name", { label: "Contest name" })]}
          inSection
          key={format}
          request={(body) => ({ path: { id: "league-1" }, body })}
          schema={z.object({ name: z.string().min(1) })}
          testId="set-up"
          title="Set up"
          values={{ name: "Masters Pool" }}
          write={write}
        />
      )}
    </>
  );
}

function open(address: string, opensOn?: OpensOn, formats?: typeof FORMATS) {
  const router = createMemoryRouter([{ element: <SetUp formats={formats} opensOn={opensOn} />, path: "/set-up" }, { element: <p>Home</p>, path: "/" }], { initialEntries: ["/", address], initialIndex: 1 });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  return router;
}

const card = (value: string) => screen.getByTestId(`format-${value}`);

describe("ChoiceCards, a choice in the page's address that decides what the page below is", () => {
  it("opens on the card the API names as the default, and leaves it out of the address", () => {
    open("/set-up", { value: "BUDGET" });

    expect(card("BUDGET")).toHaveAttribute("aria-current", "true");
    expect(card("BUDGET")).toHaveAttribute("href", "/set-up");
    expect(card("TIERED")).toHaveAttribute("href", "/set-up?format=TIERED");
  });

  it("opens on the first card when the one named as the default can't be chosen", () => {
    open("/set-up", { value: "BRACKET" });

    expect(card("TIERED")).toHaveAttribute("aria-current", "true");
  });

  it("marks the first card while the address names none, and the page reads the same choice", () => {
    open("/set-up");

    expect(card("TIERED")).toHaveAttribute("aria-current", "true");
    expect(card("BUDGET")).not.toHaveAttribute("aria-current");
    expect(screen.getByTestId("below")).toHaveTextContent("TIERED");
    expect(screen.getByRole("group", { name: "Format" })).toBeInTheDocument();
  });

  it("marks no card until one is chosen where it opens on nothing, and then writes even the first one in the address", async () => {
    const router = open("/set-up", "nothing");
    expect(screen.getByTestId("below")).toHaveTextContent("nothing chosen");
    expect(card("TIERED")).not.toHaveAttribute("aria-current");

    fireEvent.click(card("TIERED"));

    expect(await screen.findByDisplayValue("Masters Pool")).toBeInTheDocument();
    expect(router.state.location.search).toBe("?format=TIERED");
    expect(card("TIERED")).toHaveAttribute("aria-current", "true");
  });

  it("changes only its own parameter, and Back then leaves the page rather than undoing the choice", async () => {
    const router = open("/set-up?event=masters&format=TIERED");

    fireEvent.click(card("BUDGET"));
    expect(await within(screen.getByTestId("below")).findByText("BUDGET")).toBeInTheDocument();
    expect(router.state.location.search).toBe("?event=masters&format=BUDGET");

    await router.navigate(-1);
    expect(await screen.findByText("Home")).toBeInTheDocument();
  });

  it("asks before another card throws away what was typed in the form below, and stays put on Keep editing", async () => {
    const router = open("/set-up");
    fireEvent.change(screen.getByLabelText(/^Contest name/), { target: { value: "Sunday Pool" } });

    fireEvent.click(card("BUDGET"));
    expect(await screen.findByText("Discard your changes?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(screen.getByLabelText(/^Contest name/)).toHaveValue("Sunday Pool");
    expect(router.state.location.search).toBe("");

    fireEvent.click(card("BUDGET"));
    fireEvent.click(await screen.findByRole("button", { name: "Discard" }));
    expect(await within(screen.getByTestId("below")).findByText("BUDGET")).toBeInTheDocument();
    expect(screen.getByLabelText(/^Contest name/)).toHaveValue("Masters Pool");
  });

  it("asks nothing when the card already chosen is pressed again with changes in the form", () => {
    open("/set-up");
    fireEvent.change(screen.getByLabelText(/^Contest name/), { target: { value: "Sunday Pool" } });

    fireEvent.click(card("TIERED"));

    expect(screen.queryByText("Discard your changes?")).not.toBeInTheDocument();
    expect(screen.getByLabelText(/^Contest name/)).toHaveValue("Sunday Pool");
  });

  it("keeps a card the API rules out on screen and reachable, says why, and goes nowhere when pressed", () => {
    const router = open("/set-up");

    expect(card("BRACKET")).toHaveAttribute("aria-disabled", "true");
    expect(card("BRACKET")).toHaveAttribute("tabindex", "0");
    expect(card("BRACKET")).not.toHaveAttribute("href");
    expect(card("BRACKET")).toHaveAccessibleDescription(screen.getByTestId("format-BRACKET-refused").textContent);

    fireEvent.click(card("BRACKET"));
    expect(router.state.location.search).toBe("");
  });

  it.each([
    ["the address names none", "/set-up"],
    ["the address names it", "/set-up?format=BRACKET"],
  ])("never chooses a card the API rules out, even the first, when %s: the next one is the choice, for the page too", (_when, address) => {
    open(address, "first", [...FORMATS].reverse());

    expect(card("BRACKET")).not.toHaveAttribute("aria-current");
    expect(card("BUDGET")).toHaveAttribute("aria-current", "true");
    expect(screen.getByTestId("below")).toHaveTextContent("BUDGET");
  });

  it("leaves the parameter out of the address when the first card is chosen again", async () => {
    const router = open("/set-up?event=masters&format=BUDGET");

    fireEvent.click(card("TIERED"));

    expect(await within(screen.getByTestId("below")).findByText("TIERED")).toBeInTheDocument();
    expect(router.state.location.search).toBe("?event=masters");
  });

  it("puts a card's link and its count outside the card, and reads the names only when the count is opened", async () => {
    open("/set-up");

    expect(within(card("TIERED")).queryByText("How to Play")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "How to Play" })).toHaveAttribute("href", "/how-to-play");
    expect(readNames).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("format-TIERED-count"));
    expect(await screen.findByText("Rory, Scottie")).toBeInTheDocument();
  });
});
