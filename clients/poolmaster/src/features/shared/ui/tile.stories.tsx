import type { StoryObj } from "@storybook/react-vite";
import { Text } from "./text";
import { PanelCard, Tile } from "./tile";
import { ExpandableTile } from "./expandable-tile";
import { LinkTile } from "./link-tile";
import { SectionCard } from "./section-card";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Content/Tile",
  component: Tile,
  args: { children: <Text>A bordered box.</Text> },
  parameters: {
    inventory: [
      {
        piece: { Tile },
        kind: "primitive",
        job: "A bordered box with the one 8px content corner.",
        useWhen: "A card that is not a page section: a landing tile, a panel, a frame for a list.",
        notWhen: [
          { when: "the box has a title", use: { SectionCard } },
          { when: "the whole tile is a link", use: { LinkTile } },
          { when: "the tile opens in place", use: { ExpandableTile } },
          { when: "it is one of the few panels that stand apart from the page", use: { PanelCard } },
        ],
      },
      {
        piece: { PanelCard },
        kind: "primitive",
        job: "The same box with the larger corner, for a panel that stands apart from the page.",
        useWhen: "Only the panels the UX rules name, such as the sign-in panel.",
        notWhen: [
          { when: "it is any ordinary card", use: { Tile } },
          { when: "it is a section of a page", use: { SectionCard } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof Tile>;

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
