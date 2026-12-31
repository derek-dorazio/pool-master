import type { Meta, StoryObj } from "@storybook/react-vite";
import { Eyebrow } from "./eyebrow";
import { Heading } from "./heading";
import { Grid, Stack } from "./layout";
import { LinkTile } from "./link-tile";
import { Text } from "./text";

const meta = {
  title: "Content/LinkTile",
  component: LinkTile,
  args: { children: <Text>The whole tile opens a page.</Text>, to: "/" },
} satisfies Meta<typeof LinkTile>;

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
