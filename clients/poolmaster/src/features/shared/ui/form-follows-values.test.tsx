import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { Link, Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { apiWrite } from "@/lib/api-writes";
import { dismissAllToasts } from "@/lib/toast-store";
import { DataMemoryRouter } from "@/test/data-memory-router";
import { FormPage } from "./form-page";
import { Toaster } from "./toaster";

/** Stands in for a generated request schema: the limits are the API's. */
const zEntryRequest = z.object({
  entryName: z.string().min(1).max(20),
  scoring: z.enum(["STANDARD", "CONFIDENCE"]),
  topPoints: z.number().int().min(1).max(16).optional(),
});
type Request = { path: { id: string }; body: z.output<typeof zEntryRequest> };
type Answer = { id: string };

/** The answer names only the entry, so the form starts again from what it began with. */
const ENTRY = { entryName: "Big Dawgs", scoring: "STANDARD", topPoints: "" } as const;

const SCORINGS = [{ value: "STANDARD", label: "Standard" }, { value: "CONFIDENCE", label: "Confidence points" }] as const;
const log = { feature: "form-follows-values-test", action: "entry.save" };
const lands = () => vi.fn((_request: Request) => Promise.resolve<Answer>({ id: "entry-1" }));

function EntrySection({ cancelTo, send }: { cancelTo?: string; send: (request: Request) => Promise<Answer> }) {
  const [write] = useState(() => apiWrite(() => ({ mutationFn: send }), { invalidates: () => [], refused: { fallback: "We could not save that." }, log }));
  return (
    <>
      <h1>Week 4 picks</h1>
      <Link to="/elsewhere">Standings</Link>
      <FormPage
        cancelTo={cancelTo}
        fields={(field) => [
          field.text("entryName", { label: "Entry name", helperText: (values) => (values.entryName === "" ? undefined : `Shown as "${values.entryName}" on the leaderboard.`) }),
          field.select("scoring", { label: "Scoring", options: SCORINGS }),
          field.number("topPoints", { label: "Top points", shownWhen: { field: "scoring", is: ["CONFIDENCE"] } }),
        ]}
        inSection
        request={(values) => ({ path: { id: "entry-1" }, body: values })}
        schema={zEntryRequest}
        testId="entry"
        title="Your entry"
        savedValues={() => ENTRY}
        values={ENTRY}
        write={write}
      />
    </>
  );
}

function show(props: Parameters<typeof EntrySection>[0]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <DataMemoryRouter initialEntries={["/picks"]}>
        <Routes>
          <Route element={<EntrySection {...props} />} path="/picks" />
          <Route element={<p>The contest</p>} path="/contest" />
          <Route element={<p>The standings</p>} path="/elsewhere" />
        </Routes>
      </DataMemoryRouter>
      <Toaster />
    </QueryClientProvider>,
  );
}
const type = (testId: string, text: string) => fireEvent.change(screen.getByTestId(testId), { target: { value: text } });

afterEach(() => dismissAllToasts());

describe("a field that follows the form's values", () => {
  it("rewords its help line as the value is typed", () => {
    show({ send: lands() });
    expect(screen.getByText('Shown as "Big Dawgs" on the leaderboard.')).toBeInTheDocument();
    type("entry-entryName", "Hail Mary");
    expect(screen.getByText('Shown as "Hail Mary" on the leaderboard.')).toBeInTheDocument();
    type("entry-entryName", "");
    expect(screen.queryByText(/Shown as/)).not.toBeInTheDocument();
  });

  it("shows a field only for the other field's named values, and checks it once shown", async () => {
    const send = lands();
    show({ send });
    expect(screen.queryByTestId("entry-topPoints")).not.toBeInTheDocument();
    type("entry-scoring", "CONFIDENCE");
    type("entry-topPoints", "40");
    fireEvent.click(screen.getByTestId("entry-save"));
    expect(await screen.findByText("Top points must be at most 16.")).toBeInTheDocument();
    expect(send).not.toHaveBeenCalled();
  });

  it("does not send or check a value whose field went out of sight", async () => {
    const send = lands();
    show({ send });
    type("entry-scoring", "CONFIDENCE");
    type("entry-topPoints", "40");
    type("entry-scoring", "STANDARD");
    fireEvent.click(screen.getByTestId("entry-save"));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]?.[0].body).toEqual({ entryName: "Big Dawgs", scoring: "STANDARD" });
  });
});

