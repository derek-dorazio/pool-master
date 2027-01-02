import { displayString } from "@poolmaster/contract/display-strings";
import { QueryClient, QueryClientProvider, queryOptions } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { apiWrite } from "@/lib/api-writes";
import { dismissAllToasts, getShownToasts } from "@/lib/toast-store";
import { DataMemoryRouter } from "@/test/data-memory-router";
import { FormDialog } from "./form-dialog";
import { Page } from "./page";
import { Toaster } from "./toaster";
import { refusedByTheApi } from "@/test/refused-by-the-api";
import { refusalOf } from "./refusal";

/** Stands in for a generated request schema: the limits are the API's, read by the form. */
const zUpdateTeamRequest = z.object({
  name: z.string().min(1).max(12),
  motto: z.string().max(20).optional(),
  iconKey: z.enum(["STAR", "FLAG"]),
});
type Request = { path: { id: string }; body: z.output<typeof zUpdateTeamRequest> };
type Answer = { team: { id: string } };

const mutationOf = (send: (request: Request) => Promise<Answer>) => () => ({ mutationFn: send });
const log = { feature: "form-dialog-test", action: "team.save" };
const ICONS = [{ key: "STAR", label: "Star" }, { key: "FLAG", label: "Flag" }] as const;

function heldSend() {
  let settle: (value: Answer) => void = () => undefined;
  const send = vi.fn((_request: Request) => new Promise<Answer>((resolve) => { settle = resolve; }));
  return { send, land: () => settle({ team: { id: "team-1" } }) };
}

function inApp(children: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}>{children}<Toaster /></QueryClientProvider>);
}

function EditTeam({ send, then }: { send: (request: Request) => Promise<Answer>; then?: (answer: Answer) => void }) {
  const [open, setOpen] = useState(true);
  const [write] = useState(() => apiWrite(mutationOf(send), {
    invalidates: () => [],
    saved: () => ({ title: "Team saved", tone: "success" }),
    refused: { fallback: "That name is taken." },
    log,
  }));
  return (
    <>
      <button onClick={() => setOpen(true)} type="button">Edit team</button>
      <FormDialog
        fields={(field) => [
          field.text("name", { label: "Team name" }),
          field.longText("motto", { label: "Motto" }),
          field.icon("iconKey", { label: "Team icon", options: ICONS, drawIcon: (key) => <span>{key}</span> }),
        ]}
        onClose={() => setOpen(false)}
        open={open}
        request={(values) => ({ path: { id: "team-1" }, body: values })}
        schema={zUpdateTeamRequest}
        testId="edit-team"
        then={then}
        title="Edit team"
        values={{ name: "Big Dawgs", motto: "", iconKey: "STAR" }}
        write={write}
      />
    </>
  );
}

/** A request with a value the form draws no field for, and a text the API clears only on null. */
const zUpdateVenueRequest = z.object({
  venue: z.string().max(20).nullish(),
  note: z.string().max(20).nullable(),
  code: z.string().max(3),
});
type VenueRequest = { path: { id: string }; body: z.output<typeof zUpdateVenueRequest> };

function EditVenue({ code = "ABC", refusal, send, submits }: { code?: string; submits?: string; refusal?: ReturnType<typeof refusalOf>; send: (request: VenueRequest) => Promise<Answer> }) {
  const [write] = useState(() => apiWrite(() => ({ mutationFn: send }), { invalidates: () => [], refused: { fallback: "We could not save that." }, log }));
  return (
    <FormDialog
      fields={(field) => [field.text("venue", { label: "Venue" }), field.text("note", { label: "Note" })]}
      onClose={() => undefined}
      open
      refusal={refusal}
      submits={submits}
      request={(values) => ({ path: { id: "event-1" }, body: values })}
      schema={zUpdateVenueRequest}
      testId="edit-venue"
      title="Edit venue"
      values={{ venue: "Rose Bowl", note: "Sold out", code }}
      write={write}
    />
  );
}

