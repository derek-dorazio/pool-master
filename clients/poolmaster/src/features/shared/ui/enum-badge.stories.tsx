import type { StoryObj } from "@storybook/react-vite";
import type { SharedEnums } from "@poolmaster/contract/display-strings";
import type { ReactElement } from "react";
import { EnumBadge, type EnumBadgeProps } from "./enum-badge";
import { ENUM_TONES, type TonedEnum } from "./enum-tones";
import { Text } from "./text";
import { Notice } from "./notice";
import { OnOffBadge } from "./on-off-badge";
import { Chip } from "./status-badge";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Content/EnumBadge",
  component: EnumBadge,
  args: { enum: "ContestStatus", value: "ACTIVE" },
  parameters: {
    inventory: [
      {
        piece: { EnumBadge },
        kind: "primitive",
        job: "A status the API sent, as a small pill. The page names the enum and passes the value; the words and the colour come from one place, so a status reads and looks the same on every screen.",
        useWhen: "Any enum status from the API, in a header, a row or a grid cell: a contest, entry, event, match, sync, finding, user or email.",
        notWhen: [
          { when: "the words are free text or a name, such as a plan or \"New\"", use: { Chip } },
          { when: "it needs a sentence, a time or an action beside it", use: { Notice } },
          { when: "it is a yes or no", use: { OnOffBadge } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof EnumBadge>;

export default meta;
type Story = StoryObj<typeof meta>;

function badgesOf<E extends TonedEnum>(enumName: E): ReactElement<EnumBadgeProps<E>>[] {
  return (Object.keys(ENUM_TONES[enumName]) as SharedEnums[E][]).map((value) => (
    <EnumBadge enum={enumName} key={value} value={value} />
  ));
}

/** Every status the app draws, read from the colour table, so a new enum appears here on its own. */
export const EveryStatus: Story = {
  render: () => (
    <div className="space-y-4">
      {(Object.keys(ENUM_TONES) as TonedEnum[]).map((enumName) => (
        <div className="space-y-1" key={enumName}>
          <Text variant="caption">{enumName}</Text>
          <div className="flex flex-wrap gap-2">
            {badgesOf(enumName)}
          </div>
        </div>
      ))}
    </div>
  ),
};

/** One status in a sport's own word, and in the common word for a sport that has none of its own. */
export const SportWords: Story = {
  render: () => (
    <div className="flex flex-wrap gap-2">
      <EnumBadge enum="SportEventParticipantStatus" sport="GOLF" value="ELIMINATED" />
      <EnumBadge enum="SportEventParticipantStatus" sport="TENNIS" value="ELIMINATED" />
    </div>
  ),
};

/** The short words in a tight spot, and a figure that belongs to the status. */
export const ShortAndDetail: Story = {
  render: () => (
    <div className="flex flex-wrap gap-2">
      <EnumBadge enum="SurvivorWeekOutcome" value="ELIMINATED" />
      <EnumBadge enum="SurvivorWeekOutcome" short value="ELIMINATED" />
      <EnumBadge detail="4 pts" enum="PickOutcome" value="CORRECT" />
    </div>
  ),
};
