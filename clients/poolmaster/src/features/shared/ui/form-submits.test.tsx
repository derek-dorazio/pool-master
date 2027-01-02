import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { apiSaveOnPress, apiWrite, writesThatWait } from "@/lib/api-writes";
import { ApiError } from "@/lib/errors";
import { dismissAllToasts } from "@/lib/toast-store";
import { DataMemoryRouter } from "@/test/data-memory-router";
import { stubIntersectionObserver } from "@/test/intersection-observer";
import { FormDialog } from "./form-dialog";
import { FormPage } from "./form-page";
import { PickChoice, PickChoiceSet } from "./pick-choice";
import { Toaster } from "./toaster";
import { refusalOf, type StatedRefusal } from "./refusal";
import { refusedByTheApi } from "@/test/refused-by-the-api";

/** Stands in for the generated request schema of a submit that carries the entry's name and tiebreaker. */
const zSubmitRequest = z.object({ entryName: z.string().min(1).max(20), tiebreakerValue: z.number().int().min(0).max(99).optional() });
type SubmitRequest = { path: { entryId: string }; body: z.output<typeof zSubmitRequest> };
type PickRequest = { path: { entryId: string }; body: { team: string } };
type Picks = { team: string };
type Entry = { entryId: string };
const NAMED = { entryName: "Big Dawgs", tiebreakerValue: 41 };

/** A pick's send the test settles itself. */
function heldPick() {
  let land: (answer: Picks) => void = () => undefined;
  const send = vi.fn((request: PickRequest) => new Promise<Picks>((resolve) => {
    land = () => resolve({ team: request.body.team });
  }));
  return { send, land: () => land({ team: "" }) };
}

/**
 * A pick screen's last card as a page would compose it: one pick beside the form, whose write is
 * the submit on a draft and the save of the name and tiebreaker on a submitted entry. The three
 * writes wait for each other, as a pick screen's do.
 */
function NameAndSubmit({ isSubmitted = false, sendPick = () => Promise.resolve({ team: "Chiefs" }), sendSave, sendSubmit, refusal }: {
  isSubmitted?: boolean;
  /** Why the API says the entry cannot be submitted yet, in words. */
  refusal?: StatedRefusal | null;
  sendPick?: (request: PickRequest) => Promise<Picks>;
  sendSave?: (request: SubmitRequest) => Promise<Entry>;
  sendSubmit?: (request: SubmitRequest) => Promise<Entry>;
}) {
  const [writes] = useState(() => {
    const pick = apiSaveOnPress<Picks, PickRequest>(() => ({ mutationFn: sendPick }), { caches: () => [], invalidates: () => [], log: { feature: "form-submits-test", action: "pick.save" }, toastWhen: () => null });
    const submit = apiWrite<Entry, SubmitRequest>(() => ({ mutationFn: sendSubmit ?? (() => Promise.resolve({ entryId: "entry-1" })) }), { invalidates: () => [], refused: { fallback: "We could not submit your picks." }, log: { feature: "form-submits-test", action: "picks.submit" } });
    const save = apiWrite<Entry, SubmitRequest>(() => ({ mutationFn: sendSave ?? (() => Promise.resolve({ entryId: "entry-1" })) }), { invalidates: () => [], log: { feature: "form-submits-test", action: "entry.saveDetails" } });
    writesThatWait(pick, submit, save);
    return { pick, submit, save };
  });
  return (
    <>
      <PickChoiceSet label="Bills at Chiefs" selects="one">
        <PickChoice isChosen={false} pick={{ write: writes.pick, request: { path: { entryId: "entry-1" }, body: { team: "Chiefs" } }, label: "Chiefs" }}>Chiefs</PickChoice>
      </PickChoiceSet>
      <FormPage
        fields={(field) => [field.text("entryName", { label: "Entry name" }), field.number("tiebreakerValue", { label: "Tiebreaker" })]}
        inSection
        request={(values) => ({ path: { entryId: "entry-1" }, body: values })}
        schema={zSubmitRequest}
        submits={isSubmitted ? undefined : "Submit"}
        testId="finish"
        title="Name and submit"
        refusal={refusal}
        savedValues={() => NAMED}
        values={NAMED}
        write={isSubmitted ? writes.save : writes.submit}
      />
    </>
  );
}

type CardProps = Parameters<typeof NameAndSubmit>[0];

function show(props: CardProps = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const page = (card: CardProps) => (
    <QueryClientProvider client={client}>
      <DataMemoryRouter><NameAndSubmit {...card} /></DataMemoryRouter>
      <Toaster />
    </QueryClientProvider>
  );
  const { rerender } = render(page(props));
  // The same card given new props, as a read's new answer reaches a page that stays.
  return { rerender: (next: CardProps) => rerender(page(next)) };
}

