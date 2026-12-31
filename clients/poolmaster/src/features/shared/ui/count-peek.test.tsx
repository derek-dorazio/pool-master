import { QueryClient, QueryClientProvider, queryOptions } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CountPeek } from "./count-peek";

type Answer = { teams: { id: string; name: string }[] };

const read = vi.fn<() => Promise<Answer>>();
const NAMES = {
  ...queryOptions({ queryKey: ["teams"], queryFn: read }),
  select: (answer: Answer) => answer.teams,
};

beforeEach(() => {
  read.mockReset();
  read.mockResolvedValue({ teams: [{ id: "2", name: "Miami Heat" }, { id: "1", name: "Boston Celtics" }] });
});

function drawCount(count: string | null = "2 teams") {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CountPeek count={count} nameOf={(team) => team.name} names={NAMES} testId="teams" title="2 teams in NBA Playoffs" />
    </QueryClientProvider>,
  );
}

describe("CountPeek", () => {
  it("shows the count alone, named by its title, and asks for nothing until it is opened", () => {
    drawCount();

    expect(screen.getByRole("button", { name: "2 teams in NBA Playoffs" })).toHaveTextContent(/^2 teams$/);
    expect(read).not.toHaveBeenCalled();
  });

  it("starts one read as a mouse reaches the count, and opening it asks for nothing more", async () => {
    drawCount();

    fireEvent.pointerEnter(screen.getByTestId("teams"), { pointerType: "mouse" });
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByTestId("teams"));

    expect(await screen.findByText("Miami Heat, Boston Celtics")).toBeInTheDocument();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("says it is loading, then lists the names in the API's order in an area that scrolls when they are many", async () => {
    let answer: (value: Answer) => void = () => undefined;
    read.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    drawCount();

    fireEvent.click(screen.getByTestId("teams"));
    expect(await screen.findByText("Loading names…")).toBeInTheDocument();
    expect(screen.getByTestId("teams-card")).toHaveTextContent("2 teams in NBA Playoffs");

    answer({ teams: [{ id: "2", name: "Miami Heat" }, { id: "1", name: "Boston Celtics" }] });
    expect(await screen.findByText("Miami Heat, Boston Celtics")).toHaveClass("overflow-y-auto");
  });

  it("says the names did not load, keeps the count, and reads them again when asked", async () => {
    read.mockRejectedValueOnce(new Error("down"));
    drawCount();

    fireEvent.click(screen.getByTestId("teams"));
    expect(await screen.findByText("The names did not load.")).toBeInTheDocument();
    expect(screen.getByTestId("teams")).toHaveTextContent("2 teams");

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Miami Heat, Boston Celtics")).toBeInTheDocument();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("draws nothing while the API has no count", () => {
    drawCount(null);

    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
