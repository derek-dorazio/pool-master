import type { Meta, StoryObj } from "@storybook/react-vite";
import { queryOptions } from "@tanstack/react-query";
import { CountPeek } from "./count-peek";

type Team = { name: string };

/** A read that answers with this many teams, never answers, or fails. */
function teamsRead(answer: number | "loading" | "failed") {
  return queryOptions({
    queryKey: ["gallery-count-peek", answer],
    queryFn: (): Promise<Team[]> => {
      if (answer === "loading") return new Promise(() => undefined);
      if (answer === "failed") return Promise.reject(new Error("The gallery's read fails on purpose."));
      return Promise.resolve(Array.from({ length: answer }, (_, index) => ({ name: `Team ${String(index + 1)}` })));
    },
  });
}

function TeamsCount({ answer, count }: { answer: number | "loading" | "failed"; count: number }) {
  const words = `${String(count)} teams`;
  return <CountPeek count={words} nameOf={(team: Team) => team.name} names={teamsRead(answer)} testId="count-peek" title={`${words} in NFL Playoffs`} />;
}

const meta = {
  title: "More info/CountPeek",
  component: TeamsCount,
  args: { answer: 5, count: 5 },
} satisfies Meta<typeof TeamsCount>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Closed until it is pressed or a mouse rests on it. */
export const FewNames: Story = {};

/** A long run scrolls inside the card. */
export const ManyNames: Story = { args: { answer: 64, count: 64 } };

export const Loading: Story = { args: { answer: "loading", count: 32 } };

export const Failed: Story = { args: { answer: "failed", count: 32 } };
