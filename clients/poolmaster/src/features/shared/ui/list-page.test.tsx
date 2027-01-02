import { QueryClient, QueryClientProvider, queryOptions, useQuery } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps, ReactNode } from "react";
import { MemoryRouter, useLocation, useNavigate } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { getContestOptions, listCurrentContestsOptions } from "@/lib/api";
import { apiWrite } from "@/lib/api-writes";
import { ApiError } from "@/lib/errors";
import { bindApiMocks } from "@/test/msw-api";
import { actionOf } from "./action-of";
import type { DataGridColumns } from "./data-grid-filters";
import { FormDialog } from "./form-dialog";
import { ListPage } from "./list-page";
import { ListSection } from "./list-section";
import { Modal } from "./modal-templates";
import { QueryState } from "./read-states";

const listContests = vi.fn();
const getContest = vi.fn();
bindApiMocks({ getContest, listCurrentContests: listContests });

type Pool = { id: string; name: string };
const COLUMNS: DataGridColumns<Pool> = [{ accessorKey: "name", header: "Name", meta: { type: { kind: "name" } } }];
const POOLS: Pool[] = [{ id: "pool-1", name: "Masters Pool" }, { id: "pool-2", name: "Derby Pool" }];

/** Stands in for a generated read and its named options: the answer is an envelope, and `select` unwraps it. */
function readOf(send: () => Promise<{ pools: Pool[] }>, name = "pools") {
  return queryOptions({ queryKey: [name], queryFn: send, select: (answer) => answer.pools, retry: false });
}
const there = () => Promise.resolve({ pools: POOLS });
const none = () => Promise.resolve({ pools: [] });
const failing = () => Promise.reject(new ApiError({ error: { code: "INTERNAL_ERROR", kind: 'INTERNAL', message: "x" } }, 500));

function AddressAndBack() {
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  return (
    <>
      <p data-testid="address">{pathname + search}</p>
      <button onClick={() => void navigate(-1)} type="button">Browser back</button>
    </>
  );
}

