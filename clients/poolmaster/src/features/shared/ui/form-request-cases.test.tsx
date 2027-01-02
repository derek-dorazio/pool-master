import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState, type ComponentProps } from "react";
import { Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { apiWrite } from "@/lib/api-writes";
import { ApiError } from "@/lib/errors";
import { dismissAllToasts } from "@/lib/toast-store";
import { DataMemoryRouter } from "@/test/data-memory-router";
import { FormPage } from "./form-page";
import { Toaster } from "./toaster";

/** Stands in for a generated request of two cases: points from a profile, or typed. The profile's key is one a refusal can name. */
const shared = { cupName: z.string().min(1).max(20) };
const zPointsRequest = z.union([
  z.object({ ...shared, source: z.enum(["PROFILE"]), pricingProfile: z.uuid() }),
  z.object({ ...shared, source: z.enum(["CUSTOM"]), points: z.array(z.int().gte(0).lte(1000)).min(1).max(3), note: z.string().max(20).optional() }),
]);
type Request = { body: z.output<typeof zPointsRequest> };

const STANDARD = "00000000-0000-4000-8000-000000000001";
const STEEP = "00000000-0000-4000-8000-000000000002";
type Values = { cupName: string; source: "" | "PROFILE" | "CUSTOM"; pricingProfile: string; points: number[]; note: string };
const FROM_PROFILE: Values = { cupName: "Gold cup", source: "PROFILE", pricingProfile: STANDARD, points: [], note: "" };
const TYPED: Values = { cupName: "Gold cup", source: "CUSTOM", pricingProfile: "", points: [9, 5], note: "" };

const lands = () => vi.fn((_request: Request) => Promise.resolve({ id: "league-1" }));

function PointsPage({ locked, send, values }: { locked?: string; send: (request: Request) => Promise<{ id: string }>; values: Values }) {
  const [write] = useState(() => apiWrite(() => ({ mutationFn: send }), { invalidates: () => [], refused: { fallback: "We could not save that." }, log: { feature: "form-request-cases-test", action: "points.save" } }));
  return (
    <FormPage
      cancelTo="/elsewhere"
      fields={(field) => [
        field.text("cupName", { label: "Cup name" }),
        field.choice("source", {
          label: "Points",
          locked,
          look: "cards",
          options: [
            { value: "PROFILE", sets: { field: "pricingProfile", value: STANDARD }, label: "Standard" },
            { value: "PROFILE", sets: { field: "pricingProfile", value: STEEP }, label: "Steep" },
            { value: "CUSTOM", label: "Custom" },
          ],
        }),
        field.numbers("points", { label: "Custom points", locked }),
        field.text("note", { label: "Note" }),
      ]}
      request={(checked) => ({ body: checked })}
      schema={zPointsRequest}
      testId="points"
      then={() => undefined}
      title="Championship"
      values={values}
      write={write}
    />
  );
}

function pageOf(props: Parameters<typeof PointsPage>[0], client: QueryClient) {
  return (
    <QueryClientProvider client={client}>
      <DataMemoryRouter initialEntries={["/points"]}>
        <Routes>
          <Route element={<PointsPage {...props} />} path="/points" />
          <Route element={<p>Elsewhere</p>} path="/elsewhere" />
        </Routes>
      </DataMemoryRouter>
      <Toaster />
    </QueryClientProvider>
  );
}
function show(props: Parameters<typeof PointsPage>[0]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const { rerender } = render(pageOf(props, client));
  return { answersNow: (values: Values) => rerender(pageOf({ ...props, values }, client)) };
}
const pick = (name: RegExp) => fireEvent.click(within(screen.getByRole("radiogroup", { name: "Points" })).getByRole("radio", { name }));
const type = (testId: string, text: string) => fireEvent.change(screen.getByTestId(testId), { target: { value: text } });
const save = () => fireEvent.click(screen.getByTestId("points-save"));

afterEach(() => dismissAllToasts());

describe("a form whose request is one of several cases", () => {
  it("draws only the fields of the case the values are in, and follows the choice between them", () => {
    show({ send: lands(), values: FROM_PROFILE });
    expect(screen.getByRole("radio", { name: /Standard/ })).toBeChecked();
    expect(screen.getByRole("radio", { name: /Steep/ })).not.toBeChecked();
    expect(screen.queryByTestId("points-points")).not.toBeInTheDocument();
    pick(/Custom/);
    expect(screen.getByRole("radio", { name: /Custom/ })).toBeChecked();
    expect(screen.getByRole("radio", { name: /Standard/ })).not.toBeChecked();
    expect(screen.getByTestId("points-points")).toBeInTheDocument();
  });

  it("says a field is optional by the case in force, and asks for a required one under it with the keyboard there", async () => {
    const send = lands();
    show({ send, values: FROM_PROFILE });
    pick(/Custom/);
    // The one optional field of the case, the note, and not the points beside it.
    expect(screen.getAllByText("(optional)")).toHaveLength(1);
    save();
    expect(await screen.findByText("Custom points is required.")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("points-points")).toHaveFocus());
    expect(send).not.toHaveBeenCalled();
  });

  it("sends the chosen case alone, without what was typed for the other", async () => {
    const send = lands();
    show({ send, values: FROM_PROFILE });
    pick(/Custom/);
    type("points-points", "10, 4");
    save();
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]?.[0].body).toEqual({ cupName: "Gold cup", source: "CUSTOM", points: [10, 4] });
  });

  it("sends the value an option sets beside its own", async () => {
    const send = lands();
    show({ send, values: TYPED });
    pick(/Steep/);
    save();
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]?.[0].body).toEqual({ cupName: "Gold cup", source: "PROFILE", pricingProfile: STEEP });
  });

  it("keeps what was typed for a case while another is chosen, and does not count it as a change", async () => {
    show({ send: lands(), values: FROM_PROFILE });
    pick(/Custom/);
    type("points-points", "10, 4");
    expect(screen.getByTestId("points-save")).toBeEnabled();
    pick(/Standard/);
    expect(screen.getByTestId("points-save")).toBeDisabled();
    pick(/Custom/);
    expect(screen.getByTestId("points-points")).toHaveValue("10, 4");
    pick(/Standard/);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByText("Elsewhere")).toBeInTheDocument();
  });

  it("draws only what every case shares until one is chosen, and asks for the choice", async () => {
    const send = lands();
    show({ send, values: { ...TYPED, source: "", points: [] } });
    expect(screen.getByTestId("points-cupName")).toBeInTheDocument();
    expect(screen.queryByTestId("points-points")).not.toBeInTheDocument();
    type("points-cupName", "Silver cup");
    save();
    expect(await screen.findByText("Points is required.")).toBeInTheDocument();
    expect(send).not.toHaveBeenCalled();
  });

  it("says a failed check on the value an option sets under the choice", async () => {
    show({ send: lands(), values: { ...FROM_PROFILE, pricingProfile: "" } });
    type("points-cupName", "Silver cup");
    save();
    expect(await screen.findByText("Points is required.")).toBeInTheDocument();
  });

  it("says a refusal about the value an option sets under the choice", async () => {
    const send = vi.fn((_request: Request) => Promise.reject<{ id: string }>(new ApiError({ error: { code: "PROFILE_FIRST_SOURCES_DIFFER", kind: "VALIDATION", message: "no", details: { field: "pricingProfile" } } }, 422)));
    show({ send, values: FROM_PROFILE });
    pick(/Steep/);
    save();
    await waitFor(() => expect(send).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole("radiogroup", { name: "Points" })).toHaveAccessibleDescription(/must start with the same order source/));
  });

  it.each([
    ["typed points", TYPED, { source: "CUSTOM", points: [9, 5] }, "Custom"],
    ["a profile", { ...FROM_PROFILE, pricingProfile: STEEP }, { source: "PROFILE", pricingProfile: STEEP }, "Steep"],
  ] as const)("sends %s back as they were read while they are locked, and names them", async (_name, values, kept, shown) => {
    const send = lands();
    show({ locked: "Your plan does not include this.", send, values: { ...values, points: [...values.points] } });
    expect(screen.getByTestId("points-source")).toHaveTextContent(shown);
    type("points-cupName", "Silver cup");
    save();
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]?.[0].body).toEqual({ cupName: "Silver cup", ...kept });
  });

  it.each([
    { from: "one profile", to: "another profile", opened: FROM_PROFILE, now: { ...FROM_PROFILE, pricingProfile: STEEP }, named: "Steep", typed: [], sent: { source: "PROFILE", pricingProfile: STEEP } },
    { from: "a profile", to: "custom points", opened: FROM_PROFILE, now: TYPED, named: "Custom", typed: [expect.stringContaining("9, 5")], sent: { source: "CUSTOM", points: [9, 5] } },
    { from: "custom points", to: "a profile", opened: TYPED, now: { ...FROM_PROFILE, pricingProfile: STEEP }, named: "Steep", typed: [], sent: { source: "PROFILE", pricingProfile: STEEP } },
  ])("names and sends locked points as the API answers them now when they went from $from to $to after the page opened", async ({ named, now, opened, sent, typed }) => {
    const send = lands();
    const { answersNow } = show({ locked: "Picks are in.", send, values: opened });
    type("points-cupName", "Silver cup");
    answersNow(now);

    expect(screen.getByTestId("points-source")).toHaveTextContent(named);
    // The typed points are drawn in the custom case alone.
    expect(screen.queryAllByTestId("points-points").map((field) => field.textContent)).toEqual(typed);
    save();

    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]?.[0].body).toEqual({ cupName: "Silver cup", ...sent });
  });

  it("does not compile an option that sets a key the case it picks does not have", () => {
    const fieldsOf: ComponentProps<typeof FormPage<typeof zPointsRequest, { id: string }, Request>>["fields"] = (field) => [
      // @ts-expect-error -- typed points have no profile, so the option for them cannot set one.
      field.choice("source", { label: "Points", options: [{ value: "CUSTOM", sets: { field: "pricingProfile", value: STEEP }, label: "Custom" }] }),
    ];
    expect(fieldsOf).toBeInstanceOf(Function);
  });
});

