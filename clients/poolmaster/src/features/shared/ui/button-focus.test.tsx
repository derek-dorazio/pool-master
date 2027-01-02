import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it } from "vitest";
import { apiWrite } from "@/lib/api-writes";
import { dismissAllToasts } from "@/lib/toast-store";
import { Button } from "./action-button";
import { actionOf } from "./action-of";
import { ExpandableRow } from "./expandable-row";
import { ExpandableRows } from "./expandable-rows";
import { Heading } from "./heading";
import { Modal } from "./modal-templates";
import { RowActionsMenu } from "./row-actions-menu";
import { SectionCard, SectionRow, SectionRows } from "./section-card";
import { Tile } from "./tile";

type Request = { path: { plan: string } };

/** Answers a moment later, so a person can move on meanwhile. */
const mutation = () => ({ mutationFn: (request: Request) => new Promise<Request["path"]>((resolve) => { setTimeout(() => resolve(request.path), 20); }) });
const log = { feature: "button-focus-test", action: "plan.move" };
const request: Request = { path: { plan: "FREE" } };
const moves = apiWrite(mutation, { invalidates: () => [], log });
const movesOnceAsked = apiWrite(mutation, { invalidates: () => [], asks: { title: () => "Move to Free?", confirmLabel: "Yes, move" }, log });

/** Lets a closing question give the keyboard back, which it does a frame later. */
const settle = () => act(() => new Promise((resolve) => { setTimeout(resolve, 50); }));

/** Draws what `drawn` gives for whether the move has saved: the button before, words after. */
function Moving({ asks = false, drawn, isMenu = false }: { asks?: boolean; drawn: (spot: ReactNode, hasMoved: boolean) => ReactNode; isMenu?: boolean }) {
  const [hasMoved, setHasMoved] = useState(false);
  const action = { write: asks ? movesOnceAsked : moves, request, then: () => setHasMoved(true) };
  const button = isMenu
    ? <RowActionsMenu actions={hasMoved ? [] : [actionOf.runs({ action, label: "Move" })]} label="Actions" />
    : hasMoved ? <p>Your plan</p> : <Button action={action}>Move</Button>;
  return <>{drawn(button, hasMoved)}<input aria-label="Elsewhere" /></>;
}

function show(moving: ReactNode) {
  render(<MemoryRouter><QueryClientProvider client={new QueryClient()}>{moving}</QueryClientProvider></MemoryRouter>);
  return userEvent.setup();
}

const inTile = (spot: ReactNode) => (
  <SectionCard bare testId="plans" title="Plans">
    <Tile data-testid="card"><Heading level={3} variant="card">Free</Heading>{spot}<button type="button">Show all</button></Tile>
  </SectionCard>
);

async function move(user: ReturnType<typeof userEvent.setup>) {
  screen.getByRole("button", { name: "Move" }).focus();
  await user.keyboard("{Enter}");
}

afterEach(() => dismissAllToasts());

