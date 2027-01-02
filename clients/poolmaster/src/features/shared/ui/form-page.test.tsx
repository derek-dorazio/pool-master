import { onlineManager, QueryClient, QueryClientProvider, queryOptions } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { Link, Route, Routes, useLocation, useNavigate } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { zUserProfileUpdateRequest } from "@poolmaster/contract/sdk/schemas";
import { apiWrite } from "@/lib/api-writes";
import { dismissAllToasts } from "@/lib/toast-store";
import { DataMemoryRouter } from "@/test/data-memory-router";
import { FormPage } from "./form-page";
import { Page, PageByRead } from "./page";
import { Toaster } from "./toaster";
import { refusalOf, type StatedRefusal } from "./refusal";
import { stubIntersectionObserver } from "@/test/intersection-observer";
import { refusedByTheApi } from "@/test/refused-by-the-api";

/** Stands in for a generated request schema: the API chooses the name when a new team has none. */
const zCreateTeamRequest = z.object({ name: z.string().min(1).max(12).optional(), iconKey: z.enum(["STAR", "FLAG"]) });
/** The form that edits always sends a name. */
const zUpdateTeamRequest = zCreateTeamRequest.required({ name: true });
type Body = z.output<typeof zCreateTeamRequest>;
type Request = { path: { id: string }; body: Body };
type Answer = { team: { id: string; name?: string } };

const log = { feature: "form-page-test", action: "team.save" };
const ICONS = [{ key: "STAR", label: "Star" }, { key: "FLAG", label: "Flag" }] as const;
const lands = () => vi.fn((_request: Request) => Promise.resolve<Answer>({ team: { id: "team-1" } }));

function TeamForm({ creates = false, otherWay, send, stays = false, refusal }: { creates?: boolean; otherWay?: { label: string; to: string; state?: unknown }; send: (request: Request) => Promise<Answer>; stays?: boolean; refusal?: StatedRefusal | null }) {
  const navigate = useNavigate();
  const [write] = useState(() => apiWrite(() => ({ mutationFn: send }), { invalidates: () => [], refused: { fallback: "That name is taken." }, log }));
  return (
    <>
      <Link to="/elsewhere">Standings</Link>
      <FormPage
        breadcrumbs={[{ label: "All teams", href: "/teams" }, { label: "Big Dawgs" }]}
        cancelTo="/team"
        creates={creates ? "Create team" : undefined}
        fields={(field) => [
          field.text("name", { label: "Team name" }),
          field.icon("iconKey", { label: "Team icon", options: ICONS, drawIcon: (key) => <span>{key}</span>, opensWith: "Change team icon" }),
        ]}
        facts={[{ kind: "text", text: "2 owners" }]}
        otherWay={otherWay}
        request={(values) => ({ path: { id: "team-1" }, body: values })}
        schema={creates ? zCreateTeamRequest : zUpdateTeamRequest}
        testId="team"
        title={creates ? "Create your team" : "Edit team"}
        refusal={refusal}
        values={{ name: creates ? "" : "Big Dawgs", iconKey: "STAR" }}
        write={write}
        // A name the API kept as it was sent, or tidied.
        {...(stays ? { savedValues: ({ team }: Answer) => ({ name: team.name ?? "", iconKey: "STAR" as const }) } : { then: () => void navigate("/team") })}
      />
    </>
  );
}

function show(form: Parameters<typeof TeamForm>[0], page = <TeamForm {...form} />) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <DataMemoryRouter initialEntries={["/team/edit"]}>
        <Routes>
          <Route element={page} path="/team/edit" />
          <Route element={<p>My team</p>} path="/team" />
          <Route element={<p>The standings</p>} path="/elsewhere" />
        </Routes>
      </DataMemoryRouter>
      <Toaster />
    </QueryClientProvider>,
  );
}

const typeName = (value: string) => fireEvent.change(screen.getByLabelText(/^Team name/), { target: { value } });
const save = () => screen.getByTestId("team-save");

afterEach(() => {
  dismissAllToasts();
  vi.unstubAllGlobals();
});

