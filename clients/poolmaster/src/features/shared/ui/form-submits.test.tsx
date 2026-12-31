import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { apiSaveOnPress, apiWrite, writesThatWait } from "@/lib/api-writes";
import { ApiError } from "@/lib/errors";
import { dismissAllToasts } from "@/lib/toast-store";
import { DataMemoryRouter } from "@/test/data-memory-router";
import { FormPage } from "./form-page";
import { PickChoice, PickChoiceSet } from "./pick-choice";
import { Toaster } from "./toaster";

/** Stands in for the generated request schema of a submit that carries the entry's name and tiebreaker. */
const zSubmitRequest = z.object({ entryName: z.string().min(1).max(20), tiebreakerValue: z.number().int().min(0).max(99).optional() });
type SubmitRequest = { path: { entryId: string }; body: z.output<typeof zSubmitRequest> };
type PickRequest = { path: { entryId: string }; body: { team: string } };
type Picks = { team: string };
type Entry = { entryId: string };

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
function NameAndSubmit({ isSubmitted = false, sendPick = () => Promise.resolve({ team: "Chiefs" }), sendSave, sendSubmit }: {
  isSubmitted?: boolean;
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
        values={{ entryName: "Big Dawgs", tiebreakerValue: 41 }}
        write={isSubmitted ? writes.save : writes.submit}
      />
    </>
  );
}

function show(props: Parameters<typeof NameAndSubmit>[0] = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <DataMemoryRouter><NameAndSubmit {...props} /></DataMemoryRouter>
      <Toaster />
    </QueryClientProvider>,
  );
}

const button = () => screen.getByTestId("finish-save");
const pick = () => screen.getByRole("radio", { name: /Chiefs/ });
const refusal = (code: string, details?: unknown) => new ApiError({ error: { code, message: "Refused.", details } }, 409);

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
    fireEvent.submit(screen.getByTestId("finish-page"));
    expect(sendSubmit).not.toHaveBeenCalled();

    land();
    await waitFor(() => expect(button()).not.toHaveAttribute("aria-disabled"));
    fireEvent.click(button());
    await waitFor(() => expect(sendSubmit).toHaveBeenCalledTimes(1));
  });

  it("says a refused submit once, at the top of the form, and in no toast", async () => {
    show({ sendSubmit: () => Promise.reject(new ApiError({}, 409)) });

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
