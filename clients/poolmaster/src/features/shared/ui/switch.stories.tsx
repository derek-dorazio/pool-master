import type { StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import type { ApiSaveOnPress } from "@/lib/api-writes";
import { answerAfter, gallerySaveOnPress } from "@/test/gallery-sends";
import { SectionCard, SectionRow, SectionRows } from "./section-card";
import { OnlyMineSwitch } from "./only-mine-switch";
import { Switch } from "./switch";
import { Button } from "./action-button";
import { FilterPicker } from "./filter-picker";
import { FormPage } from "./form-page";
import { ViewFilter } from "./view-filter";
import type { GalleryMeta } from "../../../../.storybook/inventory";
import { refusedByTheApi } from "@/test/refused-by-the-api";
import { refusalOf, type StatedRefusal } from "./refusal";

type Request = { path: { settingId: string }; body: { enabled: boolean } };
type Answer = { enabled: boolean };
type Send = (request: Request) => Promise<Answer>;

// The gallery has no API: these stand in for a feature's write definitions, and answer by a timer.
const saveOf = (send: Send) => gallerySaveOnPress(send, { action: "gallery.flip", refused: "We could not save that change." });
const neverLands = saveOf(() => new Promise<Answer>(() => undefined));
const isRefused = saveOf(answerAfter(800, () => { throw refusedByTheApi(); }));

/** A row of settings on one write, holding the values a page would read from the API. */
function Settings({ names, refusal, write }: { names: string[]; refusal?: StatedRefusal | null; write?: ApiSaveOnPress<Answer, Request> }) {
  const [off, setOff] = useState<string[]>([]);
  const [saves] = useState(() => write ?? saveOf(answerAfter(1200, ({ body, path }) => {
    setOff((names) => (body.enabled ? names.filter((name) => name !== path.settingId) : [...names, path.settingId]));
    return { enabled: body.enabled };
  })));
  return (
    <SectionCard title="Email notifications">
      <SectionRows>
        {names.map((name) => (
          <SectionRow
            aside={(
              <Switch
                action={{ write: saves, request: (next) => ({ path: { settingId: name }, body: { enabled: next } }) }}
                checked={!off.includes(name)}
                label={name}
                refusal={refusal}
                testId={name}
              />
            )}
            key={name}
            layout="setting"
            name={name}
          />
        ))}
      </SectionRows>
    </SectionCard>
  );
}

/**
 * One setting that is on or off and takes effect the moment it is flipped. Give it `action` and
 * it saves itself: busy, a quiet "Saved", back again with the reason when refused. Flip each one
 * to see it. A choice saved with a form is a `Checkbox`; a filter is a list's `views`.
 */
const meta = {
  title: "Forms/Switch",
  component: Settings,
  args: { names: ["Contest updates"] },
  parameters: {
    inventory: [
      {
        piece: { Switch },
        kind: "primitive",
        job: "One setting that is on or off and takes effect the moment it is flipped. Given its write, it saves the flip itself, says \"Saved\" beside itself, and goes back and says why when refused.",
        useWhen: "The setting applies at once and has no Save, such as an email notification.",
        notWhen: [
          { when: "the yes or no is inside a form and saved with it (field.yesNo in the form's fields, a checkbox)", use: { FormPage } },
          { when: "it filters or changes the view of what is on the page", use: { ViewFilter } },
          { when: "it narrows a list of entries to the viewer's own", use: { OnlyMineSwitch } },
          { when: "it is one of several choices", use: { FilterPicker } },
          { when: "it is an action, or should ask first", use: { Button } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof Settings>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Flip it: it moves at once, spins for a moment, then says "Saved" beside itself. */
export const SavesOnFlip: Story = {};

/** Flip one: the others wait until it has saved, and "Saved" shows beside the latest only. */
export const Group: Story = { args: { names: ["Contest updates", "Live standings", "Results"] } };

/** Flip it to see the busy look held. */
export const Busy: Story = { args: { names: ["Contest updates", "Live standings"], write: neverLands } };

/** The API rules the setting out now: the switch is held and says why under itself. */
export const RuledOut: Story = { args: { refusal: refusalOf("LeagueChangeRefusal", "LEAGUE_INACTIVE") } };

/** Flip it: it goes back, and the reason shows in the app-level message until dismissed. */
export const Refused: Story = { args: { write: isRefused } };
