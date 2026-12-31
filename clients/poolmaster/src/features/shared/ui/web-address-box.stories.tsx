import type { StoryObj } from "@storybook/react-vite";
import { WebAddressBox } from "./web-address-box";
import { CopyButton } from "./copy-button";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Content/WebAddressBox",
  component: WebAddressBox,
  args: { url: "https://primetimecommissioner.com/league/bigdawgs", isLive: true },
  parameters: {
    inventory: [
      {
        piece: { WebAddressBox },
        kind: "composite",
        job: "A web address as people read it (no https://), with Copy.",
        useWhen: "A league's or contest's address to share.",
        notWhen: [
          { when: "any other text is copied", use: { CopyButton } },
        ],
        builtFrom: [{ CopyButton }],
      },
    ],
  },
} satisfies GalleryMeta<typeof WebAddressBox>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A live address, as League settings shows it: opens in a new tab. */
export const Live: Story = {};
/** While Create league is open: looks like a link, doesn't open yet, still copies. */
export const NotYetLive: Story = { args: { isLive: false, notLiveHint: "Opens once the league is created" } };
