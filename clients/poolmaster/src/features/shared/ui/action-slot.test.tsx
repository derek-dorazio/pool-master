import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiWrite } from "@/lib/api-writes";
import { dismissAllToasts, getShownToasts } from "@/lib/toast-store";
import { setDeviceWidth } from "@/test/device-color-scheme";
import type { ActionData } from "./action-data";
import { actionOf } from "./action-of";
import { ActionSlot } from "./action-slot";
import { Button } from "./action-button";
import { Notice } from "./notice";
import { PageHeader } from "./page-header";
import { RowActionsMenu } from "./row-actions-menu";
import { SectionCard, SectionRow, SectionRows } from "./section-card";
import { EmptyState } from "./state";
import { StatusPage } from "./status-page";
import { Toaster } from "./toaster";
import { refusalOf } from "./refusal";
import { refusedByTheApi } from "@/test/refused-by-the-api";

type Request = { path: { teamId: string } };
type Answer = { team: { id: string } };
const request: Request = { path: { teamId: "team-1" } };
const answer: Answer = { team: { id: "team-1" } };
const log = { feature: "action-slot-test", action: "team.act" };
const mutationOf = (send: (request: Request) => Promise<Answer>) => () => ({ mutationFn: send });

const plainWrite = (send: (request: Request) => Promise<Answer>) => apiWrite(mutationOf(send), { invalidates: () => [], saved: () => ({ title: "Reminder sent", tone: "success" }), log });
const askingWrite = (send: (request: Request) => Promise<Answer>) => apiWrite(mutationOf(send), {
  invalidates: () => [],
  asks: { title: () => "Remove this team?", sentence: () => "Its entries leave the contest.", confirmLabel: "Remove team", tone: "danger" },
  log,
});

function inApp(children: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<MemoryRouter><QueryClientProvider client={client}>{children}<Toaster /></QueryClientProvider></MemoryRouter>);
}

const DESKTOP = 1280;
const PHONE = 390;

afterEach(() => {
  dismissAllToasts();
  setDeviceWidth(PHONE);
});

describe("an action that changes its words", () => {
  it("keeps the same button, and so the keyboard's place, when its label changes under one test id", () => {
    const slot = (label: string) => <MemoryRouter><ActionSlot actions={actionOf.opens({ label, testId: "lifecycle", opens: vi.fn() })} place="row" /></MemoryRouter>;
    const { rerender } = render(slot("Inactivate"));
    const button = screen.getByRole("button", { name: "Inactivate" });
    button.focus();

    rerender(slot("Reactivate"));

    expect(screen.getByRole("button", { name: "Reactivate" })).toBe(button);
    expect(button).toHaveFocus();
  });
});

