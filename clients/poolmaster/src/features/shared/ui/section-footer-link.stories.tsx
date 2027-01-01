import type { StoryObj } from "@storybook/react-vite";
import { LinkTile } from "./link-tile";
import { SectionCard } from "./section-card";
import { SectionFooterLink } from "./section-footer-link";
import { TextLink } from "./text-link";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Sections/SectionFooterLink",
  component: SectionFooterLink,
  args: { label: "All contests", testId: "story-link", to: "/contests" },
  parameters: {
    inventory: [
      {
        piece: { SectionFooterLink },
        kind: "primitive",
        job: "Where a section leads: a link in blue small caps with an arrow, at the right of a ruled footer.",
        useWhen: "A section's body draws its own foot, so the card's `footer` cannot.",
        notWhen: [
          { when: "the link is the card's own foot, which its `footer` draws", use: { SectionCard } },
          { when: "the link sits among words", use: { TextLink } },
          { when: "the whole card opens a page", use: { LinkTile } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof SectionFooterLink>;

export default meta;

export const Default: StoryObj<typeof meta> = {};
