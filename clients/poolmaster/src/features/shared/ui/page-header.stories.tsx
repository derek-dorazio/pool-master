import { ContestStatus } from "@poolmaster/contract";
import type { StoryObj } from "@storybook/react-vite";
import { Trophy } from "lucide-react";
import { actionOf } from "./action-of";
import { Button } from "./button";
import { Input } from "./form-field";
import { PageHeader, Breadcrumbs } from "./page-header";
import { Chip } from "./status-badge";
import { FilterPicker } from "./filter-picker";
import { yearPickerProps } from "./year-picker-props";
import { FormPage } from "./form-page";
import { Page } from "./page";
import { SectionCard } from "./section-card";
import { refusalOf } from "./refusal";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Layout/PageHeader",
  component: PageHeader,
  args: { title: "Contests" },
  parameters: {
    inventory: [
      {
        piece: { PageHeader },
        kind: "composite",
        job: "The one header at the top of a page: breadcrumb, title, fact line, one status chip, at most two actions or a search box, and a page filter. Breadcrumbs is exported for a header-like line elsewhere.",
        useWhen: "The page is not on Page yet, which brings its own.",
        notWhen: [
          { when: "the title is inside a card or a section", use: { SectionCard } },
          { when: "the page is a full-page edit, which brings its own", use: { FormPage } },
          { when: "the page is new, or its header names the thing being read", use: { Page } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof PageHeader>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Title and fact line: the shape almost every page uses. */
export const WithFacts: Story = {
  args: { facts: [{ kind: "text", text: "Weekend Warriors" }, { kind: "text", text: "3 active contests" }, { kind: "date", value: "2027-01-09" }] },
};

/** A time counted down among the facts, and beside it one that has passed: it takes no room and no dot. */
export const WithTimeLeft: Story = {
  args: {
    title: "Masters Pick 6",
    facts: [
      { kind: "text", text: "Tiered" },
      { kind: "timeUntil", asOf: { answeredAt: "2027-04-05T22:35:00.000Z", receivedAt: Date.now() }, label: "Entries close in", until: "2027-04-08T12:35:30.000Z" },
      { kind: "timeUntil", asOf: { answeredAt: "2027-04-05T22:35:00.000Z", receivedAt: Date.now() }, label: "Opens in", until: "2027-04-01T12:00:00.000Z" },
      { kind: "text", text: "12 entered" },
    ],
  },
};

/** The status slot at the far right of the first line: Live, Final or a count. */
export const WithStatus: Story = {
  args: {
    breadcrumbs: [{ href: "/contests", label: "Contests" }, { label: "Masters Tournament" }],
    title: "Masters Tournament",
    facts: [{ kind: "text", text: "Golf" }, { kind: "text", text: "Tiered picks" }, { kind: "text", text: "42 entries" }],
    status: { kind: "status", enumName: "ContestStatus", value: ContestStatus.ACTIVE },
  },
};

export const WithIconAndActions: Story = {
  args: {
    title: "Championships",
    icon: <Trophy aria-hidden size={24} />,
    facts: [{ kind: "text", text: "Every season's winners" }],
    actions: <Button size="sm" variant="secondary">Edit</Button>,
    status: <Chip tone="brandTint">3 seasons</Chip>,
    tabsEnd: <FilterPicker {...yearPickerProps({ onChange: () => undefined, value: 2026, years: [{ year: 2026 }, { year: 2025 }, { year: 2024 }] })} />,
  },
};

/** The right slot as a search box instead of actions. */
export const WithSearch: Story = {
  args: {
    title: "Members",
    facts: [{ kind: "text", text: "24 members" }],
    search: <Input aria-label="Search members" placeholder="Search members" />,
  },
};

export const BreadcrumbsOnly: StoryObj = {
  render: () => (
    <Breadcrumbs items={[{ href: "/", label: "Home" }, { href: "/league", label: "Weekend Warriors" }, { label: "Settings" }]} />
  ),
};

/** A refused Create says why under itself; the button beside it stays on the same top edge. */
export const WithARefusedAction: Story = {
  args: {
    actions: [actionOf.create({ label: "Create contest", to: "/new", refusal: refusalOf("LeagueChangeRefusal", "LEAGUE_INACTIVE") }), actionOf.goes({ label: "See plans", to: "/plans" })],
  },
};
