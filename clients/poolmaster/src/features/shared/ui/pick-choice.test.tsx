import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiSaveOnPress, apiWrite, useIsWaitedOn, useWrite, writesThatWait, type ApiSaveOnPress, type ApiWrite } from "@/lib/api-writes";
import { ApiError } from "@/lib/errors";
import { dismissAllToasts, getShownToasts } from "@/lib/toast-store";
import { PickChoice, PickChoiceSet, PicksSavedLine } from "./pick-choice";
import { Toaster } from "./toaster";
import { usePickSave } from "./use-pick-save";
import { refusalOf, type StatedRefusal } from "./refusal";
import { refusedByTheApi } from "@/test/refused-by-the-api";

type Request = { path: { entryId: string }; body: { team: string; chosen: boolean } };
type Answer = { chosen: string[]; returnedToDraft: boolean };
type Send = (request: Request) => Promise<Answer>;

const saveOf = (send: Send, action = "pick.save"): ApiSaveOnPress<Answer, Request> => apiSaveOnPress(() => ({ mutationFn: send }), {
  // No read is cached here: the harness itself holds what the answer says.
  caches: () => [],
  invalidates: () => [],
  log: { feature: "pick-choice-test", action },
  refused: { fallback: "We could not save that pick." },
  toastWhen: (answer) => (answer.returnedToDraft ? { title: "Your entry is a draft again" } : null),
});

/** What a press hands over for the refusal's words: the sport's word for a game. */
type Words = { match: string };

/** A save whose refusal is worded with what the press shows, as a game pick's is with its sport's word for a game. */
const wordedSaveOf = (send: Send): ApiSaveOnPress<Answer, Request, Words> => apiSaveOnPress(() => ({ mutationFn: send }), {
  caches: () => [],
  invalidates: () => [],
  log: { feature: "pick-choice-test", action: "pick.wordedSave" },
  refused: (_request, shown: Words) => ({ context: "gamePicks", fallback: "We could not save that pick.", values: { match: shown.match } }),
  toastWhen: () => null,
});

/** A send the test settles itself, one press at a time. */
function heldSend() {
  const waiting: { land: (answer: Answer) => void; refuse: (error: Error) => void }[] = [];
  const send = vi.fn((_request: Request) => new Promise<Answer>((resolve, reject) => {
    waiting.push({ land: resolve, refuse: reject });
  }));
  const next = () => {
    const first = waiting.shift();
    if (first === undefined) throw new Error("No press is waiting");
    return first;
  };
  return { send, next };
}

type Team = { name: string; refusal?: StatedRefusal | null };

/**
 * A set of choices as a page holds it: each shows what the API last answered, here kept by the
 * wrapped send as a cache filled with the answer would.
 */
function Choices({ chosenAtStart = [], selects = "one", teams, write, unpick, children }: {
  chosenAtStart?: string[];
  selects?: "one" | "several";
  teams: Team[];
  write: (saved: (chosen: string[]) => void) => ApiSaveOnPress<Answer, Request>;
  /** A second definition, for the press that takes a choice away. */
  unpick?: (saved: (chosen: string[]) => void) => ApiSaveOnPress<Answer, Request>;
  children?: (pick: ApiSaveOnPress<Answer, Request>) => ReactNode;
}) {
  const [chosen, setChosen] = useState(chosenAtStart);
  const [definitions] = useState(() => {
    const pick = write(setChosen);
    const taken = unpick?.(setChosen);
    if (taken !== undefined) writesThatWait(pick, taken);
    return { pick, unpick: taken ?? pick };
  });
  return (
    <>
      <PicksSavedLine testId="saved" write={definitions.pick} />
      <PickChoiceSet label="Bills at Chiefs" selects={selects}>
        {teams.map((team) => {
          const isChosen = chosen.includes(team.name);
          return (
            <PickChoice
              isChosen={isChosen}
              key={team.name}
              pick={{
                write: isChosen ? definitions.unpick : definitions.pick,
                // In a set that takes one, a press only ever chooses.
                request: { path: { entryId: "entry-1" }, body: { team: team.name, chosen: selects === "one" ? true : !isChosen } },
                label: team.name,
              }}
              testId={team.name}
              refusal={team.refusal}
            >
              {team.name}
            </PickChoice>
          );
        })}
      </PickChoiceSet>
      {children?.(definitions.pick)}
    </>
  );
}

/** Builds the page's definition around a send, telling the page each answer as the cache would. */
const keeping = (send: Send, action?: string) => (saved: (chosen: string[]) => void) => saveOf(async (request) => {
  const answer = await send(request);
  saved(answer.chosen);
  return answer;
}, action);

function inApp(children: ReactNode) {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}>{children}<Toaster /></QueryClientProvider>);
}

const BILLS_CHIEFS: Team[] = [{ name: "Bills" }, { name: "Chiefs" }];
const radio = (name: string) => screen.getByRole("radio", { name: new RegExp(name) });
const pressed = (name: string) => screen.getByRole("button", { name: new RegExp(name) });
const answer = (...chosen: string[]): Answer => ({ chosen, returnedToDraft: false });

afterEach(() => dismissAllToasts());

