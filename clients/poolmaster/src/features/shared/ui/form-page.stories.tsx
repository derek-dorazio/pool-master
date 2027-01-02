import type { StoryObj } from "@storybook/react-vite";
import { NO_SPACES_PATTERN } from "@poolmaster/contract";
import { useState } from "react";
import { z } from "zod";
import { apiWrite, writesThatWait } from "@/lib/api-writes";
import { answerAfter, gallerySaveOnPress } from "@/test/gallery-sends";
import { GALLERY_GLYPHS as GLYPHS, GALLERY_ICONS as ICONS, galleryAnswersWhatItSaved } from "@/test/form-gallery-sample";
import { Button } from "./action-button";
import { FormDialog } from "./form-dialog";
import { FormPage } from "./form-page";
import { Page } from "./page";
import { PageHeader } from "./page-header";
import { PickChoice, PickChoiceSet, PicksSavedLine } from "./pick-choice";
import { SectionCard } from "./section-card";
import { StickyActionBar } from "./sticky-action-bar";
import { Switch } from "./switch";
import { Tile } from "./tile";
import { refusalOf, type StatedRefusal } from "./refusal";
import type { GalleryMeta } from "../../../../.storybook/inventory";

// The gallery has no API: this stands in for a generated request schema, and the writes answer by a timer.
const zTeamRequest = z.object({
  name: z.string().min(1).max(40).optional(),
  motto: z.string().max(80).nullish(),
  iconKey: z.enum(["STAR", "FLAG", "BOLT"]),
});
const zEditTeamRequest = zTeamRequest.required({ name: true });
type TeamBody = z.output<typeof zTeamRequest>;
const teamStart = (team: TeamBody) => ({ name: team.name ?? "", motto: team.motto ?? "", iconKey: team.iconKey });
const saves = galleryAnswersWhatItSaved<TeamBody>(true);
const isRefused = galleryAnswersWhatItSaved<TeamBody>(false);

function TeamPage({ creates = false, refusal, write }: { creates?: boolean; refusal?: StatedRefusal | null; write: typeof saves }) {
  return (
    <FormPage
      cancelTo="/"
      creates={creates ? "Create team" : undefined}
      fields={(field) => [
        field.text("name", { label: "Team name", helperText: creates ? "Leave it blank to name your team after you." : undefined }),
        field.longText("motto", { label: "Motto" }),
        field.icon("iconKey", { label: "Team icon", options: ICONS, drawIcon: (key) => <span aria-hidden className="text-2xl">{GLYPHS[key]}</span>, opensWith: "Change team icon" }),
      ]}
      help="The name and icon show beside every entry this team makes."
      request={(values) => ({ path: { id: "team-1" }, body: values })}
      schema={creates ? zTeamRequest : zEditTeamRequest}
      testId="gallery-team"
      title={creates ? "Create your team" : "Edit name and icon"}
      refusal={refusal}
      savedValues={teamStart}
      values={teamStart({ name: creates ? "" : "Big Dawgs", iconKey: "STAR" })}
      write={write}
    />
  );
}

const zUsernameRequest = z.object({ username: z.string().min(3).max(30).regex(NO_SPACES_PATTERN) });
const savesUsername = galleryAnswersWhatItSaved<z.output<typeof zUsernameRequest>>(true);

const zEntryRequest = z.object({
  entryName: z.string().min(1).max(20),
  scoring: z.enum(["STANDARD", "CONFIDENCE"]),
  topPoints: z.number().int().min(1).max(16).optional(),
});
const entryStart = (entry: z.output<typeof zEntryRequest>) => ({ ...entry, topPoints: entry.topPoints ?? ("" as const) });
const savesEntry = galleryAnswersWhatItSaved<z.output<typeof zEntryRequest>>(true);
const SCORINGS = [{ value: "STANDARD", label: "Standard" }, { value: "CONFIDENCE", label: "Confidence points" }] as const;

const zAccountRequest = z.object({ username: z.string().min(3).max(100), password: z.string().min(8).max(128) });
const savesAccount = galleryAnswersWhatItSaved<z.output<typeof zAccountRequest>>(true);

/** A section of a join page, with the one other way on for someone who has an account. */
function AccountSection() {
  return (
    <Page header={{ title: "Join Beer Bellies in Big Dawgs" }} testId="gallery-join">
      <FormPage
        creates="Create account and join"
        fields={(field) => [
          field.text("username", { label: "Username", autoComplete: "username" }),
          field.password("password", { label: "Password", autoComplete: "new-password", confirm: { label: "Confirm password" } }),
        ]}
        inSection
        otherWay={{ label: "I already have an account", to: "/" }}
        request={(values) => ({ path: { id: "account-1" }, body: values })}
        schema={zAccountRequest}
        testId="gallery-account"
        title="Create your account"
        values={{ username: "", password: "" }}
        write={savesAccount}
      />
    </Page>
  );
}

