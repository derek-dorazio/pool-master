import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { apiWrite } from "@/lib/api-writes";
import { DataMemoryRouter } from "@/test/data-memory-router";
import { FormDialog } from "./form-dialog";
import { FormPage } from "./form-page";
import { refusalOf, type StatedRefusal } from "./refusal";

/** Stands in for a generated request schema. */
const zSetUpRequest = z.object({
  name: z.string().min(1),
  scoring: z.enum(["STANDARD", "CONFIDENCE"]),
  topPoints: z.number().int().min(1).max(16).optional(),
  entriesPerMember: z.number().int(),
  payouts: z.array(z.number().int().min(1).max(100)).min(1),
  bonuses: z.array(z.number().int()).optional(),
});
type Body = z.output<typeof zSetUpRequest>;
type Request = { path: { id: string }; body: Body };
const log = { feature: "form-sections-test", action: "contest.create" };
const START = { name: "Masters Pool", scoring: "STANDARD" as const, topPoints: "" as const, entriesPerMember: 2, payouts: [60, 40], bonuses: [] };

function SetUp({ held, opens = vi.fn(), refusal, send = vi.fn(() => Promise.resolve({})), values }: { /** Why the API refuses the form itself, drawn as one section of a page. */ held?: StatedRefusal | null; opens?: (body: Body) => void; refusal?: StatedRefusal | null; send?: (request: Request) => Promise<object>; values?: Partial<typeof START> }) {
  const [write] = useState(() => apiWrite(() => ({ mutationFn: send }), { invalidates: () => [], log }));
  return (
    <FormPage
      {...(held === undefined ? { inSection: false as const } : { inSection: true as const, refusal: held })}
      cancelTo="/"
      check={{ label: "Preview picks", opens, refusal }}
      creates="Create contest"
      fields={(field) => [
        field.section({ title: "Name", step: 1, help: "Members see it everywhere." }, [
          field.text("name", { label: "Contest name" }),
          field.select("scoring", { label: "Scoring", options: [{ value: "STANDARD", label: "Standard" }, { value: "CONFIDENCE", label: "Confidence" }] }),
        ]),
        field.section({ title: "Points", step: 2 }, [field.number("topPoints", { label: "Top points", shownWhen: { field: "scoring", is: ["CONFIDENCE"] } })]),
        field.section({ title: "Entries", step: 3 }, [
          field.choice("entriesPerMember", { label: "Entries for each member", min: 1, max: 4, labelOf: (count) => `${String(count)} each` }),
          field.numbers("payouts", { label: "Payouts" }),
          field.numbers("bonuses", { label: "Bonuses", helperText: "For the top places." }),
        ]),
      ]}
      request={(body) => ({ path: { id: "league-1" }, body })}
      schema={zSetUpRequest}
      testId="set-up"
      title="Set up"
      values={{ ...START, ...values }}
      write={write}
    />
  );
}

function show(form: Parameters<typeof SetUp>[0] = {}) {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  render(<QueryClientProvider client={client}><DataMemoryRouter><SetUp {...form} /></DataMemoryRouter></QueryClientProvider>);
}

const create = () => fireEvent.click(screen.getByTestId("set-up-save"));
const preview = () => screen.getByTestId("set-up-check");
const type = (key: string, value: string) => fireEvent.change(screen.getByTestId(`set-up-${key}`), { target: { value } });

/** A form that stays on its page, over the fields a test gives it. */
function showStaying(fields: Parameters<typeof FormPage<typeof zSetUpRequest, Body, Request>>[0]["fields"], answer: (body: Body) => Body = (body) => body) {
  const start = { ...START, topPoints: 1 };
  const write = apiWrite(() => ({ mutationFn: ({ body }: Request) => Promise.resolve(answer(body)) }), { invalidates: () => [], log });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <DataMemoryRouter>
        <FormPage cancelTo="/" fields={fields} request={(body) => ({ path: { id: "league-1" }, body })} savedValues={(body) => ({ ...start, name: body.name, payouts: body.payouts })} schema={zSetUpRequest} testId="set-up" title="Set up" values={start} write={write} />
      </DataMemoryRouter>
    </QueryClientProvider>,
  );
}

