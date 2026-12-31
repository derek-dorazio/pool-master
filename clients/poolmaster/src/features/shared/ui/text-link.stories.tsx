import type { Meta, StoryObj } from "@storybook/react-vite";
import { Row } from "./layout";
import { Text } from "./text";
import { TextLink } from "./text-link";

const meta = {
  title: "Content/TextLink",
  component: TextLink,
  args: { children: "Weekend Warriors 2", to: "/" },
} satisfies Meta<typeof TextLink>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A name in a list: it underlines on hover, and is 44px tall on a phone. */
export const Name: Story = { args: { variant: "strong" } };

/** Too long for its place: cut short, the whole of it on hover. */
export const CutShort: Story = {
  args: { children: "The Extremely Long Entry Name Nobody Shortened", truncate: true, variant: "strong" },
  render: (args) => <div className="flex w-44"><TextLink {...args} /></div>,
};

/** Inside a sentence nothing else says it is a link, so it is always underlined. */
export const InASentence: Story = {
  render: () => (
    <Text as="p">
      Your plan covers three sports leagues a year.{" "}
      <TextLink to="/" underline="always">Upgrade to Premium</TextLink>
    </Text>
  ),
};

/** On a line of its own under what it belongs to. */
export const OnItsOwnLine: Story = {
  render: () => <Row><TextLink size="sm" to="/" underline="always">Already running</TextLink></Row>,
};

/** Under the keyboard: the shared focus ring. */
export const Focused: Story = {
  play: ({ canvasElement }) => {
    canvasElement.querySelector("a")?.focus({ focusVisible: true });
  },
};
