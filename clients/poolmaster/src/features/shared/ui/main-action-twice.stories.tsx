import type { StoryObj } from "@storybook/react-vite";
import type { GalleryMeta } from "../../../../.storybook/inventory";
import { actionOf } from "./action-of";
import { ActionSlot } from "./action-slot";
import { MainActionTwice } from "./main-action-twice";
import { StickyActionBar } from "./sticky-action-bar";

const meta = {
  title: "Layout/MainActionTwice",
  component: MainActionTwice,
  args: {
    actions: [actionOf.goes({ label: "Start your league", to: "/start" }), actionOf.goes({ label: "See the cards", to: "#cards" })],
    barTestId: "main-action-bar",
    place: "hero",
  },
  parameters: {
    inventory: [
      {
        piece: { MainActionTwice },
        kind: "composite",
        job: "A page frame's actions with the main one drawn twice: in their row, and alone in the phone's bar while the row is out of view. One run is behind both buttons, so a write is never sent once from each.",
        useWhen: "You are building a page frame that brings the phone's bar. A page never draws it: it gives its frame its `actionOf` data.",
        notWhen: [
          { when: "the actions are in a piece's slot and need no bar", use: { ActionSlot } },
          { when: "the bar stands in for something other than an action", use: { StickyActionBar } },
        ],
        builtFrom: [{ StickyActionBar }],
      },
    ],
  },
  // A gallery page taller than the phone, so the row can scroll away and the bar take over.
  decorators: [(Story) => <div className="h-[200vh]"><Story /></div>],
} satisfies GalleryMeta<typeof MainActionTwice>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Under a hero's words: the main action first. */
export const Hero: Story = {};
/** At the end of a card: the main action last. */
export const CardEnd: Story = { args: { place: "cardEnd" } };
/** On a phone, scroll the row away: the bar keeps the main action alone. */
export const OnAPhone: Story = { globals: { viewport: { value: "phone", isRotated: false } } };
