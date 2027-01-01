import type { StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import type { ApiSaveOnPress } from "@/lib/api-writes";
import { answerAfter, gallerySaveOnPress } from "@/test/gallery-sends";
import { PickChoice, PickChoiceSet, PicksSavedLine } from "./pick-choice";
import { SectionCard } from "./section-card";
import { Button as ActionButton } from "./action-button";
import { FormField } from "./form-field";
import { LockedChoice } from "./locked-choice";
import { Switch } from "./switch";
import { ViewFilter } from "./view-filter";
import { refusalOf, type StatedRefusal } from "./refusal";
import type { GalleryMeta } from "../../../../.storybook/inventory";
import { refusedByTheApi } from "@/test/refused-by-the-api";

type Request = { path: { entryId: string }; body: { game: string; team: string; chosen: boolean } };
type Answer = { game: string; team: string; chosen: boolean };
type Send = (request: Request) => Promise<Answer>;

// The gallery has no API: these stand in for a feature's write definitions, and answer by a timer.
const saveOf = (send: Send) => gallerySaveOnPress(send, { action: "gallery.pick", refused: "That game has started, so its pick is locked." });
const isRefused = saveOf(answerAfter(800, () => { throw refusedByTheApi(); }));

type Game = { name: string; teams: { name: string; refusal?: StatedRefusal | null }[] };

const WEEK: Game[] = [
  { name: "Bills at Chiefs", teams: [{ name: "Buffalo Bills" }, { name: "Kansas City Chiefs" }] },
  { name: "Packers at Bears", teams: [{ name: "Green Bay Packers" }, { name: "Chicago Bears" }] },
  { name: "Eagles at Cowboys", teams: [{ name: "Philadelphia Eagles" }, { name: "Dallas Cowboys" }] },
];

/** A week of games on one write, holding the picks a page would read from the API. */
function Week({ games = WEEK, picked = {}, saveTakesMs = 900, selects = "one", write }: {
  games?: Game[];
  /** The picks at the start: each game's chosen teams. */
  picked?: Record<string, string[]>;
  /** How long the stand-in save takes to answer. */
  saveTakesMs?: number;
  selects?: "one" | "several";
  write?: ApiSaveOnPress<Answer, Request>;
}) {
  const [picks, setPicks] = useState(picked);
  const [saves] = useState(() => write ?? saveOf(answerAfter(saveTakesMs, ({ body }) => {
    setPicks((before) => {
      const others = selects === "one" ? [] : (before[body.game] ?? []).filter((team) => team !== body.team);
      return { ...before, [body.game]: body.chosen ? [...others, body.team] : others };
    });
    return body;
  })));
  return (
    <SectionCard padded title="Pick each game" trailing={<PicksSavedLine write={saves} />}>
      <div className="grid gap-4">
        {games.map((game) => (
          <PickChoiceSet key={game.name} label={game.name} selects={selects}>
            <div className="grid gap-2 sm:grid-cols-2">
              {game.teams.map((team) => {
                const isChosen = (picks[game.name] ?? []).includes(team.name);
                return (
                  <PickChoice
                    isChosen={isChosen}
                    key={team.name}
                    pick={{ write: saves, request: { path: { entryId: "entry-1" }, body: { game: game.name, team: team.name, chosen: selects === "one" ? true : !isChosen } }, label: team.name }}
                    refusal={team.refusal}
                  >
                    {team.name}
                  </PickChoice>
                );
              })}
            </div>
          </PickChoiceSet>
        ))}
      </div>
    </SectionCard>
  );
}

/**
 * One choice among an entry's picks that saves the moment it is pressed. It is the one pressable
 * surface of every pick screen: a game's side, a player's row, a board's box and a bracket game's
 * team each draw only what is inside it. Press a team to see it. A choice that can no longer
 * change is a `LockedChoice`; a setting that is on or off is a `Switch`.
 */
const meta = {
  title: "Forms/PickChoice",
  component: Week,
  parameters: {
    inventory: [
      {
        piece: { PickChoice },
        kind: "composite",
        job: "One choice among an entry's picks that saves the moment it is pressed: the one pressable surface of every pick screen. It shows where it is going at once, sends the presses of its group one at a time in the order pressed while the Submit waits for them, and goes back and says why when refused, with the presses waiting behind it. It stands in a PickChoiceSet, which says whether one or several can be chosen, with one PicksSavedLine for the group's quiet \"Saved\". It has three looks: a row of a list of picks, with a check box at its start (look \"row\"); a line of a bracket, where the drawing inside is the whole line and the chosen one is ringed (look \"line\"); and a small button everywhere else. A `number` stands at its end while it is chosen and saves with the pick, such as a confidence value.",
        useWhen: "A choice is the person's answer in a contest and saves on the press: a game's side, a player's row, a board's box, a bracket game's team.",
        notWhen: [
          { when: "the value is saved with a form (a radio or checkbox field)", use: { FormField } },
          { when: "it is a setting that is on or off", use: { Switch } },
          { when: "it is something that happens once", use: { Button: ActionButton } },
          { when: "it changes what the page shows", use: { ViewFilter } },
          { when: "the choice can no longer change", use: { LockedChoice } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof Week>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Press a team: it shows chosen at once with a spinner, then the card says "Saved". */
export const SavesOnPress: Story = {};

/** Press the other team of a picked game: the earlier pick gives way at once, before the save lands. */
export const ChangesAPick: Story = { args: { picked: { "Bills at Chiefs": ["Kansas City Chiefs"], "Packers at Bears": ["Green Bay Packers"] } } };

/**
 * Press several teams quickly, with a save that takes two seconds: each shows chosen at once with
 * a spinner, they are sent one at a time in the order pressed, and "Saved" shows when the last lands.
 */
export const TakesQuickPresses: Story = { args: { picked: { "Packers at Bears": ["Green Bay Packers"] }, saveTakesMs: 2000 } };

/** Press a team: it goes back, and the app-level message names the team and the reason until dismissed. */
export const Refused: Story = { args: { write: isRefused } };

/** A team the API says this entry cannot pick says why at its end, and takes no press. */
export const RuledOut: Story = {
  args: {
    games: [{ name: "Bills at Chiefs", teams: [{ name: "Buffalo Bills", refusal: refusalOf("GameSidePickRefusal", "TEAM_USED", { where: "Week 11" }) }, { name: "Kansas City Chiefs" }] }],
  },
};

/** A set that takes several: each press adds a choice or takes it away, and the others stay. */
export const TakesSeveral: Story = {
  args: {
    games: [{ name: "Tier 1", teams: [{ name: "Scottie Scheffler" }, { name: "Rory McIlroy" }, { name: "Jon Rahm" }, { name: "Xander Schauffele" }] }],
    picked: { "Tier 1": ["Scottie Scheffler"] },
    selects: "several",
  },
};
