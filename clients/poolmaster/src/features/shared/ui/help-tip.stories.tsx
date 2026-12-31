import type { StoryObj } from "@storybook/react-vite";
import { HelpTip } from "./help-tip";
import { Text } from "./text";
import { DetailsPeek } from "./details-peek";
import { Notice } from "./notice";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "More info/HelpTip",
  component: HelpTip,
  args: {
    children: "Each golfer's score counts toward your total. Your best four of six count.",
    label: "How scoring works",
    testId: "story-help",
  },
  decorators: [(Story) => <span className="inline-flex items-center gap-1"><Text variant="strong">Scoring</Text><Story /></span>],
  parameters: {
    inventory: [
      {
        piece: { HelpTip },
        kind: "primitive",
        job: "A (?) after a page title, section title or form label opening one to three plain sentences on how it works, with at most one link. It places itself after its words, never makes their line taller, and is 44px to tap on a phone.",
        useWhen: "How something works: what used to be a grey sentence under a title.",
        notWhen: [
          { when: "it is about one thing on screen", use: { DetailsPeek } },
          { when: "the reader must know it now", use: { Notice } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof HelpTip>;

export default meta;
type Story = StoryObj<typeof meta>;

/** (?) How it works: one to three sentences. Hover on a desktop, tap on a phone. */
export const HowItWorks: Story = {};
/** With its one learn-more link. */
export const WithLearnMore: Story = { args: { learnMore: { label: "How to Play", to: "/how-to-play" } } };
