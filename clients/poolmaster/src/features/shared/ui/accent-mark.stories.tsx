import type { StoryObj } from "@storybook/react-vite";
import { AccentMark } from "./accent-mark";
import { Icon } from "./icon";
import { Row } from "./layout";
import { Text } from "./text";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Content/AccentMark",
  component: AccentMark,
  args: { children: "1" },
  parameters: {
    inventory: [
      {
        piece: { AccentMark },
        kind: "primitive",
        job: "The site's full yellow on a drawn numeral or count, or on an icon a piece is handed already drawn.",
        useWhen: "You are building or changing a shared piece that draws a numeral beside the words it numbers. A page never draws it.",
        notWhen: [
          { when: "it is words, which the yellow is too pale for on a light surface", use: { Text } },
          { when: "it would be the only way a fact is said (a count that opens what it counts is the one exception, by the owner's choice)", use: { Text } },
          { when: "it is an icon the piece draws itself (`tone=\"accent\"`)", use: { Icon } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof AccentMark>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A numeral beside its words, as the numbered steps draw it. */
export const Numeral: Story = {
  render: (args) => (
    <Row>
      <Text variant="numeral"><AccentMark {...args} /></Text>
      <Text>Start a league</Text>
    </Row>
  ),
};
