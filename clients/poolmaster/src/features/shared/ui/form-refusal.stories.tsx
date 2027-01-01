import type { StoryObj } from "@storybook/react-vite";
import { FormDialog } from "./form-dialog";
import { Input } from "./form-field";
import { FormPage } from "./form-page";
import { RefusableFields } from "./form-refusal";
import { refusalOf } from "./refusal";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Forms/Form refusal",
  component: RefusableFields,
  args: {
    children: <Input aria-label="Team name" defaultValue="Big Dawgs" />,
    message: null,
    reasonId: "gallery-refusal-reason",
    refusal: refusalOf("LeagueChangeRefusal", "LEAGUE_INACTIVE"),
    staysLive: false,
    testId: "gallery-refusal",
  },
  parameters: {
    inventory: [
      {
        piece: { RefusableFields },
        kind: "primitive",
        job: "A form's fields under the API's refusal of the whole form: the reason above them, and the fields held. Drawn by the two form frames; not exported to pages.",
        useWhen: "Never on a screen. A screen gives its frame the `refusal`.",
        notWhen: [
          { when: "a page needs a form in a dialog", use: { FormDialog } },
          { when: "a page needs a form on a page", use: { FormPage } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof RefusableFields>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The API refuses the form: its reason, and the fields held so nothing is typed to lose. */
export const Held: Story = {};

/** A Submit the API refuses for now keeps its fields: the name is typed while the picks are finished. */
export const StaysLive: Story = { args: { refusal: refusalOf("PicksSubmitRefusal", "PICKS_INCOMPLETE"), staysLive: true } };