function inApp(children: ReactNode, address = "/pools") {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={["/home", address]}>
        {children}
        <AddressAndBack />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

type PoolList = ComponentProps<typeof ListPage<Pool>>;
const LIST = { columns: COLUMNS, empty: "No pools yet.", header: { title: "Pools" }, read: readOf(there), rowNoun: "page.shared.gridRowContest", testId: "pools" } as const;
const listPage = (props: Partial<PoolList> = {}) => <ListPage<Pool> {...{ ...LIST, ...props } as PoolList} />;

function PoolDialog({ close, rowId }: { close: () => void; rowId: string }) {
  const contest = useQuery({ ...getContestOptions({ path: { contestId: rowId } }), select: (answer) => answer.contest, retry: false });
  return (
    <Modal onOpenChange={close} open title="Pool">
      <QueryState query={contest} testId="pool-detail">{({ name }) => <p>Detail of {name}</p>}</QueryState>
    </Modal>
  );
}
const withDialog = { row: { dialog: (rowId: string, close: () => void) => <PoolDialog close={close} rowId={rowId} /> } };

describe("ListPage", () => {
  it("keeps the header and search in place while the rows load, with placeholder rows in the grid's card and no count", () => {
    inApp(listPage({ read: readOf(() => new Promise(() => undefined)), search: "Find a pool" }));

    expect(screen.getByRole("heading", { level: 1, name: "Pools" })).toBeInTheDocument();
    expect(screen.getByRole("searchbox", { name: "Find a pool" })).toBeInTheDocument();
    expect(within(screen.getByTestId("pools-loading")).getAllByTestId("loading-placeholder-row").length).toBeGreaterThan(0);
    expect(screen.queryByTestId("pools-table-row-count")).not.toBeInTheDocument();
  });

  it("says a failed read in the grid's card under the header, and Try again brings the rows in", async () => {
    const send = vi.fn<typeof there>(failing);
    inApp(listPage({ failed: "We couldn't load the pools.", read: readOf(send) }));

    expect(await screen.findByTestId("pools-error")).toHaveTextContent("We couldn't load the pools.");
    expect(screen.getByRole("heading", { level: 1, name: "Pools" })).toBeInTheDocument();
    send.mockImplementation(there);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByText("Masters Pool")).toBeInTheDocument();
  });

  it("says the list is empty in its own words, under the count line, when the read holds no rows", async () => {
    inApp(listPage({ read: readOf(none) }));

    expect(await screen.findByText("No pools yet.")).toBeInTheDocument();
    expect(screen.getByTestId("pools-table-row-count")).toHaveTextContent("0 contests");
  });

  describe("with words for a list nothing has been added to yet", () => {
    const FIRST = { title: "No pools yet", body: "Create the first pool." };
    const choices = [{ label: "Open", value: "open", empty: "None open." }, { label: "Closed", value: "closed", empty: "None closed." }] as const;
    const viewed = (views: object, read: unknown) => listPage({ empty: undefined, firstUse: FIRST, read, search: "Find a pool", views: { label: "Pools to show", param: "show", choices, ...views } } as Partial<PoolList>);
    const answering = (answer: unknown) => queryOptions({ queryKey: ["viewed"], queryFn: () => Promise.resolve(answer), retry: false });

    it("says them in place of the table, its count, switch and search when a list holding every row has none", async () => {
      inApp(viewed({ shows: () => true }, readOf(none)));

      expect(await screen.findByRole("heading", { name: "No pools yet" })).toBeInTheDocument();
      expect(screen.getByTestId("pools-empty")).toHaveTextContent("Create the first pool.");
      expect(screen.getByRole("heading", { level: 1, name: "Pools" })).toBeInTheDocument();
      for (const part of [screen.queryByRole("table"), screen.queryByRole("searchbox"), screen.queryByRole("group", { name: "Pools to show" }), screen.queryByTestId("pools-table-row-count")]) {
        expect(part).not.toBeInTheDocument();
      }
    });

    it("keeps them when a refresh goes wrong, under the notice that says so with its Try again", async () => {
      const send = vi.fn<typeof none>(none);
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={client}>
          <MemoryRouter>{viewed({ shows: () => true }, readOf(send))}</MemoryRouter>
        </QueryClientProvider>,
      );
      await screen.findByRole("heading", { name: "No pools yet" });
      send.mockImplementation(failing);
      void client.refetchQueries();

      expect(await screen.findByTestId("pools-not-refreshed")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
      expect(screen.getByRole("heading", { name: "No pools yet" })).toBeInTheDocument();
    });

    it("keeps the switch and the view's own words when only the chosen view has no rows", async () => {
      inApp(viewed({ shows: (_row: Pool, view: string) => view === "closed" }, readOf(there)));

      expect(await screen.findByText("None open.")).toBeInTheDocument();
      expect(screen.getByRole("searchbox", { name: "Find a pool" })).toBeInTheDocument();
      expect(screen.queryByText("No pools yet")).not.toBeInTheDocument();
    });

    it("says them for a view that is a read of its own only when the API says no view has any, never from the view being empty", async () => {
      inApp(viewed({}, answering([])));

      expect(await screen.findByText("None open.")).toBeInTheDocument();
      expect(screen.queryByText("No pools yet")).not.toBeInTheDocument();
    });

    it.each([[true, "No pools yet"], [false, "None open."]])("reads the API's answer that no view has any (%s) and says \"%s\"", async (noneInAnyView, words) => {
      inApp(viewed({}, answering({ rows: [], noneInAnyView })));

      expect(await screen.findByText(words)).toBeInTheDocument();
    });
  });

  it("lists the rows in the read's order and counts them, and tells a search that matches none from an empty list", async () => {
    inApp(listPage({ search: "Find a pool" }));

    expect(await screen.findByText("Masters Pool")).toBeInTheDocument();
    expect(screen.getAllByRole("row").slice(1).map((row) => row.getAttribute("data-testid"))).toEqual(["pools-row-pool-1", "pools-row-pool-2"]);
    expect(screen.getByTestId("pools-table-row-count")).toHaveTextContent("2 contests");
    fireEvent.change(screen.getByTestId("pools-search"), { target: { value: "zzz" } });

    expect(screen.getByText("No contests match.")).toBeInTheDocument();
    expect(screen.queryByText("No pools yet.")).not.toBeInTheDocument();
  });

  it("links a row to its page, and gives a row whose page is gone no link", async () => {
    inApp(listPage({ row: { to: ({ id }) => (id === "pool-1" ? "/pools/1" : null) } }));

    expect(await screen.findByRole("link", { name: "Masters Pool" })).toHaveAttribute("href", "/pools/1");
    expect(screen.queryByRole("link", { name: "Derby Pool" })).not.toBeInTheDocument();
  });

  it("draws each row's actions as its menu, named by the row, and no menu for a row with none", async () => {
    const onCopy = vi.fn();
    inApp(listPage({ rowActions: ({ id }) => (id === "pool-1" ? [actionOf.opens({ label: "Copy link", opens: onCopy })] : []), rowName: ({ name }) => name }));

    await userEvent.click(await screen.findByRole("button", { name: "Actions for Masters Pool" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Copy link" }));

    expect(onCopy).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Actions for Derby Pool" })).not.toBeInTheDocument();
  });

  describe("the keyboard's place once a row's own action takes the row off the list", () => {
    /** A Delete that asks first; `onDeleted` changes what the list's read answers next. */
    const deleteOf = (onDeleted: (id: string) => void) => {
      const write = apiWrite<{ id: string }, { path: { id: string } }>(
        () => ({ mutationFn: ({ path }) => { onDeleted(path.id); return Promise.resolve(path); } }),
        { invalidates: () => [["pools"]], asks: { title: () => "Delete this pool?", sentence: () => "It is gone for good.", confirmLabel: "Delete pool", tone: "danger" }, log: { feature: "list-page-test", action: "pool.delete" } },
      );
      return (id: string) => actionOf.delete({ action: { write, request: { path: { id } } } });
    };

    /** A list whose every row can be deleted. */
    function deletablePools(names: readonly string[], props: Partial<PoolList> = {}) {
      let pools = names.map((name) => ({ id: name.toLowerCase(), name }));
      const deletes = deleteOf((id) => { pools = pools.filter((pool) => pool.id !== id); });
      inApp(listPage({ read: readOf(() => Promise.resolve({ pools })), rowActions: ({ id }) => [deletes(id)], rowName: ({ name }) => name, ...props }));
    }

    async function deletePool(name: string) {
      const user = userEvent.setup();
      (await screen.findByRole("button", { name: `Actions for ${name}` })).focus();
      await user.keyboard("{Enter}");
      await user.keyboard("{Enter}");
      screen.getByRole("button", { name: "Delete pool" }).focus();
      await user.keyboard("{Enter}");
      await waitFor(() => expect(screen.queryByText(name)).not.toBeInTheDocument());
      // The closing question and the menu give their own places back a frame later.
      await new Promise((resolve) => { setTimeout(resolve, 50); });
    }

    it("is the next row's menu, so the next one can be dealt with at once", async () => {
      deletablePools(["Masters", "Derby", "Open"]);

      await deletePool("Masters");

      expect(screen.getByRole("button", { name: "Actions for Derby" })).toHaveFocus();
    });

    it("is the menu of the row before it when the last row goes", async () => {
      deletablePools(["Masters", "Derby", "Open"]);

      await deletePool("Open");

      expect(screen.getByRole("button", { name: "Actions for Derby" })).toHaveFocus();
    });

    it("is the list's own empty words when the only row goes", async () => {
      deletablePools(["Masters"]);

      await deletePool("Masters");

      expect(screen.getByText("No pools yet.")).toHaveFocus();
    });

    it("is the first-use words when they take the place of a list that lost its only row", async () => {
      deletablePools(["Masters"], { empty: undefined, firstUse: { title: "No pools yet", body: "Create one to begin." } });

      await deletePool("Masters");

      expect(screen.getByTestId("pools-first-use")).toHaveFocus();
      expect(screen.getByTestId("pools-first-use")).toHaveTextContent("No pools yetCreate one to begin.");
    });

    it("is left alone by first-use words on a list that loads empty", async () => {
      deletablePools([], { empty: undefined, firstUse: { title: "No pools yet", body: "Create one to begin." } });

      expect(await screen.findByTestId("pools-first-use")).toBeVisible();
      expect(document.body).toHaveFocus();
    });

    it("is the next row's link when that row has no menu", async () => {
      let pools = [{ id: "masters", name: "Masters" }, { id: "derby", name: "Derby" }];
      const deletes = deleteOf((id) => { pools = pools.filter((pool) => pool.id !== id); });
      inApp(listPage({
        row: { to: ({ id }) => `/pools/${id}` },
        read: readOf(() => Promise.resolve({ pools })),
        rowActions: ({ id }) => (id === "masters" ? [deletes(id)] : []),
        rowName: ({ name }) => name,
      }));

      await deletePool("Masters");

      expect(screen.getByRole("link", { name: "Derby" })).toHaveFocus();
    });

    it("is the row's own link when the row stays and its menu goes", async () => {
      let isDone = false;
      const ends = deleteOf(() => { isDone = true; });
      inApp(listPage({
        read: readOf(() => Promise.resolve({ pools: [{ id: "masters", name: isDone ? "Masters, over" : "Masters" }, POOLS[1]] })),
        row: { to: ({ id }) => `/pools/${id}` },
        rowActions: ({ name }) => (name === "Masters" ? [ends("masters")] : []),
        rowName: ({ name }) => name,
      }));

      await deletePool("Masters");

      expect(screen.getByRole("link", { name: "Masters, over" })).toHaveFocus();
    });

    it("stays where the person put it when they had moved on before the row left", async () => {
      const client = new QueryClient();
      let pools = POOLS;
      render(
        <QueryClientProvider client={client}>
          <MemoryRouter>{listPage({ read: readOf(() => Promise.resolve({ pools })), rowActions: ({ id }) => [deleteOf(() => undefined)(id)], rowName: ({ name }) => name, search: "Find a pool" })}</MemoryRouter>
        </QueryClientProvider>,
      );
      (await screen.findByRole("button", { name: "Actions for Masters Pool" })).focus();
      const search = screen.getByRole("searchbox", { name: "Find a pool" });
      search.focus();

      pools = [POOLS[1]];
      await client.invalidateQueries();

      await waitFor(() => expect(screen.queryByText("Masters Pool")).not.toBeInTheDocument());
      expect(search).toHaveFocus();
      search.blur();
      pools = [];
      await client.invalidateQueries();
      expect(await screen.findByText("No pools yet.")).toBeInTheDocument();
      expect(document.body).toHaveFocus();
    });
  });

  describe("a row that opens a dialog", () => {
    it("reads the row's detail only once it is opened, keeps it in the link, and Back closes it", async () => {
      getContest.mockResolvedValue({ data: { contest: { name: "Masters Pool" } } });
      inApp(listPage(withDialog));

      await screen.findByText("Masters Pool");
      expect(getContest).not.toHaveBeenCalled();
      await userEvent.click(screen.getByTestId("pools-row-pool-1"));

      expect(await screen.findByText("Detail of Masters Pool")).toBeInTheDocument();
      expect(getContest).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("address")).toHaveTextContent("/pools?grid-row=pool-1");
      fireEvent.click(screen.getByText("Browser back"));

      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      expect(screen.getByTestId("address")).toHaveTextContent(/^\/pools$/);
    });

    it("leaves the page on the next Back once a row opened from the list has been closed", async () => {
      getContest.mockResolvedValue({ data: { contest: { name: "Masters Pool" } } });
      inApp(listPage(withDialog));
      await userEvent.click(await screen.findByTestId("pools-row-pool-1"));
      await screen.findByText("Detail of Masters Pool");

      await userEvent.click(screen.getByRole("button", { name: "Close modal" }));

      await waitFor(() => expect(screen.getByTestId("address")).toHaveTextContent(/^\/pools$/));
      fireEvent.click(screen.getByText("Browser back"));
      await waitFor(() => expect(screen.getByTestId("address")).toHaveTextContent(/^\/home$/));
    });

    it("closes once however often the dialog asks, so a close after Back does not leave the page", async () => {
      let closeLate: () => void = () => undefined;
      inApp(listPage({ row: { dialog: (rowId, close) => {
        closeLate = close;
        return <p>Open {rowId}</p>;
      } } }));
      await userEvent.click(await screen.findByTestId("pools-row-pool-1"));
      await screen.findByText("Open pool-1");
      const closeOfOpenDialog = closeLate;

      fireEvent.click(screen.getByText("Browser back"));
      await waitFor(() => expect(screen.queryByText("Open pool-1")).not.toBeInTheDocument());
      closeOfOpenDialog();

      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(screen.getByTestId("address")).toHaveTextContent(/^\/pools$/);
    });

    it("opens the row a link names though the list does not hold it, and closing takes it out of the link", async () => {
      getContest.mockResolvedValue({ data: { contest: { name: "Finished Pool" } } });
      inApp(listPage(withDialog), "/pools?grid-row=pool-9&show=all");

      expect(await screen.findByText("Detail of Finished Pool")).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Close modal" }));

      await waitFor(() => expect(screen.getByTestId("address")).toHaveTextContent(/^\/pools\?show=all$/));
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it("lets the dialog say the row a link names is not there", async () => {
      getContest.mockResolvedValue({ error: { error: { code: "CONTEST_NOT_FOUND", kind: 'NOT_FOUND', message: "x" } }, status: 404 });
      inApp(listPage(withDialog), "/pools?grid-row=gone");

      expect(await screen.findByTestId("pool-detail-error")).toBeInTheDocument();
    });
  });

  it("draws one Create button at the end of the header's actions, to the page it names", async () => {
    inApp(listPage({ create: { label: "Create pool", to: "/pools/new" }, header: { title: "Pools", actions: [actionOf.goes({ label: "Types", to: "/types" })] }, read: readOf(none) }));

    await screen.findByText("No pools yet.");
    expect(screen.getAllByRole("link", { name: "Create pool" })).toHaveLength(1);
    expect(within(screen.getByTestId("pools-header-actions")).getAllByRole("link").map((link) => link.textContent)).toEqual(["Types", "Create pool"]);
    expect(screen.getByTestId("pools-create")).toHaveAttribute("href", "/pools/new");
  });

  it("holds a row's edit dialog on the loading line while the list is read again, and opens it on the latest answer, never the one left from before a save", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(["pools"], { pools: [{ id: "pool-1", name: "Before the save" }] });
    void client.invalidateQueries({ queryKey: ["pools"], refetchType: "none" });
    let answer: (pools: { pools: Pool[] }) => void = () => undefined;
    const read = readOf(() => new Promise<{ pools: Pool[] }>((resolve) => { answer = resolve; }));
    const write = apiWrite(() => ({ mutationFn: (request: { body: { name: string } }) => Promise.resolve(request.body) }), { invalidates: () => [], log: { feature: "list-page-test", action: "pool.rename" } });
    /** Edits a pool's name from the list's own answer, as a row's dialog on a list that already holds it does. */
    function RenamePool({ close, rowId }: { close: () => void; rowId: string }) {
      const { data: pool } = useQuery({ ...read, staleTime: Number.POSITIVE_INFINITY, select: ({ pools }) => pools.find(({ id }) => id === rowId) });
      if (pool === undefined) return null;
      return (
        <FormDialog
          fields={(field) => [field.text("name", { label: "Pool name" })]}
          onClose={close}
          open
          request={(body) => ({ body })}
          schema={z.object({ name: z.string().min(1).max(40) })}
          testId="rename-pool"
          title="Rename pool"
          values={{ name: pool.name }}
          write={write}
        />
      );
    }
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/pools?grid-row=pool-1"]}>
          {listPage({ read, row: { dialog: (rowId, close) => <RenamePool close={close} rowId={rowId} /> } })}
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByTestId("rename-pool-loading")).toBeVisible();
    expect(screen.queryByLabelText("Pool name")).not.toBeInTheDocument();

    answer({ pools: [{ id: "pool-1", name: "After the save" }] });

    expect(await screen.findByLabelText("Pool name")).toHaveValue("After the save");
  });

  it("opens the create dialog from the one Create button and closes it when the dialog says so", async () => {
    inApp(listPage({ create: { label: "Create pool", dialog: (close) => <button onClick={close} type="button">Done</button> } }));
    expect(screen.queryByText("Done")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Create pool" }));
    await userEvent.click(screen.getByText("Done"));

    expect(screen.queryByText("Done")).not.toBeInTheDocument();
  });

  it("keeps two lists' open rows and sorts apart in one link, each under its own key", async () => {
    const dialog = (list: string) => ({ row: { dialog: (rowId: string) => <p>{list} shows {rowId}</p> } });
    inApp(
      <>
        {listPage({ ...dialog("First"), testId: "first", urlKey: "first" })}
        {listPage({ ...dialog("Second"), read: readOf(there, "others"), testId: "second", urlKey: "second" })}
      </>,
    );

    fireEvent.click(within(await screen.findByTestId("second-table")).getByTestId("data-grid-sort-name"));
    await userEvent.click(screen.getByTestId("second-row-pool-2"));

    expect(await screen.findByText("Second shows pool-2")).toBeInTheDocument();
    expect(screen.queryByText(/First shows/)).not.toBeInTheDocument();
    const address = new URLSearchParams(screen.getByTestId("address").textContent.split("?")[1]);
    expect([...address.keys()].sort()).toEqual(["second", "second-row"]);
  });

  it("draws the same list as a section, its Create and (i) in the title bar that stays while the rows load", async () => {
    inApp(
      <ListSection<Pool>
        columns={COLUMNS} create={{ label: "Create pool", to: "/pools/new" }} empty="No pools yet." help="Closed pools are not here."
        read={readOf(there)} rowNoun="page.shared.gridRowContest" testId="pools" title="Your pools"
      />,
    );

    const section = within(screen.getByRole("region", { name: "Your pools" }));
    expect(section.getByTestId("pools-loading")).toBeInTheDocument();
    expect(section.getAllByRole("link", { name: "Create pool" })).toHaveLength(1);
    expect(section.getByTestId("pools-help")).toBeInTheDocument();
    expect(await section.findByText("Masters Pool")).toBeInTheDocument();
  });

  it("takes a named generated read as it is, and says a refused one with no Try again", async () => {
    listContests.mockResolvedValue({ error: { error: { code: "LEAGUE_MEMBERSHIP_REQUIRED", kind: 'NO_ACCESS', message: "x" } }, status: 403 });
    inApp(listPage({ read: queryOptions({ ...listCurrentContestsOptions({ path: { id: "league-1" } }), select: (answer) => answer.contests, retry: false }) }));

    expect(await screen.findByTestId("pools-error")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
  });

  it("does not compile with a menu that has no name, an empty line beside views, or a search in the header", () => {
    const views = { label: "Pools to show", param: "show", choices: [{ label: "Open", value: "open", empty: "None open." }, { label: "Closed", value: "closed", empty: "None closed." }] } as const;
    const refusedByTypes = () => (
      <>
        {/* @ts-expect-error -- a menu needs the row's name */}
        <ListPage<Pool> {...LIST} rowActions={() => []} />
        {/* @ts-expect-error -- each view has its own empty line */}
        <ListPage<Pool> {...LIST} views={views} />
        {/* @ts-expect-error -- the list has its own search */}
        <ListPage<Pool> {...LIST} header={{ title: "Pools", search: <input /> }} />
      </>
    );
    expect(refusedByTypes).toBeTypeOf("function");
  });
});

describe("a list whose rows have no id", () => {
  type Season = { year: number; note: string };
  const SEASONS: Season[] = [{ year: 2026, note: "This year" }, { year: 2025, note: "Last year" }];
  const LISTED = {
    columns: [{ accessorKey: "note", header: "Season", meta: { type: { kind: "name" } } }] as DataGridColumns<Season>,
    empty: "No seasons yet.",
    header: { title: "Seasons" },
    read: queryOptions({ queryKey: ["seasons"], queryFn: () => Promise.resolve(SEASONS) }),
    rowNoun: "page.shared.gridRowYear",
    testId: "seasons",
  } as const;
  const seasons = (
    <ListPage<Season>
      {...LISTED}
      row={{ dialog: (rowId, close) => <Modal onOpenChange={close} open title={`Season ${rowId}`}>Details</Modal> }}
      rowActions={({ year }) => [actionOf.goes({ label: "Open season", to: `/seasons/${String(year)}`, testId: "open-season" })]}
      rowId={({ year }) => String(year)}
      rowName={({ note }) => note}
      urlKey="seasons"
    />
  );

  it("opens the row by the key it was given, and keeps that key in the link", async () => {
    inApp(seasons);

    await userEvent.setup().click(within(await screen.findByTestId("seasons-row-2025")).getByRole("button", { name: "Open details" }));

    expect(await screen.findByRole("dialog", { name: "Season 2025" })).toBeInTheDocument();
    expect(screen.getByTestId("address")).toHaveTextContent("seasons-row=2025");
  });

  it("tells each row's menu apart by that key", async () => {
    inApp(seasons);

    expect(await screen.findByTestId("seasons-actions-2025")).toHaveAccessibleName("Actions for Last year");
    expect(screen.getByTestId("seasons-actions-2026")).toHaveAccessibleName("Actions for This year");
  });

  it("opens the row its link names", async () => {
    inApp(seasons, "/seasons?seasons-row=2026");

    expect(await screen.findByRole("dialog", { name: "Season 2026" })).toBeInTheDocument();
  });

  it("holds by type: a row with no id must say what tells it apart, and a row with one may not", () => {
    // @ts-expect-error a season has no id, so the list asks for `rowId`
    const withoutKey = <ListPage<Season> {...LISTED} />;
    // @ts-expect-error a pool has an id, so there is never a second key
    const withSecondKey = <ListPage<Pool> {...LIST} rowId={({ name }: Pool) => name} />;

    expect([withoutKey, withSecondKey]).toHaveLength(2);
  });
});
