import type { StoryObj } from "@storybook/react-vite";
import { apiWrite } from "@/lib/api-writes";
import { BackButton, CreateButton, DeleteButton, EditButton } from "./named-buttons";
import { Button as ActionButton } from "./action-button";
import { LinkButton } from "./button";
import { FormPage } from "./form-page";
import { PageHeader } from "./page-header";
import { RowActionsMenu } from "./row-actions-menu";
import { Switch } from "./switch";
import { refusalOf } from "./refusal";
import type { GalleryMeta } from "../../../../.storybook/inventory";

// The gallery has no API: this stands in for a feature's delete, and answers by a timer.
const deletesContest = apiWrite<{ success: true }, { path: { contestId: string } }, { contestName: string }>(
  () => ({ mutationFn: () => new Promise((resolve) => { setTimeout(() => resolve({ success: true }), 1200); }) }),
  {
    invalidates: () => [],
    saved: (_answer, _request, shown) => ({ title: `${shown.contestName} deleted`, tone: "success" }),
    asks: {
      title: () => "Delete this contest?",
      sentence: (_request, shown) => `${shown.contestName} will be removed for good. Members never saw it.`,
      confirmLabel: "Delete contest",
      tone: "danger",
    },
    log: { feature: "gallery", action: "gallery.delete" },
  },
);

/**
 * The named buttons a page places itself: Edit, Back and Create. Each has its own word and look,
 * so a page says where the button goes (`to` for a page, `onClick` for a dialog) and nothing
 * about how it is drawn. None of them saves: the form or dialog they open owns the save.
 *
 * Use them for the way into editing a thing, the way into creating one, and the way back from a
 * page that has nothing to show. A press that saves at once is `Button` with its `action`; a
 * form's Save and Cancel are placed by the form; any other link is `LinkButton`.
 */
const meta = {
  title: "Buttons/Named buttons",
  component: EditButton,
  parameters: {
    inventory: [
      {
        piece: { EditButton },
        kind: "primitive",
        job: "The one way into editing what is shown beside it: it opens the form page or dialog where the thing is changed, with its own word and look.",
        useWhen: "A page shows a thing that can be edited, such as a team's name and icon, an entry's picks or a contest's rules.",
        notWhen: [
          { when: "it is the save itself, which the form's frame places", use: { FormPage } },
          { when: "the press changes something at once", use: { Button: ActionButton } },
          { when: "it is a setting that is on or off", use: { Switch } },
          { when: "it goes to a page that only shows more", use: { LinkButton } },
        ],
      },
      {
        piece: { BackButton },
        kind: "primitive",
        job: "Takes the person back to a place the page names when the page in front of them has nothing to do. Its label names the place, such as \"Back to the league\".",
        useWhen: "A page could not show what was asked for, or a flow with steps needs one step back.",
        notWhen: [
          { when: "it leaves a form or dialog without saving, which is the frame's Cancel", use: { FormPage } },
          { when: "it is the way up from an ordinary page (the trail)", use: { PageHeader } },
          { when: "it is any other link", use: { LinkButton } },
        ],
      },
      {
        piece: { CreateButton },
        kind: "primitive",
        job: "The way into making a new thing: it opens the form page or dialog where it is filled in. It is the page's main action, so a page has at most one in view.",
        useWhen: "A list or an empty state offers creating something, such as a contest or a league.",
        notWhen: [
          { when: "it sends the filled-in form, which the form's frame places", use: { FormPage } },
          { when: "the press makes the thing at once with nothing to fill in, such as New join link", use: { Button: ActionButton } },
        ],
      },
      {
        piece: { DeleteButton },
        kind: "primitive",
        job: "Destroys the thing a page is about, for good. It takes a write, and only one whose definition asks first: the button draws that question (a sentence, a name typed back, or what the API says will go with it) and shows a refusal inside it.",
        useWhen: "A page's danger section offers deleting the thing the page is about, such as a league, a contest or a team.",
        notWhen: [
          { when: "the delete is one of a list row's quick actions, which asks the same question", use: { RowActionsMenu } },
          { when: "the thing only leaves a list, or is ended and can be started again", use: { Button: ActionButton } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof EditButton>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The three with their default words: Edit and Back plain, Create as the page's main action. */
export const DefaultWords: Story = {
  args: { to: "." },
  render: () => (
    <div className="flex flex-wrap items-start gap-3">
      <EditButton to="." />
      <BackButton to="." />
      <CreateButton to="." />
    </div>
  ),
};

/** `label` names the thing or the place, keeping the button's own word first. */
export const WithLabels: Story = {
  args: { to: "." },
  render: () => (
    <div className="flex flex-wrap items-start gap-3">
      <EditButton label="Edit picks" to="." />
      <BackButton label="Back to the league" to="." />
      <CreateButton label="Create contest" to="." />
    </div>
  ),
};

/** `size="sm"` for a section's or a row's corner. */
export const Small: Story = {
  args: { to: "." },
  render: () => (
    <div className="flex flex-wrap items-start gap-3">
      <EditButton size="sm" to="." />
      <BackButton size="sm" to="." />
      <CreateButton label="Create contest" size="sm" to="." />
    </div>
  ),
};

/** `onClick` for something the page opens itself, such as a dialog. It looks the same as the link. */
export const OpensOnThePage: Story = {
  args: { to: "." },
  render: () => <CreateButton label="Create league" onClick={() => undefined} />,
};

/** The API's `refusal` holds it and says why in a line under it; it then goes nowhere, link or not. */
export const Refused: Story = {
  args: { to: "." },
  render: () => <EditButton to="." refusal={refusalOf("LeagueChangeRefusal", "LEAGUE_INACTIVE")} />,
};

/**
 * `DeleteButton` destroys the thing a page is about. It takes a write, and only one whose
 * definition asks first: press it to see the question, which the button owns. With
 * a `refusal` it says why it cannot be pressed and opens nothing.
 */
export const Delete: Story = {
  args: { to: "." },
  render: () => (
    <div className="flex flex-wrap items-start gap-3">
      <DeleteButton
        action={{ write: deletesContest, request: { path: { contestId: "contest-1" } }, shown: { contestName: "Masters Pool" } }}
        data-testid="gallery-delete"
        label="Delete contest"
      />
      <DeleteButton
        action={{ write: deletesContest, request: { path: { contestId: "contest-1" } }, shown: { contestName: "Masters Pool" } }}
        label="Delete contest"
        refusal={refusalOf("LeagueChangeRefusal", "LEAGUE_INACTIVE")}
      />
    </div>
  ),
};
