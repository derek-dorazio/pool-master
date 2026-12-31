import type { StoryObj } from "@storybook/react-vite";
import { queryOptions } from "@tanstack/react-query";
import { LinkButton } from "./button";
import { CountPeek } from "./count-peek";
import { DataGrid } from "./data-grid";
import { DetailsPeek } from "./details-peek";
import { PlainList } from "./plain-list";
import { SimpleTable } from "./simple-table";
import type { GalleryMeta } from "../../../../.storybook/inventory";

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
  parameters: {
    inventory: [
      {
        piece: { CountPeek },
        kind: "composite",
        job: "A count with its noun that opens the names it counts. The names are read when someone opens it, never before, and are shown in the API's order.",
        useWhen: "A count on screen where the names behind it answer \"who?\", such as the teams a contest covers, and the API bounds the list.",
        notWhen: [
          { when: "there are three names or fewer, which are written out", use: { PlainList } },
          { when: "each name has facts of its own (a dialog with a small table)", use: { SimpleTable } },
          { when: "it is a list to work with, or one that grows with a league", use: { DataGrid } },
          { when: "the count goes to a page", use: { LinkButton } },
          { when: "it is facts about one thing (with a PeekCard)", use: { DetailsPeek } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof TeamsCount>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Closed until it is pressed or a mouse rests on it. */
export const FewNames: Story = {};

/** A long run scrolls inside the card. */
export const ManyNames: Story = { args: { answer: 64, count: 64 } };

export const Loading: Story = { args: { answer: "loading", count: 32 } };

export const Failed: Story = { args: { answer: "failed", count: 32 } };
