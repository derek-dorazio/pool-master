import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiSaveOnPress, type ApiSaveOnPress } from "@/lib/api-writes";
import { dismissAllToasts, getShownToasts } from "@/lib/toast-store";
import { Switch } from "./switch";
import { Toaster } from "./toaster";
import { refusedByTheApi } from "@/test/refused-by-the-api";
import { refusalOf } from "./refusal";

type Request = { path: { settingId: string }; body: { enabled: boolean } };
type Answer = { enabled: boolean };
type Send = (request: Request) => Promise<Answer>;

const writeOf = (send: Send): ApiSaveOnPress<Answer, Request> => apiSaveOnPress(() => ({ mutationFn: send }), {
  // No read is cached here: the harness itself holds what the answer says.
  caches: () => [],
  invalidates: () => [],
  log: { feature: "switch-test", action: "setting.update" },
  refused: { fallback: "We could not save that change." },
  toastWhen: () => null,
});

/** A send the test settles itself, one flip at a time. */
function heldSend() {
  const waiting: { land: () => void; refuse: (error: Error) => void }[] = [];
  const send = vi.fn((request: Request) => new Promise<Answer>((resolve, reject) => {
    waiting.push({ land: () => resolve({ enabled: request.body.enabled }), refuse: reject });
  }));
  const next = () => {
    const first = waiting.shift();
    if (first === undefined) throw new Error("No flip is waiting");
    return first;
  };
  return { send, next };
}

/** A setting as a page holds it: the switch shows what the API last answered, here kept in the wrapped send. */
function Setting({ label, startsOn = true, write }: { label: string; startsOn?: boolean; write: (saved: (enabled: boolean) => void) => ApiSaveOnPress<Answer, Request> }) {
  const [isOn, setIsOn] = useState(startsOn);
  const [definition] = useState(() => write(setIsOn));
  return (
    <Switch
      action={{ write: definition, request: (next) => ({ path: { settingId: label }, body: { enabled: next } }) }}
      checked={isOn}
      label={label}
      testId={label}
    />
  );
}

/** Builds the page's definition around a send, telling the page each saved value as the cache would. */
const keeping = (send: Send) => (saved: (enabled: boolean) => void) => writeOf(async (request) => {
  const answer = await send(request);
  saved(answer.enabled);
  return answer;
});

function inApp(children: ReactNode) {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}>{children}<Toaster /></QueryClientProvider>);
}

const theSwitch = (name: string) => screen.getByRole("switch", { name });

afterEach(() => dismissAllToasts());

