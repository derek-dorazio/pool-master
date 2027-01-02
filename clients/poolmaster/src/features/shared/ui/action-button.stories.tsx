import type { StoryObj } from "@storybook/react-vite";
import { apiWrite, askedConsequence, writesThatWait } from "@/lib/api-writes";
import { Button } from "./action-button";
import { LinkButton } from "./button";
import { FormDialog } from "./form-dialog";
import { FormPage } from "./form-page";
import { RowActionsMenu } from "./row-actions-menu";
import { Switch } from "./switch";
import { refusalOf } from "./refusal";
import { Tile } from "./tile";
import type { GalleryMeta } from "../../../../.storybook/inventory";
import { refusedByTheApi } from "@/test/refused-by-the-api";

type Request = { path: { entryId: string } };
type Answer = { entry: { id: string } };

const request: Request = { path: { entryId: "entry-1" } };
const log = { feature: "gallery", action: "gallery.press" };
const after = (milliseconds: number, lands: boolean) => () => ({
  mutationFn: () => new Promise<Answer>((resolve, reject) => {
    setTimeout(() => (lands ? resolve({ entry: { id: "entry-1" } }) : reject(refusedByTheApi())), milliseconds);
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

// A question that reads what will happen: the gallery's stand-in for a consequence read answers by a timer.
const readsConsequence = (blockedBy: string | null) => apiWrite<Answer, Request>(after(1500, true), {
  invalidates: () => [],
  saved: () => ({ title: "Masters Pool is open to the league", tone: "success" }),
  asks: {
    title: () => "Open this contest to the league?",
    confirmLabel: "Open to league",
    consequence: askedConsequence({
      read: (asked: Request) => ({
        queryKey: ["gallery-consequence", asked.path.entryId, blockedBy],
        queryFn: () => new Promise<{ entries: number; blockedBy: string | null }>((resolve) => {
          setTimeout(() => resolve({ entries: 12, blockedBy }), 1200);
        }),
      }),
      words: (consequence: { entries: number; blockedBy: string | null }) => ({
        lead: "League members will be able to see this contest and enter it. Its settings can't change afterwards.",
        lines: [`${String(consequence.entries)} members will be told by email.`],
        notOffered: consequence.blockedBy ?? undefined,
      }),
    }),
  },
  log,
});
const opensContest = readsConsequence(null);
const cannotOpenYet = readsConsequence("The event's field has not been loaded yet.");

const asksForATypedName = apiWrite<Answer, Request, { leagueCode: string }>(after(1500, true), {
  invalidates: () => [],
  saved: () => ({ title: "Big Dawgs deleted", tone: "success" }),
  asks: {
    title: () => "Delete league",
    sentence: () => "Type the end of the league web address to permanently delete this league.",
    typed: { label: (_request, shown) => `Type ${shown.leagueCode}`, expects: (_request, shown) => shown.leagueCode },
    confirmLabel: "Delete league",
    tone: "danger",
  },
  log,
});

// Two writes of one screen that wait for each other, as a pick screen names its saves and its submit.
const savesAPick = apiWrite<Answer, Request>(after(2500, true), { invalidates: () => [], log });
const submits = apiWrite<Answer, Request>(after(800, true), { invalidates: () => [], saved: () => ({ title: "Picks submitted", tone: "success" }), log });
writesThatWait(savesAPick, submits);

/**
 * `Button` as a page uses it. Give it `onClick` for something on the page, or `action` for a
 * write: the button then holds itself busy, asks first if the write asks, confirms, and shows a
 * refusal in words. Press each one to see it.
 */
const meta = {
  title: "Buttons/Button with an action",
  component: Button,
  parameters: {
    inventory: [
      {
        piece: { Button },
        kind: "primitive",
        job: "Every button. Given a write it runs it itself: holds busy, is held off while another write of its group is on its way (a Submit never passes a pick still being saved), asks first when the write asks (a fixed sentence, a name typed back, or what the API says will happen, read each time the question opens), and says how it went. A refusal is worded by the write's definition, which may word it from the press.",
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

/**
 * A question that states a fact beyond the thing's name reads it from the API each time it
 * opens (`asks.consequence`). Its action is off while the read is on its way, and each press of
 * the button reads again.
 */
export const AsksWithAConsequence: Story = {
  render: () => <Button action={{ write: opensContest, request }} data-testid="gallery-open">Open to league</Button>,
};

/** The read says the action is not offered: the question gives the reason and its action stays off. */
export const AsksButIsNotOffered: Story = {
  render: () => <Button action={{ write: cannotOpenYet, request }} data-testid="gallery-open-blocked">Open to league</Button>,
};

/** A delete that takes a whole league with it asks for a name typed back (`asks.typed`). Type BIGDAWGS, in any letter case. */
export const AsksForATypedName: Story = {
  render: () => (
    <Button action={{ write: asksForATypedName, request, shown: { leagueCode: "BIGDAWGS" } }} data-testid="gallery-delete-league" variant="danger">
      Delete league
    </Button>
  ),
};

/** The API rules the action out now: it is held, with the API's reason in a line the person reads. */
export const RuledOut: Story = {
  render: () => <Button refusal={refusalOf("ContestEntryRefusal", "ENTRIES_CLOSED")}>Start entry</Button>,
};

/** A button meant to fill its card says so, and fills it live and held alike. */
export const FullWidthLiveAndHeld: Story = {
  render: () => (
    <div className="grid w-80 gap-4">
      <Tile><div className="flex flex-col"><Button placement={{ width: "full" }}>Start entry</Button></div></Tile>
      <Tile><div className="flex flex-col"><Button placement={{ width: "full" }} refusal={refusalOf("ContestEntryRefusal", "ENTRIES_CLOSED")}>Start entry</Button></div></Tile>
    </div>
  ),
};

/**
 * Press "Save a pick", then Submit while it works: Submit is held (off, with no busy mark of its
 * own) and the press sends nothing. The two writes are named together once, with
 * `writesThatWait`, beside their definitions; neither button is told about the other.
 */
export const HeldWhileItsGroupSaves: Story = {
  render: () => (
    <div className="flex flex-wrap items-start gap-3">
      <Button action={{ write: savesAPick, request }} variant="secondary">Save a pick</Button>
      <Button action={{ write: submits, request }}>Submit</Button>
    </div>
  ),
};