/** A form that stays, on a page whose read can answer again while it is open. */
function Username({ send }: { send: (request: UsernameRequest) => Promise<UsernameRequest["body"]> }) {
  const [onServer, setOnServer] = useState("derek");
  const [write] = useState(() => apiWrite(() => ({ mutationFn: send }), { invalidates: () => [], log }));
  return (
    <>
      <button onClick={() => setOnServer("renamed-elsewhere")} type="button">Read again</button>
      <FormPage
        cancelTo="/team"
        fields={(field) => [field.text("username", { label: "Username" })]}
        request={(body) => ({ path: { id: "user-1" }, body })}
        savedValues={(saved) => saved}
        schema={zUsernameRequest}
        testId="user"
        title="Username"
        values={{ username: onServer }}
        write={write}
      />
    </>
  );
}

// The API's own rule for a username, and one this build has no words for.
const zUsernameRequest = zUserProfileUpdateRequest.pick({ username: true }).required();
type UsernameRequest = { path: { id: string }; body: z.output<typeof zUsernameRequest> };

describe("a text the API takes with no spaces", () => {
  function showUsername(send: (request: UsernameRequest) => Promise<UsernameRequest["body"]>) {
    const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    render(<QueryClientProvider client={client}><DataMemoryRouter><Username send={send} /></DataMemoryRouter></QueryClientProvider>);
    return { box: screen.getByLabelText(/^Username/), press: () => fireEvent.click(screen.getByTestId("user-save")) };
  }

  it("says so under its field when a space is typed, and sends nothing", async () => {
    const send = vi.fn(({ body }: UsernameRequest) => Promise.resolve(body));
    const { box, press } = showUsername(send);

    fireEvent.change(box, { target: { value: "derek d" } });
    press();

    expect(await screen.findByText("Username can't contain spaces.")).toBeVisible();
    expect(send).not.toHaveBeenCalled();
  });

  it("keeps what is being typed when the page's read answers again", () => {
    const { box } = showUsername(vi.fn());

    fireEvent.change(box, { target: { value: "typing" } });
    fireEvent.click(screen.getByRole("button", { name: "Read again" }));

    expect(box).toHaveValue("typing");
  });
});

