import type { StoryObj } from "@storybook/react-vite";
import { PodiumPlace } from "@poolmaster/contract";
import { WinnersBanner, type WinnersRow } from "./winners-banner";
import { DataGrid } from "./data-grid";
import { EnumBadge } from "./enum-badge";
import { Notice } from "./notice";
import { TrophyMark } from "./trophy-mark";
import type { GalleryMeta } from "../../../../.storybook/inventory";

function row(id: string, name: string, podiumPlace: PodiumPlace | null, text: string): WinnersRow {
  return { id, name, podiumPlace, score: { kind: "text", text } };
}

const { FIRST, SECOND, THIRD } = PodiumPlace;
const bigHitters = row("e1", "Big Hitters", FIRST, "11 pts");
const lakers = row("e2", "Lakers 2", SECOND, "10 pts");
const sharks = row("e3", "Sharks 1", THIRD, "9 pts");
const bears = row("e4", "Bears Den", null, "8 pts");

const manyTied = ["Big Hitters", "Lakers 2", "Sharks 1", "Bears Den", ...Array.from({ length: 16 }, (_, index) => `Team ${String(index + 5)}`)]
  .map((name, index) => row(`e${String(index + 1)}`, name, FIRST, "11 pts"));

const finished = (...positions: number[]) => ({ rows: positions.map((position, index) => ({ id: `mine-${String(index)}`, position })), entryCount: 14 });

const meta = {
  title: "Content/WinnersBanner",
  component: WinnersBanner,
  args: { kind: "contest", rows: [bigHitters, lakers, sharks, bears], testId: "winners", yourFinish: finished(5) },
  parameters: {
    inventory: [
      {
        piece: { WinnersBanner },
        kind: "composite",
        job: "The winners of a final contest, championship or cup, above its standings: everyone in 1st with the gold trophy, 2nd and 3rd beside it, and the viewer's own finish. It takes the board's rows with the podium place the API states, and words each place and tie itself.",
        useWhen: "A contest, a championship or a cup is final and has a 1st place: once, above that board's standings.",
        notWhen: [
          { when: "the board is still live or has no result yet, and its status says where it stands", use: { EnumBadge } },
          { when: "it shows more than three places, or everyone's finish", use: { DataGrid } },
          { when: "the news is anything but a final result", use: { Notice } },
          { when: "it marks one place in a row", use: { TrophyMark } },
        ],
        builtFrom: [{ TrophyMark }],
      },
    ],
  },
} satisfies GalleryMeta<typeof WinnersBanner>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A sole winner with 2nd and 3rd. */
export const Default: Story = {};
/** Two tie for 1st: nobody is 2nd, and the next entry is 3rd with the bronze trophy. */
export const TieForFirst: Story = { args: { rows: [bigHitters, { ...lakers, podiumPlace: FIRST, score: bigHitters.score }, sharks, bears] } };
/** Two tie at 2nd, so nobody is 3rd. */
export const TieAtSecond: Story = { args: { rows: [bigHitters, lakers, { ...sharks, podiumPlace: SECOND, score: lakers.score }, bears] } };
/** Two tie at 3rd. */
export const TieAtThird: Story = { args: { rows: [bigHitters, lakers, sharks, { ...bears, podiumPlace: THIRD, score: sharks.score }] } };
/** Three tie for 1st, so nobody is 2nd or 3rd. */
export const ThreeWayTie: Story = { args: { rows: [bigHitters, { ...lakers, podiumPlace: FIRST, score: bigHitters.score }, { ...sharks, podiumPlace: FIRST, score: bigHitters.score }, bears] } };
/** Twenty tie for 1st: the first four, then how many more. */
export const TwentyWayTie: Story = { args: { rows: manyTied, yourFinish: null } };
/** The same tie from an answer that sends only the first rows, with how many hold each place. */
export const TwentyWayTieFromTheFirstRows: Story = {
  args: { yourFinish: null, rows: undefined, firstRows: manyTied.slice(0, 10), placeCounts: { [FIRST]: 20, [SECOND]: 0, [THIRD]: 0 } },
};
/** One entry on the board. */
export const OnlyAWinner: Story = { args: { rows: [bigHitters], yourFinish: null } };
/** Two entries on the board. */
export const FirstAndSecond: Story = { args: { rows: [bigHitters, lakers], yourFinish: null } };
/** A championship or a cup has a champion. */
export const Championship: Story = { args: { kind: "championship" } };
/** The viewer has several entries: every one, best first. */
export const SeveralEntries: Story = { args: { yourFinish: finished(3, 5, 11) } };
/** The viewer did not enter. */
export const NotEntered: Story = { args: { yourFinish: null } };
/** One long word with nowhere to wrap breaks inside its box. */
export const LongUnbrokenName: Story = { args: { rows: [bigHitters, { ...lakers, name: "TheUnstoppableSundayAfternoonFootballMachine" }, sharks] } };
/** Long names, one of them in a tie: names wrap, and the scores line up at the bottom of the boxes. */
export const LongNames: Story = {
  args: { rows: [bigHitters, { ...lakers, name: "The Commissioner's Office" }, { ...sharks, name: "The Sunday Afternoon Scaries" }, { ...bears, podiumPlace: THIRD, score: sharks.score }] },
};
