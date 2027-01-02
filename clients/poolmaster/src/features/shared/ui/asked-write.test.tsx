import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiWrite, askedConsequence, isTypedName } from "@/lib/api-writes";
import { ApiError } from "@/lib/errors";
import { dismissAllToasts, getShownToasts } from "@/lib/toast-store";
import { Button } from "./action-button";
import { DeleteButton } from "./named-buttons";
import { actionOf } from "./action-of";
import { RowActionsMenu } from "./row-actions-menu";
import { Toaster } from "./toaster";
import { refusalOf } from "./refusal";
import { refusedByTheApi } from "@/test/refused-by-the-api";

type Request = { path: { teamId: string }; body?: { entryCount: number } };
type Answer = { team: { id: string } };
type Consequence = { entryCount: number; blockedBy: "LAST_TEAM" | null };

/** Stands in for a generated `xMutation`: module-level, and the request arrives only as its variables. */
const mutationOf = (send: (request: Request) => Promise<Answer>) => () => ({ mutationFn: send });
const log = { feature: "asked-write-test", action: "team.delete" };
const request: Request = { path: { teamId: "team-1" } };
const answer: Answer = { team: { id: "team-1" } };

function inApp(children: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<MemoryRouter><QueryClientProvider client={client}>{children}<Toaster /></QueryClientProvider></MemoryRouter>);
}

/** A read the test answers itself, one answer per time it is asked. */
function heldRead() {
  const settles: { resolve: (value: Consequence) => void; reject: (error: Error) => void }[] = [];
  const read = vi.fn(() => new Promise<Consequence>((resolve, reject) => { settles.push({ resolve, reject }); }));
  return {
    read,
    answerLast: (value: Consequence) => settles.at(-1)?.resolve(value),
    failLast: () => settles.at(-1)?.reject(new ApiError({}, 500)),
  };
}

/** A delete that says how many entries go with the team, as the API counts them. */
function deleteTeamWrite(send: (request: Request) => Promise<Answer>, read: () => Promise<Consequence>, confirmsCount = false) {
  return apiWrite(mutationOf(send), {
    invalidates: () => [],
    asks: {
      title: () => "Delete this team?",
      confirmLabel: "Delete team",
      tone: "danger",
      consequence: askedConsequence({
        read: (asked: Request) => ({ queryKey: ["team-delete-consequence", asked.path.teamId], queryFn: read }),
        words: (consequence: Consequence) => ({
          lead: "The team will be removed for good.",
          lines: [`${String(consequence.entryCount)} entries go with it.`],
          notOffered: consequence.blockedBy === "LAST_TEAM" ? "A league keeps at least one team." : undefined,
        }),
        confirms: confirmsCount ? (asked, consequence) => ({ ...asked, body: { entryCount: consequence.entryCount } }) : undefined,
      }),
    },
    log,
  });
}

const confirm = () => screen.getByTestId("delete-confirm");

afterEach(() => dismissAllToasts());

