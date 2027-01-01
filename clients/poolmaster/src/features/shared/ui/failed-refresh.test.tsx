import { QueryClient, QueryClientProvider, queryOptions } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/errors";
import { Page } from "./page";
import { SectionCard } from "./section-card";

const refusedWith = (status: number) => new ApiError({ error: { code: "RATE_LIMITED", kind: 'RATE_LIMIT', message: "x" } }, status);

/** Each answers the first read, then what the test queues, in a page or in a section. */
function shown(place: "page" | "section") {
  const send = vi.fn<() => Promise<{ name: string }>>().mockResolvedValueOnce({ name: "Sharks" });
  const reads = queryOptions({ queryKey: ["team"], queryFn: send, retry: false });
  const body = (team: { name: string }) => <label>Name for {team.name}<input /></label>;
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        {place === "page" ? (
          <Page header={(team) => ({ title: team.name })} reads={reads} testId="team" wayBack={{ back: { label: "All teams", to: "/teams" } }}>{body}</Page>
        ) : (
          <SectionCard reads={reads} testId="team" title="Team">{body}</SectionCard>
        )}
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const readAgain = () => act(() => client.invalidateQueries({ queryKey: ["team"] }));
  return { readAgain, send };
}

describe.each(["page", "section"] as const)("a %s whose read fails", (place) => {
  it("keeps what is on screen and what was typed in it when a refresh goes wrong, and says so with Try again", async () => {
    const { readAgain, send } = shown(place);
    fireEvent.change(await screen.findByLabelText("Name for Sharks"), { target: { value: "Orcas" } });
    send.mockRejectedValueOnce(refusedWith(503));

    await readAgain();

    const notice = await screen.findByTestId("team-not-refreshed");
    expect(notice).toHaveTextContent("We couldn't refresh this, so it may be out of date.");
    expect(notice.compareDocumentPosition(screen.getByLabelText("Name for Sharks")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByLabelText("Name for Sharks")).toHaveValue("Orcas");
    expect(screen.queryByTestId("team-error")).not.toBeInTheDocument();

    send.mockResolvedValueOnce({ name: "Sharks" });
    const retry = within(notice).getByRole("button", { name: "Try again" });
    retry.focus();
    fireEvent.click(retry);

    await waitFor(() => expect(screen.queryByTestId("team-not-refreshed")).not.toBeInTheDocument());
    expect(screen.getByLabelText("Name for Sharks")).toHaveValue("Orcas");
    expect(screen.getByText("Loaded.")).toHaveFocus();
  });

  it.each([429, 408])("keeps what is on screen when a refresh is answered %s, which is not now rather than no", async (status) => {
    const { readAgain, send } = shown(place);
    await screen.findByLabelText("Name for Sharks");
    send.mockRejectedValueOnce(refusedWith(status));

    await readAgain();

    expect(await screen.findByTestId("team-not-refreshed")).toBeInTheDocument();
    expect(screen.getByLabelText("Name for Sharks")).toBeInTheDocument();
  });

  it.each([404, 403])("takes what is on screen away when a refresh is answered %s, since it is gone or no longer theirs to see", async (status) => {
    const { readAgain, send } = shown(place);
    await screen.findByLabelText("Name for Sharks");
    send.mockRejectedValueOnce(refusedWith(status));

    await readAgain();

    expect(await screen.findByText(status === 404 ? "We can't find this." : "You don't have access to this.")).toBeInTheDocument();
    expect(screen.queryByLabelText("Name for Sharks")).not.toBeInTheDocument();
    expect(screen.queryByTestId("team-not-refreshed")).not.toBeInTheDocument();
  });
});
