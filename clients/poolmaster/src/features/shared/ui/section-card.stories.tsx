import { UserStatus } from "@poolmaster/contract";
import type { StoryObj } from "@storybook/react-vite";
import { queryOptions } from "@tanstack/react-query";
import { Award, Eye } from "lucide-react";
import { Button } from "./button";
import { actionOf } from "./action-of";
import { refusalOf } from "./refusal";
import { Checkbox } from "./form-field";
import {
  SectionBody,
  SectionCard,
  SectionEmpty,
  SectionNote,
  SectionRow,
  SectionRows,
  SectionStack,
  SectionTitle,
} from "./section-card";
import { SectionFooterLink } from "./section-footer-link";
import { StatusBadge } from "./status-badge";
import { Text } from "./text";
import { DataGrid } from "./data-grid";
import { FormSection } from "./form-section";
import { LockedSection } from "./locked-section";
import { MetricGrid } from "./metric-grid";
import { Tile } from "./tile";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Sections/SectionCard",
  component: SectionCard,
  args: { title: "Up next", children: null },
  parameters: {
    inventory: [
      {
        piece: { SectionCard },
        kind: "composite",
        job: "The one section look: a title bar with a rule, a body of rows or one empty line, and an optional footer link. Given `reads` it runs them and draws loading, failed and empty itself; given `views` it draws the list switch in its title bar. Its parts (SectionTitle, SectionRows, SectionRow, SectionEmpty, SectionBody, SectionNote, SectionStack, SectionFooterLink) own their type and colours. A row that opens a page shows an arrow and is pressable as a whole; a row that tints does something when pressed, and one with neither does nothing.",
        useWhen: "Any part of a page with a title, on any page.",
        notWhen: [
          { when: "a page's headline numbers stand alone", use: { MetricGrid } },
          { when: "the plan leaves the section out", use: { LockedSection } },
          { when: "the box has no title", use: { Tile } },
          { when: "the rows need search, sort or filters", use: { DataGrid } },
          { when: "it is one part of a form", use: { FormSection } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof SectionCard>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Titled card with rows and a footer link for navigation: the approved section pattern. */
export const WithRows: Story = {
  args: {
    title: "Contests",
    help: "Every contest open in this league, soonest first.",
    footer: { label: "All contests", testId: "story-footer", to: "/contests" },
    children: (
      <SectionRows>
        <SectionRow aside={<StatusBadge tone="live">Live</StatusBadge>} facts="Golf · 42 entries" name="Masters Tournament" to="/c/1" value="3rd" />
        <SectionRow facts="Football · 18 entries" isHighlighted name="Week 11 Pick'em" to="/c/2" value="1st" />
        <SectionRow facts="Opens Friday" name="Super Bowl Squares" note="Picks close at kickoff" to="/c/3" />
      </SectionRows>
    ),
  },
};

/** Rows with their own buttons (#1763): the buttons are their own targets, the rest of the row opens it. */
export const WithRowActions: Story = {
  args: {
    title: "More contests",
    children: (
      <SectionRows>
        <SectionRow actions={<Button size="sm">Make your picks</Button>} facts="Open · closes Feb 15 · 4 entries" name="Daytona 500 Budget" to="/c/1" />
        <SectionRow actions={<><Button size="sm">Edit picks</Button><Button size="sm" variant="secondary">Add entry</Button></>} facts="Open · closes Jan 1 · 2 entries" name="Rose Bowl Pick'em" to="/c/2" />
      </SectionRows>
    ),
  },
};

export const Empty: Story = {
  args: { title: "Contests", children: <SectionEmpty>No contests yet.</SectionEmpty> },
};

export const WithBodyAndTrailing: Story = {
  args: {
    title: "League web address",
    trailing: <Button size="sm" variant="secondary">Edit</Button>,
    children: (
      <SectionBody>
        <Text>Share this address with members so they can join.</Text>
        <SectionNote>Anyone with the address can ask to join.</SectionNote>
      </SectionBody>
    ),
  },
};

/** Settings, "see it, then Edit": name left, value right, and one Edit in the title. */
export const Settings: Story = {
  args: {
    title: "Profile",
    edit: { onClick: () => undefined },
    children: (
      <SectionRows>
        <SectionRow layout="setting" name="Name" value="Sam Lee" />
        <SectionRow layout="setting" name="Username" value="samlee" />
        <SectionRow aside={<Button size="sm" variant="secondary">Change</Button>} layout="setting" name="Password" />
      </SectionRows>
    ),
  },
};

/** A row list, then a notice, divided from each other like rows. */
export const WithStack: Story = {
  args: {
    title: "Entries",
    children: (
      <SectionStack>
        <SectionRows>
          <SectionRow layout="setting" name="Entries" value="12 of 12" />
        </SectionRows>
        <SectionBody><SectionNote>This contest is full.</SectionNote></SectionBody>
      </SectionStack>
    ),
  },
};

export const DangerTone: Story = {
  args: {
    title: "Delete league",
    tone: "danger",
    children: <SectionBody><Button variant="danger">Delete league</Button></SectionBody>,
  },
};

export const TitleAndFooterLinkAlone: StoryObj = {
  render: () => (
    <div className="grid gap-4">
      <SectionTitle help="How standings are worked out." title="Standings" />
      <SectionFooterLink label="See all" testId="story-link" to="/all" />
    </div>
  ),
};

/** Rows that each lead with a checkbox: the whole row is its label, as on Email notifications. */
export const WithCheckboxRows: Story = {
  args: {
    title: "League emails",
    children: (
      <SectionRows>
        <SectionRow control={<Checkbox defaultChecked />} facts="Every Monday, what happened in your leagues." name="Weekly digest" />
        <SectionRow control={<Checkbox />} facts="When a contest you entered is final." name="Contest results" />
      </SectionRows>
    ),
  },
};

/** A row that leads with a small picture, as on the "Members will see" preview. */
export const WithPictureRow: Story = {
  args: {
    title: "Members will see",
    children: (
      <SectionRows>
        <SectionRow
          facts="The Masters"
          name="Masters Pool"
          note="Pick 6 golfers, one from each tier."
          picture={<svg aria-hidden className="block h-full w-full" viewBox="0 0 160 100"><rect className="fill-primary" height="100" width="160" /></svg>}
        />
      </SectionRows>
    ),
  },
};

type Entry = { id: string; name: string };
const twoEntries: Entry[] = [{ id: "1", name: "Sharks 1" }, { id: "2", name: "Sharks 2" }];

// The gallery has no API: these stand in for a feature's query options, by a promise that lands, fails or never settles.
const storyRead = <T,>(name: string, queryFn: () => Promise<T>) => queryOptions({ queryKey: ["story", name], queryFn, retry: false });
const entriesLoading = storyRead("entries-loading", () => new Promise<Entry[]>(() => undefined));
const entriesFailed = storyRead("entries-failed", () => Promise.reject<Entry[]>(new Error("down")));
const noEntries = storyRead("entries-none", () => Promise.resolve<Entry[]>([]));
const someEntries = storyRead("entries", () => Promise.resolve(twoEntries));
const contest = storyRead("contest", () => Promise.resolve({ name: "Masters Pool" }));

const entryRows = (entries: Entry[]) => <SectionRows>{entries.map((entry) => <SectionRow key={entry.id} name={entry.name} />)}</SectionRows>;

/** Given `reads`, the card runs them and draws the waiting itself: the title stays over placeholder rows. */
export const ReadsLoading: StoryObj = {
  render: () => <SectionCard reads={entriesLoading} title="Your entries">{entryRows}</SectionCard>,
};

/** One line and one Try again, which runs again only what failed. */
export const ReadsFailed: StoryObj = {
  render: () => <SectionCard reads={entriesFailed} title="Your entries">{entryRows}</SectionCard>,
};

/** The read answered with no rows. */
export const ReadsEmpty: StoryObj = {
  render: () => (
    <SectionCard empty={{ when: (entries) => entries.length === 0, words: "You have no entries in a current contest." }} reads={noEntries} title="Your entries">
      {entryRows}
    </SectionCard>
  ),
};

/** Two reads by name; the body runs once both are there, and the filter in the title offers what the answer holds. */
export const ReadsBody: StoryObj = {
  render: () => (
    <SectionCard
      reads={{ contest, entries: someEntries }}
      title="Your entries"
      trailing={({ entries }) => ({
        label: "Entry",
        onChange: () => undefined,
        options: entries.map((entry) => ({ label: entry.name, value: entry.id })),
        value: "1",
      })}
    >
      {(data) => <SectionRows>{data.entries.map((entry) => <SectionRow facts={data.contest.name} key={entry.id} name={entry.name} />)}</SectionRows>}
    </SectionCard>
  ),
};

/** One of two reads failed: the section failed. */
export const ReadsOneOfTwoFailed: StoryObj = {
  render: () => <SectionCard reads={{ contest, entries: entriesFailed }} title="Your entries">{(data) => entryRows(data.entries)}</SectionCard>,
};

/** Edit stays in its place, held until the values it opens on are there. */
export const ReadsLoadingWithEdit: StoryObj = {
  render: () => <SectionCard edit={{ onClick: () => undefined }} reads={entriesLoading} title="Team details">{entryRows}</SectionCard>,
};

let tries = 0;
const thirdTimeLucky = storyRead("entries-third-time", () => new Promise<Entry[]>((resolve, reject) => {
  tries += 1;
  setTimeout(() => (tries < 3 ? reject(new Error("down")) : resolve(twoEntries)), 800);
}));

/** Press Try again twice: the button stays, busy, while the read runs, fails once more, then the body lands. The keyboard keeps its place throughout. */
export const ReadsTryAgain: StoryObj = {
  render: () => <SectionCard padded reads={thirdTimeLucky} title="Your entries">{(entries) => <Text as="p">{entries.map((entry) => entry.name).join(", ")}</Text>}</SectionCard>,
};

/** One icon before the title, and before a row's name; a row's (?) says how it works. */
export const WithIcons: Story = {
  args: {
    icon: { icon: Award, tone: "primary" },
    title: "Champions Cup",
    children: (
      <SectionRows>
        <SectionRow
          help={{ label: "About best finishes", testId: "story-row-help", text: "Your eight best contests count." }}
          icon={{ icon: Eye, tone: "muted" }}
          layout="setting"
          name="Best finishes"
          value="8"
        />
      </SectionRows>
    ),
  },
};

/** Tint means pressing the row does something; the arrow means it goes somewhere. */
export const RowEnds: Story = {
  args: {
    title: "Rows",
    children: (
      <SectionRows>
        <SectionRow facts="Opens its page" name="Masters Tournament" to="/c/1" value="3rd" />
        <SectionRow facts="Opens nothing" name="Deleted contest" value="$49" />
        <SectionRow control={<Checkbox />} facts="Pressing it ticks the box" name="Weekly email" />
        <SectionRow actions={<Button size="sm">Edit picks</Button>} facts="Opens its page, and has a button" name="Rose Bowl Pick'em" to="/c/2" />
        <SectionRow actions={<Button size="sm" variant="secondary">Remove</Button>} facts="Only a button" name="Sam Rivera" />
        <SectionRow facts="A long name wraps, and its figure and arrow stay on its first line" name="Up to 100 entries for Rose Bowl Pick'em, given free by the commissioner: thank you for running the test league through a whole season" to="/c/3" value="$0" />
        <SectionRow actions={<Button size="sm" variant="secondary">Remove</Button>} facts="Beside a button" name="Up to 100 entries for Rose Bowl Pick'em, given free by the commissioner: thank you for running the test league through a whole season" to="/c/4" />
      </SectionRows>
    ),
  },
};

/** A row's value: words, a fact, none in the row's own words, and a read still loading or failed. The rows keep one height. */
export const RowValues: Story = {
  args: {
    title: "Values",
    children: (
      <SectionRows>
        <SectionRow layout="setting" name="Clock" value="24 hour" />
        <SectionRow layout="setting" name="Status" value={{ kind: "status", enumName: "UserStatus", value: UserStatus.ACTIVE }} />
        <SectionRow layout="setting" name="Event" value={{ kind: "text", text: "Masters Tournament · Augusta National", detail: { kind: "labelledDate", label: "Starts", value: "2027-04-08T12:00:00.000Z" } }} />
        <SectionRow layout="setting" name="Description" valueNone="Not set" />
        <SectionRow layout="setting" name="Commissioners" valueState="loading" />
        <SectionRow layout="setting" name="Favorite sports" valueState="failed" />
        <SectionRow facts="Jan 4" name="League plan" value={{ kind: "figure", text: "$49.00" }} />
      </SectionRows>
    ),
  },
};

const leagueHolds = refusalOf("LeagueChangeRefusal", "LEAGUE_INACTIVE");

/** An action the API holds, in the title and on settings rows: its reason stands under it at the right edge, and every value stays on screen. */
export const HeldActions: Story = {
  args: {
    title: "Contest",
    trailing: [actionOf.edit({ refusal: leagueHolds, to: "/edit" })],
    children: (
      <SectionRows>
        <SectionRow layout="setting" name="Name" value="Golf Tiered Pool" />
        <SectionRow
          aside={[actionOf.opens({ label: "Change", opens: () => undefined, refusal: leagueHolds })]}
          layout="setting"
          name="Event"
          value={{ kind: "text", text: "Masters Tournament · Augusta National", detail: { kind: "labelledDate", label: "Starts", value: "2027-04-08T12:00:00.000Z" } }}
        />
        <SectionRow aside={[actionOf.opens({ label: "Change", opens: () => undefined, refusal: leagueHolds })]} layout="setting" name="Boxes per team" value="10" />
      </SectionRows>
    ),
  },
};
/** Held actions on a phone: the action takes the line under its value. */
export const HeldActionsOnAPhone: Story = { ...HeldActions, globals: { viewport: { value: "phone", isRotated: false } } };
