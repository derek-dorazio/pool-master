import type { StoryObj } from "@storybook/react-vite";
import { queryOptions } from "@tanstack/react-query";
import { z } from "zod";
import { ApiError } from "@/lib/errors";
import { GALLERY_GLYPHS as GLYPHS, GALLERY_ICONS as ICONS, gallerySaves as saves } from "@/test/form-gallery-sample";
import { actionOf } from "./action-of";
import { FormPage } from "./form-page";
import { Page } from "./page";
import { joinForm } from "./join-form";
import { PublicInviteJoinPage } from "./page-templates";
import { SectionCard, SectionRow, SectionRows } from "./section-card";
import { StatusPage } from "./status-page";
import { StickyActionBar } from "./sticky-action-bar";
import type { GalleryMeta } from "../../../../.storybook/inventory";

const meta = {
  title: "Page templates/PublicInviteJoinPage",
  parameters: {
    inventory: [
      {
        piece: { PublicInviteJoinPage },
        kind: "composite",
        job: "The frame of a public invitation or join page: one centred card with a title, what the invitation leads to, and its one form or its actions. It reads the invitation and draws loading, failed, a dead link and a used or expired one itself, and keeps the main action in reach on a phone.",
        useWhen: "Someone arrives from an invite link and is asked to join.",
        notWhen: [
          { when: "the page is inside the app", use: { Page } },
          { when: "the page is only a status, such as a confirmed email", use: { StatusPage } },
        ],
        builtFrom: [{ FormPage }, { StatusPage }, { StickyActionBar }],
      },
    ],
  },
} satisfies GalleryMeta<unknown>;

export default meta;

type Invitation = { league: string; isExpired: boolean };

/** Stands in for a generated read and its named options. */
const invitationRead = (name: string, send: () => Promise<Invitation>) => queryOptions({ queryKey: ["story", "join", name], queryFn: send, retry: false });
const pending = () => Promise.resolve({ league: "Weekend Warriors", isExpired: false });

const page = (name: string, send = pending) => ({
  ended: ({ isExpired }: Invitation) => (isExpired ? { kind: "expired" as const, title: "This invitation has expired", body: "Ask the commissioner for a new one." } : null),
  failed: "We could not load this invitation.",
  loading: "Loading invitation...",
  reads: invitationRead(name, send),
  testId: "join",
  title: ({ league }: Invitation) => `Join ${league}`,
  wayBack: {
    back: { label: "Go to my leagues", to: "/welcome" },
    notFound: { title: "This invitation link doesn't work", body: "Check that it was copied whole." },
  },
});

const invitationRows = ({ league }: Invitation) => (
  <SectionCard headingLevel={3} title="Invitation">
    <SectionRows>
      <SectionRow layout="setting" name="League" value={league} />
      <SectionRow layout="setting" name="You join as" value="A member" />
    </SectionRows>
  </SectionCard>
);

const zNewTeam = z.object({ name: z.string().min(1).max(40).optional(), iconKey: z.enum(["STAR", "FLAG", "BOLT"]) });

/** Something to fill in: the form is given as data, and owns its button, its refusal and the phone's bar. */
export const WithAForm: StoryObj = {
  render: () => (
    <PublicInviteJoinPage
      {...page("form")}
      form={() => joinForm({
        cancelTo: "/welcome",
        creates: "Join league",
        fields: (field) => [
          field.text("name", { label: "Your team name", helperText: "Leave it blank to name your team after you." }),
          field.icon("iconKey", { label: "Your icon", options: ICONS, drawIcon: (key) => <span aria-hidden className="text-2xl">{GLYPHS[key]}</span>, opensWith: "Change your icon" }),
        ],
        help: "Every member plays in the league as a team.",
        request: (values) => ({ path: { id: "team-1" }, body: values }),
        schema: zNewTeam,
        testId: "gallery-join",
        title: "Your team",
        values: { name: "", iconKey: "STAR" },
        write: saves,
      })}
    >
      {invitationRows}
    </PublicInviteJoinPage>
  ),
};

/** Nothing to fill in: actions as data. The first is the main one, which the phone's bar repeats. */
export const WithActions: StoryObj = {
  render: () => (
    <PublicInviteJoinPage
      {...page("actions")}
      actions={() => [
        actionOf.goes({ label: "Create account", testId: "gallery-create-account", to: "/" }),
        actionOf.goes({ label: "Sign in", to: "/" }),
      ]}
    >
      {invitationRows}
    </PublicInviteJoinPage>
  ),
};

export const Loading: StoryObj = { render: () => <PublicInviteJoinPage {...page("loading", () => new Promise(() => undefined))}>{invitationRows}</PublicInviteJoinPage> };
export const Failed: StoryObj = {
  render: () => <PublicInviteJoinPage {...page("failed", () => Promise.reject(new ApiError({ error: { code: "INTERNAL_ERROR", kind: 'INTERNAL', message: "" } }, 500)))}>{invitationRows}</PublicInviteJoinPage>,
};
/** A code the API does not know. */
export const NotFound: StoryObj = {
  render: () => <PublicInviteJoinPage {...page("not-found", () => Promise.reject(new ApiError({ error: { code: "NOT_FOUND", kind: 'INVALID_REQUEST', message: "" } }, 404)))}>{invitationRows}</PublicInviteJoinPage>,
};
/** The invitation is there, but its state says it can't be used. */
export const Ended: StoryObj = {
  render: () => <PublicInviteJoinPage {...page("ended", () => Promise.resolve({ league: "Weekend Warriors", isExpired: true }))}>{invitationRows}</PublicInviteJoinPage>,
};