/** The form as one section of a page that has its own header, with a help line and a field that follow what is typed. */
function EntrySection() {
  return (
    <Page header={{ title: "Week 4 picks" }} testId="gallery-picks">
      <FormPage
        fields={(field) => [
          field.text("entryName", { label: "Entry name", helperText: (values) => (values.entryName === "" ? undefined : `Shown as "${values.entryName}" on the leaderboard.`) }),
          field.select("scoring", { label: "Scoring", options: SCORINGS }),
          field.number("topPoints", { label: "Top points", shownWhen: { field: "scoring", is: ["CONFIDENCE"] } }),
        ]}
        inSection
        request={(values) => ({ path: { id: "entry-1" }, body: values })}
        schema={zEntryRequest}
        testId="gallery-entry"
        title="Your entry"
        savedValues={entryStart}
        values={entryStart({ entryName: "Big Dawgs", scoring: "STANDARD" })}
        write={savesEntry}
      />
    </Page>
  );
}

const zSubmitEntryRequest = z.object({
  entryName: z.string().min(1).max(20),
  tiebreakerValue: z.number().int().min(0).max(120).optional(),
});
type EntryNamed = z.output<typeof zSubmitEntryRequest>;
type SubmitEntryRequest = { path: { entryId: string }; body: EntryNamed };
const finishStart = (entry: EntryNamed) => ({ entryName: entry.entryName, tiebreakerValue: entry.tiebreakerValue ?? ("" as const) });
type PickRequest = { path: { entryId: string }; body: { team: string } };
const GAME = ["Buffalo Bills", "Kansas City Chiefs"] as const;

/**
 * A pick screen's last card, with a game beside it. The page chooses the form's write from the
 * entry's status as the API says it: the submit on a draft, the save of the name and tiebreaker
 * once submitted. The pick and both writes wait for each other, so the button is held while a
 * pick is saving.
 */
function NameAndSubmitCard({ isSubmitted = false, refusal }: { isSubmitted?: boolean; refusal?: StatedRefusal | null }) {
  const [picked, setPicked] = useState<string>(GAME[1]);
  // The gallery has no API: these stand in for a feature's module-level write definitions.
  const [writes] = useState(() => {
    const pick = gallerySaveOnPress(answerAfter(2500, ({ body }: PickRequest) => {
      setPicked(body.team);
      return body;
    }), { action: "gallery.finishPick", refused: "That game has started, so its pick is locked." });
    const log = { feature: "gallery", action: "gallery.submitEntry" };
    const submit = apiWrite<EntryNamed, SubmitEntryRequest>(() => ({ mutationFn: answerAfter(1500, ({ body }) => body) }), { invalidates: () => [], saved: () => ({ title: "Picks submitted", tone: "success" }), log });
    const save = apiWrite<EntryNamed, SubmitEntryRequest>(() => ({ mutationFn: answerAfter(1500, ({ body }) => body) }), { invalidates: () => [], log: { ...log, action: "gallery.saveEntryDetails" } });
    writesThatWait(pick, submit, save);
    return { pick, submit, save };
  });
  return (
    <div className="space-y-5">
      <PageHeader title="Week 4 picks" />
      <SectionCard padded title="Bills at Chiefs" trailing={<PicksSavedLine write={writes.pick} />}>
        <PickChoiceSet label="Bills at Chiefs" selects="one">
          <div className="grid gap-2 sm:grid-cols-2">
            {GAME.map((team) => (
              <PickChoice isChosen={picked === team} key={team} pick={{ write: writes.pick, request: { path: { entryId: "entry-1" }, body: { team } }, label: team }}>{team}</PickChoice>
            ))}
          </div>
        </PickChoiceSet>
      </SectionCard>
      <FormPage
        fields={(field) => [
          field.text("entryName", { label: "Entry name" }),
          field.number("tiebreakerValue", { label: "Tiebreaker", helperText: "Total points in Monday's game." }),
        ]}
        inSection
        request={(values) => ({ path: { entryId: "entry-1" }, body: values })}
        schema={zSubmitEntryRequest}
        submits={isSubmitted ? undefined : "Submit"}
        testId="gallery-finish"
        title="Name and submit"
        refusal={refusal}
        savedValues={finishStart}
        values={finishStart({ entryName: "Big Dawgs", tiebreakerValue: isSubmitted ? 41 : undefined })}
        write={isSubmitted ? writes.save : writes.submit}
      />
    </div>
  );
}

/**
 * The form as a page. Use it for a form the person came to the page to fill in; a quick edit or
 * create started from a list or a button is a `FormDialog`. The page places Cancel and the one
 * button, checks on the press, shows a refusal at the top and asks before changes are discarded.
 */
