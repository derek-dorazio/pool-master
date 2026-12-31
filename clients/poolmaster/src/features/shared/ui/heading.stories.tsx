import type { StoryObj } from "@storybook/react-vite";
import { Heading } from "./heading";
import { Eyebrow } from "./eyebrow";
import { PageHeader } from "./page-header";
import { SectionCard } from "./section-card";
import { Text } from "./text";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Content/Heading",
  component: Heading,
  args: { level: 2, children: "Masters Tournament", variant: "section" },
  parameters: {
    inventory: [
      {
        piece: { Heading },
        kind: "primitive",
        job: "The type scale for titles: `level` is the tag, `variant` the look.",
        useWhen: "A title inside a shared piece or a card's own content.",
        notWhen: [
          { when: "it is a page's title", use: { PageHeader } },
          { when: "it is a section's title", use: { SectionCard } },
          { when: "it is the line over a title", use: { Eyebrow } },
          { when: "it is not a title", use: { Text } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof Heading>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Section: Story = {};

/** `level` is the tag; `variant` is the look. */
export const Variants: Story = {
  render: () => (
    <div className="grid gap-3">
      <Heading level={1} variant="hero">Hero</Heading>
      <Heading level={1} variant="display">Display</Heading>
      <Heading level={1} variant="pageTitle">Page title</Heading>
      <Heading level={2} variant="section">Section</Heading>
      <Heading level={3} variant="subtitle">Subtitle</Heading>
      <Heading level={3} variant="label">Label</Heading>
      <Heading level={3} variant="eyebrow">Eyebrow</Heading>
      <Heading level={3} size="lg" variant="card">Card</Heading>
    </div>
  ),
};