const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const pressSave = () => fireEvent.click(screen.getByRole("button", { name: "Save" }));
const isClosed = () => waitFor(() => expect(screen.queryByTestId("edit-team-dialog")).not.toBeInTheDocument());

afterEach(() => dismissAllToasts());

describe("FormDialog runs the one form in a dialog", () => {
  it("sends the checked values as the request, confirms with the write's own words and closes", async () => {
    const send = vi.fn((_request: Request) => Promise.resolve({ team: { id: "team-1" } }));
    const then = vi.fn();
    inApp(<EditTeam send={send} then={then} />);

    type("Team name", "  Bigger Dawgs ");
    type(/Motto/, "Woof");
    fireEvent.click(screen.getByRole("button", { name: /Flag/ }));
    pressSave();

    await isClosed();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0]).toEqual({ path: { id: "team-1" }, body: { name: "Bigger Dawgs", motto: "Woof", iconKey: "FLAG" } });
    expect(then).toHaveBeenCalledWith({ team: { id: "team-1" } });
    expect(getShownToasts().map((toast) => toast.title)).toEqual(["Team saved"]);
  });

  it("sends an optional text left empty as absent, and marks it optional beside its label", async () => {
    const send = vi.fn((_request: Request) => Promise.resolve({ team: { id: "team-1" } }));
    inApp(<EditTeam send={send} />);

    expect(screen.getByText("(optional)")).toBeInTheDocument();
    type("Team name", "Dawgs");
    type(/Motto/, "   ");
    pressSave();

    await isClosed();
    expect(send.mock.calls[0]?.[0].body).toEqual({ name: "Dawgs", iconKey: "STAR" });
  });

  it("keeps Save off until something has changed, for the button and for Enter, and turns it on with the first change", async () => {
    const send = vi.fn((_request: Request) => Promise.resolve({ team: { id: "team-1" } }));
    inApp(<EditTeam send={send} />);

    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();
    expect(save).toHaveAccessibleDescription("Nothing has changed yet.");
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
    fireEvent.submit(screen.getByLabelText("Team name"));
    expect(screen.getByTestId("edit-team-dialog")).toBeInTheDocument();

    type("Team name", "Big Dawgz");
    await waitFor(() => expect(save).toBeEnabled());
    expect(save).not.toHaveAccessibleDescription();
    expect(send).not.toHaveBeenCalled();
  });

  it("turns Save on for a change that is wrong, and says what is wrong on the press", async () => {
    const send = vi.fn((_request: Request) => Promise.resolve({ team: { id: "team-1" } }));
    inApp(<EditTeam send={send} />);

    type("Team name", "");
    const save = screen.getByRole("button", { name: "Save" });
    await waitFor(() => expect(save).toBeEnabled());
    pressSave();

    expect(await screen.findByText("Team name is required.")).toBeInTheDocument();
  });

  it("says a required field is required in the field's own name, moves the keyboard to it and sends nothing", async () => {
    const send = vi.fn((_request: Request) => Promise.resolve({ team: { id: "team-1" } }));
    inApp(<EditTeam send={send} />);

    type("Team name", "   ");
    pressSave();

    expect(await screen.findByText("Team name is required.")).toBeInTheDocument();
    const name = screen.getByLabelText("Team name");
    expect(name).toHaveAttribute("aria-invalid", "true");
    await waitFor(() => expect(name).toHaveFocus());
    expect(send).not.toHaveBeenCalled();
  });

  it("reads a length limit from the schema, says it in words, and checks the marked field again as it is typed", async () => {
    const send = vi.fn((_request: Request) => Promise.resolve({ team: { id: "team-1" } }));
    inApp(<EditTeam send={send} />);

    type("Team name", "A name far too long");
    pressSave();
    expect(await screen.findByText("Team name must be 12 characters or fewer.")).toBeInTheDocument();

    type("Team name", "Short");
    await waitFor(() => expect(screen.queryByText("Team name must be 12 characters or fewer.")).not.toBeInTheDocument());
    expect(send).not.toHaveBeenCalled();
  });

  it("holds every field, Cancel and the X while it saves, still sends every value, and sends once for two presses", async () => {
    const { send, land } = heldSend();
    inApp(<EditTeam send={send} />);

    type("Team name", "Dawgs");
    pressSave();
    const save = screen.getByTestId("edit-team-save");
    await waitFor(() => expect(save).toHaveAttribute("aria-busy", "true"));
    pressSave();
    fireEvent.submit(screen.getByLabelText("Team name"));

    expect(screen.getByLabelText("Team name")).toBeDisabled();
    expect(screen.getByLabelText(/Motto/)).toBeDisabled();
    expect(screen.getByRole("button", { name: /Flag/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Close modal" })).toBeDisabled();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0].body).toEqual({ name: "Dawgs", iconKey: "STAR" });

    land();
    await isClosed();
  });

  it("sends once when Save is pressed twice in the same instant, before anything has drawn again", async () => {
    const { send, land } = heldSend();
    inApp(<EditTeam send={send} />);

    type("Team name", "Dawgs");
    pressSave();
    pressSave();
    fireEvent.submit(screen.getByLabelText("Team name"));
    await waitFor(() => expect(send).toHaveBeenCalled());
    land();
    await isClosed();

    expect(send).toHaveBeenCalledTimes(1);
  });

  it("sends a cleared optional text as null where the schema takes null, and marks a null-only text optional", async () => {
    const send = vi.fn((_request: VenueRequest) => Promise.resolve({ team: { id: "team-1" } }));
    inApp(<EditVenue send={send} />);

    expect(screen.getByLabelText(/Note \(optional\)/)).toBeInTheDocument();
    type(/Venue/, "  ");
    type(/Note/, "");
    pressSave();

    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]?.[0].body).toEqual({ venue: null, note: null, code: "ABC" });
  });

  it("says at the top of the form that it could not be checked when a value with no field fails, and sends nothing", async () => {
    const send = vi.fn((_request: VenueRequest) => Promise.resolve({ team: { id: "team-1" } }));
    inApp(<EditVenue code="TOO-LONG" send={send} />);

    type(/Venue/, "Cotton Bowl");
    pressSave();

    const message = screen.getByTestId("edit-venue-message");
    await waitFor(() => expect(message).toHaveTextContent("We could not check this form. Reload the page and try again."));
    expect(message).toHaveFocus();
    expect(send).not.toHaveBeenCalled();
  });

  it("stays open when refused, keeps what was typed, and says why at the top of the form with the keyboard on it", async () => {
    const send = vi.fn((_request: Request) => Promise.reject(refusedByTheApi()));
    inApp(<EditTeam send={send} />);

    type("Team name", "Taken");
    pressSave();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("That name is taken.");
    const message = screen.getByTestId("edit-team-message");
    expect(message).toContainElement(alert);
    // At the top: before the first field.
    expect(message.compareDocumentPosition(screen.getByLabelText("Team name")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await waitFor(() => expect(message).toHaveFocus());
    expect(screen.getByLabelText("Team name")).toHaveValue("Taken");
    expect(screen.getByLabelText("Team name")).toBeEnabled();
    expect(getShownToasts()).toEqual([]);
  });

  it("clears the refusal as soon as a field is typed in or an icon is chosen", async () => {
    const send = vi.fn((_request: Request) => Promise.reject(refusedByTheApi()));
    inApp(<EditTeam send={send} />);

    type("Team name", "Taken");
    pressSave();
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    type("Team name", "Free");
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());

    pressSave();
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Flag/ }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("saves on Enter in a field, as the button does", async () => {
    const send = vi.fn((_request: Request) => Promise.resolve({ team: { id: "team-1" } }));
    inApp(<EditTeam send={send} />);

    type("Team name", "Dawgs");
    fireEvent.submit(screen.getByLabelText("Team name"));

    await isClosed();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("asks before discarding changes on Cancel, the X and Escape; Keep editing keeps them and Discard leaves", async () => {
    const send = vi.fn((_request: Request) => Promise.resolve({ team: { id: "team-1" } }));
    inApp(<EditTeam send={send} />);
    type("Team name", "Unsaved");

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(await screen.findByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(screen.queryByTestId("edit-team-discard")).not.toBeInTheDocument());
    expect(screen.getByLabelText("Team name")).toHaveValue("Unsaved");

    fireEvent.click(screen.getByRole("button", { name: "Close modal" }));
    fireEvent.click(await screen.findByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(screen.queryByTestId("edit-team-discard")).not.toBeInTheDocument());

    fireEvent.keyDown(screen.getByTestId("edit-team-dialog"), { key: "Escape" });
    fireEvent.click(await screen.findByRole("button", { name: "Discard" }));
    await isClosed();
    expect(send).not.toHaveBeenCalled();
  });

  it("leaves at once on Cancel when nothing was changed, and opens again from the values as they are", async () => {
    const send = vi.fn((_request: Request) => Promise.resolve({ team: { id: "team-1" } }));
    inApp(<EditTeam send={send} />);

    type("Team name", "Unsaved");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(await screen.findByRole("button", { name: "Discard" }));
    await isClosed();

    fireEvent.click(screen.getByRole("button", { name: "Edit team" }));
    expect(await screen.findByLabelText("Team name")).toHaveValue("Big Dawgs");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await isClosed();
    expect(screen.queryByTestId("edit-team-discard")).not.toBeInTheDocument();
  });

  it("asks the browser to confirm closing the tab only while something is changed", () => {
    const send = vi.fn((_request: Request) => Promise.resolve({ team: { id: "team-1" } }));
    inApp(<EditTeam send={send} />);
    const closing = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };

    expect(closing()).toBe(false);
    type("Team name", "Unsaved");
    expect(closing()).toBe(true);
  });
});

describe("FormDialog the API refuses", () => {
  it("says the API's reason above its fields, holds the fields and the button, and sends nothing on Enter or a press", async () => {
    const send = vi.fn((_request: VenueRequest) => Promise.resolve<Answer>({ team: { id: "team-1" } }));
    inApp(<EditVenue refusal={refusalOf("LeagueChangeRefusal", "LEAGUE_INACTIVE")} send={send} />);

    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toHaveAttribute("aria-disabled", "true");
    expect(save).toHaveAccessibleDescription(/^This league is inactive/);
    expect(screen.getByLabelText(/^Venue/)).toBeDisabled();
    fireEvent.click(save);
    fireEvent.submit(screen.getByLabelText(/^Venue/));
    // A send leaves a moment after the press, so give one the time to.
    await act(() => new Promise((resolve) => { setTimeout(resolve, 20); }));
    expect(send).not.toHaveBeenCalled();
  });

  it("keeps the fields of a form that submits live, and still sends nothing on Enter in one", async () => {
    const send = vi.fn((_request: VenueRequest) => Promise.resolve<Answer>({ team: { id: "team-1" } }));
    inApp(<EditVenue refusal={refusalOf("PicksSubmitRefusal", "PICKS_INCOMPLETE")} send={send} submits="Submit" />);

    expect(screen.getByRole("button", { name: "Submit" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByLabelText(/^Venue/)).toBeEnabled();
    fireEvent.submit(screen.getByLabelText(/^Venue/));
    // A send leaves a moment after the press, so give one the time to.
    await act(() => new Promise((resolve) => { setTimeout(resolve, 20); }));
    expect(send).not.toHaveBeenCalled();
  });

  it("holds nothing when the API refuses nothing", () => {
    inApp(<EditVenue refusal={refusalOf("LeagueChangeRefusal", null)} send={vi.fn()} />);

    expect(screen.getByLabelText(/^Venue/)).toBeEnabled();
    expect(screen.queryByText(/^This league is inactive/)).not.toBeInTheDocument();
  });
});

type Starts = { starts: { id: string; label: string; gameId: string; isCurrent: boolean }[] };
const STARTS: Starts = {
  starts: [
    { id: "week-1", label: "Week 1", gameId: "game-1", isCurrent: false },
    { id: "week-2", label: "Week 2", gameId: "game-2", isCurrent: true },
  ],
};
const currentWeek = (id: string): Starts => ({ starts: STARTS.starts.map((start) => ({ ...start, isCurrent: start.id === id })) });
const zMoveRequest = z.object({ startId: z.string().min(1) });
type MoveRequest = { path: { id: string }; body: { startId: string; gameId?: string } };

describe("FormDialog that reads what it offers when it opens", () => {
  /** A dialog behind a button, over a read the test answers, in an app the test can read again. */
  function renderMove({ asks, isHeld = false, read, send = vi.fn((_request: MoveRequest) => Promise.resolve({ team: { id: "team-1" } })) }: { asks?: { title: (request: MoveRequest) => string; confirmLabel: string }; isHeld?: boolean; read: () => Promise<Starts>; send?: (request: MoveRequest) => Promise<Answer> }) {
    const options = queryOptions({ queryKey: ["starts"], queryFn: read, retry: false });
    const plain = { invalidates: () => [], log };
    const write = asks ? apiWrite(() => ({ mutationFn: send }), { ...plain, asks }) : apiWrite(() => ({ mutationFn: send }), plain);
    const client = new QueryClient();
    function Move() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button onClick={() => setOpen(true)} type="button">Change event</button>
          <FormDialog
            fields={(field, { starts }) => [field.select("startId", { label: "Starts with", options: starts.map(({ id, label }) => ({ value: id, label })) })]}
            failed="We couldn't load the weeks."
            loading="Loading the weeks..."
            onClose={() => setOpen(false)}
            open={open}
            reads={options}
            refusal={isHeld ? refusalOf("SquadChangeRefusal", "SQUAD_INACTIVE") : null}
            request={({ startId }, { starts }) => ({ path: { id: "contest-1" }, body: { startId, gameId: starts.find(({ id }) => id === startId)?.gameId } })}
            schema={zMoveRequest}
            testId="move"
            title="Change event"
            values={({ starts }) => ({ startId: starts.find(({ isCurrent }) => isCurrent)?.id ?? "" })}
            write={write}
          />
        </>
      );
    }
    render(<QueryClientProvider client={client}><Move /><Toaster /></QueryClientProvider>);
    return { client, send };
  }
  const openIt = () => {
    const button = screen.getByRole("button", { name: "Change event" });
    button.focus();
    fireEvent.click(button);
  };
  const theSelect = () => screen.findByLabelText<HTMLSelectElement>("Starts with");

  it("reads nothing until it opens, then starts from the answer with the keyboard on the first field and Save off, and hands the request the answer", async () => {
    const read = vi.fn(() => Promise.resolve(STARTS));
    const { send } = renderMove({ read });
    expect(read).not.toHaveBeenCalled();

    openIt();
    const select = await theSelect();

    expect(read).toHaveBeenCalledTimes(1);
    expect(select).toHaveValue("week-2");
    expect(select).toHaveFocus();
    expect(screen.getByTestId("move-save")).toBeDisabled();

    fireEvent.change(select, { target: { value: "week-1" } });
    pressSave();
    await waitFor(() => expect(screen.queryByTestId("move-dialog")).not.toBeInTheDocument());
    expect(send).toHaveBeenCalledWith({ path: { id: "contest-1" }, body: { startId: "week-1", gameId: "game-1" } }, expect.anything());
    await waitFor(() => expect(screen.getByRole("button", { name: "Change event" })).toHaveFocus());
  });

  it("stands open with its title and the loading line while it waits, its Save off and described by that line, and leaves without a question", async () => {
    renderMove({ read: () => new Promise(() => undefined) });
    openIt();

    expect(screen.getByRole("dialog", { name: "Change event" })).toBeInTheDocument();
    expect(screen.getByTestId("move-loading")).toHaveTextContent("Loading the weeks...");
    expect(screen.getByTestId("move-save")).toBeDisabled();
    expect(screen.getByTestId("move-save")).toHaveAccessibleDescription("Loading the weeks...");

    for (const leave of [
      () => fireEvent.click(screen.getByRole("button", { name: "Cancel" })),
      () => fireEvent.click(screen.getByRole("button", { name: displayString("page.shared.modalClose") })),
      () => fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" }),
    ]) {
      leave();
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      openIt();
    }
  });

  it("says a failed read in the fields' place with Try again, and shows the form, with the keyboard in it, when the second read answers", async () => {
    const read = vi.fn<() => Promise<Starts>>().mockRejectedValueOnce(new Error("Failed to fetch")).mockResolvedValue(STARTS);
    renderMove({ read });
    openIt();

    expect(await screen.findByTestId("move-error")).toHaveTextContent("We couldn't load the weeks.");
    expect(screen.getByTestId("move-save")).toBeDisabled();
    const tryAgain = screen.getByRole("button", { name: "Try again" });
    tryAgain.focus();
    fireEvent.click(tryAgain);

    expect(await theSelect()).toHaveFocus();
    expect(screen.queryByTestId("move-error")).not.toBeInTheDocument();
  });

  it("keeps what was chosen when the same read answers again or is refused while the dialog is open", async () => {
    const read = vi.fn<() => Promise<Starts>>().mockResolvedValueOnce(STARTS).mockResolvedValueOnce(currentWeek("week-1")).mockRejectedValue(refusedByTheApi());
    const { client } = renderMove({ read });
    openIt();
    fireEvent.change(await theSelect(), { target: { value: "week-1" } });

    for (let time = 0; time < 2; time += 1) await act(() => client.refetchQueries({ queryKey: ["starts"], type: "all" }));

    expect(read).toHaveBeenCalledTimes(3);
    expect(await theSelect()).toHaveValue("week-1");
    expect(screen.getByTestId("move-save")).toBeEnabled();
  });

  it("opens the second time from the latest answer, never from the one it read before", async () => {
    let answerSecond: (starts: Starts) => void = () => undefined;
    const read = vi.fn<() => Promise<Starts>>()
      .mockResolvedValueOnce(STARTS)
      .mockImplementationOnce(() => new Promise((resolve) => { answerSecond = resolve; }));
    renderMove({ read });
    openIt();
    expect(await theSelect()).toHaveValue("week-2");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    openIt();
    expect(screen.getByTestId("move-loading")).toBeInTheDocument();
    act(() => answerSecond(currentWeek("week-1")));

    expect(await theSelect()).toHaveValue("week-1");
  });

  it("says the second opening's read failed, offering none of the choices it read before", async () => {
    const read = vi.fn<() => Promise<Starts>>().mockResolvedValueOnce(STARTS).mockRejectedValueOnce(new Error("offline"));
    renderMove({ read });
    openIt();
    await screen.findByRole("combobox");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    openIt();

    expect(await screen.findByText("We couldn't load the weeks.")).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  });

  it("asks before discarding a change on Escape, as a dialog without a read does", async () => {
    renderMove({ read: () => Promise.resolve(STARTS) });
    openIt();
    fireEvent.change(await theSelect(), { target: { value: "week-1" } });
    fireEvent.keyDown(screen.getByTestId("move-dialog"), { key: "Escape" });

    expect(await screen.findByText("Discard your changes?")).toBeInTheDocument();
    expect(screen.getByTestId("move-dialog")).toBeInTheDocument();
  });

  it("keeps the keyboard in the dialog when the API's refusal holds the fields that arrived", async () => {
    renderMove({ isHeld: true, read: () => Promise.resolve(STARTS) });
    openIt();

    expect(await theSelect()).toBeDisabled();
    expect(screen.getByTestId("move-dialog")).toContainElement(screen.getByTestId("move-message"));
    expect(screen.getByTestId("move-message")).toHaveFocus();
  });

  it("asks a write's question about the value chosen from the read, and sends it only once confirmed", async () => {
    const { send } = renderMove({
      asks: { title: ({ body }) => `Start with ${body.startId}?`, confirmLabel: "Yes, move it" },
      read: () => Promise.resolve(STARTS),
    });
    openIt();
    const box = await screen.findByRole("combobox");
    const other = STARTS.starts.find(({ isCurrent }) => !isCurrent)?.id ?? "";
    fireEvent.change(box, { target: { value: other } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByText(`Start with ${other}?`)).toBeInTheDocument();
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Yes, move it" }));

    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("takes functions of the data only together with `reads`", () => {
    const write = apiWrite(() => ({ mutationFn: () => Promise.resolve({ team: { id: "team-1" } }) }), { invalidates: () => [], log });
    const rest = { onClose: () => undefined, open: false, request: () => ({ path: { id: "a" } }), schema: zMoveRequest, testId: "move", title: "Move", write };
    inApp(
      <>
        {/* @ts-expect-error -- values from data, with no read to give it */}
        <FormDialog {...rest} fields={(field) => [field.text("startId", { label: "Week" })]} values={() => ({ startId: "" })} />
        {/* @ts-expect-error -- a read whose answer the values ignore */}
        <FormDialog {...rest} fields={(field) => [field.text("startId", { label: "Week" })]} reads={queryOptions({ queryKey: ["starts"], queryFn: () => STARTS })} values={{ startId: "" }} />
      </>,
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("FormDialog that takes its values from the page", () => {
  type Team = { name: string };
  const zName = z.object({ name: z.string().min(1).max(40) });

  /** A page that reads a team, with an Edit button whose dialog starts from what the page read. */
  function showTeamPage(read: () => Promise<Team>, client: QueryClient) {
    const write = apiWrite(() => ({ mutationFn: (request: { body: Team }) => Promise.resolve(request.body) }), { invalidates: () => [], log });
    function TeamPage() {
      const [open, setOpen] = useState(false);
      return (
        <Page header={() => ({ title: "Team" })} reads={queryOptions({ queryKey: ["team"], queryFn: read, retry: false })} testId="team-page" wayBack={{ back: { label: "Back", to: "/" } }}>
          {(team) => (
            <>
              <button onClick={() => setOpen(true)} type="button">Edit name</button>
              <FormDialog
                fields={(field) => [field.text("name", { label: "Team name" })]}
                onClose={() => setOpen(false)}
                open={open}
                request={(body) => ({ body })}
                schema={zName}
                testId="rename"
                title="Edit name"
                values={{ name: team.name }}
                write={write}
              />
            </>
          )}
        </Page>
      );
    }
    render(<QueryClientProvider client={client}><DataMemoryRouter><TeamPage /></DataMemoryRouter></QueryClientProvider>);
  }

  it("opened while the page is reading again, stands open with the loading line and Save off, then starts from the latest answer with the keyboard on its first field", async () => {
    const answers: ((team: Team) => void)[] = [];
    const client = new QueryClient();
    showTeamPage(() => new Promise<Team>((resolve) => { answers.push(resolve); }), client);
    await waitFor(() => expect(answers).toHaveLength(1));
    act(() => answers[0]({ name: "Before the save" }));
    const edit = await screen.findByRole("button", { name: "Edit name" });

    act(() => void client.invalidateQueries({ queryKey: ["team"] }));
    await waitFor(() => expect(answers).toHaveLength(2));
    fireEvent.click(edit);

    expect(screen.getByTestId("rename-loading")).toBeVisible();
    expect(screen.queryByLabelText("Team name")).not.toBeInTheDocument();
    expect(screen.getByTestId("rename-save")).toBeDisabled();

    act(() => answers[1]({ name: "After the save" }));

    const box = await screen.findByLabelText("Team name");
    expect(box).toHaveValue("After the save");
    await waitFor(() => expect(box).toHaveFocus());

    // Having waited once, it never waits again: the page reads again and what is typed stays.
    fireEvent.change(box, { target: { value: "Typed since" } });
    act(() => void client.invalidateQueries({ queryKey: ["team"] }));
    await waitFor(() => expect(answers).toHaveLength(3));

    expect(screen.getByLabelText("Team name")).toHaveValue("Typed since");
  });

  it("opens a form for a new thing at once while the page is reading again, since it starts from nothing that was read", async () => {
    const answers: ((team: Team) => void)[] = [];
    const client = new QueryClient();
    // The page holds an earlier answer and is reading again, for as long as the test runs.
    client.setQueryData(["team"], { name: "Big Dawgs" });
    void client.invalidateQueries({ queryKey: ["team"], refetchType: "none" });
    const write = apiWrite(() => ({ mutationFn: (request: { body: Team }) => Promise.resolve(request.body) }), { invalidates: () => [], log });
    render(
      <QueryClientProvider client={client}>
        <DataMemoryRouter>
          <Page header={() => ({ title: "Teams" })} reads={queryOptions({ queryKey: ["team"], queryFn: () => new Promise<Team>((resolve) => { answers.push(resolve); }), retry: false })} testId="teams-page" wayBack={{ back: { label: "Back", to: "/" } }}>
            {() => (
              <FormDialog creates="Create team" fields={(field) => [field.text("name", { label: "Team name" })]} onClose={() => undefined} open request={(body) => ({ body })} schema={zName} testId="create" title="Create team" values={{ name: "" }} write={write} />
            )}
          </Page>
        </DataMemoryRouter>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(answers).toHaveLength(1));

    expect(screen.getByLabelText("Team name")).toBeVisible();
    expect(screen.queryByTestId("create-loading")).not.toBeInTheDocument();
  });

  it("keeps what is being typed when the page reads again after the dialog has opened", async () => {
    const answers: ((team: Team) => void)[] = [];
    const client = new QueryClient();
    showTeamPage(() => new Promise<Team>((resolve) => { answers.push(resolve); }), client);
    await waitFor(() => expect(answers).toHaveLength(1));
    act(() => answers[0]({ name: "Big Dawgs" }));
    fireEvent.click(await screen.findByRole("button", { name: "Edit name" }));
    fireEvent.change(screen.getByLabelText("Team name"), { target: { value: "Bigger Dawgs" } });

    act(() => void client.invalidateQueries({ queryKey: ["team"] }));
    await waitFor(() => expect(answers).toHaveLength(2));

    expect(screen.getByLabelText("Team name")).toHaveValue("Bigger Dawgs");

    await act(async () => { answers[1]({ name: "Renamed elsewhere" }); await Promise.resolve(); });

    expect(screen.getByLabelText("Team name")).toHaveValue("Bigger Dawgs");
  });

  it("says the page's read failed in the fields' place, and opens on the answer once its Try again lands", async () => {
    let isOnline = true;
    const client = new QueryClient();
    showTeamPage(() => (isOnline ? Promise.resolve({ name: "After the save" }) : Promise.reject(new Error("offline"))), client);
    const edit = await screen.findByRole("button", { name: "Edit name" });
    isOnline = false;
    await act(() => client.invalidateQueries({ queryKey: ["team"] }));
    fireEvent.click(edit);

    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByTestId("rename-error")).toBeVisible();
    expect(dialog.queryByLabelText("Team name")).not.toBeInTheDocument();

    isOnline = true;
    fireEvent.click(dialog.getByRole("button", { name: "Try again" }));

    expect(await dialog.findByLabelText("Team name")).toHaveValue("After the save");
  });
});
