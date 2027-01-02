import { ContestStatus, ContestStatusOrder, PickOutcome } from "@poolmaster/contract";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ColumnDef } from "@tanstack/react-table";
import { MemoryRouter, useLocation, useNavigate } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DataGrid } from "./data-grid";
import { EnumBadge } from "./enum-badge";

type Row = { id: string; name: string; team: string | null; status: ContestStatus | null; place: number | null; placeText: string | null };

const ROWS: Row[] = [
  { id: "a", name: "Birdie Machine", team: "Casey Crushers", status: ContestStatus.COMPLETED, place: 10, placeText: "T10" },
  { id: "b", name: "Bogey Train", team: null, status: ContestStatus.OPEN, place: 2, placeText: "2" },
  { id: "c", name: "Chip Shots", team: "Bandits", status: null, place: null, placeText: null },
];

type Named = Extract<NonNullable<NonNullable<ColumnDef<Row>["meta"]>["type"]>, { kind: "name" }>;

function nameColumn(options: Omit<Named, "kind"> = {}, pinned?: "start"): ColumnDef<Row> {
  return { accessorKey: "name", header: "Entry", meta: { pinned, type: { kind: "name", ...options } } };
}
const teamLine = (row: Row) => (row.team === null ? null : { kind: "text", text: row.team } as const);
const STATUS: ColumnDef<Row> = { accessorKey: "status", header: "Status", meta: { type: { kind: "status", enumName: "ContestStatus", order: ContestStatusOrder } } };
const PLACE: ColumnDef<Row> = { accessorKey: "place", header: "Place", meta: { type: { kind: "figure", text: (row) => row.placeText } } };

function Address() {
  return <span data-testid="address">{useLocation().pathname}</span>;
}

function renderGrid(columns: ColumnDef<Row>[], getRowLink?: (row: Row) => string | null) {
  render(
    <MemoryRouter>
      <DataGrid
        columns={columns}
        data={ROWS}
        emptyMessage="No rows."
        getRowId={(row) => row.id}
        getRowLink={getRowLink}
        rowNoun="page.shared.gridRowEntry"
        rowTestId={(row) => `row-${row.id}`}
        search={{ label: "Find an entry" }}
        tableTestId="board"
      />
      <Address />
    </MemoryRouter>,
  );
}

function shownRows() {
  return screen.queryAllByTestId(/^row-/).map((row) => row.getAttribute("data-testid")?.slice(4));
}

describe("enum column", () => {
  const WORDS: Record<string, string> = { OPEN: "Open to all", ACTIVE: "Under way", COMPLETED: "All done", DRAFT: "Not ready" };
  const inWords: ColumnDef<Row> = { accessorKey: "status", header: "Status", meta: { type: { kind: "enum", order: ContestStatusOrder, label: (value) => WORDS[value] ?? "?" } } };

  it("says the column's own words for the value, never the API's code, and a dash for a row with none", () => {
    renderGrid([inWords]);

    for (const row of ROWS) {
      expect(screen.getByTestId(`row-${row.id}`)).toHaveTextContent(row.status === null ? "—" : WORDS[row.status]);
    }
  });

  it("says every value of a cell that holds several, in the words its filter lists", () => {
    renderGrid([{ id: "issues", header: "Issues", accessorFn: () => ["SYNC", "LINK"], meta: { type: { kind: "enum", manyPerCell: true, values: [{ value: "LINK", label: "Linking" }, { value: "SYNC", label: "Sync" }] } } }]);

    expect(screen.getByTestId(`row-${ROWS[0].id}`)).toHaveTextContent("Sync, Linking");
  });
});

/** A date with a one-digit day, under a name or a text. */
const startsOn = () => ({ kind: "date", value: "2027-04-08" } as const);