describe("PickChoice saves its own press", () => {
  it("shows where it is going at once, busy with a spinner, and sends the request it was given", async () => {
    const { next, send } = heldSend();
    inApp(<Choices teams={BILLS_CHIEFS} write={keeping(send)} />);

    fireEvent.click(radio("Chiefs"));

    await waitFor(() => expect(radio("Chiefs")).toHaveAttribute("aria-busy", "true"));
    expect(radio("Chiefs")).toBeChecked();
    expect(within(radio("Chiefs")).getByTestId("pick-choice-busy-spinner")).toBeInTheDocument();
    expect(send).toHaveBeenCalledWith({ path: { entryId: "entry-1" }, body: { team: "Chiefs", chosen: true } });

    next().land(answer("Chiefs"));
    await waitFor(() => expect(radio("Chiefs")).not.toHaveAttribute("aria-busy"));
    expect(radio("Chiefs")).toBeChecked();
    expect(within(radio("Chiefs")).getByTestId("pick-choice-chosen-mark")).toBeInTheDocument();
  });

  it("ignores a second press on the choice while its save is on its way", async () => {
    const { next, send } = heldSend();
    inApp(<Choices teams={BILLS_CHIEFS} write={keeping(send)} />);

    fireEvent.click(radio("Chiefs"));
    fireEvent.click(radio("Chiefs"));
    await waitFor(() => expect(radio("Chiefs")).toHaveAttribute("aria-busy", "true"));
    fireEvent.click(radio("Chiefs"));

    expect(send).toHaveBeenCalledTimes(1);
    next().land(answer("Chiefs"));
    await waitFor(() => expect(radio("Chiefs")).not.toHaveAttribute("aria-busy"));
  });

  it("leaves the other choices free to press while one saves, and sends a press made meanwhile only when the one ahead has landed", async () => {
    const { next, send } = heldSend();
    inApp(<Choices teams={BILLS_CHIEFS} write={keeping(send)} />);

    fireEvent.click(radio("Chiefs"));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(radio("Bills")).not.toHaveAttribute("aria-disabled");
    fireEvent.click(radio("Bills"));

    // The last one pressed is the one shown, at once; its request waits its turn.
    expect(radio("Bills")).toBeChecked();
    expect(radio("Bills")).toHaveAttribute("aria-busy", "true");
    expect(radio("Chiefs")).not.toBeChecked();
    expect(send).toHaveBeenCalledTimes(1);

    next().land(answer("Chiefs"));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(send).toHaveBeenLastCalledWith({ path: { entryId: "entry-1" }, body: { team: "Bills", chosen: true } });
    expect(radio("Bills")).toBeChecked();
    expect(radio("Chiefs")).not.toBeChecked();
    next().land(answer("Bills"));
    await waitFor(() => expect(radio("Bills")).not.toHaveAttribute("aria-busy"));
    expect(radio("Bills")).toBeChecked();
    expect(radio("Chiefs")).not.toBeChecked();
  });

  it("shows the choice made before as no longer chosen while the newly pressed one saves, in a set that takes one", async () => {
    const { next, send } = heldSend();
    inApp(<Choices chosenAtStart={["Bills"]} teams={BILLS_CHIEFS} write={keeping(send)} />);
    expect(radio("Bills")).toBeChecked();

    fireEvent.click(radio("Chiefs"));

    await waitFor(() => expect(radio("Bills")).not.toBeChecked());
    expect(radio("Chiefs")).toBeChecked();
    next().land(answer("Chiefs"));
    await waitFor(() => expect(radio("Chiefs")).not.toHaveAttribute("aria-busy"));
    expect(radio("Bills")).not.toBeChecked();
  });

  it("does nothing on a press of the choice already chosen in a set that takes one, and does not dim it", () => {
    const { send } = heldSend();
    inApp(<Choices chosenAtStart={["Bills"]} teams={BILLS_CHIEFS} write={keeping(send)} />);

    fireEvent.click(radio("Bills"));

    expect(send).not.toHaveBeenCalled();
    expect(radio("Bills")).not.toHaveAttribute("aria-disabled");
  });

  it("says one Saved for the group after a pick lands, and clears it when the next press starts", async () => {
    const { next, send } = heldSend();
    inApp(<Choices teams={BILLS_CHIEFS} write={keeping(send)} />);
    expect(screen.getByTestId("saved")).toBeEmptyDOMElement();

    fireEvent.click(radio("Chiefs"));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    next().land(answer("Chiefs"));
    await waitFor(() => expect(screen.getByTestId("saved")).toHaveTextContent("Saved"));
    expect(getShownToasts()).toHaveLength(0);

    fireEvent.click(radio("Bills"));
    await waitFor(() => expect(screen.getByTestId("saved")).toBeEmptyDOMElement());
    next().land(answer("Bills"));
    await waitFor(() => expect(screen.getByTestId("saved")).toHaveTextContent("Saved"));
  });

  it("shows the toast the write's definition answers for a save the API says sent the entry back to draft", async () => {
    const send = vi.fn(() => Promise.resolve({ chosen: ["Chiefs"], returnedToDraft: true }));
    inApp(<Choices teams={BILLS_CHIEFS} write={keeping(send)} />);

    fireEvent.click(radio("Chiefs"));

    await waitFor(() => expect(getShownToasts().map((toast) => toast.title)).toEqual(["Your entry is a draft again"]));
  });

  it("goes back when refused, names the pick and the reason in the app-level message, and says no Saved", async () => {
    const { next, send } = heldSend();
    inApp(<Choices chosenAtStart={["Bills"]} teams={BILLS_CHIEFS} write={keeping(send)} />);

    fireEvent.click(radio("Chiefs"));
    await waitFor(() => expect(radio("Chiefs")).toBeChecked());
    next().refuse(refusedByTheApi());

    await waitFor(() => expect(getShownToasts()).toEqual([
      expect.objectContaining({ title: "Chiefs", description: "We could not save that pick.", tone: "danger" }),
    ]));
    expect(radio("Chiefs")).not.toBeChecked();
    expect(radio("Bills")).toBeChecked();
    expect(screen.getByTestId("saved")).toBeEmptyDOMElement();
  });

  it("names the pick in the refusal though the refusal took the choice off the page", async () => {
    const { next, send } = heldSend();
    function Page() {
      const [teams, setTeams] = useState(BILLS_CHIEFS);
      return (
        <Choices
          teams={teams}
          write={(saved) => saveOf(async (request) => {
            try {
              const landed = await send(request);
              saved(landed.chosen);
              return landed;
            } catch (refusal) {
              // The re-read after the refusal no longer has the row.
              setTeams([{ name: "Bills" }]);
              throw refusal;
            }
          })}
        />
      );
    }
    inApp(<Page />);

    fireEvent.click(radio("Chiefs"));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    next().refuse(refusedByTheApi());

    await waitFor(() => expect(getShownToasts()).toEqual([expect.objectContaining({ title: "Chiefs" })]));
    expect(screen.queryByRole("radio", { name: /Chiefs/ })).not.toBeInTheDocument();
  });

  it("takes the last refusal away at the next press on any choice of the group", async () => {
    const { next, send } = heldSend();
    inApp(<Choices teams={BILLS_CHIEFS} write={keeping(send)} />);
    fireEvent.click(radio("Chiefs"));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    next().refuse(refusedByTheApi());
    await waitFor(() => expect(getShownToasts()).toHaveLength(1));
    await waitFor(() => expect(radio("Bills")).not.toHaveAttribute("aria-disabled"));

    fireEvent.click(radio("Bills"));

    await waitFor(() => expect(getShownToasts()).toHaveLength(0));
    next().land(answer("Bills"));
    await waitFor(() => expect(radio("Bills")).not.toHaveAttribute("aria-busy"));
  });

  it("words a refusal with what the press shows when the write's words take it", async () => {
    const send = vi.fn(() => Promise.reject(new ApiError({ error: { code: "PREDICTION_GAME_STARTED", kind: 'CONFLICT', message: "Started." } }, 409)));
    function Page() {
      const [write] = useState(() => wordedSaveOf(send));
      return (
        <PickChoiceSet label="Arsenal v Chelsea" selects="one">
          <PickChoice
            isChosen={false}
            pick={{ write, request: { path: { entryId: "entry-1" }, body: { team: "Arsenal", chosen: true } }, label: "Arsenal", shown: { match: "match" } }}
          >
            Arsenal
          </PickChoice>
        </PickChoiceSet>
      );
    }
    inApp(<Page />);

    fireEvent.click(radio("Arsenal"));

    await waitFor(() => expect(getShownToasts()).toEqual([
      expect.objectContaining({ title: "Arsenal", description: "That match has started, so its pick is locked." }),
    ]));
  });

  it.each([
    ["the API cannot be reached", new TypeError("Failed to fetch")],
    ["the API answers with a fault of its own", new ApiError({}, 500)],
  ])("says the write's own sentence and Try again, never the browser's words, when %s and the write's words take what the press shows", async (_case, failure) => {
    const send = vi.fn(() => Promise.reject(failure));
    function Page() {
      const [write] = useState(() => wordedSaveOf(send));
      return (
        <PickChoiceSet label="Arsenal v Chelsea" selects="one">
          <PickChoice
            isChosen={false}
            pick={{ write, request: { path: { entryId: "entry-1" }, body: { team: "Arsenal", chosen: true } }, label: "Arsenal", shown: { match: "match" } }}
          >
            Arsenal
          </PickChoice>
        </PickChoiceSet>
      );
    }
    inApp(<Page />);

    fireEvent.click(radio("Arsenal"));

    await waitFor(() => expect(getShownToasts()).toEqual([
      expect.objectContaining({ title: "Arsenal", description: "We could not save that pick. Try again." }),
    ]));
  });

  it("takes the last refusal away when any other write of the group runs, not only a press on a choice", async () => {
    const { next, send } = heldSend();
    const submitSend = heldSend();
    function Page() {
      const [submitWrite] = useState(() => apiWrite(() => ({ mutationFn: submitSend.send }), { invalidates: () => [], log: { feature: "pick-choice-test", action: "pick.submitAfterRefusal" } }));
      const [write] = useState(() => {
        const pick = saveOf(send, "pick.saveBeforeSubmit");
        writesThatWait(pick, submitWrite);
        return pick;
      });
      const submit = useWrite(submitWrite);
      return (
        <>
          <PickChoiceSet label="Bills at Chiefs" selects="one">
            <PickChoice isChosen={false} pick={{ write, request: { path: { entryId: "entry-1" }, body: { team: "Chiefs", chosen: true } }, label: "Chiefs" }}>Chiefs</PickChoice>
          </PickChoiceSet>
          <button onClick={() => void submit.run({ path: { entryId: "entry-1" }, body: { team: "", chosen: false } })} type="button">Submit</button>
        </>
      );
    }
    inApp(<Page />);
    fireEvent.click(radio("Chiefs"));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    next().refuse(refusedByTheApi());
    await waitFor(() => expect(getShownToasts()).toHaveLength(1));
    await waitFor(() => expect(radio("Chiefs")).not.toHaveAttribute("aria-busy"));

    fireEvent.click(screen.getByRole("button", { name: "Submit" }));

    await waitFor(() => expect(getShownToasts()).toHaveLength(0));
    submitSend.next().land(answer());
  });

  it("keeps a refusal just shown when another choice of the group is first drawn while the refused save is still reading again", async () => {
    const { next, send } = heldSend();
    // The first read answers; the re-read after the refusal stays on its way.
    const read = vi.fn().mockResolvedValueOnce("week").mockReturnValue(new Promise<string>(() => undefined));
    function Page() {
      useQuery({ queryKey: ["pick-choice-test-week"], queryFn: read });
      const [reopened, setReopened] = useState(false);
      const [write] = useState(() => apiSaveOnPress<Answer, Request>(() => ({ mutationFn: send }), {
        caches: () => [],
        invalidates: () => [],
        log: { feature: "pick-choice-test", action: "pick.saveThenReread" },
        rereadsWhenRefused: () => [["pick-choice-test-week"]],
        toastWhen: () => null,
      }));
      const choice = (name: string) => (
        <PickChoice isChosen={false} pick={{ write, request: { path: { entryId: "entry-1" }, body: { team: name, chosen: true } }, label: name }}>{name}</PickChoice>
      );
      return (
        <>
          <PickChoiceSet label="Bills at Chiefs" selects="one">{choice("Chiefs")}</PickChoiceSet>
          {reopened ? <PickChoiceSet label="Bears at Packers" selects="one">{choice("Packers")}</PickChoiceSet> : null}
          <button onClick={() => setReopened(true)} type="button">A game reopens</button>
        </>
      );
    }
    inApp(<Page />);
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    fireEvent.click(radio("Chiefs"));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    next().refuse(refusedByTheApi());
    await waitFor(() => expect(getShownToasts()).toHaveLength(1));

    fireEvent.click(screen.getByRole("button", { name: "A game reopens" }));
    await screen.findByRole("radio", { name: /Packers/ });

    expect(getShownToasts()).toEqual([expect.objectContaining({ title: "Chiefs" })]);
  });

  it("shows a set's pick as the API now says it while a choice of another set saves, though the set's own last press was for another choice", async () => {
    const { next, send } = heldSend();
    function Page() {
      const [chosen, setChosen] = useState<string[]>([]);
      const [write] = useState(() => saveOf(async (request) => {
        const landed = await send(request);
        setChosen(landed.chosen);
        return landed;
      }, "pick.saveInTwoSets"));
      const choice = (name: string) => (
        <PickChoice isChosen={chosen.includes(name)} pick={{ write, request: { path: { entryId: "entry-1" }, body: { team: name, chosen: true } }, label: name }}>{name}</PickChoice>
      );
      return (
        <>
          <PickChoiceSet label="Bills at Chiefs" selects="one">{choice("Bills")}{choice("Chiefs")}</PickChoiceSet>
          <PickChoiceSet label="Bears at Packers" selects="one">{choice("Bears")}{choice("Packers")}</PickChoiceSet>
          <button onClick={() => setChosen(["Chiefs"])} type="button">A later read says Chiefs</button>
        </>
      );
    }
    inApp(<Page />);
    fireEvent.click(radio("Bills"));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    next().land(answer("Bills"));
    await waitFor(() => expect(radio("Bills")).not.toHaveAttribute("aria-busy"));
    // A later read (the member's other device, the live contest's poll) says the pick is now the other team.
    fireEvent.click(screen.getByRole("button", { name: "A later read says Chiefs" }));
    expect(radio("Chiefs")).toBeChecked();

    fireEvent.click(radio("Packers"));
    await waitFor(() => expect(radio("Packers")).toHaveAttribute("aria-busy", "true"));

    expect(radio("Chiefs")).toBeChecked();
    expect(radio("Bills")).not.toBeChecked();
    next().land(answer("Chiefs", "Packers"));
    await waitFor(() => expect(radio("Packers")).not.toHaveAttribute("aria-busy"));
  });

  it("cannot be pressed when the API refuses it, and says why at its end and to a screen reader", () => {
    const { send } = heldSend();
    inApp(<Choices teams={[{ name: "Bills", refusal: refusalOf("GameSidePickRefusal", "TEAM_USED", { where: "Week 11" }) }, { name: "Chiefs" }]} write={keeping(send)} />);

    fireEvent.click(radio("Bills"));

    expect(send).not.toHaveBeenCalled();
    expect(radio("Bills")).toHaveAttribute("aria-disabled", "true");
    expect(radio("Bills")).toHaveTextContent("Used · Week 11");
    expect(radio("Bills")).toHaveAccessibleDescription("Used · Week 11");
    expect(radio("Chiefs")).not.toHaveAttribute("aria-disabled");
  });

  it("keeps the keyboard's place on the pressed choice while it saves and after", async () => {
    const { next, send } = heldSend();
    inApp(<Choices teams={BILLS_CHIEFS} write={keeping(send)} />);

    radio("Chiefs").focus();
    fireEvent.click(radio("Chiefs"));
    await waitFor(() => expect(radio("Chiefs")).toHaveAttribute("aria-busy", "true"));
    expect(radio("Chiefs")).toHaveFocus();
    expect(radio("Chiefs")).toBeEnabled();

    next().land(answer("Chiefs"));
    await waitFor(() => expect(radio("Chiefs")).not.toHaveAttribute("aria-busy"));
    expect(radio("Chiefs")).toHaveFocus();
  });

  it("moves between a set's choices with the arrow keys without choosing, wrapping at the ends", () => {
    const { send } = heldSend();
    inApp(<Choices teams={BILLS_CHIEFS} write={keeping(send)} />);

    radio("Bills").focus();
    fireEvent.keyDown(radio("Bills"), { key: "ArrowRight" });
    expect(radio("Chiefs")).toHaveFocus();
    fireEvent.keyDown(radio("Chiefs"), { key: "ArrowDown" });
    expect(radio("Bills")).toHaveFocus();
    fireEvent.keyDown(radio("Bills"), { key: "ArrowLeft" });
    expect(radio("Chiefs")).toHaveFocus();

    expect(send).not.toHaveBeenCalled();
  });
});

