import type { Meta, StoryObj } from "@storybook/react-vite";
import type { SharedEnums } from "@poolmaster/contract/display-strings";
import type { ReactElement } from "react";
import { EnumBadge, type EnumBadgeProps } from "./enum-badge";
import { ENUM_TONES, type TonedEnum } from "./enum-tones";
import { Text } from "./text";

const meta = {
  title: "Content/EnumBadge",
  component: EnumBadge,
  args: { enum: "ContestStatus", value: "ACTIVE" },
} satisfies Meta<typeof EnumBadge>;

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
