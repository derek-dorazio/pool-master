import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiWrite, writesThatWait } from "@/lib/api-writes";
import { ApiError, ApiUnexpectedAnswerError } from "@/lib/errors";
import { Toaster } from "./toaster";
import { dismissAllToasts, getShownToasts } from "@/lib/toast-store";
import { Button } from "./action-button";

type Request = { path: { entryId: string } };
type Answer = { entry: { id: string } };

/** Stands in for a generated `xMutation`: module-level, and the request arrives only as its variables. */
const mutationOf = (send: (request: Request) => Promise<Answer>) => () => ({ mutationFn: send });
const log = { feature: "action-button-test", action: "entry.start" };
const request: Request = { path: { entryId: "entry-1" } };
const answer: Answer = { entry: { id: "entry-1" } };

function inApp(children: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}>{children}<Toaster /></QueryClientProvider>);
}

/** A send the test settles itself, so the busy state can be looked at. */
function heldSend() {
  let settle: (value: Answer) => void = () => undefined;
  const send = vi.fn((_request: Request) => new Promise<Answer>((resolve) => { settle = resolve; }));
  return { send, land: () => settle(answer) };
}

afterEach(() => dismissAllToasts());

describe("Button given an action runs the write itself", () => {
  it("is busy from the press until the write lands: a spinner before the same words, and a second press sends nothing more", async () => {
    const { send, land } = heldSend();
    const write = apiWrite(mutationOf(send), { invalidates: () => [], log });
    inApp(<Button action={{ write, request }}>Start entry</Button>);

    const button = screen.getByRole("button", { name: "Start entry" });
    fireEvent.click(button);

    await waitFor(() => expect(button).toHaveAttribute("aria-busy", "true"));
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).toBeEnabled();
    expect(button).toHaveTextContent("Start entry");
    expect(within(button).getByTestId("button-busy-spinner")).toBeInTheDocument();
    fireEvent.click(button);
    expect(send).toHaveBeenCalledTimes(1);

    land();
    await waitFor(() => expect(button).not.toHaveAttribute("aria-busy"));
    expect(button).not.toHaveAttribute("aria-disabled");
  });

  it("sends one write for two presses in the same instant, before the first has even shown as busy", async () => {
    const { send, land } = heldSend();
    const write = apiWrite(mutationOf(send), { invalidates: () => [], log });
    inApp(<Button action={{ write, request }}>Start entry</Button>);

    const button = screen.getByRole("button", { name: "Start entry" });
    fireEvent.click(button);
    fireEvent.click(button);

    await waitFor(() => expect(button).toHaveAttribute("aria-busy", "true"));
    expect(send).toHaveBeenCalledTimes(1);
    land();
  });

  it("keeps the keyboard's place on the button while it is busy and after it lands", async () => {
    const { send, land } = heldSend();
    const write = apiWrite(mutationOf(send), { invalidates: () => [], log });
    inApp(<Button action={{ write, request }}>Start entry</Button>);

    const button = screen.getByRole("button", { name: "Start entry" });
    button.focus();
    fireEvent.click(button);

    await waitFor(() => expect(button).toHaveAttribute("aria-busy", "true"));
    expect(button).toHaveFocus();
    land();
    await waitFor(() => expect(button).not.toHaveAttribute("aria-busy"));
    expect(button).toHaveFocus();
  });

  it("says the shared Saved when the write's definition names no confirmation of its own", async () => {
    const write = apiWrite(mutationOf(() => Promise.resolve(answer)), { invalidates: () => [], log });
    inApp(<Button action={{ write, request }}>Send reminder</Button>);

    fireEvent.click(screen.getByRole("button", { name: "Send reminder" }));

    await waitFor(() => expect(getShownToasts().map((toast) => toast.title)).toEqual(["Saved"]));
  });

  it("hands the API's answer to `then` once the write has saved, and not when it is refused", async () => {
    const then = vi.fn();
    const send = vi.fn<(request: Request) => Promise<Answer>>().mockRejectedValueOnce(new ApiError({}, 409)).mockResolvedValueOnce(answer);
    const write = apiWrite(mutationOf(send), { invalidates: () => [], log });
    inApp(<Button action={{ write, request, then }}>Start entry</Button>);

    fireEvent.click(screen.getByRole("button", { name: "Start entry" }));
    await screen.findByTestId("app-toast-dismiss");
    expect(then).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Start entry" }));
    await waitFor(() => expect(then).toHaveBeenCalledWith(answer));
  });

  const refusedWith = (error: Error, refused?: { fallback: string }) => {
    const write = apiWrite(mutationOf(() => Promise.reject(error)), { invalidates: () => [], refused, log });
    inApp(<Button action={{ write, request }} data-testid="start">Start entry</Button>);
    fireEvent.click(screen.getByTestId("start"));
  };

  it("says a refusal in the app-level message, in the definition's sentence when the API's code has no words, and draws nothing under the button", async () => {
    refusedWith(new ApiError({}, 409), { fallback: "We could not start your entry." });

    expect(await screen.findByTestId("app-toast")).toHaveTextContent("We could not start your entry.");
    expect(screen.getByTestId("app-toast")).not.toHaveTextContent("Try again");
    expect(screen.queryByTestId("start-error")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps the refusal showing until the person dismisses it", async () => {
    refusedWith(new ApiError({}, 409));

    expect(await screen.findByTestId("app-toast")).toHaveTextContent("That did not go through.");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));

    await waitFor(() => expect(screen.queryByTestId("app-toast")).not.toBeInTheDocument());
  });

  it("says the shared sentence, with no Try again, for a refusal when neither the API's code nor the definition has words", async () => {
    refusedWith(new ApiError({}, 409));

    await waitFor(() => expect(getShownToasts().map((toast) => toast.title)).toEqual(["That did not go through."]));
  });

  it("falls back on the shared sentence when a definition's own is empty, so a refusal is never a blank box", async () => {
    refusedWith(new ApiError({}, 409), { fallback: "" });

    await waitFor(() => expect(getShownToasts().map((toast) => toast.title)).toEqual(["That did not go through."]));
  });

  it("takes its own last refusal away on the next press, so refused, refused, saved leaves only the confirmation", async () => {
    const send = vi.fn<(request: Request) => Promise<Answer>>()
      .mockRejectedValueOnce(new ApiError({}, 409))
      .mockRejectedValueOnce(new ApiError({}, 409))
      .mockResolvedValueOnce(answer);
    const write = apiWrite(mutationOf(send), { invalidates: () => [], log });
    inApp(<Button action={{ write, request }} data-testid="start">Start entry</Button>);
    const titles = () => getShownToasts().map((toast) => toast.title);

    fireEvent.click(screen.getByTestId("start"));
    await waitFor(() => expect(titles()).toEqual(["That did not go through."]));
    fireEvent.click(screen.getByTestId("start"));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(titles()).toEqual(["That did not go through."]));
    fireEvent.click(screen.getByTestId("start"));

    await waitFor(() => expect(titles()).toEqual(["Saved"]));
  });

  it("keeps the words of an answer that came back empty, since the write may have been saved", async () => {
    const empty = new ApiUnexpectedAnswerError(200);
    refusedWith(empty, { fallback: "We could not start your entry." });

    await waitFor(() => expect(getShownToasts().map((toast) => toast.title)).toEqual([empty.message]));
    expect(empty.message).not.toContain("did not go through");
  });

  it("adds Try again when the API answered with a fault of its own", async () => {
    refusedWith(new ApiError({}, 503), { fallback: "We could not start your entry." });

    await waitFor(() => expect(getShownToasts().map((toast) => toast.title)).toEqual(["We could not start your entry. Try again."]));
  });

  it("says our sentence with Try again when the API cannot be reached, never the browser's own words", async () => {
    refusedWith(new TypeError("Failed to fetch"));

    await waitFor(() => expect(getShownToasts().map((toast) => toast.title)).toEqual(["That did not go through. Try again."]));
  });

  it("shows the words of the API's refusal code over the definition's sentence", async () => {
    refusedWith(new ApiError({ error: { code: "LEAGUE_NOT_FOUND", kind: 'NOT_FOUND', message: "internal words" } }, 404), { fallback: "We could not start your entry." });

    const toast = await screen.findByTestId("app-toast");
    expect(toast).not.toHaveTextContent("We could not start your entry.");
    expect(toast).not.toHaveTextContent("internal words");
    expect(toast).not.toHaveTextContent("Try again");
  });
});