describe("FormPage", () => {
  it("heads the page with the form's title, trail and facts, outside the form itself", () => {
    show({ send: lands() });

    const header = within(screen.getByTestId("team-page")).getByTestId("team-page-header");
    expect(within(header).getByRole("heading", { level: 1, name: "Edit team" })).toBeInTheDocument();
    expect(within(header).getByRole("link", { name: "All teams" })).toHaveAttribute("href", "/teams");
    expect(header).toHaveTextContent("2 owners");
    expect(screen.getByTestId("team-form")).not.toContainElement(header);
  });

  it("keeps Save off on a form that edits until something changes, then sends the change and goes where the screen says", async () => {
    const send = lands();
    show({ send });

    expect(save()).toBeDisabled();
    expect(save()).toHaveAccessibleDescription("Nothing has changed yet.");
    typeName("Mad Dawgs");
    expect(save()).toBeEnabled();
    fireEvent.click(save());

    expect(await screen.findByText("My team")).toBeInTheDocument();
    expect(send.mock.calls[0]?.[0]).toEqual({ path: { id: "team-1" }, body: { name: "Mad Dawgs", iconKey: "STAR" } });
  });

  it("has its button on from the start on a form that creates, under the create word, and leaves a blank optional name out of the request", async () => {
    const send = lands();
    show({ creates: true, send });

    const create = screen.getByRole("button", { name: "Create team" });
    expect(create).toBeEnabled();
    fireEvent.click(create);

    expect(await screen.findByText("My team")).toBeInTheDocument();
    expect(send.mock.calls[0]?.[0].body).toEqual({ iconKey: "STAR" });
  });

  it("says a name is required, and sends nothing, when an edit empties a text its schema requires", async () => {
    const send = lands();
    show({ send });

    typeName("   ");
    fireEvent.click(save());

    expect(await screen.findByText("Team name is required.")).toBeInTheDocument();
    expect(send).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Team name")).toBeInTheDocument();
  });

  it("asks before Cancel discards changes: Keep editing stays with what was typed, Discard goes where Cancel goes", async () => {
    show({ send: lands() });

    typeName("Mad Dawgs");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(await screen.findByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(screen.queryByTestId("team-discard")).not.toBeInTheDocument());
    expect(screen.getByLabelText(/^Team name/)).toHaveValue("Mad Dawgs");

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(await screen.findByRole("button", { name: "Discard" }));
    expect(await screen.findByText("My team")).toBeInTheDocument();
  });

  it("leaves by Cancel without asking when nothing was changed", async () => {
    show({ send: lands() });

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(await screen.findByText("My team")).toBeInTheDocument();
  });

  it("stops a link away from a changed form and asks: Keep editing stays on the page, Discard carries on to the link's page", async () => {
    show({ send: lands() });

    typeName("Mad Dawgs");
    fireEvent.click(screen.getByRole("link", { name: "Standings" }));
    fireEvent.click(await screen.findByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(screen.queryByTestId("team-discard")).not.toBeInTheDocument());
    expect(screen.getByLabelText(/^Team name/)).toHaveValue("Mad Dawgs");

    fireEvent.click(screen.getByRole("link", { name: "Standings" }));
    fireEvent.click(await screen.findByRole("button", { name: "Discard" }));
    expect(await screen.findByText("The standings")).toBeInTheDocument();
  });

  it("follows a link away from an unchanged form without asking", async () => {
    show({ send: lands() });

    fireEvent.click(screen.getByRole("link", { name: "Standings" }));

    expect(await screen.findByText("The standings")).toBeInTheDocument();
  });

  it("offers the one other way on as a link that carries its state, and asks first when something was typed", async () => {
    function Arrived() {
      const { state } = useLocation() as { state: { from?: string } | null };
      return <p>Came from {state?.from}</p>;
    }
    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <DataMemoryRouter initialEntries={["/team/edit"]}>
          <Routes>
            <Route element={<TeamForm creates otherWay={{ label: "I already have a team", to: "/sign-in", state: { from: "/team/edit" } }} send={lands()} />} path="/team/edit" />
            <Route element={<Arrived />} path="/sign-in" />
          </Routes>
        </DataMemoryRouter>
      </QueryClientProvider>,
    );
    typeName("Sharks");

    fireEvent.click(screen.getByRole("link", { name: "I already have a team" }));
    fireEvent.click(await screen.findByRole("button", { name: "Discard" }));

    expect(await screen.findByText("Came from /team/edit")).toBeInTheDocument();
  });

  it("shows a refusal at the top of the form with the keyboard on it, keeps what was typed, and clears it on the next keystroke", async () => {
    show({ send: () => Promise.reject(refusedByTheApi()) });

    typeName("Mad Dawgs");
    fireEvent.click(save());

    await waitFor(() => expect(screen.getByTestId("team-message")).toHaveTextContent("That name is taken."));
    expect(screen.getByTestId("team-message")).toHaveFocus();
    expect(screen.getByLabelText(/^Team name/)).toHaveValue("Mad Dawgs");
    typeName("Mad Dawgz");
    await waitFor(() => expect(screen.getByTestId("team-message")).toBeEmptyDOMElement());
  });

  it("shows only the chosen icon until its row is opened, and choosing one closes the set, returns the keyboard to the row and turns Save on", () => {
    show({ send: lands() });

    expect(screen.getByTestId("team-iconKey-chosen")).toHaveTextContent("Star");
    expect(screen.queryByTestId("team-iconKey-FLAG")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Change team icon" }));
    fireEvent.click(screen.getByTestId("team-iconKey-FLAG"));

    expect(screen.getByTestId("team-iconKey-chosen")).toHaveTextContent("Flag");
    expect(screen.queryByTestId("team-iconKey-FLAG")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Change team icon" })).toHaveFocus();
    expect(save()).toBeEnabled();
  });

  it("keeps the button off with its reason, and sends nothing on Enter, while the form cannot be saved", async () => {
    const send = lands();
    show({ creates: true, send, refusal: refusalOf("LeagueChangeRefusal", "LEAGUE_INACTIVE") });

    expect(save()).toHaveAttribute("aria-disabled", "true");
    expect(save()).toHaveAccessibleDescription("This league is inactive, so it takes no changes until a commissioner activates it again.");
    fireEvent.click(save());
    fireEvent.submit(screen.getByTestId("team-form"));
    // A send leaves a moment after the press, so give one the time to.
    await act(() => new Promise((resolve) => { setTimeout(resolve, 20); }));

    expect(send).not.toHaveBeenCalled();
  });

  it("says in view why the form cannot be saved, above its fields, and holds the fields so nothing can be typed to lose", () => {
    show({ creates: true, send: lands(), refusal: refusalOf("LeagueChangeRefusal", "LEAGUE_INACTIVE") });

    expect(screen.getByTestId("team-refused")).toHaveTextContent("This league is inactive, so it takes no changes until a commissioner activates it again.");
    expect(screen.getByLabelText(/^Team name/)).toBeDisabled();
  });

  describe("on a phone, with the form's own row of buttons out of view", () => {
    const inactive = refusalOf("LeagueChangeRefusal", "LEAGUE_INACTIVE");
    const besideButtons = () => ["team-save-refused", "team-save-sticky-refused"].map((id) => screen.queryByTestId(id)?.textContent);

    it("says why the form is refused beside both its buttons, once to a screen reader, and stops when the refusal clears or changes", () => {
      const { scroll } = stubIntersectionObserver();
      const send = lands();
      const other = refusalOf("PicksSubmitRefusal", "PICKS_INCOMPLETE");
      function Changing() {
        const [refusal, setRefusal] = useState(inactive);
        return (
          <>
            <button onClick={() => setRefusal(other)} type="button">Another reason</button>
            <button onClick={() => setRefusal(null)} type="button">No reason</button>
            <TeamForm creates refusal={refusal} send={send} />
          </>
        );
      }
      show({ send }, <Changing />);
      scroll(false);
      const words = "This league is inactive, so it takes no changes until a commissioner activates it again.";

      expect(besideButtons()).toEqual([words, words]);
      expect(screen.getByTestId("team-save-sticky")).toHaveAttribute("aria-disabled", "true");
      expect(screen.getByTestId("team-save-sticky")).toHaveAccessibleDescription(words);
      for (const id of ["team-save-refused", "team-save-sticky-refused"]) {
        expect(screen.getByTestId(id)).toHaveAttribute("aria-hidden", "true");
      }

      fireEvent.click(screen.getByRole("button", { name: "Another reason" }));
      expect(besideButtons()).toEqual([other?.words, other?.words]);

      fireEvent.click(screen.getByRole("button", { name: "No reason" }));
      expect(besideButtons()).toEqual([undefined, undefined]);
      expect(screen.getByTestId("team-save-sticky")).toBeEnabled();
    });

    it("shows no line when the button is off only because nothing has changed", () => {
      const { scroll } = stubIntersectionObserver();
      show({ send: lands() });
      scroll(false);

      expect(screen.getByTestId("team-save-sticky")).toBeDisabled();
      expect(besideButtons()).toEqual([undefined, undefined]);
    });
  });

  it("holds a link pressed while the save is running, and after the save is refused asks about the changes when the link is pressed again", async () => {
    let refuse: (reason: unknown) => void = () => undefined;
    show({ send: () => new Promise<Answer>((_resolve, reject) => { refuse = reject; }) });

    typeName("Mad Dawgs");
    fireEvent.click(save());
    await waitFor(() => expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled());
    fireEvent.click(screen.getByRole("link", { name: "Standings" }));
    refuse(refusedByTheApi());
    await waitFor(() => expect(screen.getByTestId("team-message")).toHaveTextContent("That name is taken."));
    expect(screen.queryByText("The standings")).not.toBeInTheDocument();
    expect(screen.queryByTestId("team-discard")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("link", { name: "Standings" }));
    fireEvent.click(await screen.findByRole("button", { name: "Discard" }));
    expect(await screen.findByText("The standings")).toBeInTheDocument();
  });

  it("starts again from what the API says it saved on a form that stays on its page: Save is off until the next change, and leaving with that change asks", async () => {
    // The API tidies the name, as it lower-cases an email.
    const send = vi.fn(({ body }: Request) => Promise.resolve<Answer>({ team: { id: "team-1", name: body.name?.replace("MAD", "Mad") } }));
    show({ send, stays: true });

    typeName(" MAD Dawgs ");
    fireEvent.click(save());
    await waitFor(() => expect(screen.getByLabelText(/^Team name/)).toHaveValue("Mad Dawgs"));
    expect(send).toHaveBeenCalledTimes(1);
    expect(save()).toBeDisabled();
    // Save went off under the keyboard, so the keyboard is given a place in the form.
    expect(screen.getByTestId("team-message")).toHaveFocus();

    typeName("Bad Dawgs");
    expect(save()).toBeEnabled();
    fireEvent.click(screen.getByRole("link", { name: "Standings" }));
    fireEvent.click(await screen.findByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(screen.queryByTestId("team-discard")).not.toBeInTheDocument());
    expect(screen.getByLabelText(/^Team name/)).toHaveValue("Bad Dawgs");
  });
});

describe("FormPage under a page that reads", () => {
  type Team = { name: string };
  const zTeamName = z.object({ name: z.string().min(1).max(40) });
  const back = { back: { label: "Back to teams", to: "/teams" } };

  /** The page of a team's name: the page reads the team, and the form starts from what it read. */
  function TeamNamePage({ read }: { read: () => Promise<Team> }) {
    const [write] = useState(() => apiWrite(() => ({ mutationFn: (request: { body: Team }) => Promise.resolve(request.body) }), { invalidates: () => [], log }));
    return (
      <Page header={() => ({ title: "Team" })} reads={queryOptions({ queryKey: ["team-name"], queryFn: read })} testId="team-name-page" wayBack={back}>
        {(team) => (
          <FormPage
            fields={(field) => [field.text("name", { label: "Team name" })]}
            inSection
            request={(body) => ({ body })}
            savedValues={(saved) => saved}
            schema={zTeamName}
            testId="team-name"
            title="Name"
            values={{ name: team.name }}
            write={write}
          />
        )}
      </Page>
    );
  }

  function showTeamName(read: () => Promise<Team>, client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
    render(<QueryClientProvider client={client}><DataMemoryRouter><TeamNamePage read={read} /></DataMemoryRouter></QueryClientProvider>);
    return client;
  }

  /** A cache that still holds the answer from before a save, as a page left mid-refresh leaves it. */
  function cacheFromBeforeTheSave() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(["team-name"], { name: "Before the save" });
    void client.invalidateQueries({ queryKey: ["team-name"], refetchType: "none" });
    return client;
  }

  it("does not open on an answer left in the cache from before a save: it shows the loading line under its title, then starts from the latest answer", async () => {
    let answer: (team: Team) => void = () => undefined;
    showTeamName(() => new Promise<Team>((resolve) => { answer = resolve; }), cacheFromBeforeTheSave());

    expect(screen.getByRole("heading", { name: "Name" })).toBeVisible();
    expect(screen.queryByLabelText(/^Team name/)).not.toBeInTheDocument();
    expect(screen.getByTestId("team-name-latest-loading")).toBeVisible();

    act(() => answer({ name: "After the save" }));

    expect(await screen.findByLabelText(/^Team name/)).toHaveValue("After the save");
  });

  it("says quietly that the latest values are missing, under the page's one Try again, never shows the earlier values, and opens once Try again lands", async () => {
    let isOnline = false;
    showTeamName(() => (isOnline ? Promise.resolve({ name: "After the save" }) : Promise.reject(new Error("offline"))), cacheFromBeforeTheSave());

    expect(await screen.findByTestId("team-name-latest-error")).toHaveTextContent("The latest values could not be loaded.");
    // One Try again, the page's own.
    expect(screen.getAllByRole("button", { name: "Try again" })).toHaveLength(1);
    expect(screen.queryByLabelText(/^Team name/)).not.toBeInTheDocument();

    isOnline = true;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    // The page's Try again reads what the form waits on, and the form opens with no further press.
    expect(await screen.findByLabelText(/^Team name/)).toHaveValue("After the save");
  });

  it("keeps what is being typed, and Save on, while the page's read is read again after the form has opened, and after it answers", async () => {
    const answers: ((team: Team) => void)[] = [];
    const client = showTeamName(() => new Promise<Team>((resolve) => { answers.push(resolve); }));
    await waitFor(() => expect(answers).toHaveLength(1));
    act(() => answers[0]({ name: "Big Dawgs" }));
    fireEvent.change(await screen.findByLabelText(/^Team name/), { target: { value: "Bigger Dawgs" } });

    act(() => void client.invalidateQueries({ queryKey: ["team-name"] }));
    await waitFor(() => expect(answers).toHaveLength(2));

    // Still being read again: the form stays open with what was typed.
    expect(screen.getByLabelText(/^Team name/)).toHaveValue("Bigger Dawgs");
    expect(screen.getByTestId("team-name-save")).toBeEnabled();

    await act(async () => { answers[1]({ name: "Renamed elsewhere" }); await Promise.resolve(); });

    expect(screen.getByLabelText(/^Team name/)).toHaveValue("Bigger Dawgs");
    expect(screen.getByTestId("team-name-save")).toBeEnabled();
  });

  it("does not open on the earlier answer while there is no connection to read it again", async () => {
    onlineManager.setOnline(false);
    try {
      showTeamName(() => Promise.resolve({ name: "After the save" }), cacheFromBeforeTheSave());

      expect(await screen.findByTestId("team-name-latest-loading")).toBeVisible();
      expect(screen.queryByLabelText(/^Team name/)).not.toBeInTheDocument();

      act(() => onlineManager.setOnline(true));

      expect(await screen.findByLabelText(/^Team name/)).toHaveValue("After the save");
    }
    finally {
      onlineManager.setOnline(true);
    }
  });

  it("waits on every page frame around it, so a form inside two reads starts from the latest answer of both", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(["league"], { name: "Old league" });
    void client.invalidateQueries({ queryKey: ["league"], refetchType: "none" });
    let answerLeague: (league: Team) => void = () => undefined;
    const [write] = [apiWrite(() => ({ mutationFn: (request: { body: Team }) => Promise.resolve(request.body) }), { invalidates: () => [], log })];
    render(
      <QueryClientProvider client={client}>
        <DataMemoryRouter>
          <PageByRead reads={queryOptions({ queryKey: ["league"], queryFn: () => new Promise<Team>((resolve) => { answerLeague = resolve; }) })} testId="outer" wayBack={back}>
            {(league) => (
              <PageByRead reads={queryOptions({ queryKey: ["team-name"], queryFn: () => Promise.resolve<Team>({ name: "Big Dawgs" }) })} testId="inner" wayBack={back}>
                {(team) => (
                  <FormPage
                    cancelTo="/teams"
                    fields={(field) => [field.text("name", { label: "Team name" })]}
                    request={(body) => ({ body })}
                    savedValues={(saved) => saved}
                    schema={zTeamName}
                    testId="team-name"
                    title="Name"
                    values={{ name: `${team.name} of ${league.name}` }}
                    write={write}
                  />
                )}
              </PageByRead>
            )}
          </PageByRead>
        </DataMemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByRole("heading", { name: "Name" })).toBeVisible();
    expect(screen.queryByLabelText(/^Team name/)).not.toBeInTheDocument();

    act(() => answerLeague({ name: "New league" }));

    expect(await screen.findByLabelText(/^Team name/)).toHaveValue("Big Dawgs of New league");
  });

  it("opens at once, with no loading line, when the page's answer is already the latest", async () => {
    showTeamName(() => Promise.resolve({ name: "Big Dawgs" }));

    expect(await screen.findByLabelText(/^Team name/)).toHaveValue("Big Dawgs");
    expect(screen.queryByTestId("team-name-latest-loading")).not.toBeInTheDocument();
  });
});