describe("name column", () => {
  it("pads the day of a date in the line under the name, as the grid's own date columns do", () => {
    renderGrid([nameColumn({ detail: startsOn })]);

    expect(screen.getByTestId("board-name-a-detail")).toHaveTextContent(/^Apr 08, 2027$/);
  });

  it("links the name to its page and draws its supporting fact under it, and no line for a row with none", () => {
    renderGrid([nameColumn({ detail: teamLine, to: (row) => `/entries/${row.id}` })]);

    expect(screen.getByRole("link", { name: "Birdie Machine" })).toHaveAttribute("href", "/entries/a");
    expect(screen.getByTestId("board-name-a-detail")).toHaveTextContent("Casey Crushers");
    expect(screen.queryByTestId("board-name-b-detail")).not.toBeInTheDocument();
  });

  it.each(["name", "text"] as const)("draws the line under a %s as a problem only when the API says it is one", (kind) => {
    const detail = (row: Row) => ({ kind: "text" as const, isProblem: row.id === "a", text: `Email for ${row.id}` });
    renderGrid([kind === "name" ? nameColumn({ detail }) : { accessorFn: (row) => row.id, id: "name", header: "Id", meta: { type: { kind, detail } } }]);

    const problem = screen.getByTestId("board-name-a-detail");
    const ordinary = screen.getByTestId("board-name-b-detail");
    expect(problem).toHaveTextContent("Email for a");
    expect(problem).toHaveAttribute("data-problem", "true");
    expect(ordinary).not.toHaveAttribute("data-problem");
  });

  it("draws a plain name when the column gives it nowhere to go", () => {
    renderGrid([nameColumn()]);

    expect(screen.getByTestId("board-name-a")).toHaveTextContent("Birdie Machine");
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("marks only the viewer's own row Yours", () => {
    renderGrid([nameColumn({ isMine: (row) => row.id === "b" })]);

    expect(within(screen.getByTestId("row-b")).getByText("Yours")).toBeInTheDocument();
    expect(screen.getAllByText("Yours")).toHaveLength(1);
  });

  it("opens the (i)'s card about its row, drawing no card before then and no (i) for a row that has none", async () => {
    const Card = vi.fn(({ id }: { id: string }) => <p>{`Team of ${id}`}</p>);
    renderGrid([nameColumn({ peek: (row) => (row.team ? { children: <Card id={row.id} />, label: `About ${row.name}`, testId: `peek-${row.id}` } : null) })]);

    expect(Card).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "About Bogey Train" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "About Birdie Machine" }));

    expect(await screen.findByText("Team of a")).toBeInTheDocument();
  });

  it("gives a name whole on hover in a pinned column only, where it may be cut short", () => {
    renderGrid([nameColumn({ detail: teamLine }, "start"), { ...nameColumn(), id: "loose" }]);

    expect(screen.getByTestId("board-name-a")).toHaveAttribute("title", "Birdie Machine");
    expect(screen.getByTestId("board-loose-a")).not.toHaveAttribute("title");
  });

  it("finds a row in the search by its name, the line under it or the words the column adds", async () => {
    renderGrid([nameColumn({ alsoFoundBy: (row) => (row.id === "b" ? "Hidden Owner" : null), detail: teamLine })]);
    const search = screen.getByRole("searchbox", { name: "Find an entry" });

    await userEvent.type(search, "crush");
    expect(shownRows()).toEqual(["a"]);
    await userEvent.clear(search);
    await userEvent.type(search, "hidden");
    expect(shownRows()).toEqual(["b"]);
    await userEvent.clear(search);
    await userEvent.type(search, "chip");
    expect(shownRows()).toEqual(["c"]);
  });

  it("finds a row by the words the column adds when the column's text header is its id", async () => {
    renderGrid([{ accessorFn: (row) => row.name, header: "Entry", meta: { type: { kind: "name", alsoFoundBy: (row) => (row.id === "b" ? "Hidden Owner" : null) } } }]);

    await userEvent.type(screen.getByRole("searchbox", { name: "Find an entry" }), "hidden");

    expect(shownRows()).toEqual(["b"]);
  });

  it("filters Contains through all its words, and Starts with by the name alone", async () => {
    renderGrid([nameColumn({ detail: teamLine })]);

    await userEvent.click(screen.getByTestId("data-grid-filter-name"));
    await userEvent.type(screen.getByTestId("data-grid-filter-name-term"), "b");
    fireEvent.click(screen.getByTestId("data-grid-filter-name-apply"));
    expect(shownRows()).toEqual(["a", "b", "c"]);

    await userEvent.click(screen.getByTestId("data-grid-filter-name"));
    await userEvent.selectOptions(screen.getByTestId("data-grid-filter-name-match"), "startsWith");
    fireEvent.click(screen.getByTestId("data-grid-filter-name-apply"));
    expect(shownRows()).toEqual(["a", "b"]);
  });

  it("carries the row's own link when the rows open a page, with its (i) outside the link", async () => {
    renderGrid([nameColumn({ peek: (row) => ({ children: null, label: `About ${row.name}`, testId: `peek-${row.id}` }) }), PLACE], (row) => `/entries/${row.id}`);

    const link = screen.getByRole("link", { name: "Birdie Machine" });
    expect(link).toHaveAttribute("href", "/entries/a");
    expect(within(link).queryByRole("button")).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId("board-place-a"));

    expect(screen.getByTestId("address")).toHaveTextContent("/entries/a");
  });
});

