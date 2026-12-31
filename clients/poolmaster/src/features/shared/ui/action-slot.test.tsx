import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiWrite } from "@/lib/api-writes";
import { ApiError } from "@/lib/errors";
import { dismissAllToasts, getShownToasts } from "@/lib/toast-store";
import { setDeviceWidth } from "@/test/device-color-scheme";
import type { ActionData } from "./action-data";
import { actionOf } from "./action-of";
import { ActionSlot } from "./action-slot";
import { Button } from "./action-button";
import { Notice } from "./notice";
import { PageHeader } from "./page-header";
import { SectionCard, SectionRow, SectionRows } from "./section-card";
import { EmptyState } from "./state";
import { StatusPage } from "./status-page";
import { Toaster } from "./toaster";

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
        <ActionSlot actions={actionOf.runs({ label: "Send reminder", action: { write: plainWrite(send), request }, unavailable: "Everyone has submitted." })} place="title" />
        <ActionSlot actions={actionOf.goes({ label: "View contest", to: "/contest", unavailable: "The contest is not open yet." })} place="title" />
        <ActionSlot actions={actionOf.opens({ label: "Scoring details", opens, unavailable: "Scoring is not set." })} place="title" />
        <ActionSlot actions={actionOf.remove({ action, unavailable: "A league keeps one team." })} place="title" />
        <ActionSlot actions={actionOf.delete({ action, unavailable: "The contest has started." })} place="title" />
      </>,
    );

    for (const [name, reason] of [["Send reminder", "Everyone has submitted."], ["View contest", "The contest is not open yet."], ["Scoring details", "Scoring is not set."], ["Remove", "A league keeps one team."], ["Delete", "The contest has started."]] as const) {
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
    const send = vi.fn(() => Promise.reject(new ApiError({}, 409)));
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
    const send = vi.fn(() => Promise.reject(new ApiError({}, 409)));
    inApp(<ActionSlot actions={[actionOf.goes({ label: "View team", to: "/team" }), actionOf.edit({ to: "/edit" }), actionOf.runs({ label: "Send reminder", action: { write: plainWrite(send), request } })]} place="header" />);

    await userEvent.click(screen.getByRole("button", { name: "More actions" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Send reminder" }));

    await waitFor(() => expect(getShownToasts().map((toast) => toast.title)).toEqual(["That did not go through."]));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("a folded action that cannot be chosen stays in the menu with its reason, and a press sends nothing", async () => {
    const send = vi.fn(() => Promise.resolve(answer));
    inApp(<ActionSlot actions={[actionOf.goes({ label: "View team", to: "/team" }), actionOf.goes({ label: "View picks", to: "/picks", unavailable: "Picks are hidden until the lock." }), actionOf.remove({ action: { write: askingWrite(send), request }, unavailable: "A league keeps at least one team." })]} place="header" />);

    await userEvent.click(screen.getByRole("button", { name: "More actions" }));
    const remove = screen.getByRole("menuitem", { name: /Remove/ });
    expect(remove).toHaveAttribute("aria-disabled", "true");
    expect(remove).toHaveTextContent("A league keeps at least one team.");
    const picks = screen.getByRole("menuitem", { name: /View picks/ });
    expect(picks).toHaveAttribute("aria-disabled", "true");
    expect(picks).not.toHaveAttribute("href");
    expect(picks).toHaveTextContent("Picks are hidden until the lock.");
    await userEvent.click(remove);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(send).not.toHaveBeenCalled();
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
