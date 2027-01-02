import type { ApiErrorKind } from "@poolmaster/contract";
import type { StoryObj } from "@storybook/react-vite";
import { queryOptions } from "@tanstack/react-query";
import type { GalleryMeta } from "../../../../.storybook/inventory";
import { FilterPicker } from "./filter-picker";
import { FormPage } from "./form-page";
import { LandingPage } from "./landing-page";
import { Page, PageByRead } from "./page";
import { PageHeader } from "./page-header";
import { PublicInviteJoinPage } from "./page-templates";
import { SectionCard, SectionRow, SectionRows } from "./section-card";
import { StatusPage } from "./status-page";
import { yearPickerProps } from "./year-picker-props";
import { refusedByTheApi } from "@/test/refused-by-the-api";

const meta = {
  title: "Page templates/Page",
  parameters: {
    inventory: [
      {
        piece: { Page },
        kind: "composite",
        job: "An ordinary page: its header as data, then its sections, with one gap between them all. Given `reads` it runs them and draws loading, failed, not found and no access itself.",
        useWhen: "Any page made of a header and sections.",
        notWhen: [
          { when: "the page is one form", use: { FormPage } },
          { when: "the page is only a status", use: { StatusPage } },
          { when: "someone arrives from an invite link and is asked to join", use: { PublicInviteJoinPage } },
          { when: "someone arrives from an ad, a link or a search, on a hero with one action", use: { LandingPage } },
          { when: "only one section waits on the read: that section takes it", use: { SectionCard } },
          { when: "a filter changes one section, not the whole page: it goes on that section", use: { SectionCard } },
        ],
        builtFrom: [{ PageHeader }, { FilterPicker }, { StatusPage }],
      },
      {
        piece: { PageByRead },
        kind: "composite",
        job: "A page whose data decides which page it is. It runs its `reads` and draws what `Page` draws while they wait, fail or are refused, then only the page the data asks for, with that page's own frame.",
        useWhen: "One address opens as one of several pages, such as an entry that is a bracket, a week's picks or a result.",
        notWhen: [
          { when: "the page has one shape: it takes the reads itself", use: { Page } },
          { when: "only one section waits on the read: that section takes it", use: { SectionCard } },
        ],
        builtFrom: [{ PageHeader }, { StatusPage }],
      },
    ],
  },
} satisfies GalleryMeta<unknown>;

export default meta;

type Team = { name: string; owners: string[] };

/** Stands in for a generated read and its named options. */
const teamRead = (name: string, send: () => Promise<Team>) => queryOptions({ queryKey: ["story", "page", name], queryFn: send, retry: false });
const refused = (kind: ApiErrorKind) => () => Promise.reject(refusedByTheApi(kind));

function teamPage(read: ReturnType<typeof teamRead>) {
  return (
    <Page
      failed="We couldn't load this team."
      header={(team) => ({ title: team.name, facts: [{ kind: "text", text: "2 owners" }, { kind: "status", enumName: "SquadStatus", value: "INACTIVE" }] })}
      loading="Loading this team..."
      reads={read}
      testId="team"
      wayBack={{ back: { label: "All teams", to: "/teams" } }}
    >
      {(team) => (
        <>
          <SectionCard title="Owners"><SectionRows>{team.owners.map((owner) => <SectionRow key={owner} name={owner} />)}</SectionRows></SectionCard>
          <SectionCard title="History"><SectionRows><SectionRow name="Trophies and past years" to="/history" /></SectionRows></SectionCard>
        </>
      )}
    </Page>
  );
}

/** A header and its sections. A page that reads nothing for its header gives both as they are. */
export const Loaded: StoryObj = { render: () => teamPage(teamRead("loaded", () => Promise.resolve({ name: "Casey Crushers", owners: ["Casey Lee", "Riley Park"] }))) };
export const Loading: StoryObj = { render: () => teamPage(teamRead("loading", () => new Promise<Team>(() => undefined))) };
export const Failed: StoryObj = { render: () => teamPage(teamRead("failed", refused("INTERNAL"))) };
/** A filter that changes the whole page, here its season, is the header's `picker`. */
export const WithAPickerForTheWholePage: StoryObj = {
  render: () => (
    <Page header={{ title: "2026 Championship Race", picker: yearPickerProps({ onChange: () => undefined, value: 2026, years: [{ year: 2026, isClosed: false }, { year: 2025, isClosed: true }] }) }} testId="season">
      <SectionCard title="Standings"><SectionRows><SectionRow name="Casey Crushers" /></SectionRows></SectionCard>
    </Page>
  ),
};
/** The data chose the page: `PageByRead` draws that page and nothing of its own. Waiting, failed and refused, it looks as `Page` does. */
export const ChosenByItsData: StoryObj = {
  render: () => (
    <PageByRead reads={teamRead("chosen", () => Promise.resolve({ name: "Casey Crushers", owners: ["Casey Lee"] }))} testId="address" wayBack={{ back: { label: "All teams", to: "/teams" } }}>
      {(team) => <Page header={{ title: team.name }} testId="team"><SectionCard title="Owners"><SectionRows>{team.owners.map((owner) => <SectionRow key={owner} name={owner} />)}</SectionRows></SectionCard></Page>}
    </PageByRead>
  ),
};
/** The API answered that there is no such thing: one way on, and no Try again. */
export const NotFound: StoryObj = { render: () => teamPage(teamRead("not-found", refused("NOT_FOUND"))) };
/** It is there, but not this viewer's to see. */
export const NoAccess: StoryObj = { render: () => teamPage(teamRead("no-access", refused("NO_ACCESS"))) };
