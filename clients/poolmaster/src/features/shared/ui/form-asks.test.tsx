import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { apiWrite, askedConsequence } from "@/lib/api-writes";
import { dismissAllToasts } from "@/lib/toast-store";
import { DataMemoryRouter } from "@/test/data-memory-router";
import { refusedByTheApi } from "@/test/refused-by-the-api";
import { FormDialog } from "./form-dialog";
import { FormPage } from "./form-page";
import { Toaster } from "./toaster";

/** Stands in for a generated request schema. */
const zExtendRequest = z.object({ months: z.number().int().min(1).max(12) });
type Request = { body: z.output<typeof zExtendRequest>; confirmedCount?: number };
type Answer = { extendedCount: number };

const log = { feature: "form-asks-test", action: "plan.extend" };
const lands = () => vi.fn((_request: Request) => Promise.resolve<Answer>({ extendedCount: 3 }));

function inApp(children: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}>{children}<Toaster /></QueryClientProvider>);
}

const typeMonths = (value: string) => fireEvent.change(screen.getByLabelText("Months"), { target: { value } });
const question = () => screen.findByTestId("extend-question-dialog");
const press = (name: string) => userEvent.setup().click(screen.getByRole("button", { name }));

afterEach(() => dismissAllToasts());

describe("a form whose write asks first", () => {
  type Ask = { read?: () => Promise<{ leagueCount: number }>; send: (request: Request) => Promise<Answer> };
  function useAskingWrite({ read, send }: Ask) {
    return useState(() => apiWrite<Answer, Request>(() => ({ mutationFn: send }), {
      invalidates: () => [],
      refused: { fallback: "No preview is running." },
      asks: {
        title: ({ body }) => `Extend by ${String(body.months)} months?`,
        confirmLabel: "Extend them",
        ...(read === undefined ? { sentence: () => "Every running preview gets longer." } : {
          consequence: askedConsequence({
            read: ({ body }: Request) => ({ queryKey: ["extend-consequence", body.months], queryFn: read }),
            words: ({ leagueCount }: { leagueCount: number }) => ({ lead: `${String(leagueCount)} leagues change.` }),
            confirms: (asked, { leagueCount }) => ({ ...asked, confirmedCount: leagueCount }),
          }),
        }),
      },
      log,
    }))[0];
  }
  const form = {
    request: (body: Request["body"]) => ({ body }),
    schema: zExtendRequest,
    testId: "extend",
    title: "Extend previews",
    values: { months: 2 },
  };
  function ExtendAsking(ask: Ask) {
    const [open, setOpen] = useState(true);
    return <FormDialog {...form} fields={(field) => [field.number("months", { label: "Months" })]} onClose={() => setOpen(false)} open={open} write={useAskingWrite(ask)} />;
  }

  it("opens the question with the checked values in place of saving, and saves once when it is confirmed", async () => {
    const send = lands();
    inApp(<ExtendAsking send={send} />);

    typeMonths("5");
    await press("Save");

    expect(await question()).toHaveTextContent("Extend by 5 months?");
    expect(send).not.toHaveBeenCalled();
    const confirm = screen.getByRole("button", { name: "Extend them" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);

    await waitFor(() => expect(screen.queryByTestId("extend-dialog")).not.toBeInTheDocument());
    expect(screen.queryByTestId("extend-question-dialog")).not.toBeInTheDocument();
    expect(send.mock.calls).toEqual([[{ body: { months: 5 } }, expect.anything()]]);
  });

  it("never opens the question for a value the form's own check refuses", async () => {
    const send = lands();
    inApp(<ExtendAsking send={send} />);

    typeMonths("40");
    await press("Save");

    await waitFor(() => expect(screen.getByLabelText("Months")).toHaveAttribute("aria-invalid", "true"));
    expect(screen.queryByTestId("extend-question-dialog")).not.toBeInTheDocument();
    expect(send).not.toHaveBeenCalled();
  });

  it("goes back to the form with what was typed and the keyboard on its button when the question is cancelled", async () => {
    const send = lands();
    inApp(<ExtendAsking send={send} />);

    typeMonths("5");
    await press("Save");
    fireEvent.click(within(await question()).getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(screen.queryByTestId("extend-question-dialog")).not.toBeInTheDocument());
    expect(screen.getByLabelText("Months")).toHaveValue("5");
    await waitFor(() => expect(screen.getByRole("button", { name: "Save" })).toHaveFocus());
    expect(send).not.toHaveBeenCalled();
  });

  it("keeps the question open and busy while the save is on its way, with its way out held", async () => {
    let settle: (answer: Answer) => void = () => undefined;
    inApp(<ExtendAsking send={() => new Promise<Answer>((resolve) => { settle = resolve; })} />);

    typeMonths("5");
    await press("Save");
    fireEvent.click(within(await question()).getByTestId("extend-question-confirm"));

    await waitFor(() => expect(screen.getByTestId("extend-question-confirm")).toHaveAttribute("aria-busy", "true"));
    expect(within(screen.getByTestId("extend-question-dialog")).getByRole("button", { name: "Cancel" })).toBeDisabled();
    act(() => settle({ extendedCount: 1 }));
    await waitFor(() => expect(screen.queryByTestId("extend-question-dialog")).not.toBeInTheDocument());
  });

  it("closes the question when the save is refused and says why on the form, with the keyboard there and what was typed kept", async () => {
    inApp(<ExtendAsking send={() => Promise.reject(refusedByTheApi())} />);

    typeMonths("5");
    await press("Save");
    fireEvent.click(within(await question()).getByTestId("extend-question-confirm"));

    await waitFor(() => expect(screen.getByTestId("extend-message")).toHaveTextContent("No preview is running."));
    expect(screen.queryByTestId("extend-question-dialog")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Months")).toHaveValue("5");
    await waitFor(() => expect(screen.getByTestId("extend-message")).toHaveFocus());
  });

  it("says what the API answers will happen, and sends what was confirmed", async () => {
    const send = lands();
    inApp(<ExtendAsking read={() => Promise.resolve({ leagueCount: 7 })} send={send} />);

    typeMonths("5");
    await press("Save");
    expect(await screen.findByText("7 leagues change.")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("extend-question-confirm"));

    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]?.[0]).toEqual({ body: { months: 5 }, confirmedCount: 7 });
  });

  it("takes the last refusal off the form when the next save asks its question again", async () => {
    inApp(<ExtendAsking send={() => Promise.reject(refusedByTheApi())} />);

    typeMonths("5");
    await press("Save");
    fireEvent.click(within(await question()).getByTestId("extend-question-confirm"));
    await waitFor(() => expect(screen.getByTestId("extend-message")).toHaveTextContent("No preview is running."));
    fireEvent.click(screen.getByTestId("extend-save"));

    await question();
    expect(screen.getByTestId("extend-message")).toBeEmptyDOMElement();
  });

  it("puts the keyboard at the top of a form page that stays, once a confirmed save has landed and the question has gone", async () => {
    function ExtendInPlace(ask: Ask) {
      return <FormPage {...form} fields={(field) => [field.number("months", { label: "Months" })]} inSection savedValues={() => ({ months: 5 })} write={useAskingWrite(ask)} />;
    }
    inApp(<DataMemoryRouter initialEntries={["/"]}><ExtendInPlace send={lands()} /></DataMemoryRouter>);

    typeMonths("5");
    await press("Save");
    fireEvent.click(within(await question()).getByTestId("extend-question-confirm"));

    await waitFor(() => expect(screen.queryByTestId("extend-question-dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId("extend-message")).toHaveFocus());
    // Wait past the closing question's own hand-back of the keyboard.
    await act(() => new Promise((resolve) => { setTimeout(resolve, 50); }));
    expect(screen.getByTestId("extend-message")).toHaveFocus();
  });

  it("asks only whether to discard when Back is pressed with the question open", async () => {
    const send = lands();
    function ExtendPage(ask: Ask) {
      const navigate = useNavigate();
      return (
        <>
          <button onClick={() => void navigate(-1)} type="button">Back</button>
          <FormPage {...form} cancelTo="/plans" fields={(field) => [field.number("months", { label: "Months" })]} then={() => undefined} write={useAskingWrite(ask)} />
        </>
      );
    }
    inApp(<DataMemoryRouter initialEntries={["/plans", "/extend"]}><ExtendPage send={send} /></DataMemoryRouter>);

    typeMonths("5");
    fireEvent.click(screen.getByTestId("extend-save"));
    await question();
    fireEvent.click(screen.getByText("Back"));

    expect(await screen.findByText("Discard your changes?")).toBeInTheDocument();
    expect(screen.queryByTestId("extend-question-dialog")).not.toBeInTheDocument();
    expect(send).not.toHaveBeenCalled();
  });

  it("asks on a form page too, and stays on the page until the question is confirmed", async () => {
    const then = vi.fn();
    function ExtendPage(ask: Ask) {
      return <FormPage {...form} cancelTo="/plans" fields={(field) => [field.number("months", { label: "Months" })]} then={then} write={useAskingWrite(ask)} />;
    }
    inApp(<DataMemoryRouter initialEntries={["/"]}><ExtendPage send={lands()} /></DataMemoryRouter>);

    typeMonths("5");
    fireEvent.click(screen.getByTestId("extend-save"));
    fireEvent.click(within(await question()).getByTestId("extend-question-confirm"));

    await waitFor(() => expect(then).toHaveBeenCalledWith({ extendedCount: 3 }));
  });
});