describe("Button given a write that asks first", () => {
  const asking = (send: (request: Request) => Promise<Answer>) => apiWrite(mutationOf(send), {
    invalidates: () => [],
    saved: (_answer, _request, shown: { entryName: string }) => ({ title: `${shown.entryName} withdrawn`, tone: "success" }),
    refused: { fallback: "We could not withdraw the entry." },
    asks: {
      title: (_request, shown) => `Withdraw ${shown.entryName}?`,
      sentence: (_request, shown) => `${shown.entryName} and its picks will be removed.`,
      confirmLabel: "Withdraw",
      tone: "danger",
    },
    log,
  });

  it("asks with the definition's question and sends nothing until the person confirms", async () => {
    const send = vi.fn((_request: Request) => Promise.resolve(answer));
    inApp(<Button action={{ write: asking(send), request, shown: { entryName: "Big Dawgs 2" } }} data-testid="withdraw">Withdraw</Button>);

    fireEvent.click(screen.getByTestId("withdraw"));

    const dialog = await screen.findByTestId("withdraw-dialog");
    expect(dialog).toHaveTextContent("Withdraw Big Dawgs 2?");
    expect(dialog).toHaveTextContent("Big Dawgs 2 and its picks will be removed.");
    expect(send).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("withdraw-confirm"));

    await waitFor(() => expect(send).toHaveBeenCalledWith(request, expect.anything()));
    await waitFor(() => expect(screen.queryByTestId("withdraw-dialog")).not.toBeInTheDocument());
    expect(getShownToasts().map((toast) => toast.title)).toEqual(["Big Dawgs 2 withdrawn"]);
    // The opener is not natively disabled while the question closes, so it can take the keyboard back.
    expect(screen.getByTestId("withdraw")).toBeEnabled();
  });

  it("sends nothing when the person cancels the question", async () => {
    const send = vi.fn((_request: Request) => Promise.resolve(answer));
    inApp(<Button action={{ write: asking(send), request, shown: { entryName: "Big Dawgs 2" } }} data-testid="withdraw">Withdraw</Button>);

    fireEvent.click(screen.getByTestId("withdraw"));
    fireEvent.click(within(await screen.findByTestId("withdraw-dialog")).getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(screen.queryByTestId("withdraw-dialog")).not.toBeInTheDocument());
    expect(send).not.toHaveBeenCalled();
  });

  it("shows a refusal inside the question, which stays open, and opens clean the next time", async () => {
    const send = vi.fn((_request: Request) => Promise.reject<Answer>(new ApiError({}, 409)));
    inApp(<Button action={{ write: asking(send), request, shown: { entryName: "Big Dawgs 2" } }} data-testid="withdraw">Withdraw</Button>);

    fireEvent.click(screen.getByTestId("withdraw"));
    fireEvent.click(await screen.findByTestId("withdraw-confirm"));

    expect(await screen.findByTestId("withdraw-dialog-error")).toHaveTextContent("We could not withdraw the entry.");
    expect(screen.queryByTestId("app-toast")).not.toBeInTheDocument();

    fireEvent.click(within(screen.getByTestId("withdraw-dialog")).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByTestId("withdraw-dialog")).not.toBeInTheDocument());
    fireEvent.click(screen.getByTestId("withdraw"));
    await screen.findByTestId("withdraw-dialog");
    expect(screen.queryByTestId("withdraw-dialog-error")).not.toBeInTheDocument();
  });
});

