import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiWrite } from "@/lib/api-writes";
import { ApiError } from "@/lib/errors";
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
  return render(<QueryClientProvider client={client}>{children}</QueryClientProvider>);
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
    expect(button).toBeDisabled();
    expect(button).toHaveTextContent("Start entry");
    expect(within(button).getByTestId("button-busy-spinner")).toBeInTheDocument();
    fireEvent.click(button);
    expect(send).toHaveBeenCalledTimes(1);

    land();
    await waitFor(() => expect(button).not.toHaveAttribute("aria-busy"));
    expect(button).toBeEnabled();
  });

  it("says the shared Saved when the write's definition names no confirmation of its own", async () => {
    const write = apiWrite(mutationOf(() => Promise.resolve(answer)), { invalidates: () => [], log });
    inApp(<Button action={{ write, request }}>Send reminder</Button>);

    fireEvent.click(screen.getByRole("button", { name: "Send reminder" }));

    await waitFor(() => expect(getShownToasts().map((toast) => toast.title)).toEqual(["Saved"]));
  });

  it("hands the API's answer to `then` once the write has saved, and not when it is refused", async () => {
    const then = vi.fn();
    const send = vi.fn<(request: Request) => Promise<Answer>>().mockRejectedValueOnce(new ApiError({})).mockResolvedValueOnce(answer);
    const write = apiWrite(mutationOf(send), { invalidates: () => [], log });
    inApp(<Button action={{ write, request, then }}>Start entry</Button>);

    fireEvent.click(screen.getByRole("button", { name: "Start entry" }));
    await screen.findByRole("alert");
    expect(then).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Start entry" }));
    await waitFor(() => expect(then).toHaveBeenCalledWith(answer));
  });

  it("shows a refusal in words under the button: the definition's sentence when the API's code has none, and it goes when the next press saves", async () => {
    const send = vi.fn<(request: Request) => Promise<Answer>>().mockRejectedValueOnce(new ApiError({})).mockResolvedValueOnce(answer);
    const write = apiWrite(mutationOf(send), { invalidates: () => [], refused: { fallback: "We could not start your entry." }, log });
    inApp(<Button action={{ write, request }} data-testid="start">Start entry</Button>);

    fireEvent.click(screen.getByTestId("start"));
    expect(await screen.findByTestId("start-error")).toHaveTextContent("We could not start your entry.");

    fireEvent.click(screen.getByTestId("start"));
    await waitFor(() => expect(screen.queryByTestId("start-error")).not.toBeInTheDocument());
  });

  it("says the shared sentence for a refusal when neither the API's code nor the definition has words", async () => {
    const write = apiWrite(mutationOf(() => Promise.reject(new ApiError({}))), { invalidates: () => [], log });
    inApp(<Button action={{ write, request }}>Start entry</Button>);

    fireEvent.click(screen.getByRole("button", { name: "Start entry" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("That did not go through. Try again.");
  });

  it("shows the words of the API's refusal code over the definition's sentence", async () => {
    const refusal = new ApiError({ error: { code: "LEAGUE_NOT_FOUND", message: "internal words" } });
    const write = apiWrite(mutationOf(() => Promise.reject(refusal)), { invalidates: () => [], refused: { fallback: "We could not start your entry." }, log });
    inApp(<Button action={{ write, request }}>Start entry</Button>);

    fireEvent.click(screen.getByRole("button", { name: "Start entry" }));

    const alert = await screen.findByRole("alert");
    expect(alert).not.toHaveTextContent("We could not start your entry.");
    expect(alert).not.toHaveTextContent("internal words");
    expect(alert).not.toBeEmptyDOMElement();
  });
});

describe("Button given a write that asks first", () => {
  const asking = (send: (request: Request) => Promise<Answer>) => apiWrite(mutationOf(send), {
    invalidates: () => [],
    saved: (_answer, _request, shown: { entryName: string }) => ({ title: `${shown.entryName} withdrawn`, tone: "success" }),
    refused: { fallback: "We could not withdraw the entry." },
    asks: {
      title: (_request, shown) => `Withdraw ${shown.entryName}?`,
      consequence: (_request, shown) => `${shown.entryName} and its picks will be removed.`,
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
    const send = vi.fn((_request: Request) => Promise.reject<Answer>(new ApiError({})));
    inApp(<Button action={{ write: asking(send), request, shown: { entryName: "Big Dawgs 2" } }} data-testid="withdraw">Withdraw</Button>);

    fireEvent.click(screen.getByTestId("withdraw"));
    fireEvent.click(await screen.findByTestId("withdraw-confirm"));

    expect(await screen.findByTestId("withdraw-dialog-error")).toHaveTextContent("We could not withdraw the entry.");
    expect(screen.queryByTestId("withdraw-error")).not.toBeInTheDocument();

    fireEvent.click(within(screen.getByTestId("withdraw-dialog")).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByTestId("withdraw-dialog")).not.toBeInTheDocument());
    fireEvent.click(screen.getByTestId("withdraw"));
    await screen.findByTestId("withdraw-dialog");
    expect(screen.queryByTestId("withdraw-dialog-error")).not.toBeInTheDocument();
  });
});

describe("Button that is unavailable", () => {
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
