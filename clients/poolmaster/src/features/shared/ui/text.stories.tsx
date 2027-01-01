import type { StoryObj } from "@storybook/react-vite";
import { Text } from "./text";
import { DateDisplay } from "./date-time";
import { Eyebrow } from "./eyebrow";
import { Heading } from "./heading";
import { MetricGrid } from "./metric-grid";
import { TextLink } from "./text-link";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Content/Text",
  component: Text,
  args: { children: "Scottie Scheffler" },
  parameters: {
    inventory: [
      {
        piece: { Text },
        kind: "primitive",
        job: "Every piece of text that is not a title or the line over one: body, meta, caption, label, value, strong and numeral.",
        useWhen: "Any words or figures on screen. The one big figure a card leads with, such as a price, is `size=\"headline\"` in the `display` variant.",
        notWhen: [
          { when: "it is a title", use: { Heading } },
          { when: "it is one of a page's headline numbers, over its label", use: { MetricGrid } },
          { when: "it is the line over a title", use: { Eyebrow } },
          { when: "it is a date or time", use: { DateDisplay } },
          { when: "the words themselves open a page", use: { TextLink } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof Text>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Body: Story = {};

/** Every variant, in its default tone. Pages pick a variant, never a size or colour class. */
export const Variants: Story = {
  render: () => (
    <div className="grid gap-2">
      <Text as="p" variant="body">Body: running text, a sentence or a note.</Text>
      <Text as="p" variant="meta">Meta: Golf · 42 entries · Closes Thursday</Text>
      <Text as="p" variant="caption">Caption: updated 2 minutes ago</Text>
      <Text as="p" variant="label">Label: points</Text>
      <Text as="p" variant="value">Value: 1,284.5</Text>
      <Text as="p" variant="strong">Strong: Weekend Warriors 2</Text>
    </div>
  ),
};

export const Tones: Story = {
  render: () => (
    <div className="grid gap-2">
      <Text as="p" tone="default">Default</Text>
      <Text as="p" tone="muted">Muted</Text>
      <Text as="p" tone="danger">Danger</Text>
      <Text as="p" tone="primary">Primary</Text>
    </div>
  ),
};

/** The one figure a card leads with: a plan's price. */
export const HeadlineFigure: Story = {
  args: { children: "$20", size: "headline", tone: "default", variant: "display" },
};

/** A tile's line that must fit two lines two-across on a phone: small there, `sm` from the small breakpoint. */
export const PhoneTileLine: Story = {
  render: () => (
    <div className="w-44">
      <Text as="p" size="xsToSm" variant="meta">One pick per tier, from favorites to long shots.</Text>
    </div>
  ),
};

/** Figures under a right-aligned head, their digits lined up. */
export const AlignedFigures: Story = {
  render: () => (
    <div className="grid w-40 gap-2">
      <Text align="right" variant="label">Points</Text>
      <Text align="right" numeric>1,284</Text>
      <Text align="right" numeric>97</Text>
    </div>
  ),
};

/** A name too long for its place: cut short, the whole of it on hover. */
export const CutShort: Story = {
  render: () => (
    <div className="w-44">
      <Text as="p" truncate variant="strong">The Extremely Long Entry Name Nobody Shortened</Text>
    </div>
  ),
};

/** An intro paragraph: its lines stop at a width a person can read. */
export const ReadingMeasure: Story = {
  args: { as: "p", children: "Pick one golfer from each tier. The favorites sit in the first tiers and the long shots in the last, so every entry carries a mix, and the best scores of the week decide the contest.", measure: "reading", size: "base", variant: "meta" },
};
