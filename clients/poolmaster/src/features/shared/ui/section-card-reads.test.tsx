import { QueryClient, QueryClientProvider, queryOptions, useQuery } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { SectionCard } from "./section-card";

type Stand = "failed" | "loading" | "there";

/** Stands in for a generated read and its named options: the answer is an envelope, and `select` unwraps it. */
function readOf(name: string, send: () => Promise<{ rows: string[] }>) {
  return queryOptions({ queryKey: [name], queryFn: send, select: (answer) => answer.rows, retry: false });
}

function standing(stand: Stand, rows: string[]) {
  return vi.fn(() => {
    if (stand === "failed") return Promise.reject(new Error("down"));
    if (stand === "loading") return new Promise<{ rows: string[] }>(() => undefined);
    return Promise.resolve({ rows });
  });
}

/** Sends the test settles itself, one for each time the read runs. */
function heldSend() {
  const settles: { land: (rows: string[]) => void; fail: () => void }[] = [];
  const send = vi.fn(() => new Promise<{ rows: string[] }>((resolve, reject) => {
    settles.push({ land: (rows) => resolve({ rows }), fail: () => reject(new Error("down")) });
  }));
  const run = (index: number) => settles[index];
  return { send, run };
}

function inApp(children: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter>{children}</MemoryRouter></QueryClientProvider>);
  return client;
}

const tryAgain = () => screen.getByRole("button", { name: "Try again" });

