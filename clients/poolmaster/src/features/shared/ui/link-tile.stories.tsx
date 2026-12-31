import type { StoryObj } from "@storybook/react-vite";
import { Eyebrow } from "./eyebrow";
import { Heading } from "./heading";
import { Grid, Stack } from "./layout";
import { LinkTile } from "./link-tile";
import { Text } from "./text";
import { LinkButton } from "./button";
import { ChoiceCard } from "./choice-card";
import { ExpandableTile } from "./expandable-tile";
import { SectionCard } from "./section-card";
import { Tile } from "./tile";
import { TextLink } from "./text-link";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Content/LinkTile",
  component: LinkTile,
  args: { children: <Text>The whole tile opens a page.</Text>, to: "/" },
  parameters: {
    inventory: [
      {
        piece: { LinkTile },
        kind: "primitive",
        job: "A tile the whole of which is one link. It owns its hover, press and focus looks and fills its Grid cell.",
        useWhen: "A whole card goes to one place: a coming-up event, a contest format, a calendar entry.",
        notWhen: [
          { when: "it is a line in a list (a row with `to`)", use: { SectionCard } },
          { when: "it is the screen's call to action", use: { LinkButton } },
          { when: "the tile opens in place", use: { ExpandableTile } },
          { when: "it is one of several options to pick", use: { ChoiceCard } },
          { when: "it holds a button or a second link", use: { Tile } },
          { when: "only the name on it opens the page", use: { TextLink } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof LinkTile>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Hover it, press it, and reach it with Tab to see its other looks. */
export const Default: Story = {};
export const Featured: Story = { args: { emphasis: "featured" } };
export const SmallPadding: Story = { args: { padding: "sm" } };
export const LargePadding: Story = { args: { padding: "lg" } };
export const NoPadding: Story = { args: { padding: "none" } };

/** Under the keyboard: the button ring. */
export const Focused: Story = {
  play: ({ canvasElement }) => {
    canvasElement.querySelector("a")?.focus({ focusVisible: true });
  },
};

/** The first of a set featured; every tile as tall as the tallest in its row. */
export const InAGrid: Story = {
  render: () => (
    <Grid columns={3}>
      {[["In 4 weeks", "Championship Weekend", "Bracket · Squares"], ["In 6 weeks", "Super Bowl", "Squares"], ["In 14 weeks", "The Masters", "Tiers · Budget · Sweepstakes · Clutch Card, each with its own setup"]].map(([when, name, types], index) => (
        <LinkTile emphasis={index === 0 ? "featured" : "normal"} key={name} to="/">
          <Stack gap="tight">
            <Eyebrow tone="muted">{when}</Eyebrow>
            <Heading level={3} size="xl" variant="card">{name}</Heading>
            <Text as="p" variant="meta">{types}</Text>
          </Stack>
        </LinkTile>
      ))}
    </Grid>
  ),
};
