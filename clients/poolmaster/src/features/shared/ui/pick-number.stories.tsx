import type { StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { answerAfter, gallerySaveOnPress } from "@/test/gallery-sends";
import { FilterPicker } from "./filter-picker";
import { FormField } from "./form-field";
import { PickChoice, PickChoiceSet, PicksSavedLine } from "./pick-choice";
import { PickNumberSelect } from "./pick-number";
import { SectionCard } from "./section-card";
import type { GalleryMeta } from "../../../../.storybook/inventory";

type Request = { path: { entryId: string }; body: { team: string; rank: number | null } };

const VALUES = [1, 2, 3];

/** Picked teams with their numbers; as the API does, the stand-in save exchanges a number another pick holds. */
function RankedPicks({ picks = { "Kansas City Chiefs": 3, "Green Bay Packers": 1 } }: { picks?: Record<string, number | null> }) {
  const [ranks, setRanks] = useState(picks);
  const [saves] = useState(() => gallerySaveOnPress<Request["body"], Request>(answerAfter(900, ({ body }: Request) => {
    setRanks((before) => {
      const holder = Object.keys(before).find((team) => team !== body.team && before[team] === body.rank && body.rank !== null);
      return { ...before, ...(holder === undefined ? {} : { [holder]: before[body.team] ?? null }), [body.team]: body.rank };
    });
    return body;
  }), { action: "gallery.pickNumber", refused: "That game has started, so its pick is locked." }));
  const requestFor = (team: string, rank: number | null): Request => ({ path: { entryId: "entry-1" }, body: { team, rank } });
  return (
    <SectionCard padded title="Rank your picks" trailing={<PicksSavedLine write={saves} />}>
      <div className="grid gap-4">
        {Object.entries(ranks).map(([team, rank]) => (
          <PickChoiceSet key={team} label={team} selects="one">
            <PickChoice
              isChosen
              number={{
                label: `Confidence, ${team}`,
                value: rank,
                options: VALUES.map((value) => {
                  const holder = Object.keys(ranks).find((other) => other !== team && ranks[other] === value);
                  return { value, note: holder === undefined ? undefined : `swaps with ${holder}` };
                }),
                requestFor: (value) => requestFor(team, value),
              }}
              pick={{ write: saves, request: requestFor(team, rank), label: team }}
            >
              {team}
            </PickChoice>
          </PickChoiceSet>
        ))}
      </div>
    </SectionCard>
  );
}

/**
 * The number a pick is saved with, such as its confidence, at the end of the picked choice: the
 * `number` of a `PickChoice`. Its values come from the API, and choosing one saves the pick.
 */
const meta = {
  title: "Forms/PickNumber",
  component: RankedPicks,
  parameters: {
    inventory: [
      {
        piece: { PickNumberSelect },
        kind: "primitive",
        job: "The number a pick is saved with, such as its confidence, at the end of the picked choice. Its values come from the API, one another pick holds says whose it is, and a pick with none yet is marked. PickChoice draws it from its `number`; a page never places it.",
        useWhen: "A pick carries a number of its own: give the PickChoice (or a GameCard side's press) a `number`.",
        notWhen: [
          { when: "the number is saved with a form", use: { FormField } },
          { when: "it chooses what the page shows", use: { FilterPicker } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof RankedPicks>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Choose a number another pick holds: the list says whose it is, and the save exchanges the two. */
export const SavesOnChange: Story = {};

/** A pick with no number yet shows a dash, marked until one is chosen. */
export const NotGivenYet: Story = { args: { picks: { "Kansas City Chiefs": 3, "Green Bay Packers": null } } };