describe("PickChoice in a set that takes several", () => {
  const GOLFERS: Team[] = [{ name: "Scheffler" }, { name: "McIlroy" }, { name: "Rahm" }];

  it("draws pressed buttons in a named group, adds a choice on a press and leaves the others chosen", async () => {
    const { next, send } = heldSend();
    inApp(<Choices chosenAtStart={["Scheffler"]} selects="several" teams={GOLFERS} write={keeping(send)} />);
    expect(screen.getByRole("group", { name: "Bills at Chiefs" })).toBeInTheDocument();
    expect(pressed("Scheffler")).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(pressed("Rahm"));

    await waitFor(() => expect(pressed("Rahm")).toHaveAttribute("aria-pressed", "true"));
    expect(pressed("Scheffler")).toHaveAttribute("aria-pressed", "true");
    next().land(answer("Scheffler", "Rahm"));
    await waitFor(() => expect(pressed("Rahm")).not.toHaveAttribute("aria-busy"));
    expect(pressed("Rahm")).toHaveAttribute("aria-pressed", "true");
  });

  it("takes a chosen one away on a press, through the second definition, sending the presses of both definitions one at a time as one group", async () => {
    const picks = heldSend();
    const unpicks = heldSend();
    inApp(<Choices chosenAtStart={["Scheffler"]} selects="several" teams={GOLFERS} unpick={keeping(unpicks.send, "pick.unselect")} write={keeping(picks.send, "pick.select")} />);

    fireEvent.click(pressed("Scheffler"));

    await waitFor(() => expect(pressed("Scheffler")).toHaveAttribute("aria-pressed", "false"));
    expect(unpicks.send).toHaveBeenCalledWith({ path: { entryId: "entry-1" }, body: { team: "Scheffler", chosen: false } });
    // A press on a choice of the other definition waits its turn behind it: the two are one group.
    await waitFor(() => expect(unpicks.send).toHaveBeenCalledTimes(1));
    fireEvent.click(pressed("Rahm"));
    expect(pressed("Rahm")).toHaveAttribute("aria-pressed", "true");
    expect(picks.send).not.toHaveBeenCalled();

    unpicks.next().land(answer());
    await waitFor(() => expect(picks.send).toHaveBeenCalledTimes(1));
    // No Saved while a press is still on its way; one Saved for the group when the last lands, whichever definition ran last.
    expect(screen.getByTestId("saved")).toBeEmptyDOMElement();
    picks.next().land(answer("Rahm"));
    await waitFor(() => expect(screen.getByTestId("saved")).toHaveTextContent("Saved"));
    expect(pressed("Rahm")).toHaveAttribute("aria-pressed", "true");
    expect(pressed("Scheffler")).toHaveAttribute("aria-pressed", "false");
  });
});

