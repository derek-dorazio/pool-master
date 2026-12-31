import type { StoryObj } from "@storybook/react-vite";
import { LockedSection } from "./locked-section";
import { LockedChoice } from "./locked-choice";
import { SectionCard } from "./section-card";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Sections/LockedSection",
  component: LockedSection,
  args: {
    children: "Included with Premium.",
    plansTo: "/league/BIGDAWGS/admin/plan",
    testId: "story-locked",
    title: "Event emails",
  },
  parameters: {
    inventory: [
      {
        piece: { LockedSection },
        kind: "composite",
        job: "A section the league's plan does not include: same title, same place, a lock, one line naming the plan that includes it, and a \"See plans\" link.",
        useWhen: "A commissioner should see what the plan leaves out. Never hide the section or show it dead instead.",
        notWhen: [
          { when: "the plan includes the section", use: { SectionCard } },
          { when: "one choice in a section has locked in time, not by plan", use: { LockedChoice } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof LockedSection>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A feature the league's plan leaves out: titled, in its place, with a lock and "See plans". */
export const Default: Story = {};