describe("Switch given an action saves its own flip", () => {
  it("shows where it is going at once, busy, and sends the value it was flipped to", async () => {
    const { next, send } = heldSend();
    inApp(<Setting label="Results" write={keeping(send)} />);

    fireEvent.click(theSwitch("Results"));

    await waitFor(() => expect(theSwitch("Results")).toHaveAttribute("aria-busy", "true"));
    expect(theSwitch("Results")).not.toBeChecked();
    expect(within(theSwitch("Results")).getByTestId("switch-busy-spinner")).toBeInTheDocument();
    expect(send).toHaveBeenCalledWith({ path: { settingId: "Results" }, body: { enabled: false } });

    next().land();
    await waitFor(() => expect(theSwitch("Results")).not.toHaveAttribute("aria-busy"));
    expect(theSwitch("Results")).not.toBeChecked();
  });

  it("turns on a setting that is off", async () => {
    const send = vi.fn((request: Request) => Promise.resolve({ enabled: request.body.enabled }));
    inApp(<Setting label="Results" startsOn={false} write={keeping(send)} />);

    fireEvent.click(theSwitch("Results"));

    await waitFor(() => expect(theSwitch("Results")).toBeChecked());
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ body: { enabled: true } }));
  });

  it("sends one save for two presses in the same instant, and none for a press while it saves", async () => {
    const { next, send } = heldSend();
    inApp(<Setting label="Results" write={keeping(send)} />);

    fireEvent.click(theSwitch("Results"));
    fireEvent.click(theSwitch("Results"));
    await waitFor(() => expect(theSwitch("Results")).toHaveAttribute("aria-busy", "true"));
    fireEvent.click(theSwitch("Results"));

    expect(send).toHaveBeenCalledTimes(1);
    next().land();
  });

  it("keeps the keyboard's place on itself while it saves and afterwards", async () => {
    const { next, send } = heldSend();
    inApp(<Setting label="Results" write={keeping(send)} />);
    theSwitch("Results").focus();

    fireEvent.click(theSwitch("Results"));
    await waitFor(() => expect(theSwitch("Results")).toHaveAttribute("aria-disabled", "true"));
    expect(theSwitch("Results")).toHaveFocus();

    next().land();
    await waitFor(() => expect(theSwitch("Results")).not.toHaveAttribute("aria-disabled"));
    expect(theSwitch("Results")).toHaveFocus();
  });

  it("says a quiet Saved beside itself once it lands, not before, and shows no toast", async () => {
    const { next, send } = heldSend();
    inApp(<Setting label="Results" write={keeping(send)} />);

    fireEvent.click(theSwitch("Results"));
    await waitFor(() => expect(theSwitch("Results")).toHaveAttribute("aria-busy", "true"));
    expect(screen.queryByText("Saved")).not.toBeInTheDocument();
    next().land();

    await waitFor(() => expect(screen.getByTestId("Results-saved")).toHaveTextContent("Saved"));
    expect(getShownToasts()).toEqual([]);
  });

  it("goes back when refused and says why in the app-level message, which stays, with no Saved", async () => {
    const { next, send } = heldSend();
    inApp(<Setting label="Results" write={keeping(send)} />);

    fireEvent.click(theSwitch("Results"));
    await waitFor(() => expect(theSwitch("Results")).not.toBeChecked());
    next().refuse(refusedByTheApi());

    expect(await screen.findByTestId("app-toast")).toHaveTextContent("We could not save that change.");
    expect(theSwitch("Results")).toBeChecked();
    expect(screen.queryByText("Saved")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(screen.queryByTestId("app-toast")).not.toBeInTheDocument());
  });

  it("takes its own last refusal away on the next flip", async () => {
    const { next, send } = heldSend();
    inApp(<Setting label="Results" write={keeping(send)} />);

    fireEvent.click(theSwitch("Results"));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    next().refuse(refusedByTheApi());
    await screen.findByTestId("app-toast");
    await waitFor(() => expect(theSwitch("Results")).not.toHaveAttribute("aria-busy"));
    fireEvent.click(theSwitch("Results"));

    expect(getShownToasts()).toEqual([]);
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    next().land();
    await waitFor(() => expect(theSwitch("Results")).not.toBeChecked());
  });
});

describe("Switches given the same write", () => {
  const twoSettings = (send: Send) => {
    const shared = writeOf(send);
    inApp(<><Setting label="Results" write={() => shared} /><Setting label="Receipts" write={() => shared} /></>);
  };

  it("hold each other while one saves: the neighbour takes no press, is not itself busy, and keeps its value", async () => {
    const { next, send } = heldSend();
    twoSettings(send);

    fireEvent.click(theSwitch("Results"));
    // In the same instant, before the hold has shown.
    fireEvent.click(theSwitch("Receipts"));
    await waitFor(() => expect(theSwitch("Receipts")).toHaveAttribute("aria-disabled", "true"));
    fireEvent.click(theSwitch("Receipts"));

    expect(theSwitch("Receipts")).not.toHaveAttribute("aria-busy");
    expect(theSwitch("Receipts")).toBeChecked();
    expect(send).toHaveBeenCalledTimes(1);

    next().land();
    await waitFor(() => expect(theSwitch("Receipts")).not.toHaveAttribute("aria-disabled"));
    fireEvent.click(theSwitch("Receipts"));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    next().land();
  });

  it("show one Saved between them, beside the latest flip", async () => {
    twoSettings((request) => Promise.resolve({ enabled: request.body.enabled }));

    fireEvent.click(theSwitch("Results"));
    await waitFor(() => expect(screen.getByTestId("Results-saved")).toHaveTextContent("Saved"));
    await waitFor(() => expect(theSwitch("Receipts")).not.toHaveAttribute("aria-disabled"));
    fireEvent.click(theSwitch("Receipts"));

    await waitFor(() => expect(screen.getByTestId("Receipts-saved")).toHaveTextContent("Saved"));
    expect(screen.getAllByText("Saved")).toHaveLength(1);
  });

  it("do not hold a switch given another write", async () => {
    const { next, send } = heldSend();
    const other = vi.fn((request: Request) => Promise.resolve({ enabled: request.body.enabled }));
    inApp(<><Setting label="Results" write={keeping(send)} /><Setting label="Kickoff" write={keeping(other)} /></>);

    fireEvent.click(theSwitch("Results"));
    await waitFor(() => expect(theSwitch("Results")).toHaveAttribute("aria-busy", "true"));
    expect(theSwitch("Kickoff")).not.toHaveAttribute("aria-disabled");
    fireEvent.click(theSwitch("Kickoff"));

    await waitFor(() => expect(theSwitch("Kickoff")).not.toBeChecked());
    next().land();
  });
});

