import type { StoryObj } from "@storybook/react-vite";
import { Button } from "./button";
import { Eyebrow } from "./eyebrow";
import { HeroTile } from "./hero-tile";
import { Text } from "./text";
import { LinkTile } from "./link-tile";
import { SectionCard } from "./section-card";
import { Tile } from "./tile";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Content/HeroTile",
  component: HeroTile,
  args: {
    actions: <Button size="sm">Make your picks</Button>,
    children: <Text tone="onInverseMuted">Entries close Apr 10, 2026, 8:00 AM</Text>,
    edge: "open",
    eyebrow: <Eyebrow tone="inverse">Open for entries · Tiered</Eyebrow>,
    testId: "hero",
    title: "NBA Finals Stars",
    to: "/",
  },
  parameters: {
    inventory: [
      {
        piece: { HeroTile },
        kind: "primitive",
        job: "The navy panel a league's home leads with, one per contest that matters now: its top edge says live or open, the whole tile opens the contest, and its buttons sit on their own row.",
        useWhen: "The one or two things on a home page that matter now.",
        notWhen: [
          { when: "it is an ordinary card that opens a page", use: { LinkTile } },
          { when: "it is a section of the page", use: { SectionCard } },
          { when: "it only frames content", use: { Tile } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof HeroTile>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Open: Story = {};
export const Live: Story = {
  args: {
    actions: <Button size="sm">Leaderboard</Button>,
    children: <Text tone="onInverseMuted">{"You're 3rd of 14"}</Text>,
    edge: "live",
    eyebrow: <Eyebrow tone="inverse">Live · 2 of 5 games played</Eyebrow>,
    title: "Week 12 Pick'em",
  },
};
export const Highlighted: Story = { args: { isHighlighted: true } };
