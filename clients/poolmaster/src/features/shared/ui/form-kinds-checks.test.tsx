import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { apiWrite } from "@/lib/api-writes";
import { dismissAllToasts } from "@/lib/toast-store";
import { DataMemoryRouter } from "@/test/data-memory-router";
import { FormDialog } from "./form-dialog";
import { FormPage } from "./form-page";
import { Toaster } from "./toaster";

/** Stands in for a generated request schema: every limit is the API's. */
const zRequest = z.object({
  covers: z.enum(["WEEK", "SEASON"]),
  reminders: z.array(z.enum(["OPENS", "CLOSES", "RESULTS"])).max(1),
  invites: z.array(z.email()).max(5),
  entryName: z.string().min(1),
  password: z.string().min(8),
  tiebreaker: z.number().int().min(-40).max(40),
  entries: z.number().int().min(1).max(5),
  acceptsTerms: z.literal(true),
});
type Request = { path: { id: string }; body: z.output<typeof zRequest> };
type Answer = { id: string };
const COVERS = [{ value: "WEEK", label: "One week" }, { value: "SEASON", label: "Whole season" }] as const;
const REMINDERS = [{ value: "OPENS", label: "When picks open" }, { value: "CLOSES", label: "Before picks close" }, { value: "RESULTS", label: "When results are in" }] as const;
const log = { feature: "form-kinds-checks-test", action: "contest.save" };
const lands = () => vi.fn((_request: Request) => Promise.resolve<Answer>({ id: "contest-1" }));

type Start = { covers?: "WEEK" | ""; entries?: number; entriesLocked?: string; accepts?: boolean };

function Contest({ send, start = {} }: { send: (request: Request) => Promise<Answer>; start?: Start }) {
  const values = { covers: start.covers ?? "WEEK", reminders: [], invites: [], entryName: "Big Dawgs", password: "", tiebreaker: 0, entries: start.entries ?? 1, acceptsTerms: start.accepts ?? true };
  const [write] = useState(() => apiWrite(() => ({ mutationFn: send }), { invalidates: () => [], refused: { fallback: "We could not save that." }, log }));
  return (
    <FormPage
      cancelTo="/"
      fields={(field) => [
        field.choice("covers", { label: "Covers", options: COVERS }),
        field.checks("reminders", { label: "Reminders", options: REMINDERS }),
        field.emails("invites", { label: "Invite people" }),
        field.text("entryName", { label: "Entry name" }),
        field.password("password", { label: "Password", autoComplete: "new-password", confirm: { label: "Confirm password" } }),
        field.number("tiebreaker", { label: "Tiebreaker" }),
        field.number("entries", { label: "Entries", locked: start.entriesLocked }),
        field.yesNo("acceptsTerms", { label: "Accept the terms" }),
      ]}
      request={(values) => ({ path: { id: "contest-1" }, body: values })}
      schema={zRequest}
      testId="contest"
      title="Contest"
      // A password in the answer, so the boxes are empty only if the form itself empties them.
      savedValues={() => ({ ...values, password: "from-the-answer" })}
      values={values}
      write={write}
    />
  );
}

function show(props: Parameters<typeof Contest>[0]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <DataMemoryRouter initialEntries={["/"]}><Routes><Route element={<Contest {...props} />} path="/" /></Routes></DataMemoryRouter>
      <Toaster />
    </QueryClientProvider>,
  );
}
const type = (testId: string, text: string) => fireEvent.change(screen.getByTestId(testId), { target: { value: text } });
const typePasswords = (first = "longenough", again = first) => {
  type("contest-password", first);
  type("contest-password-again", again);
};
const save = () => fireEvent.click(screen.getByTestId("contest-save"));

afterEach(() => dismissAllToasts());

describe("the form's kinds when a check fails", () => {
  it("says a choice not made yet is required", async () => {
    show({ send: lands(), start: { covers: "" } });
    typePasswords();
    save();
    expect(await screen.findByText("Covers is required.")).toBeInTheDocument();
  });

  it("says a yes the API requires is required, under the box and tied to it", async () => {
    show({ send: lands(), start: { accepts: false } });
    typePasswords();
    save();
    await waitFor(() => expect(screen.getByTestId("contest-acceptsTerms")).toHaveAccessibleDescription("Accept the terms is required."));
    expect(screen.getByTestId("contest-acceptsTerms")).toBeInvalid();
  });

  it("says at the top that it cannot check a locked value the schema refuses, since the person cannot change it", async () => {
    const send = lands();
    show({ send, start: { entries: 9, entriesLocked: "Entries are in." } });
    typePasswords();
    save();
    await waitFor(() => expect(screen.getByTestId("contest-message")).toHaveTextContent("We could not check this form. Reload the page and try again."));
    expect(send).not.toHaveBeenCalled();
  });

  it("puts the keyboard on the first wrong field in the form's order, a group before a text further down", async () => {
    show({ send: lands() });
    typePasswords();
    fireEvent.click(screen.getByTestId("contest-reminders-OPENS"));
    fireEvent.click(screen.getByTestId("contest-reminders-CLOSES"));
    type("contest-entryName", "");
    save();
    expect(await screen.findByText("Reminders takes at most 1.")).toBeInTheDocument();
    expect(screen.getByTestId("contest-reminders-OPENS")).toHaveFocus();
  });

  it("puts the keyboard on the email box when an address is refused", async () => {
    show({ send: lands() });
    typePasswords();
    type("contest-invites", "nope");
    save();
    expect(await screen.findByText("Not a valid email address: nope")).toBeInTheDocument();
    expect(screen.getByTestId("contest-invites")).toHaveFocus();
  });

  it("puts the keyboard on the second password box when the two differ", async () => {
    show({ send: lands() });
    typePasswords("longenough", "longenuff");
    save();
    expect(await screen.findByText("Passwords do not match.")).toBeInTheDocument();
    expect(screen.getByTestId("contest-password-again")).toHaveFocus();
  });
});

