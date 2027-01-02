import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { apiWrite } from "@/lib/api-writes";
import { dismissAllToasts } from "@/lib/toast-store";
import { FormDialog } from "./form-dialog";
import { Toaster } from "./toaster";
import { refusalOf } from "./refusal";

/** Stands in for a generated request schema: every limit below is the API's, read by the form. */
const zSetUpRequest = z.object({
  covers: z.enum(["WEEK", "SEASON", "PLAYOFFS"]),
  pickStyle: z.enum(["STRAIGHT", "SPREAD"]),
  reminders: z.array(z.enum(["OPENS", "CLOSES", "RESULTS"])).max(2),
  invites: z.array(z.email()).min(1).max(3),
  timeZone: z.string().min(1),
  scoring: z.enum(["STANDARD", "CONFIDENCE"]),
});
type Request = { path: { id: string }; body: z.output<typeof zSetUpRequest> };
type Answer = { id: string };

const COVERS = [
  { value: "WEEK", label: "One week", description: "Every game of one week." },
  { value: "SEASON", label: "Whole season", description: "Every week, one board." },
  { value: "PLAYOFFS", label: "Playoffs", refusal: refusalOf("ContestEntryRefusal", "ENTRIES_CLOSED") },
] as const;
const PICK_STYLES = [{ value: "STRAIGHT", label: "Straight up" }, { value: "SPREAD", label: "Against the spread", refusal: refusalOf("ContestEntryRefusal", "CONTEST_FULL") }] as const;
const REMINDERS = [{ value: "OPENS", label: "When picks open" }, { value: "CLOSES", label: "Before picks close" }, { value: "RESULTS", label: "When results are in", locked: "Results emails always go out." }] as const;
const SCORINGS = [{ value: "STANDARD", label: "Standard" }, { value: "CONFIDENCE", label: "Confidence points" }] as const;
const log = { feature: "form-group-kinds-test", action: "contest.setUp" };

function SetUp({ scoring = "CONFIDENCE", scoringLocked, send }: { scoring?: "STANDARD" | "CONFIDENCE"; scoringLocked?: string; send: (request: Request) => Promise<Answer> }) {
  const [write] = useState(() => apiWrite(() => ({ mutationFn: send }), { invalidates: () => [], refused: { fallback: "We could not save that." }, log }));
  return (
    <FormDialog
      creates="Create contest"
      fields={(field) => [
        field.choice("covers", { label: "Covers", look: "cards", options: COVERS, drawPicture: (value) => <span data-testid={`picture-${value}`} /> }),
        field.choice("pickStyle", { label: "Pick style", options: PICK_STYLES }),
        field.checks("reminders", { label: "Reminders", options: REMINDERS }),
        field.emails("invites", { label: "Invite people" }),
        field.timeZone("timeZone", { label: "Time zone" }),
        field.select("scoring", { label: "Scoring", options: SCORINGS, locked: scoringLocked }),
      ]}
      onClose={() => undefined}
      open
      request={(values) => ({ path: { id: "league-1" }, body: values })}
      schema={zSetUpRequest}
      testId="setup"
      title="Create contest"
      values={{ covers: "WEEK", pickStyle: "STRAIGHT", reminders: ["RESULTS"], invites: [], timeZone: "America/New_York", scoring }}
      write={write}
    />
  );
}

function show(props: Parameters<typeof SetUp>[0]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}><SetUp {...props} /><Toaster /></QueryClientProvider>);
}
const sends = () => vi.fn<(request: Request) => Promise<Answer>>().mockResolvedValue({ id: "contest-1" });
const type = (testId: string, text: string) => fireEvent.change(screen.getByTestId(testId), { target: { value: text } });
const save = () => fireEvent.click(screen.getByTestId("setup-save"));

afterEach(() => dismissAllToasts());