describe("PickChoice takes quick presses in turn", () => {
  const GOLFERS: Team[] = [{ name: "Scheffler" }, { name: "McIlroy" }, { name: "Rahm" }];
  const body = (team: string) => ({ path: { entryId: "entry-1" }, body: { team, chosen: true } });

  it("sends three quick presses as three requests in the order pressed, one at a time, each shown as going at once", async () => {
    const { next, send } = heldSend();
    inApp(<Choices selects="several" teams={GOLFERS} write={keeping(send)} />);

    fireEvent.click(pressed("Rahm"));
    fireEvent.click(pressed("Scheffler"));
    fireEvent.click(pressed("McIlroy"));

    for (const name of ["Rahm", "Scheffler", "McIlroy"]) {
      expect(pressed(name)).toHaveAttribute("aria-pressed", "true");
      expect(pressed(name)).toHaveAttribute("aria-busy", "true");
    }
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    next().land(answer("Rahm"));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    next().land(answer("Rahm", "Scheffler"));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(3));
    next().land(answer("Rahm", "Scheffler", "McIlroy"));

    await waitFor(() => expect(pressed("McIlroy")).not.toHaveAttribute("aria-busy"));
    expect(send.mock.calls.map(([request]) => request)).toEqual([body("Rahm"), body("Scheffler"), body("McIlroy")]);
    for (const name of ["Rahm", "Scheffler", "McIlroy"]) expect(pressed(name)).toHaveAttribute("aria-pressed", "true");
  });

  it("saves the pick it started with when the person presses another choice and then goes back, in a set that takes one", async () => {
    const { next, send } = heldSend();
    inApp(<Choices chosenAtStart={["Chiefs"]} teams={BILLS_CHIEFS} write={keeping(send)} />);

    fireEvent.click(radio("Bills"));
    fireEvent.click(radio("Chiefs"));

    expect(radio("Chiefs")).toBeChecked();
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    next().land(answer("Bills"));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    next().land(answer("Chiefs"));
    await waitFor(() => expect(radio("Chiefs")).not.toHaveAttribute("aria-busy"));
    // Each press chose its team; neither asked to take a pick away.
    expect(send.mock.calls.map(([request]) => request)).toEqual([body("Bills"), body("Chiefs")]);
    expect(radio("Chiefs")).toBeChecked();
    expect(radio("Bills")).not.toBeChecked();
  });

  it("saves the last choice pressed when the person presses one, another, and the first again before any has landed, in a set that takes one", async () => {
    const { next, send } = heldSend();
    inApp(<Choices teams={BILLS_CHIEFS} write={keeping(send)} />);

    fireEvent.click(radio("Chiefs"));
    fireEvent.click(radio("Bills"));
    fireEvent.click(radio("Chiefs"));

    expect(radio("Chiefs")).toBeChecked();
    expect(radio("Bills")).not.toBeChecked();
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    next().land(answer("Chiefs"));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    next().land(answer("Bills"));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(3));
    next().land(answer("Chiefs"));
    await waitFor(() => expect(radio("Chiefs")).not.toHaveAttribute("aria-busy"));
    expect(send.mock.calls.map(([request]) => request)).toEqual([body("Chiefs"), body("Bills"), body("Chiefs")]);
    expect(radio("Chiefs")).toBeChecked();
  });

  it("sends a waiting press through the write it was pressed with, though an answer ahead of it has since given the choice its other write", async () => {
    const picks = heldSend();
    const unpicks = heldSend();
    inApp(<Choices selects="several" teams={GOLFERS} unpick={keeping(unpicks.send, "pick.unselectLater")} write={keeping(picks.send, "pick.selectFirst")} />);
    fireEvent.click(pressed("Rahm"));
    fireEvent.click(pressed("Scheffler"));
    fireEvent.click(pressed("McIlroy"));
    await waitFor(() => expect(picks.send).toHaveBeenCalledTimes(1));

    // Someone else on the entry has picked McIlroy meanwhile: the page now gives that choice its unpick write.
    picks.next().land(answer("Rahm", "McIlroy"));
    await waitFor(() => expect(picks.send).toHaveBeenCalledTimes(2));
    picks.next().land(answer("Rahm", "McIlroy", "Scheffler"));

    await waitFor(() => expect(picks.send).toHaveBeenCalledTimes(3));
    expect(picks.send).toHaveBeenLastCalledWith(body("McIlroy"));
    expect(unpicks.send).not.toHaveBeenCalled();
    picks.next().land(answer("Rahm", "McIlroy", "Scheffler"));
    await waitFor(() => expect(pressed("McIlroy")).not.toHaveAttribute("aria-busy"));
  });

  it("says Saved only when the last of the presses has landed", async () => {
    const { next, send } = heldSend();
    inApp(<Choices selects="several" teams={GOLFERS} write={keeping(send)} />);
    fireEvent.click(pressed("Rahm"));
    fireEvent.click(pressed("Scheffler"));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));

    next().land(answer("Rahm"));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(pressed("Rahm")).not.toHaveAttribute("aria-busy"));
    expect(screen.getByTestId("saved")).toBeEmptyDOMElement();

    next().land(answer("Rahm", "Scheffler"));
    await waitFor(() => expect(screen.getByTestId("saved")).toHaveTextContent("Saved"));
  });

  it("sends nothing more for a press on a choice whose press is still waiting its turn", async () => {
    const { next, send } = heldSend();
    inApp(<Choices selects="several" teams={GOLFERS} write={keeping(send)} />);
    fireEvent.click(pressed("Rahm"));
    fireEvent.click(pressed("Scheffler"));

    fireEvent.click(pressed("Scheffler"));
    fireEvent.click(pressed("Scheffler"));

    expect(pressed("Scheffler")).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    next().land(answer("Rahm"));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    next().land(answer("Rahm", "Scheffler"));
    await waitFor(() => expect(pressed("Scheffler")).not.toHaveAttribute("aria-busy"));
    expect(send).toHaveBeenCalledTimes(2);
    expect(pressed("Scheffler")).toHaveAttribute("aria-pressed", "true");
  });

  it("drops the presses waiting behind a refused one: both go back, the later one is never sent, and one message names the refused pick", async () => {
    const { next, send } = heldSend();
    inApp(<Choices selects="several" teams={GOLFERS} write={keeping(send)} />);
    fireEvent.click(pressed("Rahm"));
    fireEvent.click(pressed("Scheffler"));
    fireEvent.click(pressed("McIlroy"));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    next().land(answer("Rahm"));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));

    next().refuse(refusedByTheApi());

    await waitFor(() => expect(getShownToasts()).toEqual([
      expect.objectContaining({ title: "Scheffler", description: "We could not save that pick. The pick after it was not saved either.", tone: "danger" }),
    ]));
    await waitFor(() => expect(pressed("McIlroy")).not.toHaveAttribute("aria-busy"));
    expect(pressed("Scheffler")).toHaveAttribute("aria-pressed", "false");
    expect(pressed("McIlroy")).toHaveAttribute("aria-pressed", "false");
    expect(pressed("Rahm")).toHaveAttribute("aria-pressed", "true");
    expect(send).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("saved")).toBeEmptyDOMElement();
  });

  it("keeps the refusal of a waiting press on screen, named, though the answer ahead of it has taken its choice off the page", async () => {
    let land: () => void = () => undefined;
    const send = vi.fn<Send>()
      .mockImplementationOnce(() => new Promise((resolve) => { land = () => resolve(answer("Rahm")); }))
      // Refused at once, before the page has drawn that this save started.
      .mockRejectedValueOnce(refusedByTheApi());
    function Page() {
      const [teams, setTeams] = useState(GOLFERS);
      return (
        <Choices
          selects="several"
          teams={teams}
          write={(saved) => saveOf(async (request) => {
            const landed = await send(request);
            flushSync(() => {
              saved(landed.chosen);
              setTeams(GOLFERS.filter((team) => team.name !== "McIlroy"));
            });
            return landed;
          })}
        />
      );
    }
    inApp(<Page />);
    fireEvent.click(pressed("Rahm"));
    fireEvent.click(pressed("McIlroy"));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    land();
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));

    // Once everything has settled it still stands: only a dismissal or the next run takes it away.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(screen.queryByRole("button", { name: /McIlroy/ })).not.toBeInTheDocument();
    expect(getShownToasts()).toEqual([expect.objectContaining({ title: "McIlroy", tone: "danger" })]);
  });
});