const button = () => screen.getByTestId("finish-save");
const pick = () => screen.getByRole("radio", { name: /Chiefs/ });
const refusal = (code: string, details?: unknown) => new ApiError({ error: { code, kind: 'CONFLICT', message: "Refused.", details } }, 409);

afterEach(() => dismissAllToasts());

describe("a form that submits", () => {
  it("has its button on from the start under its own word, and sends the fields with the one request", async () => {
    const sendSubmit = vi.fn((_request: SubmitRequest) => Promise.resolve<Entry>({ entryId: "entry-1" }));
    show({ sendSubmit });

    expect(button()).toHaveTextContent("Submit");
    expect(button()).toBeEnabled();
    fireEvent.click(button());

    await waitFor(() => expect(sendSubmit).toHaveBeenCalledTimes(1));
    expect(sendSubmit.mock.calls[0]?.[0]).toEqual({ path: { entryId: "entry-1" }, body: { entryName: "Big Dawgs", tiebreakerValue: 41 } });
  });

  it("is held, without the busy mark, while a pick that waits with it is saving: a press and Enter send nothing, and it sends once the pick has landed", async () => {
    const { send: sendPick, land } = heldPick();
    const sendSubmit = vi.fn((_request: SubmitRequest) => Promise.resolve<Entry>({ entryId: "entry-1" }));
    show({ sendPick, sendSubmit });
    fireEvent.click(pick());
    await waitFor(() => expect(sendPick).toHaveBeenCalledTimes(1));

    await waitFor(() => expect(button()).toHaveAttribute("aria-disabled", "true"));
    expect(button()).toHaveAttribute("data-held");
    expect(button()).not.toHaveAttribute("aria-busy");
    fireEvent.click(button());
    fireEvent.submit(screen.getByTestId("finish-form"));
    // A send leaves a moment after the press, so give one the time to.
    await act(() => new Promise((resolve) => { setTimeout(resolve, 20); }));
    expect(sendSubmit).not.toHaveBeenCalled();

    land();
    await waitFor(() => expect(button()).not.toHaveAttribute("aria-disabled"));
    fireEvent.click(button());
    await waitFor(() => expect(sendSubmit).toHaveBeenCalledTimes(1));
  });

  it("says a refused submit once, at the top of the form, and in no toast", async () => {
    show({ sendSubmit: () => Promise.reject(refusedByTheApi()) });

    fireEvent.click(button());

    await waitFor(() => expect(screen.getByTestId("finish-message")).toHaveTextContent("We could not submit your picks."));
    expect(screen.getAllByText("We could not submit your picks.")).toHaveLength(1);
  });

  it("says a refusal the API pins to a field under that field, and not at the top", async () => {
    show({ sendSubmit: () => Promise.reject(refusal("CONTEST_ENTRY_NAME_DUPLICATE", { field: "entryName" })) });

    fireEvent.click(button());

    await waitFor(() => expect(screen.getByTestId("finish-entryName")).toHaveAccessibleDescription("You already have another entry with that name in this contest."));
    expect(screen.getByTestId("finish-message")).toBeEmptyDOMElement();
  });

  it("takes a refused submit's message away once the next pick of its group is made", async () => {
    show({ sendSubmit: () => Promise.reject(refusedByTheApi()) });
    fireEvent.click(button());
    await waitFor(() => expect(screen.getByTestId("finish-message")).toHaveTextContent("We could not submit your picks."));
    await waitFor(() => expect(pick()).not.toHaveAttribute("aria-disabled"));

    fireEvent.click(pick());

    await waitFor(() => expect(screen.getByTestId("finish-message")).toBeEmptyDOMElement());
  });

  it("keeps its fields live while it cannot be submitted yet: the button is off with the reason, and a name typed meanwhile goes with the submit once the reason has gone", async () => {
    const sendSubmit = vi.fn((_request: SubmitRequest) => Promise.resolve<Entry>({ entryId: "entry-1" }));
    const { rerender } = show({ sendSubmit, refusal: refusalOf("PicksSubmitRefusal", "PICKS_INCOMPLETE") });
    expect(button()).toHaveAttribute("aria-disabled", "true");
    expect(button()).toHaveAccessibleDescription("Pick every game before you submit.");
    expect(screen.getByLabelText(/^Entry name/)).toBeEnabled();
    fireEvent.change(screen.getByLabelText(/^Entry name/), { target: { value: "Mad Dawgs" } });
    fireEvent.submit(screen.getByTestId("finish-form"));
    expect(sendSubmit).not.toHaveBeenCalled();

    rerender({ sendSubmit });

    await waitFor(() => expect(button()).not.toHaveAttribute("aria-disabled"));
    fireEvent.click(button());
    await waitFor(() => expect(sendSubmit).toHaveBeenCalledTimes(1));
    expect(sendSubmit.mock.calls[0]?.[0].body.entryName).toBe("Mad Dawgs");
  });
});

