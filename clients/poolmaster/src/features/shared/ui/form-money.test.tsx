import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { apiWrite } from "@/lib/api-writes";
import { DataMemoryRouter } from "@/test/data-memory-router";
import { FormPage } from "./form-page";

/** Stands in for a generated request schema: cents, with the API's bounds. */
const zPriceRequest = z.object({
  plan: z.enum(["BASIC", "PLUS"]),
  yearlyCents: z.int().gte(500).lte(200_000),
  setUpCents: z.int().gte(0).lte(50_000).optional(),
  creditCents: z.int().gte(-10_000).lte(10_000).nullable(),
});
type Body = z.output<typeof zPriceRequest>;
type Request = { path: { id: string }; body: Body };
type Start = { plan: "BASIC" | "PLUS"; yearlyCents: number | ""; setUpCents: number | ""; creditCents: number | "" };
const START: Start = { plan: "BASIC", yearlyCents: 2500, setUpCents: "", creditCents: "" };

function Price({ locked, send, values }: { locked?: string; send: (request: Request) => Promise<Body>; values?: Partial<Start> }) {
  const [write] = useState(() => apiWrite(() => ({ mutationFn: send }), { invalidates: () => [], log: { feature: "form-money-test", action: "price.save" } }));
  return (
    <FormPage
      cancelTo="/"
      fields={(field) => [
        field.select("plan", {
          label: "Plan",
          options: [{ value: "BASIC", label: "Basic" }, { value: "PLUS", label: "Plus" }],
          proposes: { field: "yearlyCents", from: [{ when: "PLUS", value: 4900 }] },
        }),
        field.money("yearlyCents", { label: "Yearly price", helperText: "Charged once a year.", locked }),
        field.money("setUpCents", { label: "Set-up price" }),
        field.money("creditCents", { label: "Credit" }),
      ]}
      request={(body) => ({ path: { id: "plan-1" }, body })}
      savedValues={(body) => ({ plan: body.plan, yearlyCents: body.yearlyCents, setUpCents: body.setUpCents ?? "", creditCents: body.creditCents ?? "" })}
      schema={zPriceRequest}
      testId="price"
      title="Price"
      values={{ ...START, ...values }}
      write={write}
    />
  );
}

function show({ answer = (body) => body, ...form }: { answer?: (body: Body) => Body; locked?: string; values?: Partial<Start> } = {}) {
  const send = vi.fn((request: Request) => Promise.resolve(answer(request.body)));
  render(<QueryClientProvider client={new QueryClient()}><DataMemoryRouter><Price send={send} {...form} /></DataMemoryRouter></QueryClientProvider>);
  return send;
}

const box = (key = "yearlyCents") => screen.getByTestId(`price-${key}`);
const type = (value: string, key?: string) => fireEvent.change(box(key), { target: { value } });
const save = () => fireEvent.click(screen.getByTestId("price-save"));
const sentBody = async (send: ReturnType<typeof show>) => {
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  return send.mock.calls[0][0].body;
};

describe("a form's money field", () => {
  it("shows the cents it was given as dollars with both decimals, behind a dollar mark that is not part of the value", () => {
    show({ values: { yearlyCents: 125_000 } });

    expect(box()).toHaveValue("1,250.00");
    expect(screen.getAllByText("$")[0]).toHaveAttribute("aria-hidden", "true");
  });

  it.each([
    ["12.5", 1250],
    ["12.50", 1250],
    ["1250", 125_000],
    ["19.99", 1999],
    ["16.15", 1615],
    ["12.340", 1234],
    [" 25 ", 2500],
    ["$1,250.5", 125_050],
    ["$ 30.", 3000],
    ["5", 500],
    ["2000.00", 200_000],
  ])('sends "%s" as %i cents', async (typed, cents) => {
    const send = show({ values: { yearlyCents: 777 } });

    type(typed);
    save();

    expect(await sentBody(send)).toMatchObject({ yearlyCents: cents });
  });

  it("reads an amount under a dollar typed without its zero", async () => {
    const send = show();

    type(".5", "setUpCents");
    save();

    expect(await sentBody(send)).toMatchObject({ setUpCents: 50 });
  });

  it.each([
    ["", "Yearly price is required."],
    ["abc", "Yearly price must be an amount in dollars and cents, like 25.00."],
    ["1.2.3", "Yearly price must be an amount in dollars and cents, like 25.00."],
    ["-5", "Yearly price must be an amount in dollars and cents, like 25.00."],
    ["12,50", "Yearly price must be an amount in dollars and cents, like 25.00."],
    ["$", "Yearly price must be an amount in dollars and cents, like 25.00."],
    ["1e3", "Yearly price must be an amount in dollars and cents, like 25.00."],
    ["99999999999999999999", "Yearly price must be an amount in dollars and cents, like 25.00."],
    ["12.345", "Yearly price can't have more than two decimal places."],
    ["4.99", "Yearly price must be at least $5.00."],
    ["2,000.01", "Yearly price must be $2,000.00 or less."],
  ])('refuses "%s" with its words under the field, and leaves it as typed', async (typed, words) => {
    const send = show();

    type(typed);
    save();

    expect(await screen.findByText(words)).toBeInTheDocument();
    fireEvent.blur(box());
    expect(box()).toHaveValue(typed);
    expect(box()).toHaveAccessibleDescription(`dollars Charged once a year. ${words}`);
    expect(send).not.toHaveBeenCalled();
  });

  it("keeps what is typed as typed in the box, and tidies an amount on leaving it", () => {
    show();

    type("$1,250.5");
    expect(box()).toHaveValue("$1,250.5");
    fireEvent.blur(box());

    expect(box()).toHaveValue("1,250.50");
  });

  it("sends no value for an empty optional amount, and null where the API takes null", async () => {
    const send = show({ values: { setUpCents: 1000, creditCents: 500 } });

    type("", "setUpCents");
    type(" ", "creditCents");
    save();

    const body = await sentBody(send);
    expect(body.setUpCents).toBeUndefined();
    expect(body.creditCents).toBeNull();
  });

  it("takes an amount below zero only where the API does, with a keyboard that has a minus sign", async () => {
    const send = show();
    expect(box()).toHaveAttribute("inputmode", "decimal");
    expect(box("creditCents")).toHaveAttribute("inputmode", "text");

    type("-$12.50", "creditCents");
    save();

    expect(await sentBody(send)).toMatchObject({ creditCents: -1250 });
  });

  it("leaves Save off while the amount typed is the one already saved", () => {
    show();

    type("25");

    expect(screen.getByTestId("price-save")).toBeDisabled();
  });

  it("shows the amount another field proposes", async () => {
    show();

    fireEvent.change(box("plan"), { target: { value: "PLUS" } });

    await waitFor(() => expect(box()).toHaveValue("49.00"));
  });

  it("shows the amount the API saved once a form that stays on its page has saved", async () => {
    show({ answer: (body) => ({ ...body, yearlyCents: 3000 }) });

    type("29.5");
    save();

    await waitFor(() => expect(box()).toHaveValue("30.00"));
  });

  it("shows a locked amount in dollars with its mark", () => {
    show({ locked: "Set on the Plans page.", values: { yearlyCents: 125_000 } });

    expect(box()).toHaveTextContent("$1,250.00");
  });
});