/** Stands in for a request schema and for rows an API read hands the page. */
const zRosterRequest = z.object({ picksPerTier: z.number().int().min(1).max(3), countedScores: z.number().int().min(1).max(9) });
const ROSTER_ROWS = [{ picksPerTier: 1, rosterSize: 3, defaultCountedScores: 2 }, { picksPerTier: 2, rosterSize: 6, defaultCountedScores: 4 }, { picksPerTier: 3, rosterSize: 9, defaultCountedScores: 6 }];

function RosterSection() {
  const [write] = useState(() => apiWrite(() => ({ mutationFn: (_request: { path: { id: string }; body: z.output<typeof zRosterRequest> }) => Promise.resolve<Answer>({ id: "contest-1" }) }), { invalidates: () => [], log }));
  return (
    <FormPage
      fields={(field) => [
        field.number("picksPerTier", {
          label: "Picks per tier",
          helperText: (values) => {
            const row = ROSTER_ROWS.find((each) => each.picksPerTier === values.picksPerTier);
            return row === undefined ? undefined : `A roster of ${row.rosterSize}.`;
          },
          proposes: { field: "countedScores", from: ROSTER_ROWS.map((row) => ({ when: row.picksPerTier, value: row.defaultCountedScores })) },
        }),
        field.number("countedScores", { label: "Counted scores" }),
      ]}
      inSection
      request={(values) => ({ path: { id: "contest-1" }, body: values })}
      schema={zRosterRequest}
      testId="roster"
      title="Roster"
      savedValues={() => ({ picksPerTier: 1, countedScores: 2 })}
      values={{ picksPerTier: 1, countedScores: 2 }}
      write={write}
    />
  );
}

describe("a field that proposes another's value", () => {
  const showRoster = () => {
    const client = new QueryClient();
    return render(<QueryClientProvider client={client}><DataMemoryRouter initialEntries={["/"]}><Routes><Route element={<RosterSection />} path="/" /></Routes></DataMemoryRouter></QueryClientProvider>);
  };

  it("fills the other field from the API's row for the value typed, and restates the row in its help line", () => {
    showRoster();
    type("roster-picksPerTier", "2");
    expect(screen.getByTestId("roster-countedScores")).toHaveValue("4");
    expect(screen.getByText("A roster of 6.")).toBeInTheDocument();
    type("roster-picksPerTier", "3");
    expect(screen.getByTestId("roster-countedScores")).toHaveValue("6");
  });

  it("leaves the other field alone once the person has set it themselves", () => {
    showRoster();
    type("roster-countedScores", "5");
    type("roster-picksPerTier", "3");
    expect(screen.getByTestId("roster-countedScores")).toHaveValue("5");
  });

  it("never replaces what the person set, even the starting value set again", () => {
    showRoster();
    type("roster-countedScores", "5");
    type("roster-countedScores", "2");
    type("roster-picksPerTier", "3");
    expect(screen.getByTestId("roster-countedScores")).toHaveValue("2");
  });

  it("proposes nothing for a value the API gave no row for", () => {
    showRoster();
    type("roster-picksPerTier", "7");
    expect(screen.getByTestId("roster-countedScores")).toHaveValue("2");
  });
});

describe("FormPage as one section of a page", () => {
  it("draws the title as the section's heading under the page's own, with no page header and no Cancel", () => {
    show({ send: lands() });
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Week 4 picks");
    expect(screen.getByRole("heading", { name: "Your entry" })).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument();
    expect(screen.getByTestId("entry-save")).toBeDisabled();
  });

  it("still asks before a link takes the person away from changes, and goes on when they discard", async () => {
    show({ send: lands() });
    type("entry-entryName", "Hail Mary");
    fireEvent.click(screen.getByText("Standings"));
    expect(await screen.findByText("Discard your changes?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(await screen.findByText("The standings")).toBeInTheDocument();
  });

  it("draws Cancel when the section says where it goes", async () => {
    show({ send: lands(), cancelTo: "/contest" });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByText("The contest")).toBeInTheDocument();
  });
});