/** Stands in for a generated request of one object, where an option fills in a key every option's request has. */
const zSourceRequest = z.object({ source: z.enum(["AUTO", "LEAGUE"]), league: z.enum(["nfl", "nba"]).optional() });
type SourceRequest = { body: z.output<typeof zSourceRequest> };

describe("an option that sets another key of a request of one shape", () => {
  function SourcePage({ send }: { send: (request: SourceRequest) => Promise<{ id: string }> }) {
    const [write] = useState(() => apiWrite(() => ({ mutationFn: send }), { invalidates: () => [], refused: { fallback: "We could not save that." }, log: { feature: "form-request-cases-test", action: "source.save" } }));
    return (
      <FormPage
        cancelTo="/elsewhere"
        creates="Add event"
        fields={(field) => [field.choice("source", { label: "Points", options: [{ value: "AUTO", label: "Auto" }, { value: "LEAGUE", sets: { field: "league", value: "nfl" }, label: "NFL" }] })]}
        request={(checked) => ({ body: checked })}
        schema={zSourceRequest}
        testId="points"
        then={() => undefined}
        title="Source"
        values={{ source: "AUTO", league: "" }}
        write={write}
      />
    );
  }
  const showSource = (send: (request: SourceRequest) => Promise<{ id: string }>) => render(
    <QueryClientProvider client={new QueryClient()}><DataMemoryRouter initialEntries={["/"]}><Routes><Route element={<SourcePage send={send} />} path="/" /></Routes></DataMemoryRouter></QueryClientProvider>,
  );
  const sends = () => vi.fn((_request: SourceRequest) => Promise.resolve({ id: "event-1" }));

  it("leaves out an optional key no option has set", async () => {
    const send = sends();
    showSource(send);
    save();
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]?.[0].body).toEqual({ source: "AUTO" });
  });

  it("puts the key back as the form opened when an option that does not set it is chosen", async () => {
    const send = sends();
    showSource(send);
    pick(/NFL/);
    pick(/Auto/);
    save();
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]?.[0].body).toEqual({ source: "AUTO" });
  });
});