describe("a form page in titled parts", () => {
  it("draws each part with its title, its number and its how-it-works, and the fields inside it", () => {
    show();

    const name = screen.getByRole("region", { name: /Name$/ });
    expect(within(name).getByLabelText(/^Contest name/)).toHaveValue("Masters Pool");
    expect(within(name).getByTestId("set-up-part-1-step")).toHaveTextContent("1");
    expect(within(name).getByTestId("set-up-part-1-help")).toBeInTheDocument();
  });

  it("says why it is held beside its button as well as at its top when it is one section of a page, since its parts put the two far apart", () => {
    show({ held: refusalOf("PicksSubmitRefusal", "PICKS_INCOMPLETE") });
    const words = "Make every pick before you submit.";

    expect(screen.getByTestId("set-up-refused")).toHaveTextContent(words);
    expect(screen.getByTestId("set-up-save-refused")).toHaveTextContent(words);
  });

  it("does not draw a part while every field in it is hidden, and draws it once one shows", async () => {
    show();
    expect(screen.queryByText("Points")).not.toBeInTheDocument();

    type("scoring", "CONFIDENCE");

    expect(await screen.findByText("Points")).toBeInTheDocument();
    expect(screen.getByLabelText(/^Top points/)).toBeInTheDocument();
  });

  it("keeps a line worked out from the values up to date while typing in a part", async () => {
    showStaying((field) => [field.section({ title: "Name" }, [field.text("name", { label: "Contest name", helperText: (values) => `Members will see "${values.name}".` })])]);

    type("name", "Sunday Pool");

    expect(await screen.findByText('Members will see "Sunday Pool".')).toBeInTheDocument();
  });

  it("puts the keyboard in the first failed field of the whole form, in whichever part it stands", async () => {
    const send = vi.fn(() => Promise.resolve({}));
    show({ send });
    type("payouts", "");

    create();
    await waitFor(() => expect(screen.getByTestId("set-up-payouts")).toHaveFocus());

    type("name", "");
    create();
    await waitFor(() => expect(screen.getByTestId("set-up-name")).toHaveFocus());
    expect(send).not.toHaveBeenCalled();
  });
});

