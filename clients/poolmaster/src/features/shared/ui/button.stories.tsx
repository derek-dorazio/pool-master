import type { StoryObj } from "@storybook/react-vite";
import { Button, LinkButton } from "./button";
import { Button as ActionButton } from "./action-button";
import { LinkTile } from "./link-tile";
import { PageTabs } from "./page-tabs";
import { SectionCard } from "./section-card";
import { TextLink } from "./text-link";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Primitives/Button",
  component: Button,
  args: { children: "Save changes" },
  parameters: {
    inventory: [
      {
        piece: { LinkButton },
        kind: "primitive",
        job: "A link drawn as a button.",
        useWhen: "The screen's call to action opens another page.",
        notWhen: [
          { when: "it saves or acts instead of opening a page", use: { Button: ActionButton } },
          { when: "a whole card is the link", use: { LinkTile } },
          { when: "the link is a name in a list or words inside a sentence", use: { TextLink } },
          { when: "a line in a list is the link (a row with `to`)", use: { SectionCard } },
          { when: "it moves between a page's views", use: { PageTabs } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof Button>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Primary: Story = {};

export const Variants: Story = {
  render: (args) => (
    <div className="flex flex-wrap gap-3">
      <Button {...args} variant="primary">Primary</Button>
      <Button {...args} variant="secondary">Secondary</Button>
      <Button {...args} variant="subtle">Subtle</Button>
      <Button {...args} variant="ghost">Ghost</Button>
      <Button {...args} variant="danger">Delete</Button>
    </div>
  ),
};

export const Sizes: Story = {
  render: (args) => (
    <div className="flex flex-wrap items-center gap-3">
      <Button {...args} size="xs">XS</Button>
      <Button {...args} size="sm">Small</Button>
      <Button {...args} size="md">Medium</Button>
      <Button {...args} size="lg">Large</Button>
    </div>
  ),
};

/** A board cell's button (#1758): it fills the cell, such as a squares box, which draws its own look. */
export const Cell: Story = {
  args: { size: "cell", variant: "ghost", children: "BH" },
  decorators: [(Story) => <div className="flex size-8 rounded-sm border border-dashed border-border"><Story /></div>],
};

export const Busy: Story = { args: { isLoading: true, children: "Saving" } };

export const Disabled: Story = { args: { disabled: true } };

/** A line of content that acts, such as a list row or a pick: sentence case, full width. */
export const RowLayout: Story = {
  args: { layout: "row", variant: "secondary", children: "Masters Tournament · Augusta National" },
};

export const AsLink: Story = {
  render: () => (
    <div className="flex flex-wrap gap-3">
      <LinkButton to="/plans">See plans</LinkButton>
      <LinkButton to="/plans" variant="secondary">Compare plans</LinkButton>
      <LinkButton to="/plans" variant="secondary" isDisabled>Unavailable</LinkButton>
    </div>
  ),
};