describe("SectionCard given reads draws where they stand", () => {
  it.each<{ entries: Stand; contests: Stand; shows: "error" | "loading" | "body" }>([
    { entries: "failed", contests: "failed", shows: "error" },
    { entries: "failed", contests: "loading", shows: "error" },
    { entries: "failed", contests: "there", shows: "error" },
    { entries: "loading", contests: "failed", shows: "error" },
    { entries: "loading", contests: "loading", shows: "loading" },
    { entries: "loading", contests: "there", shows: "loading" },
    { entries: "there", contests: "failed", shows: "error" },
    { entries: "there", contests: "loading", shows: "loading" },
    { entries: "there", contests: "there", shows: "body" },
  ])("shows the $shows alone when one read is $entries and the other $contests", async ({ entries, contests, shows }) => {
    inApp(
      <SectionCard
        reads={{ entries: readOf("entries", standing(entries, ["Sharks 1"])), contests: readOf("contests", standing(contests, ["Masters"])) }}
        testId="card"
        title="Your entries"
      >
        {(data) => <p data-testid="card-body-shown">{data.entries.join()} in {data.contests.join()}</p>}
      </SectionCard>,
    );

    const testIds = { error: "card-error", loading: "card-loading", body: "card-body-shown" };
    expect(await screen.findByTestId(testIds[shows])).toBeInTheDocument();
    // Every read that settles has settled by now, and what shows has not moved on.
    await act(() => new Promise((resolve) => { setTimeout(resolve, 0); }));
    for (const [state, testId] of Object.entries(testIds)) {
      expect(screen.queryAllByTestId(testId)).toHaveLength(state === shows ? 1 : 0);
    }
  });

  it("hands the body one read's own data when it is given one read", async () => {
    inApp(<SectionCard reads={readOf("entries", standing("there", ["Sharks 1", "Sharks 2"]))} title="Your entries">{(rows) => <p>{rows.join(" and ")}</p>}</SectionCard>);

    expect(await screen.findByText("Sharks 1 and Sharks 2")).toBeInTheDocument();
  });

  it("says the shared words with three placeholder rows, unless the section has its own", async () => {
    inApp(
      <>
        <SectionCard reads={readOf("a", standing("loading", []))} testId="plain" title="A">{() => null}</SectionCard>
        <SectionCard loading="Loading your entries..." reads={readOf("b", standing("loading", []))} rows={0} testId="own" title="B">{() => null}</SectionCard>
        <SectionCard reads={readOf("c", standing("failed", []))} testId="plain-failed" title="C">{() => null}</SectionCard>
        <SectionCard failed="We couldn't load your entries." reads={readOf("d", standing("failed", []))} testId="own-failed" title="D">{() => null}</SectionCard>
      </>,
    );

    expect(screen.getByTestId("plain-loading")).toHaveTextContent("Loading...");
    expect(within(screen.getByTestId("plain-loading")).getAllByTestId("loading-placeholder-row")).toHaveLength(3);
    expect(screen.getByTestId("own-loading")).toHaveTextContent("Loading your entries...");
    expect(within(screen.getByTestId("own-loading")).queryAllByTestId("loading-placeholder-row")).toHaveLength(0);
    expect(await screen.findByTestId("plain-failed-error")).toHaveTextContent("That did not load.");
    expect(await screen.findByTestId("own-failed-error")).toHaveTextContent("We couldn't load your entries.");
  });

  it("runs again only the read that failed on Try again, then shows the body", async () => {
    const entries = heldSend();
    const contests = standing("there", ["Masters"]);
    inApp(
      <SectionCard reads={{ entries: readOf("entries", entries.send), contests: readOf("contests", contests) }} title="Your entries">
        {(data) => <p>{data.entries.join()} in {data.contests.join()}</p>}
      </SectionCard>,
    );
    act(() => entries.run(0).fail());

    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await waitFor(() => expect(entries.send).toHaveBeenCalledTimes(2));
    act(() => entries.run(1).land(["Sharks 1"]));

    expect(await screen.findByText("Sharks 1 in Masters")).toBeInTheDocument();
    expect(contests).toHaveBeenCalledTimes(1);
  });

  it("holds Edit until the read lands, then keeps it live and the body in place while a read runs again behind data already shown", async () => {
    const entries = heldSend();
    const client = inApp(
      <SectionCard edit={{ onClick: () => undefined }} reads={readOf("entries", entries.send)} testId="card" title="Your entries">{(rows) => <p>{rows.join()}</p>}</SectionCard>,
    );
    expect(screen.getByRole("button", { name: "Edit Your entries" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("button", { name: "Edit Your entries" })).toHaveAccessibleDescription("Loading...");
    act(() => entries.run(0).land(["Sharks 1"]));
    await screen.findByText("Sharks 1");

    act(() => void client.invalidateQueries({ queryKey: ["entries"] }));
    await waitFor(() => expect(entries.send).toHaveBeenCalledTimes(2));

    expect(screen.getByRole("button", { name: "Edit Your entries" })).not.toHaveAttribute("aria-describedby");
    expect(screen.getByText("Sharks 1")).toBeInTheDocument();
    expect(screen.queryByTestId("card-loading")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit Your entries" })).not.toHaveAttribute("aria-disabled");
    act(() => entries.run(1).land(["Sharks 2"]));
    expect(await screen.findByText("Sharks 2")).toBeInTheDocument();
  });

  it("shows Try again busy while a read that failed behind older data runs again", async () => {
    const entries = heldSend();
    const client = inApp(<SectionCard reads={readOf("entries", entries.send)} title="Your entries">{(rows) => <p>{rows.join()}</p>}</SectionCard>);
    act(() => entries.run(0).land(["Sharks 1"]));
    await screen.findByText("Sharks 1");
    act(() => void client.invalidateQueries({ queryKey: ["entries"] }));
    await waitFor(() => expect(entries.send).toHaveBeenCalledTimes(2));
    act(() => entries.run(1).fail());

    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));

    await waitFor(() => expect(tryAgain()).toHaveAttribute("aria-busy", "true"));
    act(() => entries.run(2).land(["Sharks 2"]));
    expect(await screen.findByText("Sharks 2")).toBeInTheDocument();
  });

  it("shares its read with a sibling that names the same one, so the API is asked once", async () => {
    const send = standing("there", ["Sharks 1"]);
    function Sibling() {
      return <p>Count {useQuery(readOf("entries", send)).data?.length}</p>;
    }
    inApp(<><SectionCard reads={readOf("entries", send)} title="Your entries">{(rows) => <p>{rows.join()}</p>}</SectionCard><Sibling /></>);

    expect(await screen.findByText("Sharks 1")).toBeInTheDocument();
    expect(screen.getByText("Count 1")).toBeInTheDocument();
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("Try again keeps the keyboard's place", () => {
  function failingCard(empty?: { when: (rows: string[]) => boolean; words: string }) {
    const entries = heldSend();
    inApp(
      <>
        <SectionCard empty={empty} loading="Loading your entries..." reads={readOf("entries", entries.send)} testId="card" title="Your entries">
          {(rows) => <a href="/entry">{rows.join()}</a>}
        </SectionCard>
        <button type="button">Elsewhere</button>
      </>,
    );
    return entries;
  }
  async function pressAfterFailure(entries: ReturnType<typeof heldSend>) {
    act(() => entries.run(0).fail());
    const button = await screen.findByRole("button", { name: "Try again" });
    act(() => button.focus());
    fireEvent.click(button);
    await waitFor(() => expect(entries.send).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(button).toHaveAttribute("aria-busy", "true"));
    return button;
  }

  it("on the busy button while a read that never loaded runs again, on it still after a second failure, and before the body once it lands", async () => {
    const entries = failingCard();
    const button = await pressAfterFailure(entries);
    expect(button).toHaveFocus();
    expect(screen.queryByTestId("card-loading")).not.toBeInTheDocument();

    act(() => entries.run(1).fail());
    await waitFor(() => expect(button).not.toHaveAttribute("aria-busy"));
    expect(button).toHaveFocus();

    fireEvent.click(button);
    await waitFor(() => expect(entries.send).toHaveBeenCalledTimes(3));
    act(() => entries.run(2).land(["Sharks 1"]));
    const body = await screen.findByRole("link", { name: "Sharks 1" });
    const spot = screen.getByText("Loaded.");
    expect(spot).toHaveFocus();
    expect(spot.compareDocumentPosition(body)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("before the empty line when the read lands with no rows", async () => {
    const entries = failingCard({ when: (rows) => rows.length === 0, words: "None yet." });
    await pressAfterFailure(entries);
    act(() => entries.run(1).land([]));

    expect(await screen.findByTestId("card-empty")).toBeInTheDocument();
    expect(screen.getByText("Loaded.")).toHaveFocus();
  });

  it("never pulls the focus back from where the person moved it while the read ran", async () => {
    const entries = failingCard();
    await pressAfterFailure(entries);
    const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
    act(() => elsewhere.focus());
    act(() => entries.run(1).land(["Sharks 1"]));

    expect(await screen.findByRole("link", { name: "Sharks 1" })).toBeInTheDocument();
    expect(elsewhere).toHaveFocus();
  });

  it("leaves the focus alone, with nothing extra read out, when the read lands the first time", async () => {
    const entries = failingCard();
    act(() => entries.run(0).land(["Sharks 1"]));

    expect(await screen.findByRole("link", { name: "Sharks 1" })).toBeInTheDocument();
    expect(screen.queryByText("Loaded.")).not.toBeInTheDocument();
    expect(document.body).toHaveFocus();
  });

  it("shows the loading line, not the last failure, when the section moves to another read after failing twice", async () => {
    const first = heldSend();
    const second = heldSend();
    const client = new QueryClient();
    const card = (name: string, send: typeof first.send) => (
      <QueryClientProvider client={client}>
        <SectionCard reads={readOf(name, send)} testId="card" title="Season">{(rows) => <p>{rows.join()}</p>}</SectionCard>
      </QueryClientProvider>
    );
    const { rerender } = render(card("2025", first.send));
    const button = await pressAfterFailure(first);
    act(() => first.run(1).fail());
    await waitFor(() => expect(button).not.toHaveAttribute("aria-busy"));

    rerender(card("2026", second.send));

    expect(await screen.findByTestId("card-loading")).toBeInTheDocument();
    expect(screen.queryByTestId("card-error")).not.toBeInTheDocument();
  });

  it("shows the loading line, not the last failure, when the section moves to another read while Try again is still running", async () => {
    const first = heldSend();
    const second = heldSend();
    const client = new QueryClient();
    const card = (name: string, send: typeof first.send) => (
      <QueryClientProvider client={client}>
        <SectionCard reads={readOf(name, send)} testId="card" title="Season">{(rows) => <p>{rows.join()}</p>}</SectionCard>
      </QueryClientProvider>
    );
    const { rerender } = render(card("2025", first.send));
    await pressAfterFailure(first);

    rerender(card("2026", second.send));

    expect(await screen.findByTestId("card-loading")).toBeInTheDocument();
    expect(screen.queryByTestId("card-error")).not.toBeInTheDocument();
  });
});

describe("SectionCard's empty line", () => {
  it("takes the body's place when the data has no rows, and is asked only once there is data", async () => {
    const entries = heldSend();
    const when = vi.fn((rows: string[]) => rows.length === 0);
    inApp(
      <SectionCard empty={{ when, words: "You have no entries." }} reads={readOf("entries", entries.send)} testId="card" title="Your entries">
        {(rows) => <p data-testid="card-body-shown">{rows.length}</p>}
      </SectionCard>,
    );
    expect(screen.getByTestId("card-loading")).toBeInTheDocument();
    expect(when).not.toHaveBeenCalled();

    act(() => entries.run(0).land([]));

    expect(await screen.findByTestId("card-empty")).toHaveTextContent("You have no entries.");
    expect(screen.queryByTestId("card-body-shown")).not.toBeInTheDocument();
    expect(when).toHaveBeenCalledWith([]);
  });
});

describe("SectionCard's title bar and footer around its reads", () => {
  it("says why Edit is held after a failure: the failed line describes it", async () => {
    inApp(<SectionCard edit={{ onClick: () => undefined }} reads={readOf("entries", standing("failed", []))} title="Your entries">{() => null}</SectionCard>);
    await screen.findByRole("alert");

    expect(screen.getByRole("button", { name: "Edit Your entries" })).toHaveAccessibleDescription("That did not load.");
  });

  it.each<{ state: string; send: Stand; rows: string[]; isEditHeld: boolean }>([
    { state: "loading", send: "loading", rows: [], isEditHeld: true },
    { state: "error", send: "failed", rows: [], isEditHeld: true },
    { state: "empty", send: "there", rows: [], isEditHeld: false },
    { state: "body-shown", send: "there", rows: ["Sharks 1"], isEditHeld: false },
  ])("keeps the title, the trailing slot, Edit and the footer in the $state state, with Edit held: $isEditHeld", async ({ state, send, rows, isEditHeld }) => {
    const onEdit = vi.fn();
    inApp(
      <SectionCard
        edit={{ onClick: onEdit, testId: "card-edit" }}
        empty={{ when: (data) => data.length === 0, words: "None yet." }}
        footer={{ label: "All entries", testId: "card-footer", to: "/entries" }}
        reads={readOf("entries", standing(send, rows))}
        testId="card"
        title="Your entries"
        trailing={<span>3 of 5</span>}
      >
        {() => <p data-testid="card-body-shown">Rows</p>}
      </SectionCard>,
    );
    await screen.findByTestId(`card-${state}`);

    expect(screen.getByRole("heading", { name: "Your entries" })).toBeInTheDocument();
    expect(screen.getByText("3 of 5")).toBeInTheDocument();
    expect(screen.getByTestId("card-footer")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("card-edit"));
    expect(onEdit).toHaveBeenCalledTimes(isEditHeld ? 0 : 1);
  });

  it("draws the filter and the footer link the data decides once the data is there, and hands a choice back", async () => {
    const onChoose = vi.fn();
    const entries = heldSend();
    inApp(
      <SectionCard
        footer={(rows) => (rows.length > 1 ? { label: "All entries", testId: "card-footer", to: "/entries" } : undefined)}
        reads={readOf("entries", entries.send)}
        title="Your entries"
        trailing={(rows) => ({ label: "Entry", onChange: onChoose, options: rows.map((row) => ({ label: row, value: row })), value: "Sharks 1" })}
      >
        {() => null}
      </SectionCard>,
    );
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.queryByTestId("card-footer")).not.toBeInTheDocument();

    act(() => entries.run(0).land(["Sharks 1", "Sharks 2"]));

    fireEvent.change(await screen.findByRole("combobox", { name: "Entry" }), { target: { value: "Sharks 2" } });
    expect(onChoose).toHaveBeenCalledWith("Sharks 2");
    expect(screen.getByTestId("card-footer")).toHaveAttribute("href", "/entries");
  });

  it("draws neither the filter nor the footer link the data decides when the read failed, and never asks for them", async () => {
    const footer = vi.fn(() => ({ label: "All entries", testId: "card-footer", to: "/entries" }));
    const trailing = vi.fn(() => ({ label: "Entry", onChange: () => undefined, options: [], value: "" }));
    inApp(<SectionCard footer={footer} reads={readOf("entries", standing("failed", []))} testId="card" title="Your entries" trailing={trailing}>{() => null}</SectionCard>);

    expect(await screen.findByTestId("card-error")).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.queryByTestId("card-footer")).not.toBeInTheDocument();
    expect(footer).not.toHaveBeenCalled();
    expect(trailing).not.toHaveBeenCalled();
  });

  it("pads a state line once: by itself in a plain card, by the body in a padded one, and in a card of its own when bare", () => {
    inApp(
      <>
        <SectionCard reads={readOf("a", standing("loading", []))} testId="rows" title="A">{() => null}</SectionCard>
        <SectionCard padded reads={readOf("a", standing("loading", []))} testId="padded" title="B">{() => null}</SectionCard>
        <SectionCard bare reads={readOf("a", standing("loading", []))} testId="bare" title="C">{() => null}</SectionCard>
      </>,
    );

    const line = (testId: string) => within(screen.getByTestId(testId)).getByText("Loading...");
    expect(line("rows-loading")).toHaveClass("px-4");
    expect(line("padded-loading")).not.toHaveClass("px-4");
    expect(screen.getByTestId("padded-body")).toContainElement(screen.getByTestId("padded-loading"));
    expect(screen.getByTestId("bare-loading")).toHaveClass("rounded-lg", "border");
  });
});

describe("SectionCard's types", () => {
  it("give the body, the empty test and the slots the reads' own data, and refuse read props without reads", () => {
    const entries = readOf("entries", standing("loading", []));
    const count = queryOptions({ queryKey: ["count"], queryFn: () => new Promise<{ total: number }>(() => undefined) });
    inApp(
      <>
        <SectionCard
          empty={{ when: (data) => { expectTypeOf(data).toEqualTypeOf<{ entries: string[]; count: { total: number } }>(); return false; }, words: "None." }}
          reads={{ entries, count }}
          title="Two reads"
          trailing={(data) => { expectTypeOf(data.count.total).toBeNumber(); return undefined; }}
        >
          {(data) => { expectTypeOf(data).toEqualTypeOf<{ entries: string[]; count: { total: number } }>(); return null; }}
        </SectionCard>
        <SectionCard reads={entries} title="One read">
          {(data) => { expectTypeOf(data).toEqualTypeOf<string[]>(); return null; }}
        </SectionCard>
        {/* @ts-expect-error -- an empty line with no read to be empty */}
        <SectionCard empty={{ when: () => true, words: "None." }} title="No reads"><p>Body</p></SectionCard>
        {/* @ts-expect-error -- a drawn element where the filter goes as data */}
        <SectionCard reads={entries} title="Drawn filter" trailing={() => <p>2026</p>}>{() => null}</SectionCard>
        {/* @ts-expect-error -- a body drawn before its read is there */}
        <SectionCard reads={entries} title="Drawn body"><p>Body</p></SectionCard>
      </>,
    );

    expect(screen.getByRole("heading", { name: "Two reads" })).toBeInTheDocument();
  });
});