describe("the form's check button", () => {
  it("hands over the checked values and sends nothing", async () => {
    const opens = vi.fn();
    const send = vi.fn(() => Promise.resolve({}));
    show({ opens, send });
    type("name", "  Sunday Pool ");

    fireEvent.click(preview());

    await waitFor(() => expect(opens).toHaveBeenCalledWith(expect.objectContaining({ name: "Sunday Pool", entriesPerMember: 2, payouts: [60, 40] })));
    expect(send).not.toHaveBeenCalled();
  });

  it("opens nothing while a field fails its check, and says so as the main button does", async () => {
    const opens = vi.fn();
    show({ opens });
    type("name", "");

    fireEvent.click(preview());

    expect(await screen.findByText("Contest name is required.")).toBeInTheDocument();
    expect(screen.getByTestId("set-up-name")).toHaveFocus();
    expect(opens).not.toHaveBeenCalled();
  });

  it("is held while the form saves, and says what it waits for", async () => {
    const opens = vi.fn();
    show({ opens, send: () => new Promise(() => undefined) });

    create();

    await waitFor(() => expect(preview()).toHaveAttribute("aria-disabled", "true"));
    expect(preview()).toHaveAccessibleDescription("Wait for the save to finish.");
    fireEvent.click(preview());
    expect(opens).not.toHaveBeenCalled();
  });

  it("is held with the API's reason under it while there is nothing to show, and the form still saves", async () => {
    const opens = vi.fn();
    const send = vi.fn(() => Promise.resolve({}));
    const refusal = refusalOf("ContestEntryRefusal", "ENTRIES_CLOSED");
    show({ opens, refusal, send });

    expect(screen.getByText(refusal?.words ?? "missing")).toBeVisible();
    fireEvent.click(preview());
    create();

    await waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(opens).not.toHaveBeenCalled();
  });

  it("stands in a dialog's row too, and leaves the dialog open", async () => {
    const opens = vi.fn();
    const onClose = vi.fn();
    const write = apiWrite(() => ({ mutationFn: (_request: { path: { id: string }; body: { name: string } }) => Promise.resolve({}) }), { invalidates: () => [], log });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <FormDialog check={{ label: "Preview", opens }} creates="Create" fields={(field) => [field.text("name", { label: "Name" })]} onClose={onClose} open request={(body) => ({ path: { id: "1" }, body })} schema={zSetUpRequest.pick({ name: true })} testId="quick" title="Quick contest" values={{ name: "Pool" }} write={write} />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByTestId("quick-check"));

    await waitFor(() => expect(opens).toHaveBeenCalledWith({ name: "Pool" }));
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("the form's numbers", () => {
  it("offers every whole number of a range and sends the chosen one as a number", async () => {
    const send = vi.fn((_request: Request) => Promise.resolve({}));
    show({ send });
    const choice = within(screen.getByRole("radiogroup", { name: /Entries for each member/ }));
    expect(choice.getAllByRole("radio").map((option) => option.textContent)).toEqual(["1 each", "2 each", "3 each", "4 each"]);
    expect(choice.getByRole("radio", { name: "2 each" })).toBeChecked();

    fireEvent.click(choice.getByRole("radio", { name: "4 each" }));
    create();

    await waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(send.mock.calls[0]?.[0].body.entriesPerMember).toBe(4);
  });

  it("shows a locked number choice as its label, with why it cannot change", () => {
    showStaying((field) => [field.choice("entriesPerMember", { label: "Entries for each member", min: 1, max: 4, labelOf: (count) => `${String(count)} each`, locked: "Entries are in." })]);

    expect(screen.getByTestId("set-up-entriesPerMember")).toHaveTextContent("2 each");
    expect(screen.getByText("Entries are in.")).toBeInTheDocument();
  });

  it("shows the list as the API answered it after a save that stays on the page", async () => {
    showStaying((field) => [field.numbers("payouts", { label: "Payouts" })], (body) => ({ ...body, payouts: [...body.payouts].sort((a, b) => b - a) }));

    type("payouts", "10,90");
    create();

    await waitFor(() => expect(screen.getByTestId("set-up-payouts")).toHaveValue("90, 10"));
  });

  it("sends a list of numbers in the order typed, whatever the spaces and with a comma at the end", async () => {
    const send = vi.fn((_request: Request) => Promise.resolve({}));
    show({ send });

    type("payouts", "50, 30 ,20, ");
    expect(screen.getByTestId("set-up-payouts")).toHaveValue("50, 30 ,20, ");
    create();

    await waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(send.mock.calls[0]?.[0].body.payouts).toEqual([50, 30, 20]);
  });

  it("sends an emptied list as empty where the API takes one, and asks for one where it does not", async () => {
    const send = vi.fn((_request: Request) => Promise.resolve({}));
    show({ send, values: { bonuses: [] } });
    type("bonuses", "5");
    type("bonuses", "");
    type("payouts", "");
    create();
    expect(await screen.findByText("Payouts is required.")).toBeInTheDocument();

    type("payouts", "100");
    create();
    await waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(send.mock.calls[0]?.[0].body).toMatchObject({ bonuses: [], payouts: [100] });
  });

  it.each([
    ["50, 3.5", "3.5 is not a whole number."],
    ["50, ten", "ten is not a whole number."],
    ["50, 400", "400 must be at most 100."],
  ])("names the item that is wrong in %s", async (typed, words) => {
    show();
    type("payouts", typed);
    create();

    expect(await screen.findByText(words)).toBeInTheDocument();
  });

  it("always shows how to type the list, after the screen's own line", () => {
    show();

    expect(screen.getByTestId("set-up-bonuses")).toHaveAccessibleDescription("For the top places. Separate the numbers with commas, for example 5, 3, 1.");
  });
});
