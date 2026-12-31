import type { Meta, StoryObj } from "@storybook/react-vite";
import footballPhoto from "../../../../public/email/sports/football.jpg";
import { Eyebrow } from "./eyebrow";
import { Heading } from "./heading";
import { Stack } from "./layout";
import { Text } from "./text";
import { PanelCard, Tile } from "./tile";

const meta = {
  title: "Content/Tile",
  component: Tile,
  args: { children: <Text>A bordered box.</Text> },
} satisfies Meta<typeof Tile>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Subtle: Story = { args: { variant: "subtle" } };
export const Inverse: Story = { args: { variant: "inverse" } };
export const InverseDeep: Story = { args: { variant: "inverseDeep" } };
export const SmallPadding: Story = { args: { padding: "sm" } };
/** `PanelCard`: the panel corner, for a panel that stands apart from the content. */
export const Panel: Story = { render: (args) => <PanelCard {...args} />, args: { variant: "inverse" } };
export const LiveEdge: Story = { render: (args) => <PanelCard {...args} />, args: { edge: "live", variant: "inverse" } };
export const OpenEdge: Story = { render: (args) => <PanelCard {...args} />, args: { edge: "open", variant: "inverse" } };

const eventHero = (
  <Stack>
    <Eyebrow>January 24</Eyebrow>
    <Heading level={1} variant="hero">Championship Weekend</Heading>
    <Text as="p" size="base" variant="meta">Four teams left, two games, one afternoon.</Text>
  </Stack>
);

/** `PanelCard` with `photo`: the one panel that opens a page, its sport's photo across the top. */
export const WithPhoto: Story = { render: () => <PanelCard photo={{ src: footballPhoto }}>{eventHero}</PanelCard> };
/** A photo that will not load leaves the content alone in its panel. */
export const PhotoMissing: Story = { render: () => <PanelCard photo={{ src: "missing.jpg" }}>{eventHero}</PanelCard> };
