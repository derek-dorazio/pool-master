import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { apiWrite } from "@/lib/api-writes";
import { DataMemoryRouter } from "@/test/data-memory-router";
import { FormPage } from "./form-page";

/** Stands in for a generated request schema: instants, as the API takes them. */
const zWindowRequest = z.object({
  kind: z.enum(["FIRST", "FINAL"]),
  startsAt: z.iso.datetime(),
  endsAt: z.iso.datetime().optional(),
  publishedAt: z.iso.datetime().nullable(),
});
type Body = z.output<typeof zWindowRequest>;
type Request = { path: { id: string }; body: Body };
type Start = { kind: "FIRST" | "FINAL"; startsAt: string; endsAt: string; publishedAt: string };
const START: Start = { kind: "FIRST", startsAt: "2027-12-18T15:00:00.000Z", endsAt: "", publishedAt: "" };

function Window({ locked, send, values }: { locked?: string; send: (request: Request) => Promise<Body>; values?: Partial<Start> }) {
  const [write] = useState(() => apiWrite(() => ({ mutationFn: send }), { invalidates: () => [], log: { feature: "form-date-time-test", action: "window.save" } }));
  return (
    <FormPage
      cancelTo="/"
      fields={(field) => [
        field.select("kind", {
          label: "Round",
          options: [{ value: "FIRST", label: "First round" }, { value: "FINAL", label: "Final" }],
          proposes: { field: "startsAt", from: [{ when: "FINAL", value: "2028-01-10T17:00:00.000Z" }] },
        }),
        field.dateTime("startsAt", { label: "From", timeZone: "America/New_York", locked }),
        field.dateTime("endsAt", { label: "To", timeZone: "America/New_York" }),
        field.dateTime("publishedAt", { label: "Published", timeZone: "Europe/Berlin" }),
      ]}
      request={(body) => ({ path: { id: "slot-1" }, body })}
      savedValues={(body) => ({ ...START, ...body, endsAt: body.endsAt ?? "", publishedAt: body.publishedAt ?? "" })}
      schema={zWindowRequest}
      testId="window"
      title="Window"
      values={{ ...START, ...values }}
      write={write}
    />
  );
}

function show({ answer = (body) => body, ...form }: { answer?: (body: Body) => Body; locked?: string; values?: Partial<Start> } = {}) {
  const send = vi.fn((request: Request) => Promise.resolve(answer(request.body)));
  render(<QueryClientProvider client={new QueryClient()}><DataMemoryRouter><Window send={send} {...form} /></DataMemoryRouter></QueryClientProvider>);
  return send;
}

const box = (key = "startsAt") => screen.getByTestId(`window-${key}`);
const type = (value: string, key?: string) => fireEvent.change(box(key), { target: { value } });
const save = () => fireEvent.click(screen.getByTestId("window-save"));
const sentBody = async (send: ReturnType<typeof show>) => {
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  return send.mock.calls[0][0].body;
};

describe("a form's date and time field", () => {
  it("shows the instant it was given as the wall clock in the zone it was given, and names that zone beside the box", () => {
    show({ values: { publishedAt: "2027-07-01T10:00:00.000Z" } });

    expect(box()).toHaveValue("2027-12-18T10:00");
    expect(box("publishedAt")).toHaveValue("2027-07-01T12:00");
    expect(screen.getAllByText("ET")).toHaveLength(2);
    expect(screen.getByText("Germany Time")).toBeVisible();
  });

  it.each([
    { when: "an ordinary time", typed: "2027-12-19T13:30", sent: "2027-12-19T18:30:00.000Z" },
    { when: "a time the clocks repeat, as its first", typed: "2027-11-07T01:30", sent: "2027-11-07T05:30:00.000Z" },
    { when: "a time the clocks skip, moved forward by the gap", typed: "2027-03-14T02:30", sent: "2027-03-14T07:30:00.000Z" },
  ])("sends $when as the instant", async ({ sent, typed }) => {
    const send = show();

    type(typed);
    save();

    expect(await sentBody(send)).toMatchObject({ startsAt: sent });
    expect(box()).toHaveValue(toShown(typed));
  });

  it("keeps a time the clocks skip as it was typed until the save moves it", () => {
    show();

    type("2027-03-14T02:30");
    fireEvent.blur(box());

    expect(box()).toHaveValue("2027-03-14T02:30");
  });

  it("holds the year to four digits, so a time typed straight after the date does not run into it", () => {
    show();

    expect(box()).toHaveAttribute("max", "9999-12-31T23:59");
  });

  it("sends nothing for a blank box: no value where the API takes none, and null where it takes null", async () => {
    const send = show({ values: { endsAt: "2027-12-21T12:00:00.000Z", publishedAt: "2027-12-01T12:00:00.000Z" } });

    type("", "endsAt");
    type("", "publishedAt");
    save();

    const body = await sentBody(send);
    expect([body.endsAt, body.publishedAt]).toEqual([undefined, null]);
  });

  it("says a needed one left blank is required, under it, with the keyboard on its box", async () => {
    const send = show();

    type("");
    save();

    expect(await screen.findByText("From is required.")).toBeVisible();
    expect(box()).toHaveFocus();
    expect(send).not.toHaveBeenCalled();
  });

  it("refuses a box left with only part of a date and time, even where it may be blank", async () => {
    const send = show();

    // A browser gives a half-filled box no text, and says only that what is in it is not valid.
    Object.defineProperty(box("endsAt"), "validity", { value: { badInput: true } });
    fireEvent.blur(box("endsAt"));
    save();

    expect(await screen.findByText("To needs a full date and time.")).toBeVisible();
    expect(send).not.toHaveBeenCalled();
  });

  it("shows a value another field proposes", () => {
    show();

    fireEvent.change(screen.getByTestId("window-kind"), { target: { value: "FINAL" } });

    expect(box()).toHaveValue("2028-01-10T12:00");
  });

  it("starts again after a save from what the API answered", async () => {
    show({ answer: (body) => ({ ...body, startsAt: "2027-12-20T17:00:00.000Z" }) });

    type("2027-12-19T13:30");
    save();

    await waitFor(() => expect(box()).toHaveValue("2027-12-20T12:00"));
  });

  it("shows a value that cannot change as text in its zone, with the API's reason", () => {
    show({ locked: "This slot has finished." });

    expect(box()).toHaveTextContent("12/18/2027, 10:00 AM EST");
    expect(screen.getByText("This slot has finished.")).toBeVisible();
  });
});

/** The box after the save: what the API took, which for a skipped time is the time it moved to. */
function toShown(typed: string) {
  return typed === "2027-03-14T02:30" ? "2027-03-14T03:30" : typed;
}
