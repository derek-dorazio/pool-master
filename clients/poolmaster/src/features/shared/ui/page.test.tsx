import type { ApiErrorKind } from "@poolmaster/contract";
import { QueryClient, QueryClientProvider, queryOptions } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/errors";
import { Page, PageByRead } from "./page";
import { yearPickerProps } from "./year-picker-props";
import { refusedByTheApi } from "@/test/refused-by-the-api";

type Team = { name: string };

/** Stands in for a generated read and its named options: the answer is an envelope, and `select` unwraps it. */
function readOf(name: string, send: () => Promise<{ team: Team }>) {
  return queryOptions({ queryKey: [name], queryFn: send, select: (answer) => answer.team, retry: false });
}

const there = (name: string) => () => Promise.resolve({ team: { name } });
const waiting = () => new Promise<{ team: Team }>(() => undefined);
const refused = (kind: ApiErrorKind) => (): Promise<{ team: Team }> => Promise.reject(refusedByTheApi(kind));

function inApp(children: ReactNode) {
  const client = new QueryClient();
  render(<QueryClientProvider client={client}><MemoryRouter>{children}</MemoryRouter></QueryClientProvider>);
}

const allTeams = { back: { label: "All teams", to: "/teams" } };
const home = { back: { label: "Home", to: "/" } };

function teamPage(send: () => Promise<{ team: Team }>, header = (team: Team) => ({ title: team.name })) {
  return (
    <Page header={header} reads={readOf("team", send)} testId="team" wayBack={allTeams}>
      {(team) => <p>{team.name} owners</p>}
    </Page>
  );
}