describe("status column", () => {
  it("draws the API's status as its badge in the enum's words and colour, and nothing for a row with none", () => {
    renderGrid([STATUS]);
    render(<EnumBadge enum="ContestStatus" testId="badge" value={ContestStatus.COMPLETED} />);

    expect(screen.getByTestId("board-status-a")).toHaveTextContent("Final");
    expect(screen.getByTestId("board-status-a")).toHaveAttribute("data-tone", screen.getByTestId("badge").getAttribute("data-tone"));
    expect(screen.queryByTestId("board-status-c")).not.toBeInTheDocument();
  });

  it("filters by ticking the enum's values in its own words, and sorts in its order with blanks last", () => {
    renderGrid([STATUS]);

    fireEvent.click(screen.getByTestId("data-grid-sort-status"));
    expect(shownRows()).toEqual(["b", "a", "c"]);

    fireEvent.click(screen.getByTestId("data-grid-filter-status"));
    fireEvent.click(screen.getByRole("checkbox", { name: "Final" }));
    fireEvent.click(screen.getByTestId("data-grid-filter-status-apply"));
    expect(shownRows()).toEqual(["b"]);
  });
});

describe("figure column", () => {
  it("shows the API's text, and a dash while there is none", () => {
    renderGrid([PLACE]);

    expect(screen.getByTestId("board-place-a")).toHaveTextContent("T10");
    expect(screen.getByTestId("board-place-c")).toHaveTextContent("—");
  });

  it("sorts by the number behind the text, 2 before T10, with blanks last", () => {
    renderGrid([PLACE]);

    fireEvent.click(screen.getByTestId("data-grid-sort-place"));

    expect(shownRows()).toEqual(["b", "a", "c"]);
  });
});

const WINS: ColumnDef<Row> = {
  id: "wins",
  accessorFn: (row) => row.place ?? 0,
  header: "1st",
  meta: { type: { kind: "count", label: (row) => `Show the contests ${row.name} won`, to: (row) => `/season?team=${row.id}&place=1` } },
};

