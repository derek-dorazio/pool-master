import { QueryClient, QueryClientProvider, queryOptions } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

afterEach(() => {
  vi.restoreAllMocks();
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

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Miami Heat, Boston Celtics")).toBeInTheDocument();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("makes a list too long for the card a stop named by its title, and Escape there closes the card and returns to the count", async () => {
    vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(400);
    const user = userEvent.setup();
    drawCount();

    await user.tab();
    await user.keyboard("{Enter}");
    const list = await screen.findByRole("region", { name: "2 teams in NBA Playoffs" });
    await user.tab();
    expect(list).toHaveFocus();
    await user.keyboard("{Escape}");

    expect(screen.queryByTestId("teams-card")).not.toBeInTheDocument();
    expect(screen.getByTestId("teams")).toHaveFocus();
  });

  it("adds no stop for a list that fits the card", async () => {
    drawCount();

    fireEvent.click(screen.getByTestId("teams"));

    expect(await screen.findByText("Miami Heat, Boston Celtics")).not.toHaveAttribute("tabindex");
  });

  it("closes on Escape from Try again, and still does once Try again has gone and the names are there", async () => {
    read.mockRejectedValue(new Error("down"));
    const user = userEvent.setup();
    drawCount();

    await user.tab();
    await user.keyboard("{Enter}");
    await screen.findByRole("button", { name: "Try again" });
    await user.tab();
    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("teams-card")).not.toBeInTheDocument();
    expect(screen.getByTestId("teams")).toHaveFocus();

    await user.keyboard("{Enter}");
    await screen.findByRole("button", { name: "Try again" });
    read.mockResolvedValue({ teams: [{ id: "1", name: "Boston Celtics" }] });
    await user.tab();
    await user.keyboard("{Enter}");
    await screen.findByText("Boston Celtics");
    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("teams-card")).not.toBeInTheDocument();
    expect(screen.getByTestId("teams")).toHaveFocus();
  });

  it("is a full tap target on a phone, since it stands on its own", () => {
    drawCount();

    expect(screen.getByTestId("teams")).toHaveClass("max-sm:min-h-11");
  });

  it("draws nothing while the API has no count", () => {
    drawCount(null);

    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