describe("the keyboard's place when a button's own write takes the button away", () => {
  it("is the card it stood in, by its title, and goes on from there; the card takes no focus once the keyboard has left", async () => {
    const user = show(<Moving drawn={inTile} />);

    await move(user);

    const card = await screen.findByRole("group", { name: "Free" });
    expect(card).toHaveFocus();
    expect(card).toHaveTextContent("Your plan");
    await user.tab();
    expect(screen.getByRole("button", { name: "Show all" })).toHaveFocus();
    expect(screen.queryByRole("group")).not.toBeInTheDocument();
    expect(screen.getByTestId("card")).not.toHaveAttribute("tabindex");
  });

  it("is the same card when the write asked first", async () => {
    const user = show(<Moving asks drawn={inTile} />);

    await move(user);
    (await screen.findByRole("button", { name: "Yes, move" })).focus();
    await user.keyboard("{Enter}");
    await screen.findByText("Your plan");
    await settle();

    expect(screen.getByRole("group", { name: "Free" })).toHaveFocus();
  });

  it("is the same card when the button was a menu that has nothing left in it", async () => {
    const user = show(<Moving asks drawn={inTile} isMenu />);

    screen.getByRole("button", { name: "Actions" }).focus();
    await user.keyboard("{Enter}");
    await user.keyboard("{Enter}");
    (await screen.findByRole("button", { name: "Yes, move" })).focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(screen.queryByRole("button", { name: "Actions", hidden: true })).not.toBeInTheDocument());
    await settle();

    expect(screen.getByRole("group", { name: "Free" })).toHaveFocus();
  });

  it("is the section, when the card goes with its button", async () => {
    const user = show(<Moving drawn={(spot, hasMoved) => (
      <SectionCard title="Plans">{hasMoved ? <p>None</p> : <Tile>{spot}</Tile>}</SectionCard>
    )} />);

    await move(user);

    await screen.findByText("None");
    expect(screen.getByRole("region", { name: "Plans" })).toHaveFocus();
  });

  it.each([[false, "at once"], [true, "after its question"]])("is the dialog the button was in, not a card in that dialog (asks first: %s, so it runs %s)", async (asks) => {
    const user = show(<Moving asks={asks} drawn={(spot) => <Modal onOpenChange={() => undefined} open title="Change plan">{inTile(spot)}</Modal>} />);

    await move(user);
    if (asks) {
      (await screen.findByRole("button", { name: "Yes, move" })).focus();
      await user.keyboard("{Enter}");
    }

    await screen.findByText("Your plan");
    await settle();
    expect(screen.getByRole("dialog", { name: "Change plan" })).toHaveFocus();
  });

  it.each([
    ["section rows", (spot: ReactNode, hasMoved: boolean) => (
      <SectionRows>{hasMoved ? null : <SectionRow aside={spot} name="Ann" />}<SectionRow aside={<button type="button">Open Bo</button>} name="Bo" /></SectionRows>
    )],
    ["expandable rows", (spot: ReactNode, hasMoved: boolean) => (
      <ExpandableRows empty={{ title: "None" }}>{hasMoved ? null : <ExpandableRow key="ann" summary={spot} />}<ExpandableRow key="bo" label="Open Bo" summary="Bo">Picks</ExpandableRow></ExpandableRows>
    )],
  ])("is the next row in %s, which decide before the card they are in", async (_, rows) => {
    const user = show(<Moving drawn={(spot, hasMoved) => <Tile>{rows(spot, hasMoved)}</Tile>} />);

    await move(user);

    await waitFor(() => expect(screen.getByRole("button", { name: "Open Bo" })).toHaveFocus());
  });

  it("stays in the row when the row stays and only its button goes", async () => {
    const user = show(<Moving drawn={(spot) => (
      <Tile><Heading level={3} variant="card">Free</Heading><SectionRows><SectionRow aside={<>{spot}<button type="button">Open Ann</button></>} name="Ann" /></SectionRows></Tile>
    )} />);

    await move(user);
    await screen.findByText("Your plan");
    await settle();

    expect(screen.getByRole("button", { name: "Open Ann" })).toHaveFocus();
  });

  it("is left alone when the person had moved on", async () => {
    const user = show(<Moving drawn={inTile} />);

    await move(user);
    await user.click(screen.getByRole("textbox", { name: "Elsewhere" }));

    await screen.findByText("Your plan");
    await settle();
    expect(screen.getByRole("textbox", { name: "Elsewhere" })).toHaveFocus();
  });
});

describe("the keyboard's place when what opened a dialog of the page's is replaced while it is open", () => {
  /** A form that changes the size its opener is keyed by, so the save draws a new opener. */
  function Bands({ drawn }: { drawn: (opener: ReactNode, size: string) => ReactNode }) {
    const [size, setSize] = useState("50");
    const [isOpen, setIsOpen] = useState(false);
    const save = () => {
      setSize("100");
      setTimeout(() => setIsOpen(false), 10);
    };
    return (
      <SectionCard title="Bands">
        {drawn(<button key={size} onClick={() => setIsOpen(true)} type="button">{`Edit ${size}`}</button>, size)}
        <Modal onOpenChange={setIsOpen} open={isOpen} title="Edit band"><button onClick={save} type="button">Save</button></Modal>
      </SectionCard>
    );
  }

  it.each([
    ["the only row of its list", (opener: ReactNode, size: string) => <SectionRows><SectionRow aside={opener} key={size} name={size} /></SectionRows>],
    ["a plain button in no list", (opener: ReactNode) => opener],
  ])("is the section it stood in, for %s", async (_, drawn) => {
    const user = show(<Bands drawn={drawn} />);

    screen.getByRole("button", { name: "Edit 50" }).focus();
    await user.keyboard("{Enter}");
    screen.getByRole("button", { name: "Save" }).focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await settle();

    expect(screen.getByRole("button", { name: "Edit 100" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Bands" })).toHaveFocus();
  });
});

describe("a button that leaves while the keyboard is not on it", () => {
  it("moves the keyboard nowhere", async () => {
    const card = (isOffered: boolean) => (
      <MemoryRouter><QueryClientProvider client={client}>{inTile(isOffered ? <Button action={{ write: moves, request }}>Move</Button> : <p>Your plan</p>)}</QueryClientProvider></MemoryRouter>
    );
    const client = new QueryClient();
    const { rerender } = render(card(true));

    rerender(card(false));
    await settle();

    expect(screen.getByText("Your plan")).toBeInTheDocument();
    expect(document.body).toHaveFocus();
  });
});

describe("a card or section whose button stays", () => {
  it("never takes the keyboard, from a write or from a press in it", async () => {
    const user = show(inTile(<Button action={{ write: moves, request }}>Move</Button>));

    await move(user);
    await settle();
    expect(screen.getByRole("button", { name: "Move" })).toHaveFocus();

    await user.click(screen.getByRole("heading", { name: "Free" }));
    expect(document.body).toHaveFocus();
  });
});
