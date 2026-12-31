import type { StoryObj } from "@storybook/react-vite";
import { LinkButton } from "./button";
import { Row, Stack } from "./layout";
import { LinkTile } from "./link-tile";
import { SectionCard } from "./section-card";
import { Text } from "./text";
import { TextLink } from "./text-link";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Content/TextLink",
  component: TextLink,
  args: { children: "Weekend Warriors 2", to: "/" },
  parameters: {
    inventory: [
      {
        piece: { TextLink },
        kind: "primitive",
        job: "Words that open a page. It owns its underline, focus ring and phone tap target, and takes its look from Text.",
        useWhen: "A name in a list, a table or a tile opens its page, or words inside a sentence do.",
        notWhen: [
          { when: "it is a step the page offers beside its content, such as \"See plans\"", use: { LinkButton } },
          { when: "a whole card or picture is the link", use: { LinkTile } },
          { when: "a whole line in a list is the link (a row with `to`)", use: { SectionCard } },
          { when: "the words open nothing", use: { Text } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof TextLink>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A name in a list: it underlines on hover, and takes a press within 44px on a phone. */
export const Name: Story = { args: { variant: "strong" } };

/** Too long for its place: cut short, the whole of it on hover. */
export const CutShort: Story = {
  args: { children: "The Extremely Long Entry Name Nobody Shortened", truncate: true, variant: "strong" },
  render: (args) => <div className="flex w-44"><TextLink {...args} /></div>,
};

/** Names in a list, one of them wrapped: on a phone the rows stay as close as plain words would. */
export const NamesInAList: Story = {
  render: () => (
    <div className="w-56">
      <Stack gap="tight">
        {["Casey Crushers", "The Extremely Long Entry Name Nobody Shortened", "Weekend Warriors 2"].map((name) => (
          <div data-testid="named-row" key={name}>
            <div className="flex"><TextLink to="/" variant="strong">{name}</TextLink></div>
            <Text as="p" variant="caption">Starts Thu, Jan 8</Text>
          </div>
        ))}
        <div data-testid="named-row">
          <div className="flex"><TextLink to="/" truncate variant="strong">The Extremely Long Entry Name Nobody Shortened</TextLink></div>
          <Text as="p" variant="caption">Cut short</Text>
        </div>
      </Stack>
    </div>
  ),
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
