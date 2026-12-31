import type { StoryObj } from "@storybook/react-vite";
import { CheckList } from "./check-list";
import { Tile } from "./tile";
import { FactList } from "./fact-list";
import { PlainList } from "./plain-list";
import { StageTrack } from "./stage-track";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Content/CheckList",
  component: CheckList,
  args: {
    items: [
      { id: "event", isMet: true, label: "Event chosen" },
      { id: "field", isMet: true, label: "Field released" },
      { id: "tiers", isMet: false, label: "Tiers set" },
      { id: "close", isMet: true, label: "Entries close in the future" },
    ],
  },
  parameters: {
    inventory: [
      {
        piece: { CheckList },
        kind: "primitive",
        job: "Requirements, each met or not, missing ones first.",
        useWhen: "A readiness check, such as a contest's setup.",
        notWhen: [
          { when: "the lines are plain, with nothing met or unmet", use: { PlainList } },
          { when: "each line is a label and its value", use: { FactList } },
          { when: "it is a fixed run of stages with one current", use: { StageTrack } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof CheckList>;

export default meta;
type Story = StoryObj<typeof meta>;

/** On a normal card: missing first at full contrast, done dimmed behind a filled check. */
export const Default: Story = {};

/** A line that ends with how long until a time. */
export const EndingWithATime: Story = {
  args: {
    items: [{
      id: "close",
      isMet: true,
      label: "Entries close",
      until: { at: "2026-04-13T12:00:00Z", asOf: { answeredAt: "2026-04-07T12:00:00Z", receivedAt: performance.timeOrigin + performance.now() } },
    }],
  },
};

/** On a navy panel, such as the contest's status card. */
export const Inverse: Story = {
  args: { surface: "inverse" },
  render: (args) => (
    <Tile padding="md" variant="inverse">
      <CheckList {...args} />
    </Tile>
  ),
};