describe("Button that is unavailable", () => {
  it("puts the button and its reason together where the button alone would sit", () => {
    inApp(<Button placement={{ atRowEnd: true }} unavailable="Entries closed at 1:00 PM.">Start entry</Button>);

    // eslint-disable-next-line testing-library/no-node-access -- the pair's wrapper has no role of its own
    const pair = screen.getByRole("button", { name: "Start entry" }).parentElement;
    expect(pair).toHaveClass("ml-auto");
    expect(pair).toContainElement(screen.getByText("Entries closed at 1:00 PM."));
    expect(screen.getByRole("button", { name: "Start entry" })).not.toHaveClass("ml-auto");
  });

  it("says why under itself, tells a screen reader it is off, and a press does nothing", () => {
    const onClick = vi.fn();
    inApp(<Button onClick={onClick} unavailable="Entries closed at 1:00 PM.">Start entry</Button>);

    const button = screen.getByRole("button", { name: "Start entry" });
    fireEvent.click(button);

    expect(onClick).not.toHaveBeenCalled();
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).toHaveAccessibleDescription("Entries closed at 1:00 PM.");
    expect(screen.getByText("Entries closed at 1:00 PM.")).toBeVisible();
  });
});

describe("Button whose write waits with a group of writes", () => {
  /** A pick's save and the submit that must not pass it, as a pick screen names them. */
  function pickAndSubmit(sendPick: (request: Request) => Promise<Answer>, sendSubmit: (request: Request) => Promise<Answer>) {
    const savePick = apiWrite(mutationOf(sendPick), { invalidates: () => [], log: { feature: "action-button-test", action: "pick.save" } });
    const submit = apiWrite(mutationOf(sendSubmit), { invalidates: () => [], refused: { fallback: "We could not submit your picks." }, log: { feature: "action-button-test", action: "picks.submit" } });
    writesThatWait(savePick, submit);
    return { savePick, submit };
  }

  it("is held while another write of its group is on its way: off without the busy mark, and a press then sends nothing, not even once that write lands", async () => {
    const pick = heldSend();
    const sendSubmit = vi.fn(() => Promise.resolve(answer));
    const { savePick, submit } = pickAndSubmit(pick.send, sendSubmit);
    inApp(<><Button action={{ write: savePick, request }}>Pick Chiefs</Button><Button action={{ write: submit, request }}>Submit</Button></>);

    fireEvent.click(screen.getByRole("button", { name: "Pick Chiefs" }));
    const submitButton = screen.getByRole("button", { name: "Submit" });
    await waitFor(() => expect(submitButton).toHaveAttribute("aria-disabled", "true"));
    expect(submitButton).not.toHaveAttribute("aria-busy");
    fireEvent.click(submitButton);

    pick.land();
    await waitFor(() => expect(submitButton).not.toHaveAttribute("aria-disabled"));
    expect(sendSubmit).not.toHaveBeenCalled();

    fireEvent.click(submitButton);
    await waitFor(() => expect(sendSubmit).toHaveBeenCalledTimes(1));
  });

  it("sends nothing for a press made in the same instant as another write of its group, before either has drawn", async () => {
    const pick = heldSend();
    const sendSubmit = vi.fn(() => Promise.resolve(answer));
    const { savePick, submit } = pickAndSubmit(pick.send, sendSubmit);
    inApp(<><Button action={{ write: savePick, request }}>Pick Chiefs</Button><Button action={{ write: submit, request }}>Submit</Button></>);

    fireEvent.click(screen.getByRole("button", { name: "Pick Chiefs" }));
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));

    await waitFor(() => expect(pick.send).toHaveBeenCalledTimes(1));
    pick.land();
    await waitFor(() => expect(screen.getByRole("button", { name: "Submit" })).not.toHaveAttribute("aria-disabled"));
    expect(sendSubmit).not.toHaveBeenCalled();
  });

  it("takes its own refusal away when a later write of its group starts", async () => {
    const sendPick = vi.fn(() => Promise.resolve(answer));
    const { savePick, submit } = pickAndSubmit(sendPick, () => Promise.reject(new ApiError({}, 409)));
    inApp(<><Button action={{ write: savePick, request }}>Pick Chiefs</Button><Button action={{ write: submit, request }}>Submit</Button></>);

    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(getShownToasts().map((toast) => toast.title)).toEqual(["We could not submit your picks."]));

    fireEvent.click(screen.getByRole("button", { name: "Pick Chiefs" }));

    await waitFor(() => expect(getShownToasts().map((toast) => toast.title)).toEqual(["Saved"]));
  });

  it("keeps its refusal while nothing else of its group has run, and a write outside the group leaves it standing", async () => {
    const { submit } = pickAndSubmit(() => Promise.resolve(answer), () => Promise.reject(new ApiError({}, 409)));
    const other = apiWrite(mutationOf(() => Promise.resolve(answer)), { invalidates: () => [], saved: () => ({ title: "Reminder sent", tone: "success" }), log });
    inApp(<><Button action={{ write: other, request }}>Send reminder</Button><Button action={{ write: submit, request }}>Submit</Button></>);

    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(getShownToasts()).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "Send reminder" }));

    await waitFor(() => expect(getShownToasts().map((toast) => toast.title)).toEqual(["We could not submit your picks.", "Reminder sent"]));
  });

  it("is not held by a write outside its group", async () => {
    const reminder = heldSend();
    const sendSubmit = vi.fn(() => Promise.resolve(answer));
    const { submit } = pickAndSubmit(() => Promise.resolve(answer), sendSubmit);
    const other = apiWrite(mutationOf(reminder.send), { invalidates: () => [], log });
    inApp(<><Button action={{ write: other, request }}>Send reminder</Button><Button action={{ write: submit, request }}>Submit</Button></>);

    fireEvent.click(screen.getByRole("button", { name: "Send reminder" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Send reminder" })).toHaveAttribute("aria-busy", "true"));
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));

    await waitFor(() => expect(sendSubmit).toHaveBeenCalledTimes(1));
    reminder.land();
  });
});

