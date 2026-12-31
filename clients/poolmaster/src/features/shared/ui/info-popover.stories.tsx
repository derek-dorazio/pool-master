import type { StoryObj } from "@storybook/react-vite";
import { CircleHelp } from "lucide-react";
import { Icon } from "./icon";
import { InfoPopover } from "./info-popover";
import { Text } from "./text";
import { DetailsPeek } from "./details-peek";
import { ExpandableRow } from "./expandable-row";
import { HelpTip } from "./help-tip";
import { Notice } from "./notice";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "More info/InfoPopover",
  component: InfoPopover,
  args: {
    children: <Text as="p">Each golfer&apos;s score counts toward your total. Your best four of six count.</Text>,
    icon: <Icon aria-hidden icon={CircleHelp} size={16} tone="muted" />,
    label: "How scoring works",
    testId: "story-info",
  },
  parameters: {
    inventory: [
      {
        piece: { InfoPopover },
        kind: "primitive",
        job: "The base the more-info pieces are built on. Not exported to pages.",
        useWhen: "Building a more-info piece in shared/ui.",
        notWhen: [
          { when: "it explains how something works", use: { HelpTip } },
          { when: "it is facts about one thing", use: { DetailsPeek } },
          { when: "it is a row's breakdown", use: { ExpandableRow } },
          { when: "the reader must know it now", use: { Notice } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof InfoPopover>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The base of HelpTip (?) and DetailsPeek (i): opens on click or tap. */
export const HowItWorks: Story = {};