describe("the form's group kinds", () => {
  it("sends the card chosen, the segment chosen, the ticks in the options' order, each address and the zone", async () => {
    const send = sends();
    show({ send });
    fireEvent.click(screen.getByTestId("setup-covers-SEASON"));
    fireEvent.click(screen.getByTestId("setup-reminders-CLOSES"));
    type("setup-invites", "ann@example.com,");
    type("setup-timeZone", "America/Chicago");
    save();
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]?.[0].body).toEqual({ covers: "SEASON", pickStyle: "STRAIGHT", reminders: ["CLOSES", "RESULTS"], invites: ["ann@example.com"], timeZone: "America/Chicago", scoring: "CONFIDENCE" });
  });

  it("keeps a choice the API refuses on show, held, with the API's reason", () => {
    show({ send: sends() });
    expect(screen.getByTestId("setup-covers-PLAYOFFS")).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByTestId("setup-covers-PLAYOFFS-refused")).toHaveTextContent("Entries are closed.");
    expect(screen.getByTestId("setup-pickStyle-SPREAD")).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByTestId("setup-pickStyle-SPREAD-refused")).toHaveTextContent("Against the spread This contest is full.");
    expect(screen.getByTestId("picture-WEEK")).toBeInTheDocument();
  });

  it("holds a tick the API locked and says why beside it", () => {
    show({ send: sends() });
    expect(screen.getByTestId("setup-reminders-RESULTS")).toBeChecked();
    expect(screen.getByTestId("setup-reminders-RESULTS")).toBeDisabled();
    expect(screen.getByTestId("setup-reminders-RESULTS")).toHaveAccessibleDescription("Results emails always go out.");
  });

  it("shows and sends a locked value as the API answers it now, when that changed while another field holds something chosen", async () => {
    const send = sends();
    const { rerender } = show({ scoringLocked: "Picks are in.", send });
    fireEvent.click(screen.getByTestId("setup-reminders-OPENS"));
    expect(screen.getByTestId("setup-scoring")).toHaveTextContent("Confidence points");
    rerender(<QueryClientProvider client={new QueryClient()}><SetUp scoring="STANDARD" scoringLocked="Picks are in." send={send} /><Toaster /></QueryClientProvider>);
    expect(screen.getByTestId("setup-scoring")).toHaveTextContent("Standard");
    expect(screen.getByTestId("setup-reminders-OPENS")).toBeChecked();

    type("setup-invites", "ann@example.com");
    save();

    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]?.[0].body).toMatchObject({ scoring: "STANDARD", reminders: ["OPENS", "RESULTS"] });
  });

  it("says a list's limit from the API's schema, and clears it once the list fits", async () => {
    const send = sends();
    show({ send });
    fireEvent.click(screen.getByTestId("setup-reminders-OPENS"));
    fireEvent.click(screen.getByTestId("setup-reminders-CLOSES"));
    type("setup-invites", "ann@example.com");
    save();
    expect(await screen.findByText("Reminders takes at most 2.")).toBeInTheDocument();
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("setup-reminders-OPENS"));
    await waitFor(() => expect(screen.queryByText("Reminders takes at most 2.")).not.toBeInTheDocument());
  });

  it("turns a pasted list into an address each, once each, and removes one by its button", () => {
    show({ send: sends() });
    fireEvent.paste(screen.getByTestId("setup-invites"), { clipboardData: { getData: () => "ann@example.com, bo@example.com\nANN@example.com" } });
    const items = within(screen.getByTestId("setup-invites-items"));
    expect(items.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["ann@example.com", "bo@example.com"]);
    fireEvent.click(items.getByRole("button", { name: "Remove ann@example.com" }));
    expect(items.getAllByRole("listitem")).toHaveLength(1);
  });

  it("takes what is still in the box as an address, and requires one where the API does", async () => {
    const send = sends();
    show({ send });
    save();
    expect(await screen.findByText("Invite people is required.")).toBeInTheDocument();
    type("setup-invites", "ann@example.com");
    save();
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]?.[0].body.invites).toEqual(["ann@example.com"]);
  });

  it("names and marks every address the API's check refuses, and sends nothing", async () => {
    const send = sends();
    show({ send });
    type("setup-invites", "ann@example.com nope bo@");
    save();
    expect(await screen.findByText("Not a valid email address: nope, bo@")).toBeInTheDocument();
    const items = within(screen.getByTestId("setup-invites-items")).getAllByRole("listitem");
    expect(items.map((item) => item.getAttribute("data-not-valid"))).toEqual([null, "true", "true"]);
    expect(send).not.toHaveBeenCalled();
  });

  it("shows a value the API locked as fixed text with the reason, and still sends it unchanged", async () => {
    const send = sends();
    show({ send, scoringLocked: "Entries are in, so scoring cannot change." });
    expect(screen.getByTestId("setup-scoring")).toHaveTextContent("Confidence points");
    expect(screen.queryByRole("combobox", { name: "Scoring" })).not.toBeInTheDocument();
    expect(screen.getByText("Entries are in, so scoring cannot change.")).toBeInTheDocument();
    type("setup-invites", "ann@example.com");
    save();
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]?.[0].body.scoring).toBe("CONFIDENCE");
  });
});