const meta = {
  title: "Page templates/FormPage",
  component: TeamPage,
  parameters: {
    inventory: [
      {
        piece: { FormPage },
        kind: "composite",
        job: "The one form, as a page. It checks from the API's request schema, saves, says a refusal at its top, places one Cancel and one Save, Create or Submit, keeps that button in reach on a phone, and asks before changes are discarded by Cancel, a link or Back. Submit is this form's button too (`submits`): on from the start, it sends the fields beside it in the one request, and it is held while a write that waits with the form's write is on its way, so a Submit never passes a pick still saving. Once saved, a form that leads somewhere gives `then`, and one that stays on its page gives `savedValues`, its starting values from the write's answer, and starts again from them. Under a page that reads (`Page`, `PageByRead`), it opens only once those reads have answered again, so it never starts from an answer left in the cache from before a save; the page does nothing for this. Values from a read the page makes any other way (a query hook of its own, outside a page that reads) are not covered, and review refuses them: the read goes in the page's `reads`. A form that cannot be submitted yet takes the API's `refusal`: its button is held with the reason shown and its fields stay live. A long form stands in titled, numbered parts (`field.section`). One button may stand apart from Cancel and the main action (`check`, \"Preview picks\"): it checks the fields, then shows what they hold, and never writes. One quiet link may stand at the start of that row for someone the form is not for (`otherWay`, \"I already have an account\").",
        useWhen: "A form the person came to the page to fill in: creating a thing on its own page, an edit that needs room, one tab of settings, or the Name and submit card at the end of a pick screen (`inSection`, with `submits` on a draft and the save of its fields once submitted). One per page.",
        notWhen: [
          { when: "it is a quick edit or create started from a list or a button", use: { FormDialog } },
          { when: "it is one setting that applies the moment it is flipped", use: { Switch } },
          { when: "it is a one-way action with nothing to fill in", use: { Button } },
          { when: "it is a pick", use: { PickChoice } },
        ],
        builtFrom: [{ Page }, { Tile }, { StickyActionBar }],
      },
    ],
  },
} satisfies GalleryMeta<typeof TeamPage>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A form that edits: Save is off until something changes. Change the name and Save: the button spins and every field is held, then the form starts again from what the API answers. */
export const Edits: Story = { args: { write: saves } };
/** A form that creates: its button is on from the start and carries the create word. */
export const Creates: Story = { args: { creates: true, write: saves } };
/** Change a field and Save: the reason shows at the top of the form, which keeps what was typed. Typing clears it. */
export const Refused: Story = { args: { write: isRefused } };
/** Empty the name and Save: a text the form's schema requires says so under the field. */
export const CannotBeEmptied: Story = { args: { write: saves } };
/** Type a space in the username and Save: a text the form's schema allows no spaces in says so under the field. */
export const TakesNoSpaces: Story = {
  render: () => (
    <FormPage
      cancelTo="/"
      fields={(field) => [field.text("username", { label: "Username" })]}
      request={(body) => ({ path: { id: "team-1" }, body })}
      savedValues={(answer) => answer}
      schema={zUsernameRequest}
      testId="gallery-username"
      title="Username"
      values={{ username: "bigdawgs" }}
      write={savesUsername}
    />
  ),
  args: { write: saves },
};
/** The API rules the form out now: the button and every field are held, and the frame says why above the fields. */
export const RuledOut: Story = { args: { creates: true, refusal: refusalOf("LeagueChangeRefusal", "LEAGUE_INACTIVE"), write: saves } };

/** On a phone: Save stays in a bar at the bottom of the screen while the form's own row is out of view. */
export const OnAPhone: Story = { args: { write: saves }, globals: { viewport: { value: "phone", isRotated: false } } };
/**
 * One section of a page with its own header: no page header, no Cancel unless the section says
 * where it goes. Type in the name and the line under it follows; choose Confidence points and
 * Top points appears.
 */
export const InSection: Story = { render: () => <EntrySection />, args: { write: saves } };
/** A form with one other way on: a quiet link beside its button, above it on a phone. */
export const WithAnotherWayOn: Story = { render: () => <AccountSection />, args: { write: saves } };
export const WithAnotherWayOnAPhone: Story = { ...WithAnotherWayOn, globals: { viewport: { value: "phone", isRotated: false } } };
/**
 * The last card of a pick screen, on a draft: Submit is on from the start and sends the name and
 * the tiebreaker with it. Press a team, then Submit while the pick is still saving: the button is
 * held, without the busy mark, and takes the press once the pick has landed.
 */
export const NameAndSubmit: Story = { render: () => <NameAndSubmitCard />, args: { write: saves } };
/** The API says the entry cannot be submitted yet: the page passes its reason in words, the frame says it above the fields and the button is off. */
export const SubmitRefused: Story = { render: () => <NameAndSubmitCard refusal={refusalOf("PicksSubmitRefusal", "PICKS_INCOMPLETE")} />, args: { write: saves } };
/** The same on a phone: scroll so the card's own row is out of view, and the bar at the bottom says why Submit is held. */
export const SubmitRefusedOnAPhone: Story = { ...SubmitRefused, globals: { viewport: { value: "phone", isRotated: false } } };
/** The same card once the entry is submitted: the page gives it the save of the name and tiebreaker, so the button says Save and waits for a change. */
export const SubmittedEntrySaves: Story = { render: () => <NameAndSubmitCard isSubmitted />, args: { write: saves } };
