import type { StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { Flag, Star, Trophy } from "lucide-react";
import { actionOf } from "./action-of";
import { LinkButton } from "./button";
import { Icon } from "./icon";
import { Row } from "./layout";
import { Tile } from "./tile";
import { ExpandableTile } from "./expandable-tile";
import { Text } from "./text";
import { ExpandableRow } from "./expandable-row";
import { LinkTile } from "./link-tile";
import type { GalleryMeta } from "../../../../.storybook/inventory";

function ExpandableDemo({ startOpen, withAction = false, withIcons = false }: { startOpen: boolean; withAction?: boolean; withIcons?: boolean }) {
  const [isOpen, setIsOpen] = useState(startOpen);
  return (
    <ExpandableTile
      actions={withAction ? actionOf.create({ label: "+ Create", spokenName: "Choose a league to create a Tiered contest", opens: () => setIsOpen(true), isOpen }) : undefined}
      anchor="tiered"
      choice={withAction ? (
        <Row>
          <LinkButton size="sm" to="/sunday-crew" variant="secondary">Sunday Crew</LinkButton>
          <LinkButton size="sm" to="/office-pool" variant="secondary">Office Pool</LinkButton>
        </Row>
      ) : undefined}
      face={{
        picture: <Tile variant="subtle">The picture stands here.</Tile>,
        title: "Tiered",
        line: "One pick per tier, from favorites to long shots.",
        icons: withIcons ? { itemPx: 24, items: [Flag, Trophy, Star].map((icon, index) => ({ key: String(index), node: <Icon icon={icon} size={18} /> })), label: "Played on golf, football and basketball" } : undefined,
      }}
      isOpen={isOpen}
      onToggle={() => setIsOpen(!isOpen)}
      testId="story-tile"
    >
      <Text as="p">Pick one golfer from each of six tiers. Your best four scores count.</Text>
    </ExpandableTile>
  );
}

const meta = {
  title: "More info/ExpandableTile",
  component: ExpandableDemo,
  args: { startOpen: false },
  parameters: {
    inventory: [
      {
        piece: { ExpandableTile },
        kind: "primitive",
        job: "A tile whose face opens it across its grid row.",
        useWhen: "Tiles in a grid each hold more than fits, and one opens at a time.",
        notWhen: [
          { when: "the whole tile opens a page", use: { LinkTile } },
          { when: "a row in a list opens", use: { ExpandableRow } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof ExpandableDemo>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Closed: Story = {};
export const Open: Story = { args: { startOpen: true } };
/** Small icons on one line under the words, while closed. */
export const WithIcons: Story = { args: { startOpen: false, withIcons: true } };
/** An action on a row of its own, beside the face's button. This one opens the tile, and the keyboard goes to the first choice. */
export const WithAction: Story = { args: { startOpen: false, withAction: true } };