describe("the refusal of a pick with others waiting behind it", () => {
  const GOLFERS: Team[] = [{ name: "Scheffler" }, { name: "McIlroy" }, { name: "Rahm" }];

  it("says in the same message how many picks pressed after it were not saved either", async () => {
    const { next, send } = heldSend();
    inApp(<Choices selects="several" teams={GOLFERS} write={keeping(send)} />);
    fireEvent.click(pressed("Rahm"));
    fireEvent.click(pressed("Scheffler"));
    fireEvent.click(pressed("McIlroy"));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));

    next().refuse(refusedByTheApi());

    await waitFor(() => expect(getShownToasts()).toEqual([
      expect.objectContaining({ title: "Rahm", description: "We could not save that pick. The 2 picks after it were not saved either." }),
    ]));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("adds nothing to the refusal when no pick was waiting behind it", async () => {
    const { next, send } = heldSend();
    inApp(<Choices selects="several" teams={GOLFERS} write={keeping(send)} />);
    fireEvent.click(pressed("Rahm"));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));

    next().refuse(refusedByTheApi());

    await waitFor(() => expect(getShownToasts()).toEqual([
      expect.objectContaining({ title: "Rahm", description: "We could not save that pick." }),
    ]));
  });
});

describe("a value saved with a pick (usePickSave's sendWhenIdle)", () => {
  /** A stand-in for a value saved with a pick, such as a number beside it: held, never queued. */
  function Value({ write }: { write: ApiSaveOnPress<Answer, Request> }) {
    return <ValueButton save={usePickSave({ write, label: "Chiefs" })} />;
  }
  function ValueButton({ save }: { save: Pick<ReturnType<typeof usePickSave<Answer, Request>>, "isSending" | "isGroupBusy" | "sendWhenIdle"> }) {
    return (
      <button
        aria-busy={save.isSending || undefined}
        disabled={save.isGroupBusy}
        onClick={() => void save.sendWhenIdle({ path: { entryId: "entry-1" }, body: { team: "Chiefs · 3", chosen: true } })}
        type="button"
      >
        Value
      </button>
    );
  }
  const value = () => screen.getByRole("button", { name: "Value" });

  it("sends its request when nothing of the group is on its way, and is busy until it lands", async () => {
    const { next, send } = heldSend();
    inApp(<Choices teams={BILLS_CHIEFS} write={keeping(send)}>{(pick) => <Value write={pick} />}</Choices>);

    fireEvent.click(value());

    await waitFor(() => expect(value()).toHaveAttribute("aria-busy", "true"));
    expect(send).toHaveBeenCalledWith({ path: { entryId: "entry-1" }, body: { team: "Chiefs · 3", chosen: true } });
    // The choices wait for it, as for any other write of the group.
    expect(radio("Bills")).toHaveAttribute("aria-disabled", "true");
    next().land(answer("Chiefs"));
    await waitFor(() => expect(value()).toBeEnabled());
    expect(screen.getByTestId("saved")).toHaveTextContent("Saved");
  });

  it("is held, sending nothing, while a press on a choice is on its way or waiting its turn", async () => {
    const { next, send } = heldSend();
    inApp(<Choices teams={BILLS_CHIEFS} write={keeping(send)}>{(pick) => <Value write={pick} />}</Choices>);
    fireEvent.click(radio("Chiefs"));
    await waitFor(() => expect(value()).toBeDisabled());

    // A press that reaches it before the hold is drawn still sends nothing.
    fireEvent.click(value());
    value().removeAttribute("disabled");
    fireEvent.click(value());

    expect(send).toHaveBeenCalledTimes(1);
    next().land(answer("Chiefs"));
    await waitFor(() => expect(value()).toBeEnabled());
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("names its pick and words the refusal with what the press shows when it is refused", async () => {
    const send = vi.fn(() => Promise.reject(new ApiError({ error: { code: "PREDICTION_GAME_STARTED", kind: 'CONFLICT', message: "Started." } }, 409)));
    function WordedValue() {
      const [write] = useState(() => wordedSaveOf(send));
      return <ValueButton save={usePickSave({ write, label: "Chiefs", shown: { match: "match" } })} />;
    }
    inApp(<WordedValue />);

    fireEvent.click(value());

    await waitFor(() => expect(getShownToasts()).toEqual([
      expect.objectContaining({ title: "Chiefs", description: "That match has started, so its pick is locked." }),
    ]));
  });
});

describe("a Submit named in the picks' group", () => {
  type SubmitRequest = { path: { entryId: string } };

  /** The card's button as a feature hook holds it until the shared Submit button waits by itself. */
  function Submit({ pick, submit }: { pick: ApiSaveOnPress<Answer, Request>; submit: ApiWrite<object, SubmitRequest> }) {
    const isWaitedOn = useIsWaitedOn(pick);
    const write = useWrite(submit);
    return <button disabled={isWaitedOn} onClick={() => void write.run({ path: { entryId: "entry-1" } })} type="button">Submit</button>;
  }

  function page(pickSend: Send, submitSend: (request: SubmitRequest) => Promise<object>) {
    const submit = apiWrite(() => ({ mutationFn: submitSend }), { invalidates: () => [], log: { feature: "pick-choice-test", action: "pick.submit" } });
    return (
      <Choices
        teams={BILLS_CHIEFS}
        write={(saved) => {
          const pick = keeping(pickSend)(saved);
          writesThatWait(pick, submit);
          return pick;
        }}
      >
        {(pick) => <Submit pick={pick} submit={submit} />}
      </Choices>
    );
  }

  it("sends nothing on a Submit press during a pick's save, and can be pressed again when the save lands", async () => {
    const picks = heldSend();
    const submitSend = vi.fn(() => Promise.resolve({}));
    inApp(page(picks.send, submitSend));

    fireEvent.click(radio("Chiefs"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Submit" })).toBeDisabled());
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(submitSend).not.toHaveBeenCalled();

    picks.next().land(answer("Chiefs"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Submit" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(submitSend).toHaveBeenCalledTimes(1));
  });

  it("keeps the Submit off until every press waiting its turn has landed", async () => {
    const picks = heldSend();
    const submitSend = vi.fn(() => Promise.resolve({}));
    inApp(page(picks.send, submitSend));
    fireEvent.click(radio("Chiefs"));
    fireEvent.click(radio("Bills"));
    await waitFor(() => expect(picks.send).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("button", { name: "Submit" })).toBeDisabled();

    picks.next().land(answer("Chiefs"));
    await waitFor(() => expect(picks.send).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(radio("Chiefs")).not.toHaveAttribute("aria-busy"));
    expect(screen.getByRole("button", { name: "Submit" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    expect(submitSend).not.toHaveBeenCalled();

    picks.next().land(answer("Bills"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Submit" })).toBeEnabled());
  });

  it("holds the choices while the Submit is on its way, and keeps the picks' Saved as it was", async () => {
    const picks = heldSend();
    let landSubmit: () => void = () => undefined;
    const submitSend = vi.fn(() => new Promise<object>((resolve) => {
      landSubmit = () => resolve({});
    }));
    inApp(page(picks.send, submitSend));
    fireEvent.click(radio("Chiefs"));
    await waitFor(() => expect(picks.send).toHaveBeenCalledTimes(1));
    picks.next().land(answer("Chiefs"));
    await waitFor(() => expect(screen.getByTestId("saved")).toHaveTextContent("Saved"));

    fireEvent.click(screen.getByRole("button", { name: "Submit" }));

    await waitFor(() => expect(radio("Bills")).toHaveAttribute("aria-disabled", "true"));
    fireEvent.click(radio("Bills"));
    expect(picks.send).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("saved")).toHaveTextContent("Saved");

    landSubmit();
    await waitFor(() => expect(radio("Bills")).not.toHaveAttribute("aria-disabled"));
  });
});

describe("PickChoice that saves nothing (a setup preview's trial)", () => {
  it("runs the trial on a press, and is held while the preview says so", () => {
    const choose = vi.fn();
    const { rerender } = render(
      <PickChoiceSet label="Bills at Chiefs" selects="one">
        <PickChoice isChosen={false} trial={{ choose, isHeld: false }}>Chiefs</PickChoice>
      </PickChoiceSet>,
    );
    fireEvent.click(radio("Chiefs"));
    expect(choose).toHaveBeenCalledTimes(1);

    rerender(
      <PickChoiceSet label="Bills at Chiefs" selects="one">
        <PickChoice isChosen={false} trial={{ choose, isHeld: true }}>Chiefs</PickChoice>
      </PickChoiceSet>,
    );
    fireEvent.click(radio("Chiefs"));
    expect(choose).toHaveBeenCalledTimes(1);
    expect(radio("Chiefs")).toHaveAttribute("aria-disabled", "true");
  });

  it("refuses to stand outside a set, which is what says how many can be chosen", () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(() => render(<PickChoice isChosen={false} trial={{ choose: () => undefined, isHeld: false }}>Chiefs</PickChoice>)).toThrow(/PickChoiceSet/);
    quiet.mockRestore();
  });
});

describe("PickChoice drawn as a row of a list", () => {
  it("draws its tick in a check box at its start when chosen, an empty box when not, and no tick at its end", () => {
    render(
      <PickChoiceSet label="Tier 1" selects="several">
        <PickChoice isChosen look="row" testId="picked" trial={{ choose: () => undefined, isHeld: false }}>Scheffler</PickChoice>
        <PickChoice isChosen={false} look="row" testId="open" trial={{ choose: () => undefined, isHeld: false }}>McIlroy</PickChoice>
      </PickChoiceSet>,
    );

    const picked = screen.getByTestId("picked");
    const box = within(picked).getByTestId("pick-choice-box");
    expect(box).toHaveAttribute("aria-hidden", "true");
    expect(within(box).getByTestId("pick-choice-chosen-mark")).toBeInTheDocument();
    expect(within(picked).getAllByTestId("pick-choice-chosen-mark")).toHaveLength(1);
    expect(picked).toHaveAttribute("aria-pressed", "true");
    expect(within(screen.getByTestId("open")).getByTestId("pick-choice-box")).toBeEmptyDOMElement();
    expect(screen.getByTestId("open")).toHaveAttribute("aria-pressed", "false");
  });
});

describe("PickChoice drawn as a line of a bracket", () => {
  it("draws no tick or check box of its own, since the drawing inside is the whole line", () => {
    render(
      <PickChoiceSet label="Duke vs Vermont" selects="one">
        <PickChoice isChosen look="line" testId="picked" trial={{ choose: () => undefined, isHeld: false }}>Duke</PickChoice>
        <PickChoice isChosen={false} look="line" testId="open" trial={{ choose: () => undefined, isHeld: false }}>Vermont</PickChoice>
      </PickChoiceSet>,
    );

    const picked = screen.getByTestId("picked");
    expect(picked).toBeChecked();
    expect(screen.queryByTestId("pick-choice-chosen-mark")).not.toBeInTheDocument();
    expect(screen.queryByTestId("pick-choice-box")).not.toBeInTheDocument();
  });

  it("takes no press on a line the API refuses, keeps it reachable by keyboard, and speaks the reason with it", () => {
    const choose = vi.fn();
    render(
      <PickChoiceSet label="Duke vs Vermont" selects="one">
        <PickChoice isChosen={false} look="line" refusal={refusalOf("GameSidePickRefusal", "TEAM_WITHDRAWN", { where: null })} testId="gone" trial={{ choose, isHeld: false }}>Duke</PickChoice>
      </PickChoiceSet>,
    );

    const gone = screen.getByTestId("gone");
    fireEvent.click(gone);
    expect(choose).not.toHaveBeenCalled();
    expect(gone).toHaveAttribute("aria-disabled", "true");
    expect(gone).toBeEnabled();
    expect(gone).toHaveAccessibleDescription("Withdrawn");
  });
});

describe("the group's Saved line and the group itself", () => {
  it("starts with no Saved on a page opened again after a pick was saved on it", async () => {
    const send = vi.fn(() => Promise.resolve(answer("Chiefs")));
    const write = saveOf(send);
    const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    const page = (key: string) => (
      <QueryClientProvider client={client} key={key}>
        <PicksSavedLine testId="saved" write={write} />
        <PickChoiceSet label="Bills at Chiefs" selects="one">
          <PickChoice isChosen={false} pick={{ write, request: { path: { entryId: "entry-1" }, body: { team: "Chiefs", chosen: true } }, label: "Chiefs" }}>Chiefs</PickChoice>
        </PickChoiceSet>
      </QueryClientProvider>
    );
    const { rerender } = render(page("first"));
    fireEvent.click(radio("Chiefs"));
    await waitFor(() => expect(screen.getByTestId("saved")).toHaveTextContent("Saved"));

    rerender(page("opened-again"));

    expect(screen.getByTestId("saved")).toBeEmptyDOMElement();
  });

  it("refuses a write a second group, since a write waits with at most one", () => {
    const first = saveOf(() => Promise.resolve(answer()), "pick.first");
    const second = saveOf(() => Promise.resolve(answer()), "pick.second");
    const third = saveOf(() => Promise.resolve(answer()), "pick.third");
    writesThatWait(first, second);

    expect(() => writesThatWait(second, third)).toThrow("pick.second already waits with a group of writes");
  });
});

describe("PickChoice's number", () => {
  type Ranked = { team: string; value: number | null };
  type RankRequest = { path: { entryId: string }; body: Ranked };

  /** Two teams of one game, the Bills picked with 2: each press or number is one save the test settles itself. */
  function renderRanked({ refusal }: { refusal?: StatedRefusal | null } = {}) {
    const waiting: { request: RankRequest; land: () => void; refuse: () => void }[] = [];
    const hold = vi.fn((_request: RankRequest) => undefined);
    function Game() {
      const [saved, setSaved] = useState<Ranked>({ team: "Bills", value: 2 });
      const [write] = useState(() => apiSaveOnPress<Ranked, RankRequest>(() => ({
        mutationFn: (request: RankRequest) => new Promise<Ranked>((resolve, reject) => {
          hold(request);
          waiting.push({
            request,
            land: () => { setSaved(request.body); resolve(request.body); },
            refuse: () => reject(refusedByTheApi()),
          });
        }),
      }), { caches: () => [], invalidates: () => [], log: { feature: "pick-choice-test", action: "rank.save" }, refused: { fallback: "We could not save that pick." }, toastWhen: () => null }));
      const requestFor = (team: string, value: number | null): RankRequest => ({ path: { entryId: "entry-1" }, body: { team, value } });
      return (
        <PickChoiceSet label="Bills at Chiefs" selects="one">
          {["Bills", "Chiefs"].map((team) => (
            <PickChoice
              isChosen={saved.team === team}
              key={team}
              number={{ label: "Confidence", value: saved.value, options: [{ value: 3, note: "swaps with GB" }, { value: 2 }, { value: 1 }], requestFor: (value) => requestFor(team, value) }}
              pick={{ write, request: requestFor(team, saved.value), label: team }}
              refusal={saved.team === team ? refusal : null}
            >
              {team}
            </PickChoice>
          ))}
        </PickChoiceSet>
      );
    }
    render(<QueryClientProvider client={new QueryClient()}><Game /></QueryClientProvider>);
    const first = () => {
      const save = waiting.shift();
      if (save === undefined) throw new Error("No save is waiting");
      return save;
    };
    return { first, hold };
  }

  afterEach(() => dismissAllToasts());

  it("stands beside the choice that shows as chosen, outside its button, and moves with the pick while the press is on its way", async () => {
    const { hold } = renderRanked();
    const number = screen.getByRole("combobox", { name: "Confidence" });
    expect(screen.getByRole("radio", { name: "Bills" }).compareDocumentPosition(number)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.getByRole("radio", { name: "Chiefs" }).compareDocumentPosition(number)).toBe(Node.DOCUMENT_POSITION_PRECEDING);
    fireEvent.click(screen.getByRole("radio", { name: "Chiefs" }));
    await waitFor(() => expect(hold).toHaveBeenCalledTimes(1));
    const moved = screen.getByRole("combobox", { name: "Confidence" });
    expect(screen.getByRole("radio", { name: "Chiefs" }).compareDocumentPosition(moved)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    // Held, not queued: nothing is changed until the press has landed.
    expect(moved).toBeDisabled();
  });

  it("saves a change with the pick's own write, shows the value on its way and holds the choices until it lands", async () => {
    const { first, hold } = renderRanked();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "3" } });
    await waitFor(() => expect(hold).toHaveBeenCalledWith({ path: { entryId: "entry-1" }, body: { team: "Bills", value: 3 } }));
    const number = screen.getByRole("combobox");
    expect(number).toHaveValue("3");
    expect(number).toHaveAttribute("aria-busy", "true");
    // The value shown says no more what choosing it did.
    expect(within(number).getByRole("option", { selected: true })).toHaveTextContent(/^3$/);
    expect(screen.getByRole("radio", { name: "Chiefs" })).toHaveAttribute("aria-disabled", "true");
    fireEvent.change(number, { target: { value: "1" } });
    act(() => first().land());
    await waitFor(() => expect(screen.getByRole("combobox")).not.toHaveAttribute("aria-busy"));
    expect(screen.getByRole("combobox")).toHaveValue("3");
    expect(hold).toHaveBeenCalledTimes(1);
  });

  it("goes back to the saved value and names the pick when a change is refused", async () => {
    const { first, hold } = renderRanked();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "" } });
    await waitFor(() => expect(hold).toHaveBeenCalledWith({ path: { entryId: "entry-1" }, body: { team: "Bills", value: null } }));
    act(() => first().refuse());
    await waitFor(() => expect(getShownToasts()).toEqual([expect.objectContaining({ title: "Bills" })]));
    await waitFor(() => expect(screen.getByRole("combobox")).toHaveValue("2"));
  });

  it("shows the number of a chosen team that can no longer be picked without letting it change, and says why on the team", () => {
    renderRanked({ refusal: refusalOf("GameSidePickRefusal", "TEAM_WITHDRAWN", { where: null }) });
    expect(screen.getByRole("combobox")).toHaveValue("2");
    expect(screen.getByRole("combobox")).toBeDisabled();
    expect(screen.getByRole("radio", { name: /Bills/ })).toHaveAccessibleDescription("Withdrawn");
  });
});
