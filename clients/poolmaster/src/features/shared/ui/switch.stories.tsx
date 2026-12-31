import type { StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { apiSaveOnPress, type ApiSaveOnPress } from "@/lib/api-writes";
import { ApiError } from "@/lib/errors";
import { SectionCard, SectionRow, SectionRows } from "./section-card";
import { Switch } from "./switch";
import { Button } from "./action-button";
import { ChoiceChips } from "./choice-chips";
import { FormField } from "./form-field";
import { ViewFilter } from "./view-filter";
import type { GalleryMeta } from "../../../../.storybook/inventory";

type Request = { path: { settingId: string }; body: { enabled: boolean } };
type Answer = { enabled: boolean };
type Send = (request: Request) => Promise<Answer>;

// The gallery has no API: these stand in for a feature's write definitions, and answer by a timer.
const saveOf = (send: Send) => apiSaveOnPress<Answer, Request>(() => ({ mutationFn: send }), {
  invalidates: () => [],
  log: { feature: "gallery", action: "gallery.flip" },
  refused: { fallback: "We could not save that change." },
  toastWhen: () => null,
});
const after = (milliseconds: number, answer: (request: Request) => Answer): Send => (request) => new Promise((resolve, reject) => {
  setTimeout(() => {
    try {
      resolve(answer(request));
    } catch (refusal) {
      reject(refusal);
    }
  }, milliseconds);
});
const neverLands = saveOf(() => new Promise<Answer>(() => undefined));
const isRefused = saveOf(after(800, () => { throw new ApiError({}, 409); }));

/** A row of settings on one write, holding the values a page would read from the API. */
function Settings({ names, write }: { names: string[]; write?: ApiSaveOnPress<Answer, Request> }) {
  const [off, setOff] = useState<string[]>([]);
  const [saves] = useState(() => write ?? saveOf(after(1200, ({ body, path }) => {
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
 * to see it. A choice saved with a form is a `Checkbox`; a filter is a `ViewFilter`.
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
          { when: "the choice is saved with a form (a Checkbox)", use: { FormField } },
          { when: "it filters or changes the view of what is on the page", use: { ViewFilter } },
          { when: "it is one of several choices", use: { ChoiceChips } },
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

/** Flip it: it goes back, and the reason shows in the app-level message until dismissed. */
export const Refused: Story = { args: { write: isRefused } };