describe("Button whose write words its refusal from the press", () => {
  it("says the definition's sentence filled from what this press showed", async () => {
    const write = apiWrite<Answer, Request, { team: string }>(mutationOf(() => Promise.reject(new ApiError({}, 409))), {
      invalidates: () => [],
      refused: (_request, shown) => ({ fallback: `${shown.team} could not be removed.` }),
      log,
    });
    inApp(<><Button action={{ write, request, shown: { team: "Sharks" } }}>Remove Sharks</Button><Button action={{ write, request, shown: { team: "Jets" } }}>Remove Jets</Button></>);

    fireEvent.click(screen.getByRole("button", { name: "Remove Jets" }));

    await waitFor(() => expect(getShownToasts().map((toast) => toast.title)).toEqual(["Jets could not be removed."]));
  });

  it("says the shared refusal words, and stays on screen, when the definition's refusal function throws", async () => {
    const write = apiWrite<Answer, Request>(mutationOf(() => Promise.reject(new ApiError({}, 409))), {
      invalidates: () => [],
      refused: () => {
        throw new Error("no words");
      },
      asks: { title: () => "Remove Jets?", confirmLabel: "Remove" },
      log,
    });
    inApp(<Button action={{ write, request }} data-testid="remove">Remove Jets</Button>);

    fireEvent.click(screen.getByRole("button", { name: "Remove Jets" }));
    fireEvent.click(screen.getByTestId("remove-confirm"));

    // Inside the open question, which draws the refusal from the hook as well as from the press's answer.
    expect(await screen.findByTestId("remove-dialog-error")).toHaveTextContent("That did not go through.");
  });
});