describe("many emails in one box", () => {
  it("counts an address still in the box as a change, and sends it with the save", async () => {
    const send = lands();
    show({ send });
    typePasswords();
    type("contest-invites", "ann@example.com");
    expect(screen.getByTestId("contest-save")).toBeEnabled();
    save();
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]?.[0].body.invites).toEqual(["ann@example.com"]);
  });

  it("splits on a separator in the text itself, whatever key the keyboard reports", () => {
    show({ send: lands() });
    type("contest-invites", "ann@example.com,");
    expect(within(screen.getByTestId("contest-invites-items")).getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByTestId("contest-invites")).toHaveValue("");
  });

  it("finishes the address on Enter without saving, and takes the last item back on Backspace from an empty box", () => {
    const send = lands();
    show({ send });
    type("contest-invites", "ann@example.com");
    fireEvent.keyDown(screen.getByTestId("contest-invites"), { key: "Enter" });
    expect(within(screen.getByTestId("contest-invites-items")).getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByTestId("contest-invites")).toHaveValue("");
    expect(send).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByTestId("contest-invites"), { key: "Backspace" });
    expect(screen.queryByTestId("contest-invites-items")).not.toBeInTheDocument();
  });

  it("keeps what is in the box when an item is removed, and does not add an address twice", () => {
    show({ send: lands() });
    type("contest-invites", "ann@example.com bo@example.com ");
    type("contest-invites", "ANN@example.com,");
    expect(within(screen.getByTestId("contest-invites-items")).getAllByRole("listitem")).toHaveLength(2);
    type("contest-invites", "cy@example");
    fireEvent.click(screen.getByRole("button", { name: "Remove bo@example.com" }));
    expect(screen.getByTestId("contest-invites")).toHaveValue("cy@example");
    expect(within(screen.getByTestId("contest-invites-items")).getAllByRole("listitem")).toHaveLength(1);
  });

  it("keeps the keyboard in the field when an item is removed: on the next item's button, then on the box", () => {
    show({ send: lands() });
    type("contest-invites", "ann@example.com bo@example.com ");
    const items = within(screen.getByTestId("contest-invites-items"));
    fireEvent.click(items.getByRole("button", { name: "Remove ann@example.com" }));
    expect(items.getByRole("button", { name: "Remove bo@example.com" })).toHaveFocus();
    fireEvent.click(items.getByRole("button", { name: "Remove bo@example.com" }));
    expect(screen.getByTestId("contest-invites")).toHaveFocus();
  });
});

describe("a number field", () => {
  it("is a text box, so a scroll cannot change it, and takes a number below zero", async () => {
    const send = lands();
    show({ send });
    expect(screen.getByTestId("contest-tiebreaker")).toHaveAttribute("type", "text");
    typePasswords();
    type("contest-tiebreaker", "-12");
    save();
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]?.[0].body.tiebreaker).toBe(-12);
  });

  it("says text that is not a number is not one, and sends nothing", async () => {
    const send = lands();
    show({ send });
    typePasswords();
    type("contest-tiebreaker", "twelve");
    save();
    expect(await screen.findByText("Tiebreaker must be a number.")).toBeInTheDocument();
    expect(send).not.toHaveBeenCalled();
  });
});

describe("a form that stays on its page", () => {
  it("empties both password boxes once saved", async () => {
    const send = lands();
    show({ send });
    typePasswords();
    save();
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId("contest-password")).toHaveValue(""));
    expect(screen.getByTestId("contest-password-again")).toHaveValue("");
  });
});

/** An edit where absent means "leave it as it is", so a cleared value has to be sent as null. */
const zShirtRequest = z.object({ size: z.enum(["S", "M"]).nullish() });
type ShirtRequest = { path: { id: string }; body: z.output<typeof zShirtRequest> };
const SIZES = [{ value: "S", label: "Small" }, { value: "M", label: "Medium" }] as const;

function Shirt({ send }: { send: (request: ShirtRequest) => Promise<Answer> }) {
  const [write] = useState(() => apiWrite(() => ({ mutationFn: send }), { invalidates: () => [], log }));
  return (
    <FormDialog
      fields={(field) => [field.select("size", { label: "Size", options: SIZES })]}
      onClose={() => undefined}
      open
      request={(values) => ({ path: { id: "shirt-1" }, body: values })}
      schema={zShirtRequest}
      testId="shirt"
      title="Edit shirt"
      values={{ size: "S" }}
      write={write}
    />
  );
}

describe("an optional choice on a form that edits", () => {
  it("sends null when the person clears it, so the API clears it too", async () => {
    const send = vi.fn((_request: ShirtRequest) => Promise.resolve<Answer>({ id: "shirt-1" }));
    render(<QueryClientProvider client={new QueryClient()}><Shirt send={send} /><Toaster /></QueryClientProvider>);
    fireEvent.change(screen.getByTestId("shirt-size"), { target: { value: "" } });
    fireEvent.click(screen.getByTestId("shirt-save"));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]?.[0].body.size).toBeNull();
  });
});