describe("each builder draws its standard button", () => {
  it("draws edit, create, back and goes as links to their pages, with the button's own word unless a label names another noun", () => {
    setDeviceWidth(DESKTOP);
    inApp(
      <>
        <ActionSlot actions={[actionOf.edit({ to: "/edit" }), actionOf.create({ label: "Create contest", to: "/new" })]} place="header" />
        <ActionSlot actions={[actionOf.back({ label: "Back to the league", to: "/league" }), actionOf.goes({ label: "View contest", to: "/contest" })]} place="state" />
        <ActionSlot actions={actionOf.edit({ label: "Edit rules", to: "/rules" })} place="notice" />
      </>,
    );

    expect(screen.getByRole("link", { name: "Edit" })).toHaveAttribute("href", "/edit");
    expect(screen.getByRole("link", { name: "Create contest" })).toHaveAttribute("href", "/new");
    expect(screen.getByRole("link", { name: "Back to the league" })).toHaveAttribute("href", "/league");
    expect(screen.getByRole("link", { name: "View contest" })).toHaveAttribute("href", "/contest");
    expect(screen.getByRole("link", { name: "Edit rules" })).toHaveAttribute("href", "/rules");
  });

  it("opens what the page holds on a press, for an edit, a create and an opens given a press", () => {
    const opens = { edit: vi.fn(), create: vi.fn(), details: vi.fn() };
    inApp(
      <>
        <ActionSlot actions={actionOf.edit({ opens: opens.edit })} place="title" />
        <ActionSlot actions={actionOf.create({ label: "Create team", opens: opens.create })} place="title" />
        <ActionSlot actions={actionOf.opens({ label: "Scoring details", opens: opens.details })} place="title" />
      </>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Create team" }));
    fireEvent.click(screen.getByRole("button", { name: "Scoring details" }));

    expect(opens.edit).toHaveBeenCalledTimes(1);
    expect(opens.create).toHaveBeenCalledTimes(1);
    expect(opens.details).toHaveBeenCalledTimes(1);
  });

  it("speaks a create's own name over the words on it, as a button and as a folded row", async () => {
    const create = (type: string) => actionOf.create({ label: "+ Create", spokenName: `Create a ${type} contest`, to: `/new/${type}` });
    inApp(<ActionSlot actions={[create("Survivor"), create("Squares"), create("Bracket")]} place="tile" testId="tile" />);

    expect(screen.getByRole("link", { name: "Create a Survivor contest" })).toHaveTextContent("+ Create");
    await userEvent.click(screen.getByTestId("tile-more"));
    expect(screen.getByRole("menuitem", { name: "Create a Squares contest" })).toHaveAttribute("href", "/new/Squares");
  });

  it.each([true, false])("says whether the part of the page it opens is open (%s), and nothing of the kind for a dialog", (isOpen) => {
    inApp(
      <>
        <ActionSlot actions={actionOf.create({ label: "Create in place", opens: () => undefined, isOpen })} place="title" />
        <ActionSlot actions={actionOf.create({ label: "Create in a dialog", opens: () => undefined })} place="title" />
      </>,
    );

    expect(screen.getByRole("button", { name: "Create in place" })).toHaveAttribute("aria-expanded", String(isOpen));
    expect(screen.getByRole("button", { name: "Create in a dialog" })).not.toHaveAttribute("aria-expanded");
  });

  it("runs a write on the press and says how it went, as a Button given the same action does", async () => {
    const send = vi.fn(() => Promise.resolve(answer));
    inApp(<ActionSlot actions={actionOf.runs({ label: "Send reminder", action: { write: plainWrite(send), request } })} place="title" />);

    fireEvent.click(screen.getByRole("button", { name: "Send reminder" }));

    await waitFor(() => expect(getShownToasts().map((toast) => toast.title)).toEqual(["Reminder sent"]));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("asks before a remove or a delete sends anything, with Remove and Delete as their words", async () => {
    const send = vi.fn(() => Promise.resolve(answer));
    const action = { write: askingWrite(send), request };
    inApp(<ActionSlot actions={[actionOf.remove({ action, testId: "remove" }), actionOf.delete({ action, testId: "delete" })]} place="title" />);

    for (const word of ["Remove", "Delete"]) {
      fireEvent.click(screen.getByRole("button", { name: word }));
      const dialog = await screen.findByRole("dialog", { name: "Remove this team?" });
      expect(send).not.toHaveBeenCalled();
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    }
  });

  it("names another noun on a remove or a delete with its label", () => {
    const action = { write: askingWrite(() => Promise.resolve(answer)), request };
    inApp(<ActionSlot actions={[actionOf.remove({ action, label: "Remove owner" }), actionOf.delete({ action, label: "Delete contest" })]} place="title" />);

    expect(screen.getByRole("button", { name: "Remove owner" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete contest" })).toBeInTheDocument();
  });

  it("says why an action cannot be pressed now and does nothing on a press, whichever builder made it", () => {
    const send = vi.fn(() => Promise.resolve(answer));
    const opens = vi.fn();
    const action = { write: askingWrite(send), request };
    inApp(
      <>
        <ActionSlot actions={actionOf.runs({ label: "Send reminder", action: { write: plainWrite(send), request }, refusal: refusalOf("EntryReminderBlock", "ENTRIES_CLOSED", { when: null }) })} place="title" />
        <ActionSlot actions={actionOf.goes({ label: "View contest", to: "/contest", refusal: refusalOf("ContestEntryRefusal", "CONTEST_FULL") })} place="title" />
        <ActionSlot actions={actionOf.opens({ label: "Scoring details", opens, refusal: refusalOf("PickPreviewRefusal", "FIELD_NOT_LOADED") })} place="title" />
        <ActionSlot actions={actionOf.remove({ action, refusal: refusalOf("SquadChangeRefusal", "SQUAD_INACTIVE") })} place="title" />
        <ActionSlot actions={actionOf.delete({ action, refusal: refusalOf("ContestEntryRefusal", "ENTRIES_CLOSED") })} place="title" />
      </>,
    );

    for (const [name, reason] of [["Send reminder", "Entries are closed, so there is nobody to remind."], ["View contest", "This contest is full."], ["Scoring details", "You can preview the picks once the field is in."], ["Remove", "This team is inactive, so it takes no changes until an owner joins it again."], ["Delete", "Entries are closed."]] as const) {
      const button = screen.getByRole("button", { name });
      expect(button).toHaveAttribute("aria-disabled", "true");
      expect(button).toHaveAccessibleDescription(reason);
      fireEvent.click(button);
    }
    expect(send).not.toHaveBeenCalled();
    expect(opens).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("an action the API decides carries its name for the browser spec", () => {
  const send = () => Promise.resolve(answer);
  const named = () => [
    actionOf.edit({ apiAction: "edit-picks", label: "Edit picks", to: "/picks" }),
    actionOf.create({ apiAction: "make-picks", label: "Create", to: "/new" }),
    actionOf.back({ apiAction: "week-picks", label: "Back", to: "/league" }),
    actionOf.goes({ apiAction: "manage", label: "Manage contest", to: "/manage" }),
    actionOf.opens({ apiAction: "change-event", label: "Change event", opens: () => undefined }),
    actionOf.runs({ action: { write: plainWrite(send), request }, apiAction: "add-entry", label: "Add entry" }),
    actionOf.remove({ action: { write: askingWrite(send), request }, apiAction: "withdraw" }),
    actionOf.delete({ action: { write: askingWrite(send), request }, apiAction: "open" }),
  ];
  const names = ["edit-picks", "make-picks", "week-picks", "manage", "change-event", "add-entry", "withdraw", "open"];
  const drawnNames = (elements: readonly HTMLElement[]) => elements.map((element) => element.getAttribute("data-action"));

  it("draws the name on the button, whichever builder made it", () => {
    inApp(named().map((action, index) => <ActionSlot actions={action} key={names[index]} place="header" />));

    expect(drawnNames(screen.getAllByRole("link"))).toEqual(names.slice(0, 4));
    expect(drawnNames(screen.getAllByRole("button"))).toEqual(names.slice(4));
  });

  it("draws the name on the button of an action that is refused now", () => {
    const refusal = refusalOf("ContestEntryRefusal", "CONTEST_FULL");
    const refused = [
      actionOf.goes({ apiAction: "manage", label: "Manage contest", refusal, to: "/manage" }),
      actionOf.opens({ apiAction: "change-event", label: "Change event", opens: () => undefined, refusal }),
      actionOf.runs({ action: { write: plainWrite(send), request }, apiAction: "add-entry", label: "Add entry", refusal }),
      actionOf.remove({ action: { write: askingWrite(send), request }, apiAction: "withdraw", refusal }),
    ];
    inApp(refused.map((action, index) => <ActionSlot actions={action} key={index} place="header" />));

    const buttons = screen.getAllByRole("button");
    for (const button of buttons) expect(button).toHaveAttribute("aria-disabled", "true");
    expect(drawnNames(buttons)).toEqual(["manage", "change-event", "add-entry", "withdraw"]);
  });

  it("draws the name on the action's row in the menu", async () => {
    inApp(<RowActionsMenu actions={named()} label="Actions" />);
    await userEvent.click(screen.getByRole("button", { name: "Actions" }));

    expect(drawnNames(screen.getAllByRole("menuitem"))).toEqual(names);
  });

  it("draws no name for an action given none, as a button or as a row in the menu", async () => {
    setDeviceWidth(DESKTOP);
    inApp(<ActionSlot actions={[actionOf.goes({ label: "View team", to: "/team" }), actionOf.edit({ to: "/edit" }), actionOf.back({ label: "Back", to: "/league" })]} place="header" />);
    await userEvent.click(screen.getByRole("button", { name: "More actions" }));

    const drawn = [screen.getByRole("link", { name: "View team", hidden: true }), ...screen.getAllByRole("menuitem")];
    expect(drawn).toHaveLength(3);
    expect(drawnNames(drawn)).toEqual([null, null, null]);
  });
});

describe("the slot decides the order and the fold", () => {
  const three = (send = vi.fn(() => Promise.resolve(answer))): ActionData[] => [
    actionOf.goes({ label: "View team", to: "/team" }),
    actionOf.edit({ to: "/edit" }),
    actionOf.remove({ action: { write: askingWrite(send), request }, testId: "remove" }),
  ];

  it("draws two actions as buttons with the main one, listed first, last", () => {
    setDeviceWidth(DESKTOP);
    inApp(<ActionSlot actions={[actionOf.goes({ label: "View team", to: "/team" }), actionOf.edit({ to: "/edit" })]} place="header" />);

    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual(["Edit", "View team"]);
    expect(screen.queryByRole("button", { name: "More actions" })).not.toBeInTheDocument();
  });

  it.each(["header", "hero", "state"] as const)("draws a live main action in the main look, and a refused one in the plain look, in a %s", (place) => {
    const remind = { label: "Send reminder", action: { write: plainWrite(() => Promise.resolve(answer)), request } };
    inApp(
      <>
        <ActionSlot actions={actionOf.runs({ ...remind, testId: "live" })} place={place} />
        <ActionSlot actions={actionOf.runs({ ...remind, testId: "held", refusal: refusalOf("ContestEntryRefusal", "ENTRIES_CLOSED") })} place={place} />
      </>,
    );

    expect(screen.getByTestId("live")).toHaveAttribute("data-variant", "primary");
    expect(screen.getByTestId("held")).toHaveAttribute("data-variant", "secondary");
  });

  it("keeps the main action as a button and folds the rest into the menu when there are more than two", async () => {
    setDeviceWidth(DESKTOP);
    inApp(<ActionSlot actions={three()} place="header" />);

    expect(screen.getByRole("link", { name: "View team" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Edit" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "More actions" }));
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Edit", "Remove"]);
  });

  it("folds a row's second action into the menu on a phone, and draws both as buttons on a wider screen", async () => {
    const row = () => <SectionRows><SectionRow actions={[actionOf.goes({ label: "View team", to: "/team" }), actionOf.edit({ to: "/edit" })]} name="Big Dawgs" /></SectionRows>;
    const view = inApp(row());
    expect(screen.getByRole("link", { name: "View team" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Edit" })).not.toBeInTheDocument();
    // The "⋯" names the row it belongs to, so a list of them can be told apart by ear.
    await userEvent.click(screen.getByRole("button", { name: "More actions for Big Dawgs" }));
    expect(screen.getByRole("menuitem", { name: "Edit" })).toHaveAttribute("href", "/edit");
    view.unmount();

    setDeviceWidth(DESKTOP);
    inApp(row());
    expect(screen.getByRole("link", { name: "Edit" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /More actions/ })).not.toBeInTheDocument();
  });

  it("a folded remove still asks, and shows its refusal inside the question, as its button would", async () => {
    const send = vi.fn(() => Promise.reject(refusedByTheApi()));
    inApp(<ActionSlot actions={three(send)} place="header" />);

    await userEvent.click(screen.getByRole("button", { name: "More actions" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
    const dialog = await screen.findByRole("dialog", { name: "Remove this team?" });
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove team" }));

    expect(await screen.findByTestId("remove-dialog-error")).toHaveTextContent("That did not go through.");
    expect(getShownToasts()).toEqual([]);
  });

  it("a folded write that asks nothing runs from the menu and reports its refusal in the app-level message", async () => {
    const send = vi.fn(() => Promise.reject(refusedByTheApi()));
    inApp(<ActionSlot actions={[actionOf.goes({ label: "View team", to: "/team" }), actionOf.edit({ to: "/edit" }), actionOf.runs({ label: "Send reminder", action: { write: plainWrite(send), request } })]} place="header" />);

    await userEvent.click(screen.getByRole("button", { name: "More actions" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Send reminder" }));

    await waitFor(() => expect(getShownToasts().map((toast) => toast.title)).toEqual(["That did not go through."]));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("a folded action that cannot be chosen stays in the menu with its reason, and a press sends nothing", async () => {
    const send = vi.fn(() => Promise.resolve(answer));
    inApp(<ActionSlot actions={[actionOf.goes({ label: "View team", to: "/team" }), actionOf.goes({ label: "View picks", to: "/picks", refusal: refusalOf("SlotPicksRefusal", "NOT_OWN_ENTRY") }), actionOf.remove({ action: { write: askingWrite(send), request }, refusal: refusalOf("SquadChangeRefusal", "SQUAD_INACTIVE") })]} place="header" />);

    await userEvent.click(screen.getByRole("button", { name: "More actions" }));
    const remove = screen.getByRole("menuitem", { name: /Remove/ });
    expect(remove).toHaveAttribute("aria-disabled", "true");
    expect(remove).toHaveTextContent("This team is inactive, so it takes no changes until an owner joins it again.");
    const picks = screen.getByRole("menuitem", { name: /View picks/ });
    expect(picks).toHaveAttribute("aria-disabled", "true");
    expect(picks).not.toHaveAttribute("href");
    expect(picks).toHaveTextContent("This entry’s picks stay hidden until the event starts.");
    await userEvent.click(remove);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(send).not.toHaveBeenCalled();
  });
});

describe("a row menu whose actions change while its save is on its way", () => {
  /** A menu whose first row is a write until `after` replaces it, as a save's re-read does. */
  function changingMenu(after: (send: () => Promise<Answer>) => ActionData) {
    let lands: (value: Answer) => void = () => undefined;
    const send = vi.fn(() => new Promise<Answer>((resolve) => { lands = resolve; }));
    const write = plainWrite(send);
    const menu = (first: ActionData) => (
      <SectionRows><SectionRow actions={[actionOf.goes({ label: "View", to: "/view" }), first, actionOf.goes({ label: "History", to: "/history" })]} name="Big Dawgs" /></SectionRows>
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const wrap = (children: ReactNode) => <MemoryRouter><QueryClientProvider client={client}>{children}<Toaster /></QueryClientProvider></MemoryRouter>;
    const view = render(wrap(menu(actionOf.runs({ label: "Open to league", action: { write, request } }))));
    return { redraw: () => view.rerender(wrap(menu(after(send)))), land: () => lands(answer) };
  }

  it.each([
    ["is replaced by another kind of row", () => actionOf.goes({ label: "View contest", to: "/contest" })],
    ["becomes refused", (send: () => Promise<Answer>) => actionOf.runs({ label: "Open to league", action: { write: plainWrite(send), request }, refusal: refusalOf("PicksSubmitRefusal", "ALREADY_SUBMITTED") })],
  ])("leaves the other rows on once the save has landed, when the row that ran it %s", async (_name, after) => {
    const { land, redraw } = changingMenu(after);
    await userEvent.click(screen.getByRole("button", { name: "More actions for Big Dawgs" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Open to league" }));
    await waitFor(() => expect(screen.getByRole("menuitem", { name: "History" })).toHaveAttribute("aria-disabled", "true"));

    // The re-read answers while the save is still on its way, and the row that ran it is gone.
    redraw();
    land();
    await waitFor(() => expect(getShownToasts().map((toast) => toast.title)).toEqual(["Reminder sent"]));

    await userEvent.click(screen.getByRole("button", { name: "More actions for Big Dawgs" }));
    expect(screen.getByRole("menuitem", { name: "History" })).not.toHaveAttribute("aria-disabled");
  });
});

describe("a section row's aside given an action", () => {
  it("draws the action beside the row's link, never inside it, and the rest of the row still opens the row's page", () => {
    setDeviceWidth(DESKTOP);
    const opens = vi.fn();
    inApp(<SectionRows><SectionRow aside={actionOf.opens({ label: "Scoring details", opens })} name="Big Dawgs" testId="row" to="/team" /></SectionRows>);

    const button = screen.getByRole("button", { name: "Scoring details" });
    const link = screen.getByRole("link", { name: "Big Dawgs" });
    expect(link).toHaveAttribute("href", "/team");
    expect(link).not.toContainElement(button);
    fireEvent.click(button);
    expect(opens).toHaveBeenCalledTimes(1);
  });

  it("is refused by type on a row that leads with a checkbox, since the whole row is that checkbox's label", () => {
    const row = (
      // @ts-expect-error an action as data cannot be the aside of a row with a control
      <SectionRow aside={actionOf.opens({ label: "Scoring details", opens: vi.fn() })} control={<input aria-label="Pick Big Dawgs" type="checkbox" />} name="Big Dawgs" />
    );
    expect(row).toBeDefined();
  });
});

describe("the order keeps a destructive action from being the main one", () => {
  it("draws a remove listed first before the others, so the plain action stays last, where the main one sits", () => {
    setDeviceWidth(DESKTOP);
    const action = { write: askingWrite(() => Promise.resolve(answer)), request };
    inApp(<div data-testid="slot"><ActionSlot actions={[actionOf.remove({ action }), actionOf.edit({ opens: vi.fn() })]} place="header" /></div>);

    expect(within(screen.getByTestId("slot")).getAllByRole("button").map((button) => button.textContent)).toEqual(["Remove", "Edit"]);
  });

  it("folds a remove into the menu and keeps a plain action as the button when there are more than two", async () => {
    const action = { write: askingWrite(() => Promise.resolve(answer)), request };
    inApp(<ActionSlot actions={[actionOf.remove({ action }), actionOf.edit({ opens: vi.fn() }), actionOf.goes({ label: "View", to: "/view" })]} place="header" />);

    expect(screen.getByRole("button", { name: "Edit" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "More actions" }));
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["View", "Remove"]);
  });
});

describe("a piece's slot takes the data form or the page's own node", () => {
  it("draws actions given as data in a section's title line, a page header, a notice, an empty state and a status page", () => {
    setDeviceWidth(DESKTOP);
    const goes = (label: string) => actionOf.goes({ label, to: `/${label}` });
    inApp(
      <>
        <PageHeader actions={[goes("header")]} title="Masters Pool" />
        <SectionCard title="Teams" trailing={[goes("title")]}><p>Body</p></SectionCard>
        <Notice action={goes("notice")}>Picks close soon.</Notice>
        <EmptyState action={goes("empty")} body="Nothing yet." />
        <StatusPage action={goes("status")} body="It is gone." kind="notFound" title="Not found" />
      </>,
    );

    for (const label of ["header", "title", "notice", "empty", "status"]) {
      expect(screen.getByRole("link", { name: label })).toHaveAttribute("href", `/${label}`);
    }
  });

  it("draws a node the page drew as before, and nothing for an empty list of actions", () => {
    inApp(
      <SectionRows>
        <SectionRow actions={<Button onClick={() => undefined}>Old form</Button>} name="Big Dawgs" testId="old" />
        <SectionRow actions={[]} name="Fairway Frank" testId="none" />
      </SectionRows>,
    );

    expect(screen.getByRole("button", { name: "Old form" })).toBeInTheDocument();
    expect(screen.queryByTestId("none-actions")).not.toBeInTheDocument();
  });
});