describe("count column", () => {
  const PLAYED: ColumnDef<Row> = {
    id: "played",
    accessorFn: () => 12,
    header: "Played",
    meta: { type: { kind: "count", label: (row) => `Show the contests ${row.name} played`, to: (row) => `/season?team=${row.id}` } },
  };

  function WholeAddress() {
    const { pathname, search } = useLocation();
    return <span data-testid="address">{pathname}{search}</span>;
  }
  function renderCounts(...history: string[]) {
    render(
      <MemoryRouter initialEntries={history} initialIndex={history.length - 1}>
        <DataGrid columns={[WINS, PLAYED]} data={ROWS} emptyMessage="None" getRowId={(row) => row.id} rowNoun="page.shared.gridRowEntry" rowTestId={(row) => `row-${row.id}`} urlKey="standings" />
        <WholeAddress />
        <BackLink />
      </MemoryRouter>,
    );
  }
  function BackLink() {
    const navigate = useNavigate();
    return <button onClick={() => void navigate(-1)} type="button">Go back</button>;
  }
  const count = (name: string) => screen.getByRole("link", { name });

  it("links a count above 0 to what it counts under its label, and draws a 0 as None that opens nothing", () => {
    renderCounts("/season");

    expect(count("Show the contests Birdie Machine won")).toHaveTextContent("10");
    expect(screen.queryByRole("link", { name: "Show the contests Chip Shots won" })).not.toBeInTheDocument();
    expect(within(screen.getByTestId("data-grid-wins-c")).getByText("None")).toBeInTheDocument();
  });

  it("marks as current only the count whose address is the one shown, in whatever order its query is written", () => {
    renderCounts("/season?place=1&team=a");

    expect(count("Show the contests Birdie Machine won")).toHaveAttribute("aria-current", "true");
    expect(screen.getAllByRole("link").filter((link) => link.hasAttribute("aria-current"))).toHaveLength(1);
  });

  it("marks none as current on an address that narrows to something else", () => {
    renderCounts("/other?team=a&place=1");

    expect(screen.getAllByRole("link").filter((link) => link.hasAttribute("aria-current"))).toHaveLength(0);
  });

  it("replaces the address when followed, so Back leaves the page, and stays as it is when followed again", async () => {
    renderCounts("/before", "/season");

    await userEvent.click(count("Show the contests Birdie Machine won"));
    await userEvent.click(count("Show the contests Birdie Machine won"));
    expect(screen.getByTestId("address")).toHaveTextContent("/season?team=a&place=1");
    expect(count("Show the contests Birdie Machine won")).toHaveAttribute("aria-current", "true");

    await userEvent.click(screen.getByRole("button", { name: "Go back" }));
    expect(screen.getByTestId("address")).toHaveTextContent("/before");
  });

  it("sorts by size, and keeps the grid's sort when a count is followed, which stays the one marked", async () => {
    renderCounts("/season");

    await userEvent.click(screen.getByRole("button", { name: /^1st/ }));
    expect(shownRows()).toEqual(["c", "b", "a"]);

    await userEvent.click(count("Show the contests Birdie Machine played"));
    expect(shownRows()).toEqual(["c", "b", "a"]);
    expect(count("Show the contests Birdie Machine played")).toHaveAttribute("aria-current", "true");
  });

  it("leaves the grid's sort behind when a count opens another page", async () => {
    renderCounts("/standings");

    await userEvent.click(screen.getByRole("button", { name: /^1st/ }));
    expect(screen.getByTestId("address")).toHaveTextContent(/^\/standings\?standings=/);

    await userEvent.click(count("Show the contests Birdie Machine won"));
    expect(screen.getByTestId("address")).toHaveTextContent(/^\/season\?team=a&place=1$/);
  });
});

describe("team column", () => {
  const TEAM: ColumnDef<Row> = {
    accessorKey: "team",
    header: "Team",
    meta: { type: { kind: "team", outcome: (row) => (row.id === "a" ? PickOutcome.CORRECT : PickOutcome.BUSTED), seed: (row) => row.place } },
  };

  it("draws the row's team with its seed and its pick's mark, read-only, and a dash for a row with none", () => {
    renderGrid([TEAM]);

    expect(screen.getByTestId("board-team-a")).toHaveTextContent("10Casey Crushers");
    expect(screen.getByTestId("board-team-a")).toHaveAttribute("data-mark", "right");
    expect(screen.getByTestId("board-team-c")).toHaveTextContent("Bandits");
    expect(screen.getByTestId("board-team-c")).toHaveAttribute("data-mark", "wrong");
    expect(within(screen.getByTestId("board-team-a")).queryByRole("button")).not.toBeInTheDocument();
    expect(screen.getByTestId("board-team-b")).toHaveTextContent("—");
  });

  it("sorts by the team's name, a row with none last", async () => {
    renderGrid([TEAM]);

    await userEvent.click(screen.getByRole("button", { name: /^Team/ }));

    expect(shownRows()).toEqual(["c", "a", "b"]);
  });
});

