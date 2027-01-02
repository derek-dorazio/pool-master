import type { StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { Layers } from "lucide-react";
import { ChoiceCard, ChoiceCardText } from "./choice-card";
import { ChoiceCards } from "./choice-cards";
import { FilterPicker } from "./filter-picker";
import { LinkTile } from "./link-tile";
import { SegmentedControl } from "./tabs";
import type { GalleryMeta } from "../../../../.storybook/inventory";
import { refusalOf } from "./refusal";

const meta = {
  title: "Forms/ChoiceCard",
  component: ChoiceCard,
  args: { children: "Golf", isSelected: true, onSelect: () => undefined, testId: "story-choice" },
  parameters: {
    inventory: [
      {
        piece: { ChoiceCard },
        kind: "primitive",
        job: "A radio choice drawn as a card, for options that need more than a label.",
        useWhen: "Choosing one of a few options whose content explains them, in a form.",
        notWhen: [
          { when: "the card opens a page", use: { LinkTile } },
          { when: "the choice is kept in the page's link and decides what the page below is", use: { ChoiceCards } },
          { when: "the choice filters the page and is kept in its link", use: { FilterPicker } },
          { when: "it chooses one short value inside a form or panel", use: { SegmentedControl } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof ChoiceCard>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Selected: Story = {};
/** The API rules the choice out now: the card is held and says why under itself. */
export const RuledOut: Story = { args: { isSelected: false, refusal: refusalOf("ContestEntryRefusal", "ENTRIES_CLOSED") } };
export const Disabled: Story = { args: { isDisabled: true, isSelected: false } };

function GroupDemo() {
  const [choice, setChoice] = useState("tiered");
  const options = [
    { key: "tiered", name: "Tiered picks", meta: "Pick one golfer from each tier" },
    { key: "salary", name: "Salary cap", meta: "Build a team under a budget" },
  ];
  return (
    <div className="grid gap-2" role="radiogroup">
      {options.map((option) => (
        <ChoiceCard isSelected={choice === option.key} key={option.key} onSelect={() => setChoice(option.key)} testId={option.key}>
          <ChoiceCardText description={option.meta} label={option.name} />
        </ChoiceCard>
      ))}
    </div>
  );
}

export const Group: StoryObj = { render: () => <GroupDemo /> };

/** An icon before the label. */
export const WithIcon: Story = { args: { children: <ChoiceCardText description="Pick one golfer from each tier." icon={Layers} label="Tiered picks" /> } };
