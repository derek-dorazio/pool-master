import type { StoryObj } from "@storybook/react-vite";
import { apiWrite } from "@/lib/api-writes";
import { ApiError } from "@/lib/errors";
import { Button } from "./action-button";
import { LinkButton } from "./button";
import { FormDialog } from "./form-dialog";
import { FormPage } from "./form-page";
import { RowActionsMenu } from "./row-actions-menu";
import { Switch } from "./switch";
import type { GalleryMeta } from "../../../../.storybook/inventory";

type Request = { path: { entryId: string } };
type Answer = { entry: { id: string } };

const request: Request = { path: { entryId: "entry-1" } };
const log = { feature: "gallery", action: "gallery.press" };
const after = (milliseconds: number, lands: boolean) => () => ({
  mutationFn: () => new Promise<Answer>((resolve, reject) => {
    setTimeout(() => (lands ? resolve({ entry: { id: "entry-1" } }) : reject(new ApiError({}, 409))), milliseconds);
  }),
});

// The gallery has no API: these stand in for a feature's write definitions, and answer by a timer.
const savesAfterAMoment = apiWrite<Answer, Request>(after(1500, true), { invalidates: () => [], log });
const neverLands = apiWrite<Answer, Request>(() => ({ mutationFn: () => new Promise<Answer>(() => undefined) }), { invalidates: () => [], log });
const isRefused = apiWrite<Answer, Request>(after(400, false), { invalidates: () => [], refused: { fallback: "Your team has used all its entries." }, log });
const asksFirst = apiWrite<Answer, Request>(after(1500, true), {
  invalidates: () => [],
  saved: () => ({ title: "Big Dawgs 2 withdrawn", tone: "success" }),
  asks: {
    title: () => "Withdraw Big Dawgs 2?",
    sentence: () => "Big Dawgs 2 and its picks will be removed.",
    confirmLabel: "Withdraw",
    tone: "danger",
  },
  log,
});

/**
 * `Button` as a page uses it. Give it `onClick` for something on the page, or `action` for a
 * write: the button then holds itself busy, asks first if the write asks, confirms, and shows a
 * refusal in words. Press each one to see it.
 */
const meta = {
  title: "Primitives/Button with an action",
  component: Button,
  parameters: {
    inventory: [
      {
        piece: { Button },
        kind: "primitive",
        job: "Every button. Given a write it runs it itself: holds busy, asks first when the write asks, and says how it went.",
        useWhen: "One action saves at once (Start entry, Send reminder, Activate league), or the button does something on the page.",
        notWhen: [
          { when: "it goes to another page", use: { LinkButton } },
          { when: "it turns one setting on or off", use: { Switch } },
          { when: "it is a dialog form's Save or Cancel, which the frame places", use: { FormDialog } },
          { when: "it is a page form's Save or Cancel, which the frame places", use: { FormPage } },
          { when: "it is one of a row's quick actions", use: { RowActionsMenu } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof Button>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Press it: a spinner before the same words for a moment, then the shared "Saved" toast. */
export const SavesOnPress: Story = {
  render: () => <Button action={{ write: savesAfterAMoment, request }}>Start entry</Button>,
};

/** Press it to see the busy look held: the same words, a spinner, no second press. */
export const Busy: Story = {
  render: () => <Button action={{ write: neverLands, request }}>Send reminder</Button>,
};

/** Press it: the refusal shows in words in the app-level message and stays until dismissed. */
export const Refused: Story = {
  render: () => <Button action={{ write: isRefused, request }} data-testid="gallery-start">Start entry</Button>,
};

/** A one-way write asks first. The question, its busy state and any refusal belong to the button. */
export const AsksFirst: Story = {
  render: () => (
    <Button action={{ write: asksFirst, request }} data-testid="gallery-withdraw" size="sm" variant="secondary">
      Withdraw
    </Button>
  ),
};

/** Cannot be pressed now, and says why in a line the person reads. */
export const Unavailable: Story = {
  render: () => <Button unavailable="Entries closed at 1:00 PM.">Start entry</Button>,
};
