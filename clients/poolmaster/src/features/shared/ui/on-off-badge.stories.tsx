import type { StoryObj } from "@storybook/react-vite";
import { OnOffBadge } from "./on-off-badge";
import { EnumBadge } from "./enum-badge";
import { Switch } from "./switch";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Content/OnOffBadge",
  component: OnOffBadge,
  args: { on: true },
  parameters: {
    inventory: [
      {
        piece: { OnOffBadge },
        kind: "primitive",
        job: "A yes or no the API sent, as a small pill: On in the active colour, Off in grey.",
        useWhen: "Whether something is on, where it can only be read, such as a grid cell or a page header.",
        notWhen: [
          { when: "the person can flip it here", use: { Switch } },
          { when: "the status has more than two values", use: { EnumBadge } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof OnOffBadge>;

export default meta;
type Story = StoryObj<typeof meta>;

export const BothWays: Story = {
  render: () => (
    <div className="flex flex-wrap gap-2">
      <OnOffBadge on />
      <OnOffBadge on={false} />
      <OnOffBadge on words={{ on: "Shown", off: "Hidden" }} />
      <OnOffBadge on={false} words={{ on: "Shown", off: "Hidden" }} />
      <OnOffBadge on words={{ on: "In", off: "Out" }} detail="2 lives left" />
    </div>
  ),
};