describe("Switches given the same write, when a save is already on its way", () => {
  it("go back and release the others when the save is refused", async () => {
    const { next, send } = heldSend();
    const shared = writeOf(send);
    inApp(<><Setting label="Results" write={() => shared} /><Setting label="Receipts" write={() => shared} /></>);

    fireEvent.click(theSwitch("Results"));
    await waitFor(() => expect(theSwitch("Receipts")).toHaveAttribute("aria-disabled", "true"));
    next().refuse(refusedByTheApi());

    await waitFor(() => expect(theSwitch("Receipts")).not.toHaveAttribute("aria-disabled"));
    expect(theSwitch("Results")).toBeChecked();
    fireEvent.click(theSwitch("Receipts"));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    next().land();
  });

  it("name the one refused in the message, so another's Saved is not read as failing", async () => {
    const send = vi.fn<Send>()
      .mockRejectedValueOnce(refusedByTheApi())
      .mockImplementation((request) => Promise.resolve({ enabled: request.body.enabled }));
    const shared = writeOf(send);
    inApp(<><Setting label="Live standings" write={() => shared} /><Setting label="Results" write={() => shared} /></>);

    fireEvent.click(theSwitch("Live standings"));
    await screen.findByTestId("app-toast");
    await waitFor(() => expect(theSwitch("Results")).not.toHaveAttribute("aria-disabled"));
    fireEvent.click(theSwitch("Results"));

    await waitFor(() => expect(screen.getByTestId("Results-saved")).toHaveTextContent("Saved"));
    expect(getShownToasts()).toEqual([expect.objectContaining({ title: "Live standings", description: "We could not save that change.", tone: "danger" })]);
  });

  it("start held when they appear while another is saving", async () => {
    const { next, send } = heldSend();
    const shared = writeOf(send);
    const client = new QueryClient();
    const page = (more: ReactNode) => <QueryClientProvider client={client}><Setting label="Results" write={() => shared} />{more}</QueryClientProvider>;
    const { rerender } = render(page(null));
    fireEvent.click(theSwitch("Results"));
    await waitFor(() => expect(theSwitch("Results")).toHaveAttribute("aria-busy", "true"));

    rerender(page(<Setting label="Receipts" write={() => shared} />));

    expect(theSwitch("Receipts")).toHaveAttribute("aria-disabled", "true");
    next().land();
    await waitFor(() => expect(theSwitch("Receipts")).not.toHaveAttribute("aria-disabled"));
  });

  it("refuse a write defined while rendering, which could hold nothing", () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const client = new QueryClient();
    const page = () => (
      <QueryClientProvider client={client}>
        <Switch action={{ write: writeOf(() => Promise.resolve({ enabled: true })), request: (next) => ({ path: { settingId: "x" }, body: { enabled: next } }) }} checked label="Results" />
      </QueryClientProvider>
    );
    const { rerender } = render(page());

    expect(() => rerender(page())).toThrow("setting.update is defined while rendering");
    errors.mockRestore();
  });
});

describe("Switch the API refuses", () => {
  const draw = (refusal: ReturnType<typeof refusalOf>) => {
    const send = vi.fn<Send>((sent) => Promise.resolve({ enabled: sent.body.enabled }));
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Switch action={{ write: writeOf(send), request: (enabled) => ({ path: { settingId: "results" }, body: { enabled } }) }} checked label="Results" refusal={refusal} />
      </QueryClientProvider>,
    );
    return send;
  };

  it("is held with the API's reason in view under it, stays in the tab order, and sends nothing", async () => {
    const send = draw(refusalOf("LeagueChangeRefusal", "LEAGUE_INACTIVE"));

    const control = screen.getByRole("switch", { name: "Results" });
    expect(control).toHaveAttribute("aria-disabled", "true");
    expect(control).toBeEnabled();
    expect(control).toHaveAccessibleDescription(/^This league is inactive/);
    expect(screen.getByText(/^This league is inactive/)).toBeVisible();
    fireEvent.click(control);
    // A send leaves a moment after the press, so give one the time to.
    await act(() => new Promise((resolve) => { setTimeout(resolve, 20); }));
    expect(send).not.toHaveBeenCalled();
  });

  it("flips when the API refuses nothing", async () => {
    const send = draw(refusalOf("LeagueChangeRefusal", null));
    fireEvent.click(screen.getByRole("switch", { name: "Results" }));

    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  });
});