describe("a column list that asks for two things at once", () => {
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
  afterEach(() => {
    consoleError.mockClear();
  });

  it("is refused when a kind the grid draws brings a cell of its own", () => {
    expect(() => renderGrid([{ ...PLACE, cell: () => "1st" }])).toThrow('The grid draws a "figure" column, so "place" gives no cell of its own.');
    expect(() => renderGrid([{ ...WINS, cell: () => "1" }])).toThrow('The grid draws a "count" column, so "wins" gives no cell of its own.');
  });

  it("is refused when a count is the cell that carries the row's link, and not when a name is", () => {
    expect(() => renderGrid([WINS, nameColumn()], () => "/b")).toThrow('The rows link from their first cell (getRowLink), so the count column "wins" is not the first.');
    expect(() => renderGrid([nameColumn(), WINS], () => "/b")).not.toThrow();
  });

  it("is refused when the name links in a grid whose rows already link", () => {
    expect(() => renderGrid([nameColumn({ to: () => "/a" })], () => "/b")).toThrow('The rows already link (getRowLink), so the name column "name" gives no `to`.');
  });
});

describe("text column with a line under it", () => {
  it("pads the day of a date in that line, as the grid's own date columns do", () => {
    renderGrid([{ accessorFn: () => "Row", id: "note", header: "Note", meta: { type: { kind: "text", detail: startsOn } } }]);

    expect(screen.getByTestId("board-note-a-detail")).toHaveTextContent(/^Apr 08, 2027$/);
  });

  const placedAt = "2027-04-08T12:35:00.000Z";
  const team: ColumnDef<Row> = {
    accessorFn: (row) => row.team ?? "No team",
    id: "team",
    header: "Team",
    meta: { type: { kind: "text", detail: (row) => (row.team === null ? null : { kind: "labelledDate", label: "Joined", value: placedAt }) } },
  };

  it("draws its supporting fact under the words, a labelled date as one phrase in the viewer's own date style, and no line for a row with none", () => {
    renderGrid([team]);

    expect(screen.getByTestId("board-team-a")).toHaveTextContent("Casey Crushers");
    expect(screen.getByTestId("board-team-a-detail")).toHaveTextContent(/^Joined Apr 8, 2027, \d+:35/);
    expect(screen.queryByTestId("board-team-b-detail")).not.toBeInTheDocument();
    expect(screen.getByText("No team")).toBeInTheDocument();
  });

  it("finds a row in the search by its words and by a line of words, never by a date's label", async () => {
    renderGrid([team, { accessorFn: () => "Row", id: "note", header: "Note", meta: { type: { kind: "text", detail: (row) => ({ kind: "text", text: `Note ${row.id}` }) } } }]);
    const search = screen.getByRole("searchbox", { name: "Find an entry" });

    await userEvent.type(search, "note b");
    expect(shownRows()).toEqual(["b"]);
    await userEvent.clear(search);
    await userEvent.type(search, "bandits");
    expect(shownRows()).toEqual(["c"]);
    await userEvent.clear(search);
    await userEvent.type(search, "joined");
    expect(shownRows()).toEqual([]);
  });

  it("folds under the name on a phone, the same words and line after the name's own, and stands as its own column from sm up", () => {
    const folding = { ...team, meta: { ...team.meta, screen: "foldsUnderName" } } as ColumnDef<Row>;
    renderGrid([nameColumn({ detail: (row) => ({ kind: "text", text: `Entry ${row.id}` }) }), folding], (row) => `/entries/${row.id}`);

    const folded = screen.getByTestId("board-team-a-folded");
    expect(folded).toHaveAttribute("data-screen", "phone");
    expect(folded).toHaveTextContent(/^Casey CrushersJoined Apr 8, 2027, /);
    expect(screen.getByTestId("board-name-a-detail").compareDocumentPosition(folded)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(within(screen.getByRole("link", { name: "Birdie Machine" })).queryByText("Casey Crushers")).not.toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: /Team/ })).toHaveAttribute("data-screen", "wide");
    expect(screen.getAllByRole("cell", { name: /^Casey Crushers/ })[0]).toHaveAttribute("data-screen", "wide");
  });

  it("refuses, while developing, two columns that fold under the name, and one that folds with no name to fold under", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const folding = (id: string): ColumnDef<Row> => ({ ...team, id, meta: { ...team.meta, screen: "foldsUnderName" } });

    expect(() => renderGrid([nameColumn(), folding("team"), folding("club")])).toThrow("One column folds under the name on a phone, and these all ask to: team, club.");
    expect(() => renderGrid([folding("team")])).toThrow('"team" folds under the name on a phone, and the grid has no name column.');
  });
});