describe("a question that reads its consequence from the API", () => {
  it("reads nothing until the question opens, holds its action off while the read is on its way, then says what the API answered", async () => {
    const { read, answerLast } = heldRead();
    const send = vi.fn(() => Promise.resolve(answer));
    inApp(<Button action={{ write: deleteTeamWrite(send, read), request }} data-testid="delete">Delete team</Button>);
    expect(read).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("delete"));

    expect(await screen.findByTestId("delete-consequence-loading")).toBeInTheDocument();
    expect(confirm()).toBeDisabled();
    answerLast({ entryCount: 3, blockedBy: null });
    expect(await screen.findByTestId("delete-consequence")).toHaveTextContent("The team will be removed for good.3 entries go with it.");
    expect(confirm()).toBeEnabled();
  });

  it("reads again every time it opens, and never offers its action on the answer it kept while the new one is on its way", async () => {
    const { read, answerLast } = heldRead();
    const send = vi.fn(() => Promise.resolve(answer));
    inApp(<Button action={{ write: deleteTeamWrite(send, read), request }} data-testid="delete">Delete team</Button>);
    fireEvent.click(screen.getByTestId("delete"));
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    answerLast({ entryCount: 3, blockedBy: null });
    await waitFor(() => expect(confirm()).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByTestId("delete-dialog")).not.toBeInTheDocument());

    fireEvent.click(screen.getByTestId("delete"));

    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(confirm()).toBeDisabled();
    expect(screen.queryByText("3 entries go with it.")).not.toBeInTheDocument();
    answerLast({ entryCount: 5, blockedBy: null });
    expect(await screen.findByText("5 entries go with it.")).toBeInTheDocument();
    expect(confirm()).toBeEnabled();
  });

  it("holds its action off and shows no earlier answer when the read fails on a later opening", async () => {
    const { read, answerLast, failLast } = heldRead();
    const send = vi.fn(() => Promise.resolve(answer));
    inApp(<Button action={{ write: deleteTeamWrite(send, read), request }} data-testid="delete">Delete team</Button>);
    fireEvent.click(screen.getByTestId("delete"));
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    answerLast({ entryCount: 3, blockedBy: null });
    await waitFor(() => expect(confirm()).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByTestId("delete-dialog")).not.toBeInTheDocument());

    fireEvent.click(screen.getByTestId("delete"));
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    failLast();

    expect(await screen.findByTestId("delete-consequence-error")).toBeInTheDocument();
    expect(confirm()).toBeDisabled();
    expect(screen.queryByText("3 entries go with it.")).not.toBeInTheDocument();
  });

  it("holds its action off when the read fails, and offers it once Try again brings the answer", async () => {
    const { read, answerLast, failLast } = heldRead();
    const send = vi.fn(() => Promise.resolve(answer));
    inApp(<Button action={{ write: deleteTeamWrite(send, read), request }} data-testid="delete">Delete team</Button>);
    fireEvent.click(screen.getByTestId("delete"));
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));

    failLast();

    expect(await screen.findByTestId("delete-consequence-error")).toBeInTheDocument();
    expect(confirm()).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    answerLast({ entryCount: 1, blockedBy: null });
    await waitFor(() => expect(confirm()).toBeEnabled());
  });

  it("does not offer its action, and says why in the answer's own words, when the API says it is not offered", async () => {
    const send = vi.fn(() => Promise.resolve(answer));
    inApp(<Button action={{ write: deleteTeamWrite(send, () => Promise.resolve({ entryCount: 0, blockedBy: "LAST_TEAM" })), request }} data-testid="delete">Delete team</Button>);

    fireEvent.click(screen.getByTestId("delete"));

    expect(await screen.findByTestId("delete-not-offered")).toHaveTextContent("A league keeps at least one team.");
    expect(confirm()).toBeDisabled();
    fireEvent.click(confirm());
    expect(send).not.toHaveBeenCalled();
  });

  it("sends the request as it stands when the definition confirms nothing", async () => {
    const send = vi.fn((_request: Request) => Promise.resolve(answer));
    inApp(<Button action={{ write: deleteTeamWrite(send, () => Promise.resolve({ entryCount: 3, blockedBy: null })), request }} data-testid="delete">Delete team</Button>);

    fireEvent.click(screen.getByTestId("delete"));
    await waitFor(() => expect(confirm()).toBeEnabled());
    fireEvent.click(confirm());

    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]?.[0]).toEqual(request);
  });

  it("sends back the value it showed when the definition confirms by it", async () => {
    const send = vi.fn((_request: Request) => Promise.resolve(answer));
    inApp(<Button action={{ write: deleteTeamWrite(send, () => Promise.resolve({ entryCount: 3, blockedBy: null }), true), request }} data-testid="delete">Delete team</Button>);

    fireEvent.click(screen.getByTestId("delete"));
    await waitFor(() => expect(confirm()).toBeEnabled());
    fireEvent.click(confirm());

    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]?.[0]).toEqual({ path: { teamId: "team-1" }, body: { entryCount: 3 } });
  });
});

