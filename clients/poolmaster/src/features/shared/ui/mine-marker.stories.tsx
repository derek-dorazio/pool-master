import type { StoryObj } from "@storybook/react-vite";
import { DataGrid } from "./data-grid";
import { InlinePair } from "./layout";
import { MineMarker } from "./mine-marker";
import { Text } from "./text";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Content/MineMarker",
  component: MineMarker,
  parameters: {
    inventory: [
      {
        piece: { MineMarker },
        kind: "primitive",
        job: "\"Yours\": the one mark on what is the viewer's own, on every board, cup table and league home list.",
        useWhen: "A tile, card or line is the viewer's own; it goes beside its name.",
        notWhen: [
          { when: "the row is a DataGrid's, whose name column draws the mark from isMine", use: { DataGrid } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof MineMarker>;

export default meta;
type Story = StoryObj<typeof meta>;

export const BesideAName: Story = {
  render: () => (
    <InlinePair>
      <Text variant="strong">Casey Crushers</Text>
      <MineMarker />
    </InlinePair>
  ),
};