describe("Page", () => {
  it("draws its header above its sections and needs no reads", () => {
    render(<Page header={{ title: "Plans" }} testId="plans"><p>Compare</p></Page>);

    expect(screen.getByRole("heading", { level: 1, name: "Plans" })).toBeInTheDocument();
    const section = screen.getByText("Compare");
    expect(screen.getByTestId("plans-header").compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("draws the header's facts by their kind, words as words and a status as its badge", () => {
    render(
      <Page header={{ title: "Sharks", facts: [{ kind: "text", text: "2 owners" }, { kind: "status", enumName: "SquadStatus", value: "INACTIVE" }] }} testId="team">
        {null}
      </Page>,
    );

    const facts = within(screen.getByTestId("team-header-meta"));
    expect(facts.getByText("2 owners")).toBeInTheDocument();
    expect(facts.getByText("Inactive")).toBeInTheDocument();
  });

  it("keeps each fact an element of its own, so the header can put a dot between two in words", () => {
    render(<Page header={{ title: "Sharks", facts: [{ kind: "text", text: "2 owners" }, { kind: "text", text: "3 entries" }] }} testId="team">{null}</Page>);

    expect(screen.getByText("2 owners")).toBeInTheDocument();
    expect(screen.getByText("3 entries")).toBeInTheDocument();
  });

  it("draws the picker for the whole page under the title, given with the header's facts", () => {
    const onChange = vi.fn();
    const picker = yearPickerProps({ onChange, value: 2026, years: [{ year: 2026 }, { year: 2025 }] });
    render(<Page header={{ title: "Championships", picker }} testId="season">{null}</Page>);

    fireEvent.change(within(screen.getByTestId("season-header")).getByRole("combobox", { name: "Season" }), { target: { value: "2025" } });

    expect(onChange).toHaveBeenCalledWith(2025);
  });

  it("draws the picker a header worked from its reads gives, once they are there", async () => {
    inApp(teamPage(there("Sharks"), (team) => ({ title: team.name, picker: yearPickerProps({ onChange: () => undefined, value: 2026, years: [{ year: 2026 }] }) })));

    expect(screen.queryByRole("combobox", { name: "Season" })).not.toBeInTheDocument();
    expect(await screen.findByRole("combobox", { name: "Season" })).toHaveValue("2026");
  });

  it("holds the header's place over the loading line, asking for no header or sections, while its read waits", () => {
    const header = vi.fn((team: Team) => ({ title: team.name }));
    inApp(teamPage(waiting, header));

    expect(screen.getByTestId("team-header")).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByTestId("team-loading")).toBeInTheDocument();
    expect(header).not.toHaveBeenCalled();
  });

  it("puts one failed line with Try again under the header's place when the read goes wrong, and the page in when it lands", async () => {
    const send = vi.fn(refused("INTERNAL"));
    inApp(teamPage(send));

    expect(await screen.findByTestId("team-error")).toBeInTheDocument();
    expect(screen.getByTestId("team-header")).toHaveAttribute("aria-hidden", "true");
    send.mockImplementation(there("Sharks"));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByRole("heading", { level: 1, name: "Sharks" })).toBeInTheDocument();
    expect(screen.getByText("Sharks owners")).toBeInTheDocument();
  });

  it.each([
    { kind: "NOT_FOUND", part: "not-found", title: "We can't find this." },
    { kind: "NO_ACCESS", part: "no-access", title: "You don't have access to this." },
  ] as const)("is a status page with one way on and no Try again when the API answers $kind", async ({ kind, part, title }) => {
    inApp(teamPage(refused(kind)));

    expect(await screen.findByTestId(`team-${part}`)).toHaveTextContent(title);
    expect(screen.getByRole("link", { name: "All teams" })).toHaveAttribute("href", "/teams");
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
    expect(screen.queryByTestId("team-header")).not.toBeInTheDocument();
  });

  it("leads where the read that is not there leads, with that read's own words", async () => {
    inApp(
      <Page
        header={({ team }) => ({ title: team.name })}
        reads={{ league: readOf("league", there("Big Dawgs")), team: readOf("team", refused("NOT_FOUND")) }}
        testId="team"
        wayBack={{ league: home, team: { ...allTeams, notFound: { title: "This member isn't in this league", body: "They may have left." } } }}
      >
        {() => null}
      </Page>,
    );

    expect(await screen.findByTestId("team-not-found")).toHaveTextContent("This member isn't in this league");
    expect(screen.getByRole("link")).toHaveAttribute("href", "/teams");
  });

  it("says no access in the shared words even where the page words not found, since the API told them apart", async () => {
    inApp(
      <Page
        header={(team) => ({ title: team.name })}
        reads={readOf("team", refused("NO_ACCESS"))}
        testId="team"
        wayBack={{ ...allTeams, notFound: { title: "This member isn't in this league", body: "They may have left." } }}
      >
        {() => null}
      </Page>,
    );

    expect(await screen.findByTestId("team-no-access")).not.toHaveTextContent("isn't in this league");
  });

  it("does not compile without a way back for its reads, or with its fact line drawn by the page", () => {
    const refusedByTypes = () => (
      <>
        {/* @ts-expect-error -- reads without a way back */}
        <Page header={(team: Team) => ({ title: team.name })} reads={readOf("team", waiting)} testId="team">{() => null}</Page>
        {/* @ts-expect-error -- a drawn fact line */}
        <Page header={{ title: "Plans", meta: <span>2 owners</span> }} testId="plans">{null}</Page>
      </>
    );
    expect(refusedByTypes).toBeTypeOf("function");
  });
});

describe("Page, after Try again", () => {
  it("moves the keyboard to the start of what loaded, where the failed line was", async () => {
    inApp(teamPage(vi.fn(there("Sharks")).mockRejectedValueOnce(new ApiError({}, 500))));
    const button = await screen.findByRole("button", { name: "Try again" });
    button.focus();
    fireEvent.click(button);

    await screen.findByText("Sharks owners");
    expect(screen.getByText("Loaded.")).toHaveFocus();
  });
});

describe("PageByRead", () => {
  const byRead = (send: () => Promise<{ team: Team }>) => (
    <PageByRead failed="We couldn't load this team." loading="Loading this team..." reads={readOf("team", send)} testId="address" wayBack={allTeams}>
      {(team) => <Page header={{ title: team.name }} testId={team.name === "Sharks" ? "sharks" : "others"}><p>Its page</p></Page>}
    </PageByRead>
  );

  it("draws the page its data asks for and nothing around it, so the page has one header", async () => {
    inApp(byRead(there("Sharks")));

    expect(await screen.findByTestId("sharks")).toHaveTextContent("Its page");
    expect(screen.getAllByRole("banner")).toHaveLength(1);
    expect(screen.queryByTestId("address")).not.toBeInTheDocument();
    expect(screen.queryByTestId("address-header")).not.toBeInTheDocument();
  });

  it("holds a header's place over the loading line while it waits", () => {
    inApp(byRead(waiting));

    expect(screen.getByTestId("address-header")).toBeInTheDocument();
    expect(screen.getByTestId("address-loading")).toHaveTextContent("Loading this team...");
  });

  it("holds a header's place over one failed line, and draws the page once Try again reads it", async () => {
    inApp(byRead(vi.fn(there("Sharks")).mockRejectedValueOnce(new ApiError({}, 500))));

    const failed = await screen.findByTestId("address-error");
    expect(failed).toHaveTextContent("We couldn't load this team.");
    expect(screen.getByTestId("address-header")).toBeInTheDocument();
    const button = within(failed).getByRole("button", { name: "Try again" });
    button.focus();
    fireEvent.click(button);

    expect(await screen.findByTestId("sharks")).toBeInTheDocument();
    expect(screen.getByText("Loaded.")).toHaveFocus();
  });

  it("says a thing that is not there is not, with its one way back", async () => {
    inApp(byRead(refused("NOT_FOUND")));

    const end = await screen.findByTestId("address-not-found");
    expect(within(end).getByRole("link", { name: "All teams" })).toHaveAttribute("href", "/teams");
    expect(screen.queryByTestId("address-header")).not.toBeInTheDocument();
  });
});
