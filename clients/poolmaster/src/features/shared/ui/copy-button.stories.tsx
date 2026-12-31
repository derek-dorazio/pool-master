import type { StoryObj } from "@storybook/react-vite";
import { CopyButton } from "./copy-button";
import { Button } from "./action-button";
import { WebAddressBox } from "./web-address-box";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Content/CopyButton",
  component: CopyButton,
  args: { label: "Copy link", text: "https://example.com/join/WW2026" },
  parameters: {
    inventory: [
      {
        piece: { CopyButton },
        kind: "primitive",
        job: "Copies text to the clipboard, says Copied, and shows an inline error when the browser refuses.",
        useWhen: "A code or other short text is offered to copy.",
        notWhen: [
          { when: "what is copied is a web address shown to be shared", use: { WebAddressBox } },
          { when: "the button does anything else", use: { Button } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof CopyButton>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Says Copied, or shows an inline error when the browser refuses. */
export const Default: Story = {};
export const IconOnly: Story = { args: { iconOnly: true } };
