import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { apiWrite } from "@/lib/api-writes";
import { ApiError } from "@/lib/errors";
import { DataMemoryRouter } from "@/test/data-memory-router";
import { FormDialog } from "./form-dialog";

/** Stands in for a generated request schema. */
const zJoinRequest = z.object({ teamName: z.string().min(1).max(20), motto: z.string().max(30).optional(), note: z.string().max(40).optional() });
type Request = { path: { id: string }; body: z.output<typeof zJoinRequest> };
const log = { feature: "form-refusal-details-test", action: "team.join" };

/** A refusal as the API sends it: its code, and the details its code publishes. */
const refusal = (code: string, details: unknown) => new ApiError({ error: { code, kind: 'CONFLICT', message: "Refused.", details } }, 409);

function Join({ error, drawsName = true, drawsNote = false, withOffer = true }: { error: ApiError; drawsName?: boolean; drawsNote?: boolean; withOffer?: boolean }) {
  const [write] = useState(() => apiWrite(() => ({ mutationFn: (_request: Request) => Promise.reject<{ id: string }>(error) }), { invalidates: () => [], refused: { fallback: "We could not add your team." }, log }));
  return (
    <FormDialog
      creates="Join league"
      fields={(field) => [
        field.text("motto", { label: "Motto" }),
        ...(drawsName ? [field.text("teamName", { label: "Team name" })] : []),
        ...(drawsNote ? [field.text("note", { label: "Note" })] : []),
      ]}
      offerTo={withOffer ? (offer) => `/league/abc/${offer}` : undefined}
      onClose={() => undefined}
      open
      request={(values) => ({ path: { id: "league-1" }, body: values })}
      schema={zJoinRequest}
      testId="join"
      title="Join league"
      values={{ teamName: "Big Dawgs", motto: "", note: "" }}
      write={write}
    />
  );
}

function show(props: Parameters<typeof Join>[0]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}><DataMemoryRouter><Join {...props} /></DataMemoryRouter></QueryClientProvider>);
}
const press = () => fireEvent.click(screen.getByTestId("join-save"));

describe("a refusal's details on the form", () => {
  it("says a refusal the API pins to a field under that field, which takes the keyboard, and not at the top", async () => {
    show({ error: refusal("SQUAD_NAME_TAKEN", { field: "teamName" }) });
    press();
    await waitFor(() => expect(screen.getByTestId("join-teamName")).toHaveAccessibleDescription("Someone in this league already uses that name."));
    await waitFor(() => expect(screen.getByTestId("join-teamName")).toHaveFocus());
    expect(screen.getByTestId("join-message")).toBeEmptyDOMElement();
  });

  it("says a missing-note refusal under the note field, which takes the keyboard", async () => {
    show({ error: refusal("ADMIN_OVERRIDE_NOTE_REQUIRED", { field: "note" }), drawsNote: true });
    press();
    await waitFor(() => expect(screen.getByTestId("join-note")).toHaveAccessibleDescription("Add a note saying why you are entering this over the feed."));
    await waitFor(() => expect(screen.getByTestId("join-note")).toHaveFocus());
    expect(screen.getByTestId("join-message")).toBeEmptyDOMElement();
  });

  it("says a refusal of a note nothing can keep under the note field, which takes the keyboard (#4653)", async () => {
    show({ error: refusal("ADMIN_OVERRIDE_NOTE_UNUSED", { field: "note" }), drawsNote: true });
    press();
    await waitFor(() => expect(screen.getByTestId("join-note")).toHaveAccessibleDescription("A note is kept only with a value you are correcting. Change one, or clear the note."));
    await waitFor(() => expect(screen.getByTestId("join-note")).toHaveFocus());
    expect(screen.getByTestId("join-message")).toBeEmptyDOMElement();
  });

  it("clears the field's refusal once the person types again", async () => {
    show({ error: refusal("SQUAD_NAME_TAKEN", { field: "teamName" }) });
    press();
    expect(await screen.findByText("Someone in this league already uses that name.")).toBeInTheDocument();
    fireEvent.change(screen.getByTestId("join-teamName"), { target: { value: "Mad Dawgs" } });
    await waitFor(() => expect(screen.queryByText("Someone in this league already uses that name.")).not.toBeInTheDocument());
  });

  it("says it at the top when the form draws no field for the one the API names", async () => {
    show({ error: refusal("SQUAD_NAME_TAKEN", { field: "teamName" }), drawsName: false });
    press();
    await waitFor(() => expect(screen.getByTestId("join-message")).toHaveTextContent("Someone in this league already uses that name."));
  });

  it("carries the step the API offers as the message's one link, to the screen's route for it", async () => {
    show({ error: refusal("PLAN_SPORTS_LEAGUE_LIMIT_REACHED", { offers: "SEE_PLANS" }) });
    press();
    const link = await screen.findByRole("link", { name: "See plans" });
    expect(link).toHaveAttribute("href", "/league/abc/SEE_PLANS");
    expect(screen.getByTestId("join-message")).toHaveTextContent("This league's plan allows no more sports leagues this year.");
  });

  it("offers no link when the API offers no step, or the screen gave no route", async () => {
    const { unmount } = show({ error: refusal("PLAN_SPORTS_LEAGUE_LIMIT_REACHED", { offers: null }) });
    press();
    await waitFor(() => expect(screen.getByTestId("join-message")).toHaveTextContent("plan allows no more"));
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    unmount();
    show({ error: refusal("PLAN_SPORTS_LEAGUE_LIMIT_REACHED", { offers: "SEE_PLANS" }), withOffer: false });
    press();
    await waitFor(() => expect(screen.getByTestId("join-message")).toHaveTextContent("plan allows no more"));
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });
});
