import type { StoryObj } from "@storybook/react-vite";
import { FaqList } from "./faq-list";
import { ExpandableRow } from "./expandable-row";
import { HelpTip } from "./help-tip";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Content/FaqList",
  component: FaqList,
  args: {
    items: [
      { question: "Can I change my picks?", answer: "Yes, until the first tee time." },
      { question: "What happens in a tie?", answer: "Tied entries share the place." },
    ],
  },
  parameters: {
    inventory: [
      {
        piece: { FaqList },
        kind: "composite",
        job: "Questions as rows that open to their answers. It draws no frame of its own.",
        useWhen: "A Questions section, inside a section titled \"Questions\" or a tile on a landing page.",
        notWhen: [
          { when: "it is one row's breakdown", use: { ExpandableRow } },
          { when: "it explains one title, section or field", use: { HelpTip } },
        ],
        builtFrom: [{ ExpandableRow }],
      },
    ],
  },
} satisfies GalleryMeta<typeof FaqList>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