/** A delete that asks for the team's name typed back. */
function typedDeleteWrite(send: (request: Request) => Promise<Answer>) {
  return apiWrite<Answer, Request, { teamName: string }>(mutationOf(send), {
    invalidates: () => [],
    saved: (_answer, _request, shown) => ({ title: `${shown.teamName} deleted`, tone: "success" }),
    asks: {
      title: () => "Delete this team?",
      sentence: (_request, shown) => `${shown.teamName} will be removed for good.`,
      typed: { label: (_request, shown) => `Type ${shown.teamName}`, expects: (_request, shown) => shown.teamName },
      confirmLabel: "Delete team",
      tone: "danger",
    },
    log,
  });
}

describe("a question that asks for a name typed back", () => {
  it("holds its action off until the name is typed, whatever its letter case or the spaces around it", () => {
    const send = vi.fn(() => Promise.resolve(answer));
    inApp(<Button action={{ write: typedDeleteWrite(send), request, shown: { teamName: "Big Dawgs" } }} data-testid="delete">Delete team</Button>);
    fireEvent.click(screen.getByTestId("delete"));

    expect(confirm()).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Type Big Dawgs"), { target: { value: "Big Daw" } });
    expect(confirm()).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Type Big Dawgs"), { target: { value: "  big dawgs " } });
    expect(confirm()).toBeEnabled();
  });

  it("forgets what was typed when the question is opened again", async () => {
    const send = vi.fn(() => Promise.resolve(answer));
    inApp(<Button action={{ write: typedDeleteWrite(send), request, shown: { teamName: "Big Dawgs" } }} data-testid="delete">Delete team</Button>);
    fireEvent.click(screen.getByTestId("delete"));
    fireEvent.change(screen.getByTestId("delete-typed"), { target: { value: "Big Dawgs" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByTestId("delete-dialog")).not.toBeInTheDocument());

    fireEvent.click(screen.getByTestId("delete"));

    expect(screen.getByTestId("delete-typed")).toHaveValue("");
    expect(confirm()).toBeDisabled();
  });

  it("isTypedName takes the name alone", () => {
    expect(isTypedName("BIGDAWGS", "bigdawgs")).toBe(true);
    expect(isTypedName("", "bigdawgs")).toBe(false);
    expect(isTypedName("bigdawgs2", "bigdawgs")).toBe(false);
  });
});

describe("DeleteButton", () => {
  it("reads Delete as a danger action, asks the write's question and sends nothing before the confirm", async () => {
    const send = vi.fn(() => Promise.resolve(answer));
    inApp(<DeleteButton action={{ write: typedDeleteWrite(send), request, shown: { teamName: "Big Dawgs" } }} data-testid="delete" />);
    const button = screen.getByRole("button", { name: "Delete" });
    expect(button).toHaveAttribute("data-variant", "danger");

    fireEvent.click(button);

    expect(screen.getByRole("dialog", { name: "Delete this team?" })).toHaveTextContent("Big Dawgs will be removed for good.");
    expect(send).not.toHaveBeenCalled();
    fireEvent.change(screen.getByTestId("delete-typed"), { target: { value: "Big Dawgs" } });
    fireEvent.click(confirm());
    await waitFor(() => expect(getShownToasts().map((toast) => toast.title)).toEqual(["Big Dawgs deleted"]));
  });

  it("given a refusal, says why under it and opens no question", () => {
    const send = vi.fn(() => Promise.resolve(answer));
    inApp(<DeleteButton action={{ write: typedDeleteWrite(send), request, shown: { teamName: "Big Dawgs" } }} data-testid="delete" label="Delete team" refusal={refusalOf("LeagueDeleteRefusal", "LEAGUE_ACTIVE")} />);

    fireEvent.click(screen.getByRole("button", { name: "Delete team" }));

    expect(screen.getByRole("button", { name: "Delete team" })).toHaveAccessibleDescription("Inactivate the league first.");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("takes only a write that asks first", () => {
    const plain = apiWrite(mutationOf(() => Promise.resolve(answer)), { invalidates: () => [], log });
    // @ts-expect-error a delete whose definition asks nothing is refused by type
    const refused = <DeleteButton action={{ write: plain, request }} />;
    expect(refused).toBeDefined();
  });
});

describe("a menu row that runs a write behaves as a Button given the same write", () => {
  function menuAndButton(write: ReturnType<typeof typedDeleteWrite>) {
    const action = { write, request, shown: { teamName: "Big Dawgs" } };
    inApp(
      <>
        <Button action={action} data-testid="button">Delete team</Button>
        <RowActionsMenu actions={[actionOf.delete({ action, testId: "row" })]} label="Actions for Big Dawgs" testId="menu" />
      </>,
    );
  }

  it("asks the same question from either, with the same typed name and the same refusal inside it", async () => {
    const send = vi.fn(() => Promise.reject(refusedByTheApi()));
    menuAndButton(typedDeleteWrite(send));

    for (const prefix of ["button", "row"]) {
      if (prefix === "button") fireEvent.click(screen.getByTestId("button"));
      else {
        await userEvent.click(screen.getByRole("button", { name: "Actions for Big Dawgs" }));
        await userEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
      }
      const dialog = await screen.findByRole("dialog", { name: "Delete this team?" });
      expect(dialog).toHaveTextContent("Big Dawgs will be removed for good.");
      expect(screen.getByTestId(`${prefix}-confirm`)).toBeDisabled();
      fireEvent.change(screen.getByTestId(`${prefix}-typed`), { target: { value: "Big Dawgs" } });
      fireEvent.click(screen.getByTestId(`${prefix}-confirm`));
      expect(await screen.findByTestId(`${prefix}-dialog-error`)).toHaveTextContent("That did not go through.");
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    }
    expect(send).toHaveBeenCalledTimes(2);
    expect(getShownToasts()).toEqual([]);
  });

  it("closes the menu for the question and gives the keyboard's place back to the menu's button when the question closes", async () => {
    menuAndButton(typedDeleteWrite(vi.fn(() => Promise.resolve(answer))));
    const trigger = screen.getByRole("button", { name: "Actions for Big Dawgs" });
    await userEvent.click(trigger);
    await userEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    await screen.findByRole("dialog", { name: "Delete this team?" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    await userEvent.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("a delete or a remove takes only a write that asks first", () => {
    const plain = apiWrite(mutationOf(() => Promise.resolve(answer)), { invalidates: () => [], log });
    // @ts-expect-error a delete whose write asks nothing is refused by type
    const deletes = actionOf.delete({ action: { write: plain, request } });
    // @ts-expect-error a remove whose write asks nothing is refused by type
    const removes = actionOf.remove({ action: { write: plain, request } });
    expect([deletes, removes]).toHaveLength(2);
  });
});

describe("a menu row that asks, whose list is read again", () => {
  const LIST = ["asked-write-test-invites"];

  /** A list of invites as the API would answer it, each with a "Cancel invite" that asks. */
  function inviteList(send: (request: Request) => Promise<Answer>, reads: string[][], listRead: { invalidates: boolean; rereadsWhenRefused: boolean }, drawnAs: "menu" | "button" = "menu") {
    const write = apiWrite(mutationOf(send), {
      invalidates: () => (listRead.invalidates ? [LIST] : []),
      ...(listRead.rereadsWhenRefused ? { rereadsWhenRefused: () => [LIST] } : {}),
      asks: { title: () => "Cancel this invite?", confirmLabel: "Cancel invite", cancelLabel: "Keep it", tone: "danger" },
      log,
    });
    function Invites() {
      const { data = [] } = useQuery({ queryKey: LIST, queryFn: () => Promise.resolve(reads.length > 1 ? reads.shift() ?? [] : reads[0] ?? []) });
      return (
        <section>
          <button type="button">Invite people</button>
          <table><tbody>
            {data.map((name) => (
              <tr key={name}><td>{name}</td><td>
                {drawnAs === "button"
                  ? <Button action={{ write, request }} aria-label={`Cancel ${name}`} data-testid={`cancel-${name}`}>Cancel invite</Button>
                  : <RowActionsMenu actions={[actionOf.remove({ action: { write, request }, label: "Cancel invite", testId: "cancel" })]} label={`Actions for ${name}`} />}
              </td></tr>
            ))}
          </tbody></table>
        </section>
      );
    }
    inApp(<Invites />);
  }
  async function cancelInvite(name: string) {
    await userEvent.click(await screen.findByRole("button", { name: `Actions for ${name}` }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Cancel invite" }));
    await userEvent.click(await screen.findByTestId("cancel-confirm"));
  }

  it("closes the question and keeps the reason on screen when the refusal's reread takes the row away, with the keyboard on the next row", async () => {
    inviteList(vi.fn(() => Promise.reject(refusedByTheApi())), [["sam", "kim"], ["kim"]], { invalidates: false, rereadsWhenRefused: true });

    await cancelInvite("sam");

    await waitFor(() => expect(screen.queryByText("sam")).not.toBeInTheDocument());
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByText("That did not go through.")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Actions for kim" })).toHaveFocus());
  });

  it("keeps the reason inside the question when the write reads nothing again on a refusal", async () => {
    inviteList(vi.fn(() => Promise.reject(refusedByTheApi())), [["sam", "kim"]], { invalidates: false, rereadsWhenRefused: false });

    await cancelInvite("sam");

    expect(await screen.findByTestId("cancel-dialog-error")).toHaveTextContent("That did not go through.");
    expect(getShownToasts()).toEqual([]);
  });

  it("moves the keyboard to the row before when the last row goes, and to the list's own button when none is left", async () => {
    inviteList(vi.fn(() => Promise.resolve(answer)), [["sam", "kim"], ["sam"], []], { invalidates: true, rereadsWhenRefused: false });

    await cancelInvite("kim");
    await waitFor(() => expect(screen.queryByText("kim")).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole("button", { name: "Actions for sam" })).toHaveFocus());

    await cancelInvite("sam");
    await waitFor(() => expect(screen.queryByText("sam")).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole("button", { name: "Invite people" })).toHaveFocus());
  });

  it("closes the question and gives the reason in the app-level message when the refusal's reread still holds the row", async () => {
    inviteList(vi.fn(() => Promise.reject(refusedByTheApi())), [["sam", "kim"]], { invalidates: false, rereadsWhenRefused: true });

    await cancelInvite("sam");

    expect(await screen.findByText("That did not go through.")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Actions for sam" })).toHaveFocus());
  });

  /** A list whose rows the test takes away itself, as a reread of the page's own would. */
  function rowsOf() {
    const write = apiWrite(mutationOf(vi.fn(() => Promise.resolve(answer))), { invalidates: () => [], log });
    const client = new QueryClient();
    const drawn = (names: string[]) => (
      <MemoryRouter><QueryClientProvider client={client}>
        <input aria-label="Find an email" />
        <ul>{names.map((name) => <li key={name}><RowActionsMenu actions={[actionOf.runs({ action: { write, request }, label: "Resend" })]} label={`Actions for ${name}`} /></li>)}</ul>
      </QueryClientProvider></MemoryRouter>
    );
    const view = render(drawn(["sam", "kim"]));
    return (names: string[]) => { view.rerender(drawn(names)); };
  }
  const framesPass = () => new Promise((resolve) => { window.requestAnimationFrame(() => window.requestAnimationFrame(resolve)); });

  it("leaves the keyboard on the control a person moved to just as their row went", async () => {
    const draw = rowsOf();
    screen.getByRole("button", { name: "Actions for sam" }).focus();

    draw(["kim"]);
    screen.getByRole("textbox", { name: "Find an email" }).focus();
    await framesPass();

    expect(screen.getByRole("textbox", { name: "Find an email" })).toHaveFocus();
  });

  it("does not pull the keyboard into a list when a row goes that the person was not on", async () => {
    const draw = rowsOf();

    draw(["kim"]);
    await framesPass();

    expect(document.body).toHaveFocus();
  });

  it("moves the keyboard to the next row's button when a row with a plain Remove button goes", async () => {
    inviteList(vi.fn(() => Promise.resolve(answer)), [["sam", "kim"], ["kim"]], { invalidates: true, rereadsWhenRefused: false }, "button");

    await userEvent.click(await screen.findByRole("button", { name: "Cancel sam" }));
    await userEvent.click(await screen.findByTestId("cancel-sam-confirm"));

    await waitFor(() => expect(screen.queryByText("sam")).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole("button", { name: "Cancel kim" })).toHaveFocus());
  });
});

describe("a menu row whose write asks nothing", () => {
  function resendMenu(send: (request: Request) => Promise<Answer>, onOther = vi.fn()) {
    const write = apiWrite(mutationOf(send), { invalidates: () => [], saved: () => ({ title: "Sent again", tone: "success" }), log });
    inApp(
      <RowActionsMenu
        actions={[actionOf.runs({ action: { write, request }, label: "Resend", testId: "resend" }), actionOf.opens({ label: "Copy link", opens: onOther, testId: "copy" })]}
        label="Actions for the invite"
        testId="menu"
      />,
    );
    return onOther;
  }

  it("keeps the menu open with the row busy and every row off until the write lands, then closes it and says how it went", async () => {
    let land: (value: Answer) => void = () => undefined;
    const send = vi.fn((_request: Request) => new Promise<Answer>((resolve) => { land = resolve; }));
    const onOther = resendMenu(send);
    await userEvent.click(screen.getByRole("button", { name: "Actions for the invite" }));

    await userEvent.click(screen.getByTestId("resend"));

    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("resend")).toHaveAttribute("aria-busy", "true");
    expect(screen.getByText("Resend")).toHaveAttribute("data-muted", "true");
    expect(screen.getByText("Copy link")).toHaveAttribute("data-muted", "true");
    await userEvent.click(screen.getByTestId("copy"));
    await userEvent.click(screen.getByTestId("resend"));
    expect(onOther).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);

    land(answer);
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    await waitFor(() => expect(getShownToasts().map((toast) => toast.title)).toEqual(["Sent again"]));
  });

  it("says a refusal in the app-level message, which stays, and closes the menu", async () => {
    resendMenu(vi.fn(() => Promise.reject(refusedByTheApi())));
    await userEvent.click(screen.getByRole("button", { name: "Actions for the invite" }));

    await userEvent.click(screen.getByTestId("resend"));

    await waitFor(() => expect(getShownToasts().map((toast) => toast.title)).toEqual(["That did not go through."]));
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
  });

  it("opens again after a run, with nothing left busy", async () => {
    resendMenu(vi.fn(() => Promise.resolve(answer)));
    const trigger = screen.getByRole("button", { name: "Actions for the invite" });
    await userEvent.click(trigger);
    await userEvent.click(screen.getByTestId("resend"));
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());

    await userEvent.click(trigger);

    expect(await screen.findByTestId("resend")).not.toHaveAttribute("aria-busy");
    expect(screen.getByTestId("copy")).not.toHaveAttribute("aria-disabled");
  });
});

describe("two rows of one list given the same write hold each other, as two Buttons do", () => {
  /** Two rows' menus on one definition, with a send the test lands itself. */
  function twoRows(asks: boolean) {
    const lands: ((value: Answer) => void)[] = [];
    const send = vi.fn((_request: Request) => new Promise<Answer>((resolve) => { lands.push(resolve); }));
    const asking = apiWrite(mutationOf(send), { invalidates: () => [], asks: { title: () => "Delete this team?", confirmLabel: "Delete team", tone: "danger" }, log });
    const plain = apiWrite(mutationOf(send), { invalidates: () => [], log });
    const menuOf = (team: string) => (
      <RowActionsMenu
        actions={[
          asks
            ? actionOf.remove({ action: { write: asking, request: { path: { teamId: team } } }, label: "Run", testId: `${team}-run` })
            : actionOf.runs({ action: { write: plain, request: { path: { teamId: team } } }, label: "Run", testId: `${team}-run` }),
          actionOf.goes({ label: "View", testId: `${team}-view`, to: "/elsewhere" }),
        ]}
        label={`Actions for ${team}`}
        testId={`${team}-menu`}
      />
    );
    inApp(<>{menuOf("a")}{menuOf("b")}</>);
    return { send, landFirst: () => lands[0]?.(answer) };
  }
  // A question that is saving holds the page under it, as a modal does; the test presses through it.
  const user = userEvent.setup({ pointerEventsCheck: 0 });

  it("a row that asks nothing: the other row's is drawn off without a busy mark, sends nothing, leaves its menu usable, and works once the first has landed", async () => {
    const { send, landFirst } = twoRows(false);
    await user.click(screen.getByRole("button", { name: "Actions for a" }));
    await user.click(screen.getByTestId("a-run"));
    await waitFor(() => expect(screen.getByTestId("a-run")).toHaveAttribute("aria-busy", "true"));
    // Every row of the busy row's own menu is off, a link included.
    expect(screen.getByTestId("a-view")).toHaveAttribute("aria-disabled", "true");
    await user.keyboard("{Escape}");

    await user.click(screen.getByRole("button", { name: "Actions for b" }));
    const held = await screen.findByTestId("b-run");
    expect(held).toHaveAttribute("aria-disabled", "true");
    expect(held).not.toHaveAttribute("aria-busy");
    expect(screen.getByTestId("b-view")).not.toHaveAttribute("aria-disabled");
    await user.click(held);
    expect(send).toHaveBeenCalledTimes(1);

    landFirst();
    await waitFor(() => expect(screen.getByTestId("b-run")).not.toHaveAttribute("aria-disabled"));
    await user.click(screen.getByTestId("b-run"));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(send.mock.calls[1]?.[0]).toEqual({ path: { teamId: "b" } });
  });

  it("a row that asks: while the first row's confirmed run is on its way the other row's is off and opens no question, and it asks once the first has landed", async () => {
    const { send, landFirst } = twoRows(true);
    await user.click(screen.getByRole("button", { name: "Actions for a" }));
    await user.click(screen.getByTestId("a-run"));
    await user.click(await screen.findByTestId("a-run-confirm"));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));

    await user.click(screen.getByTestId("b-menu"));
    const held = await screen.findByTestId("b-run");
    expect(held).toHaveAttribute("aria-disabled", "true");
    await user.click(held);
    expect(screen.queryByTestId("b-run-dialog")).not.toBeInTheDocument();
    // The press did nothing: no question, and the menu is still there to close.
    expect(screen.getByTestId("b-run")).toBeInTheDocument();
    await user.click(screen.getByTestId("b-menu"));
    await waitFor(() => expect(screen.queryByTestId("b-run")).not.toBeInTheDocument());

    landFirst();
    await waitFor(() => expect(screen.queryByTestId("a-run-dialog")).not.toBeInTheDocument());
    await user.click(screen.getByTestId("b-menu"));
    await waitFor(() => expect(screen.getByTestId("b-run")).not.toHaveAttribute("aria-disabled"));
    await user.click(screen.getByTestId("b-run"));
    expect(await screen.findByTestId("b-run-dialog")).toBeInTheDocument();
  });
});