describe("the same card held by a refusal, beside its own button and in the phone's bar", () => {
  it("says why once in the section, at its top, and in the bar while the section is out of view", () => {
    const { scroll } = stubIntersectionObserver();
    show({ refusal: refusalOf("PicksSubmitRefusal", "PICKS_INCOMPLETE") });
    const words = "Pick every game before you submit.";

    expect(screen.getAllByText(words)).toHaveLength(1);
    expect(screen.getByTestId("finish-refused")).toHaveTextContent(words);
    expect(button()).toHaveAccessibleDescription(words);

    scroll(false);

    expect(screen.getByTestId("finish-save-sticky-refused")).toHaveTextContent(words);
    expect(screen.getAllByText(words)).toHaveLength(2);
  });
});

describe("the same card once its entry is submitted, given the save of its name and tiebreaker", () => {
  it("says Save, is off until a field changes, and then sends the change by the save and never the submit", async () => {
    const sendSave = vi.fn((_request: SubmitRequest) => Promise.resolve<Entry>({ entryId: "entry-1" }));
    const sendSubmit = vi.fn((_request: SubmitRequest) => Promise.resolve<Entry>({ entryId: "entry-1" }));
    show({ isSubmitted: true, sendSave, sendSubmit });

    expect(button()).toHaveTextContent("Save");
    expect(button()).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/^Entry name/), { target: { value: "Mad Dawgs" } });
    await waitFor(() => expect(button()).toBeEnabled());
    fireEvent.click(button());

    await waitFor(() => expect(sendSave).toHaveBeenCalledTimes(1));
    expect(sendSave.mock.calls[0]?.[0].body.entryName).toBe("Mad Dawgs");
    expect(sendSubmit).not.toHaveBeenCalled();
    // A form that stays starts again from what was saved.
    await waitFor(() => expect(button()).toBeDisabled());
  });
});

describe("a form in a dialog whose write waits with another", () => {
  function RenameBesideAPick({ sendPick, sendSave }: { sendPick: (request: PickRequest) => Promise<Picks>; sendSave: (request: SubmitRequest) => Promise<Entry> }) {
    const [writes] = useState(() => {
      const pickSave = apiSaveOnPress<Picks, PickRequest>(() => ({ mutationFn: sendPick }), { caches: () => [], invalidates: () => [], log: { feature: "form-submits-test", action: "dialog.pick" }, toastWhen: () => null });
      const save = apiWrite<Entry, SubmitRequest>(() => ({ mutationFn: sendSave }), { invalidates: () => [], log: { feature: "form-submits-test", action: "dialog.save" } });
      writesThatWait(pickSave, save);
      return { pickSave, save };
    });
    return (
      <>
        <PickChoiceSet label="Bills at Chiefs" selects="one">
          <PickChoice isChosen={false} pick={{ write: writes.pickSave, request: { path: { entryId: "entry-1" }, body: { team: "Chiefs" } }, label: "Chiefs" }}>Chiefs</PickChoice>
        </PickChoiceSet>
        <FormDialog
          creates="Name entry"
          fields={(field) => [field.text("entryName", { label: "Entry name" })]}
          onClose={() => undefined}
          open
          request={(values) => ({ path: { entryId: "entry-1" }, body: values })}
          schema={zSubmitRequest.pick({ entryName: true })}
          testId="rename"
          title="Name your entry"
          values={{ entryName: "Big Dawgs" }}
          write={writes.save}
        />
      </>
    );
  }

  it("holds the dialog's button, sending nothing on a press, while the other write is on its way", async () => {
    const { send: sendPick, land } = heldPick();
    const sendSave = vi.fn((_request: SubmitRequest) => Promise.resolve<Entry>({ entryId: "entry-1" }));
    const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    render(<QueryClientProvider client={client}><DataMemoryRouter><RenameBesideAPick sendPick={sendPick} sendSave={sendSave} /></DataMemoryRouter></QueryClientProvider>);
    // The pick sits behind the open dialog, so it is pressed as a script would press it.
    fireEvent.click(screen.getByRole("radio", { name: /Chiefs/, hidden: true }));
    await waitFor(() => expect(sendPick).toHaveBeenCalledTimes(1));

    await waitFor(() => expect(screen.getByTestId("rename-save")).toHaveAttribute("data-held"));
    fireEvent.click(screen.getByTestId("rename-save"));
    expect(sendSave).not.toHaveBeenCalled();

    land();
    await waitFor(() => expect(screen.getByTestId("rename-save")).not.toHaveAttribute("data-held"));
    fireEvent.click(screen.getByTestId("rename-save"));
    await waitFor(() => expect(sendSave).toHaveBeenCalledTimes(1));
  });
});
