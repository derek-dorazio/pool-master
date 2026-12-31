import type { StoryObj } from "@storybook/react-vite";
import { Button } from "./button";
import { Checkbox } from "./form-field";
import {
  SectionBody,
  SectionCard,
  SectionEmpty,
  SectionFooterLink,
  SectionNote,
  SectionRow,
  SectionRows,
  SectionStack,
  SectionTitle,
} from "./section-card";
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
        job: "The one section look: a title bar with a rule, a body of rows or one empty line, and an optional footer link. Its parts (SectionTitle, SectionRows, SectionRow, SectionEmpty, SectionBody, SectionFooterLink) own their type and colours.",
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
